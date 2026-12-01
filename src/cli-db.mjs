import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function readVarint(buf, pos) {
  let res = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    res |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(res), pos];
    shift += 7n;
    if (shift > 63n) break;
  }
  return [Number(res), pos];
}

function skipField(buf, pos, wire) {
  if (wire === 0) return readVarint(buf, pos)[1];
  if (wire === 1) return Math.min(buf.length, pos + 8);
  if (wire === 2) {
    const [len, next] = readVarint(buf, pos);
    return Math.min(buf.length, next + Math.max(0, len));
  }
  if (wire === 5) return Math.min(buf.length, pos + 4);
  return buf.length;
}

function iterateFields(buf, onField) {
  let pos = 0;
  while (pos < buf.length) {
    const [tag, next] = readVarint(buf, pos);
    if (!tag) break;
    const field = tag >>> 3;
    const wire = tag & 7;
    pos = next;
    if (wire === 0) {
      const [val, p2] = readVarint(buf, pos);
      pos = p2;
      onField(field, wire, val);
    } else if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const end = Math.min(buf.length, p2 + Math.max(0, len));
      const slice = buf.subarray(p2, end);
      pos = end;
      onField(field, wire, slice);
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
}

function decodePackedVarints(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const [val, next] = readVarint(buf, pos);
    out.push(val);
    if (next <= pos) break;
    pos = next;
  }
  return out;
}

function parseUsageProto(buf) {
  const usage = {};
  iterateFields(buf, (field, wire, val) => {
    if (wire !== 0) return;
    if (field === 2) usage.inputTokens = String(val);
    else if (field === 3) usage.outputTokens = String(val);
    else if (field === 5) usage.cacheReadTokens = String(val);
    else if (field === 9) usage.thinkingOutputTokens = String(val);
    else if (field === 10) usage.responseOutputTokens = String(val);
  });
  return usage;
}

function parseContextWindowProto(buf) {
  const win = {};
  iterateFields(buf, (field, wire, val) => {
    if (wire !== 0) return;
    if (field === 1) win.estimatedTokensUsed = val;
    else if (field === 4) win.maxContextTokens = val;
  });
  return win;
}

function parseChatStartProto(buf) {
  const start = {};
  iterateFields(buf, (field, wire, val) => {
    if (field === 10 && wire === 2) {
      start.contextWindowMetadata = parseContextWindowProto(val);
    }
  });
  return start;
}

function parseMapEntry(buf) {
  let key = '';
  let value = '';
  iterateFields(buf, (field, wire, val) => {
    if (wire !== 2) return;
    if (field === 1) key = val.toString('utf8');
    else if (field === 2) value = val.toString('utf8');
  });
  return [key, value];
}

function parseChatModelProto(buf) {
  const chatModel = {};
  let modelEnum = null;
  iterateFields(buf, (field, wire, val) => {
    if (field === 4 && wire === 2) {
      chatModel.usage = parseUsageProto(val);
    } else if (field === 9 && wire === 2) {
      chatModel.chatStartMetadata = parseChatStartProto(val);
    } else if (field === 19 && wire === 2) {
      chatModel.responseModel = val.toString('utf8');
    } else if (field === 20 && wire === 2) {
      const [k, v] = parseMapEntry(val);
      if (k === 'model_enum' && v) modelEnum = v;
    } else if (field === 21 && wire === 2) {
      chatModel.modelDisplayName = val.toString('utf8');
    }
  });
  if (modelEnum) chatModel.model = modelEnum;
  return chatModel;
}

export function parseGeneratorMetadataProto(raw) {
  if (!raw || !raw.length) return null;
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const stepIndices = [];
  let chatModel = null;
  iterateFields(buf, (field, wire, val) => {
    if (field === 2) {
      if (wire === 0) stepIndices.push(val);
      else if (wire === 2) stepIndices.push(...decodePackedVarints(val));
    } else if (field === 1 && wire === 2) {
      chatModel = parseChatModelProto(val);
    }
  });
  if (!chatModel) return null;
  return { stepIndices, chatModel };
}

function parseTimestampIso(buf) {
  let seconds = 0;
  iterateFields(buf, (field, wire, val) => {
    if (field === 1 && wire === 0) seconds = val;
  });
  if (!seconds) return null;
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseStepMetadataTimestamps(raw) {
  if (!raw || !raw.length) return {};
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  let createdAt = null;
  let completedAt = null;
  iterateFields(buf, (field, wire, val) => {
    if (wire !== 2) return;
    if (field === 1) createdAt = parseTimestampIso(val);
    else if (field === 7) completedAt = parseTimestampIso(val);
  });
  return { createdAt, completedAt };
}

export function readLocalTrajectoryFromDb(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const gmRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all();
    const generatorMetadata = [];
    for (const row of gmRows) {
      const parsed = parseGeneratorMetadataProto(row.data);
      if (parsed) generatorMetadata.push(parsed);
    }
    if (!generatorMetadata.length) return null;

    const neededStepIndices = new Set();
    for (const gm of generatorMetadata) {
      if (Array.isArray(gm.stepIndices) && gm.stepIndices.length > 0) {
        neededStepIndices.add(gm.stepIndices[0]);
      }
    }

    const steps = [];
    if (neededStepIndices.size > 0) {
      const stmt = db.prepare('SELECT idx, metadata FROM steps WHERE idx = ?');
      for (const idx of neededStepIndices) {
        const row = stmt.get(idx);
        if (row?.metadata) {
          steps[idx] = { metadata: parseStepMetadataTimestamps(row.metadata) };
        }
      }
    }
    return { trajectory: { generatorMetadata, steps } };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export function readTrajectoryFallback(cascadeId, conversationDirs = []) {
  if (!cascadeId || !/^[0-9a-f-]+$/i.test(cascadeId)) return null;
  for (const dir of conversationDirs) {
    if (!dir) continue;
    const dbPath = path.join(dir, `${cascadeId}.db`);
    const parsed = readLocalTrajectoryFromDb(dbPath);
    if (parsed) return parsed;
  }
  return null;
}
