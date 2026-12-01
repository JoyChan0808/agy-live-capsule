import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CACHE_DIR,
  CLI_CONVERSATIONS_DB,
  CONVERSATIONS_DB,
  CONVERSATION_DB_DIRS,
  PROJECT_CACHE_PATH,
} from './config.mjs';
import { readTrajectoryFallback } from './cli-db.mjs';
import { retrieveUserQuotaSummary, getUserStatus, getCascadeTrajectory } from './ls-client.mjs';
import { calculateStepCost, normalizeModelName, resolveModelPrice } from './pricing.mjs';

const CACHE_SCHEMA_VERSION = 3;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const roundUsd = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

export function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value) return 0;
  const str = String(value).trim();
  if (/^\d+$/.test(str)) return Number(str);
  const parsed = Date.parse(str.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function toLocalDateKey(value) {
  const ms = toTimestampMs(value);
  if (!ms) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const quotaCache = { value: null, at: 0 };
const trajectoryCache = new Map();

export function parseQuotaSummary(raw) {
  const groups = raw?.response?.groups || raw?.groups || [];
  const buckets = groups
    .filter((g) => /gemini/i.test(g.displayName || ''))
    .flatMap((g) => g.buckets || []);
  const make = (b) =>
    b
      ? {
          remainingPct: Math.round(num(b.remainingFraction) * 1000) / 10,
          remainingIntPct: Math.round(num(b.remainingFraction) * 100),
          resetTime: b.resetTime ?? null,
          description: b.description ?? '',
        }
      : null;
  const fiveHour = buckets.find((b) => b.window === '5h' || b.bucketId === 'gemini-5h');
  const weekly = buckets.find((b) => b.window === 'weekly' || b.bucketId === 'gemini-weekly');
  return { fiveHour: make(fiveHour), weekly: make(weekly) };
}

export function parseUserStatus(response) {
  const configs = response?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
  const values = configs
    .filter((x) => /gemini/i.test(x.label || x.model || x.displayName || x.modelId || '') && x.quotaInfo)
    .map((x) => x.quotaInfo);
  const make = (q) =>
    q
      ? {
          remainingPct: Math.round(num(q.remainingFraction) * 1000) / 10,
          remainingIntPct: Math.round(num(q.remainingFraction) * 100),
          resetTime: q.resetTime ?? null,
          description: q.description ?? '',
        }
      : null;
  return {
    fiveHour: make(values.find((x) => /5h/i.test(x.window || x.bucketId || '')) || values[0]),
    weekly: make(values.find((x) => /week/i.test(x.window || x.bucketId || '')) || null),
  };
}

export function calculateTrajectoryMetrics(response, fallbackDate = null) {
  const rawMetas = response?.trajectory?.generatorMetadata || response?.generatorMetadata || [];
  const trajSteps = response?.trajectory?.steps || response?.steps || [];
  const steps = [];

  let totalInput = 0;
  let totalCache = 0;
  let totalOutput = 0;
  let totalCostUsd = 0;
  let totalSavedUsd = 0;
  let pricedSteps = 0;
  const dailyMap = new Map();

  for (const meta of rawMetas) {
    const s = meta?.chatModel ? meta.chatModel : meta;
    if (!s) continue;
    steps.push(s);

    const u = s.usage || {};
    const inTok = num(u.inputTokens);
    const cacheTok = num(u.cacheReadTokens);
    const outTok = num(u.outputTokens);
    const stepTok = inTok + cacheTok + outTok;

    totalInput += inTok;
    totalCache += cacheTok;
    totalOutput += outTok;

    const stepModel = s.responseModel || u.model || s.model;
    const { costUsd, savedUsd } = calculateStepCost({
      model: stepModel,
      inputTokens: inTok,
      cacheReadTokens: cacheTok,
      outputTokens: outTok,
    });
    if (costUsd != null) {
      totalCostUsd += costUsd;
      totalSavedUsd += savedUsd || 0;
      pricedSteps++;
    }

    if (stepTok > 0) {
      const idx = Array.isArray(meta?.stepIndices) ? meta.stepIndices[0] : null;
      const stepObj = idx != null ? trajSteps[idx] : null;
      const ts = stepObj?.metadata?.createdAt || stepObj?.metadata?.completedAt || fallbackDate;
      const dateKey = toLocalDateKey(ts) || toLocalDateKey(fallbackDate);
      if (dateKey) {
        const bucket = dailyMap.get(dateKey) || {
          date: dateKey,
          calls: 0,
          totalTokens: 0,
          cacheReadTokens: 0,
          uncachedInputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        };
        bucket.calls++;
        bucket.totalTokens += stepTok;
        bucket.cacheReadTokens += cacheTok;
        bucket.uncachedInputTokens += inTok;
        bucket.outputTokens += outTok;
        bucket.costUsd += costUsd || 0;
        dailyMap.set(dateKey, bucket);
      }
    }
  }

  const latest =
    [...steps].reverse().find((s) => s.usage || s.chatStartMetadata?.contextWindowMetadata) || {};
  const lu = latest.usage || {};
  const win = latest.chatStartMetadata?.contextWindowMetadata || {};
  const used =
    num(win.estimatedTokensUsed) ||
    num(lu.inputTokens) + num(lu.cacheReadTokens) + num(lu.outputTokens);
  const max = num(win.maxContextTokens) || 512000;
  const latestModelRaw = latest.responseModel || lu.model || latest.model || null;
  const latestModel = normalizeModelName(latestModelRaw);
  const latestCost = calculateStepCost({
    model: latestModelRaw,
    inputTokens: num(lu.inputTokens),
    cacheReadTokens: num(lu.cacheReadTokens),
    outputTokens: num(lu.outputTokens),
  });

  const dailyBuckets = [...dailyMap.values()].map((b) => ({
    ...b,
    costUsd: roundUsd(b.costUsd) ?? 0,
  }));

  return {
    contextUsedTokens: used,
    contextMaxTokens: max,
    contextPct: used > 0 ? Math.min(100, pct(used, max) ?? 0) : null,
    latestCacheHitPct: pct(num(lu.cacheReadTokens), num(lu.inputTokens) + num(lu.cacheReadTokens)),
    sessionCacheHitPct: pct(totalCache, totalInput + totalCache),
    totalTokens: totalInput + totalCache + totalOutput,
    cacheReadTokens: totalCache,
    uncachedInputTokens: totalInput,
    outputTokens: totalOutput,
    latestCacheReadTokens: num(lu.cacheReadTokens),
    latestUncachedInputTokens: num(lu.inputTokens),
    latestOutputTokens: num(lu.outputTokens),
    latestStepCostUsd: roundUsd(latestCost.costUsd),
    sessionTotalCostUsd: pricedSteps > 0 ? roundUsd(totalCostUsd) : null,
    sessionSavedUsd: pricedSteps > 0 ? roundUsd(totalSavedUsd) : null,
    unitPrice: latestCost.unitPrice || resolveModelPrice(latestModelRaw),
    dailyBuckets,
    stepCount: steps.length,
    model: latestModel,
  };
}

export async function getQuotas(force = false) {
  if (!force && quotaCache.value && Date.now() - quotaCache.at < 5000) return quotaCache.value;
  let value;
  try {
    value = parseQuotaSummary(await retrieveUserQuotaSummary());
    if (!value.fiveHour && !value.weekly) throw new Error('missing quota buckets');
  } catch {
    value = parseUserStatus(await getUserStatus());
  }
  quotaCache.value = value;
  quotaCache.at = Date.now();
  return value;
}

export async function getTrajectory(cascadeId, force = false, fallbackDate = null) {
  if (!cascadeId) return calculateTrajectoryMetrics({}, fallbackDate);
  const old = trajectoryCache.get(cascadeId);
  if (!force && old && Date.now() - old.at < 2000) return old.value;
  let raw = null;
  try {
    raw = await getCascadeTrajectory(cascadeId);
  } catch {
    raw = null;
  }
  const hasMeta =
    (Array.isArray(raw?.trajectory?.generatorMetadata) && raw.trajectory.generatorMetadata.length > 0) ||
    (Array.isArray(raw?.generatorMetadata) && raw.generatorMetadata.length > 0);
  if (!hasMeta) {
    const localRaw = readTrajectoryFallback(cascadeId, CONVERSATION_DB_DIRS);
    if (localRaw) raw = localRaw;
  }
  const value = calculateTrajectoryMetrics(raw || {}, fallbackDate);
  trajectoryCache.set(cascadeId, { value, at: Date.now() });
  return value;
}

export function projectKeyFromWorkspaceUris(raw, projectId) {
  let uri;
  try {
    uri = JSON.parse(raw || '[]')[0];
  } catch {
    uri = null;
  }
  if (!uri || projectId === 'outside-of-project') {
    return { key: 'outside-of-project', projectName: '无工作区 (Outside Project)', workspacePath: '' };
  }
  const workspacePath = decodeURIComponent(uri)
    .replace(/^file:\/\/\/?/i, '')
    .replace(/\/$/, '');
  return {
    key: workspacePath.toLowerCase(),
    projectName: path.basename(workspacePath) || workspacePath,
    workspacePath,
  };
}

export function needsConversationRefresh(cached, row, force = false) {
  if (force || !cached) return true;
  if (num(cached.stepCount) !== num(row.step_count)) return true;
  if (num(row.step_count) > 0 && cached.calls === 0 && cached.totalTokens === 0) return true;
  return false;
}

export function cascadeIdFromPath(pathname) {
  return String(pathname || '').match(/\/c\/([0-9a-f-]+)/i)?.[1] || null;
}

export function groupProjectConversations(conversations) {
  const groups = new Map();
  for (const c of conversations) {
    const k = c.projectKey;
    const ts = toTimestampMs(c.lastModifiedTime);
    const g = groups.get(k) || {
      projectKey: k,
      projectName: c.projectName,
      workspacePath: c.workspacePath,
      conversationCount: 0,
      totalCalls: 0,
      totalTokens: 0,
      totalCacheReadTokens: 0,
      totalUncachedInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: 0,
      totalSavedUsd: 0,
      lastActiveTime: 0,
      conversations: [],
    };
    const convTokens =
      num(c.totalTokens) || num(c.cacheReadTokens) + num(c.uncachedInputTokens) + num(c.outputTokens);
    g.conversationCount++;
    g.totalCalls += num(c.calls);
    g.totalTokens += convTokens;
    g.totalCacheReadTokens += num(c.cacheReadTokens);
    g.totalUncachedInputTokens += num(c.uncachedInputTokens);
    g.totalOutputTokens += num(c.outputTokens);
    g.totalCostUsd += num(c.totalCostUsd);
    g.totalSavedUsd += num(c.savedUsd);
    g.lastActiveTime = Math.max(g.lastActiveTime, ts);
    g.conversations.push({ ...c, totalTokens: convTokens, lastModifiedMs: ts });
    groups.set(k, g);
  }
  return [...groups.values()]
    .map((g) => ({
      ...g,
      totalCostUsd: roundUsd(g.totalCostUsd),
      totalSavedUsd: roundUsd(g.totalSavedUsd),
      cacheHitPct: pct(g.totalCacheReadTokens, g.totalCacheReadTokens + g.totalUncachedInputTokens),
      conversations: g.conversations
        .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs)
        .slice(0, 20),
    }))
    .sort((a, b) => b.lastActiveTime - a.lastActiveTime);
}

export function aggregateDailyUsage(conversations, nowMs = Date.now()) {
  const map = new Map();
  let allTimeTotalTokens = 0;
  let allTimeTotalCostUsd = 0;
  for (const c of conversations) {
    const buckets = Array.isArray(c.dailyBuckets) ? c.dailyBuckets : [];
    for (const b of buckets) {
      if (!b?.date) continue;
      const cur = map.get(b.date) || {
        date: b.date,
        calls: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        uncachedInputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        sessions: [],
      };
      cur.calls += num(b.calls);
      cur.totalTokens += num(b.totalTokens);
      cur.cacheReadTokens += num(b.cacheReadTokens);
      cur.uncachedInputTokens += num(b.uncachedInputTokens);
      cur.outputTokens += num(b.outputTokens);
      cur.costUsd += num(b.costUsd);
      cur.sessions.push({
        conversationId: c.conversationId || '',
        title: c.title || '未命名对话',
        projectName: c.projectName || '无工作区 (Outside Project)',
        calls: num(b.calls),
        totalTokens: num(b.totalTokens),
        cacheReadTokens: num(b.cacheReadTokens),
        uncachedInputTokens: num(b.uncachedInputTokens),
        outputTokens: num(b.outputTokens),
        cacheHitPct: pct(num(b.cacheReadTokens), num(b.cacheReadTokens) + num(b.uncachedInputTokens)),
        costUsd: roundUsd(num(b.costUsd)) ?? 0,
      });
      map.set(b.date, cur);
      allTimeTotalTokens += num(b.totalTokens);
      allTimeTotalCostUsd += num(b.costUsd);
    }
  }
  const daily = [...map.values()]
    .map((d) => ({
      ...d,
      costUsd: roundUsd(d.costUsd) ?? 0,
      cacheHitPct: pct(d.cacheReadTokens, d.cacheReadTokens + d.uncachedInputTokens),
      sessions: d.sessions.sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 20),
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const makeDayKey = (offsetDays) => toLocalDateKey(nowMs - offsetDays * 86400000);
  const emptyDay = (date) => ({
    date,
    calls: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheHitPct: null,
    costUsd: 0,
    sessions: [],
  });

  const todayKey = makeDayKey(0);
  const yesterdayKey = makeDayKey(1);
  const dayBeforeKey = makeDayKey(2);

  const today = daily.find((d) => d.date === todayKey) || emptyDay(todayKey);
  const yesterday = daily.find((d) => d.date === yesterdayKey) || emptyDay(yesterdayKey);
  const dayBefore = daily.find((d) => d.date === dayBeforeKey) || emptyDay(dayBeforeKey);

  return {
    daily,
    today,
    yesterday,
    dayBefore,
    allTimeTotalTokens,
    allTimeTotalCostUsd: roundUsd(allTimeTotalCostUsd) ?? 0,
  };
}

async function readPersistentCache() {
  try {
    const parsed = JSON.parse(await fs.readFile(PROJECT_CACHE_PATH, 'utf8'));
    if (parsed?.schemaVersion !== CACHE_SCHEMA_VERSION) {
      return { schemaVersion: CACHE_SCHEMA_VERSION, conversations: {} };
    }
    return parsed;
  } catch {
    return { schemaVersion: CACHE_SCHEMA_VERSION, conversations: {} };
  }
}

async function writePersistentCache(cache) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(
    PROJECT_CACHE_PATH,
    JSON.stringify({ ...cache, schemaVersion: CACHE_SCHEMA_VERSION }),
    'utf8'
  );
}

async function mapLimit(items, limit, fn) {
  const out = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

export function mergeSummaryRows(rowLists) {
  const merged = new Map();
  for (const list of rowLists) {
    for (const r of list || []) {
      if (!r?.conversation_id) continue;
      const prev = merged.get(r.conversation_id);
      if (!prev) {
        merged.set(r.conversation_id, { ...r });
        continue;
      }
      const prevSteps = num(prev.step_count);
      const nextSteps = num(r.step_count);
      const prevMs = toTimestampMs(prev.last_modified_time);
      const nextMs = toTimestampMs(r.last_modified_time);
      const pickNext = nextSteps > prevSteps || (nextSteps === prevSteps && nextMs > prevMs);
      const base = pickNext ? r : prev;
      const alt = pickNext ? prev : r;
      merged.set(r.conversation_id, {
        ...base,
        title: base.title || alt.title || '',
        workspace_uris: base.workspace_uris || alt.workspace_uris,
        project_id: base.project_id || alt.project_id,
      });
    }
  }
  return [...merged.values()].sort(
    (a, b) => toTimestampMs(b.last_modified_time) - toTimestampMs(a.last_modified_time)
  );
}

function readConversationSummaryRows(dbPaths) {
  const lists = [];
  for (const dbPath of dbPaths) {
    if (!dbPath) continue;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          'SELECT conversation_id, title, workspace_uris, project_id, last_modified_time, step_count FROM conversation_summaries ORDER BY last_modified_time DESC'
        )
        .all();
      lists.push(rows);
    } catch {
      // Ignore missing or unreadable DB (e.g. CLI not installed)
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  return mergeSummaryRows(lists);
}

let inFlightProjects = null;
let inFlightProjectsForce = null;

export async function getProjectsAndDaily(force = false) {
  if (force && inFlightProjectsForce) return inFlightProjectsForce;
  if (!force && (inFlightProjects || inFlightProjectsForce)) return inFlightProjects || inFlightProjectsForce;
  const run = computeProjectsAndDaily(force).finally(() => {
    if (force) inFlightProjectsForce = null;
    else inFlightProjects = null;
  });
  if (force) inFlightProjectsForce = run;
  else inFlightProjects = run;
  return run;
}

async function computeProjectsAndDaily(force = false) {
  const rows = readConversationSummaryRows([CONVERSATIONS_DB, CLI_CONVERSATIONS_DB]);
  if (!rows.length) {
    return { projects: [], daily: [], today: null, allTimeTotalTokens: 0 };
  }
  const cache = await readPersistentCache();
  if (!cache.conversations || typeof cache.conversations !== 'object') cache.conversations = {};
  const stale = rows.filter((r) => needsConversationRefresh(cache.conversations[r.conversation_id], r, force));
  await mapLimit(stale, 4, async (r) => {
    const key = projectKeyFromWorkspaceUris(r.workspace_uris, r.project_id);
    let stats;
    try {
      stats = await getTrajectory(r.conversation_id, force, r.last_modified_time);
    } catch {
      stats = {};
    }
    cache.conversations[r.conversation_id] = {
      conversationId: r.conversation_id,
      title: r.title || '未命名对话',
      stepCount: r.step_count,
      lastModifiedTime: r.last_modified_time,
      projectKey: key.key,
      projectName: key.projectName,
      workspacePath: key.workspacePath,
      calls: stats.stepCount || 0,
      totalTokens: stats.totalTokens || 0,
      cacheReadTokens: stats.cacheReadTokens || 0,
      uncachedInputTokens: stats.uncachedInputTokens || 0,
      outputTokens: stats.outputTokens || 0,
      totalCostUsd: stats.sessionTotalCostUsd ?? 0,
      savedUsd: stats.sessionSavedUsd ?? 0,
      latestCacheHitPct: stats.latestCacheHitPct ?? null,
      sessionCacheHitPct: stats.sessionCacheHitPct ?? null,
      dailyBuckets: stats.dailyBuckets || [],
    };
  });
  for (const r of rows) {
    const existing = cache.conversations[r.conversation_id];
    if (!existing) continue;
    const key = projectKeyFromWorkspaceUris(r.workspace_uris, r.project_id);
    Object.assign(existing, {
      title: r.title || '未命名对话',
      lastModifiedTime: r.last_modified_time,
      projectKey: key.key,
      projectName: key.projectName,
      workspacePath: key.workspacePath,
    });
  }
  // Keep all historical conversations permanently in E:\ cache even if pruned later
  await writePersistentCache(cache);
  const allConvs = Object.values(cache.conversations);
  const projects = groupProjectConversations(allConvs);
  const dailySummary = aggregateDailyUsage(allConvs);
  return { projects, ...dailySummary };
}

export async function getProjects(force = false) {
  const { projects } = await getProjectsAndDaily(force);
  return projects;
}
