import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuotaSummary, calculateTrajectoryMetrics, groupProjectConversations, aggregateDailyUsage, projectKeyFromWorkspaceUris, needsConversationRefresh, cascadeIdFromPath, mergeSummaryRows } from '../src/metrics.mjs';
import { parseGeneratorMetadataProto, parseStepMetadataTimestamps } from '../src/cli-db.mjs';
import { isCliHost, handleMcpMessage } from '../src/mcp-entry.mjs';
import { calculateStepCost, resolveModelPrice } from '../src/pricing.mjs';

test('parses Gemini quota buckets to rounded percentages', () => {
  const result = parseQuotaSummary({ groups: [{ displayName: 'Gemini', buckets: [
    { window: '5h', bucketId: 'gemini-5h', remainingFraction: 0.8844, resetTime: 'soon' },
    { window: 'weekly', bucketId: 'gemini-weekly', remainingFraction: 0.391, resetTime: 'later' },
  ] }] });
  assert.deepEqual(result.fiveHour.remainingPct, 88.4);
  assert.equal(result.weekly.remainingIntPct, 39);
});

test('calculates trajectory context and weighted cache rates', () => {
  const result = calculateTrajectoryMetrics({ generatorMetadata: [{ chatModel: { usage: { inputTokens: '20', cacheReadTokens: '80', outputTokens: '10', thinkingOutputTokens: '2' }, chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: '153000', maxContextTokens: '512000' } }, responseModel: 'gemini' } }] });
  assert.equal(result.contextPct, 29.9);
  assert.equal(result.latestCacheHitPct, 80);
  assert.equal(result.sessionCacheHitPct, 80);
  assert.equal(result.outputTokens, 10);
});

test('groups decoded workspace URIs and retains expandable conversations', () => {
  const key = projectKeyFromWorkspaceUris('["file:///d%3A/Demon_Slayer"]', 'p');
  assert.equal(key.projectName, 'Demon_Slayer');
  const projects = groupProjectConversations([{ conversationId: 'a', title: 'One', projectKey: key.key, projectName: key.projectName, workspacePath: key.workspacePath, calls: 2, cacheReadTokens: 900, uncachedInputTokens: 100, outputTokens: 3, lastModifiedTime: 2 }]);
  assert.equal(projects[0].cacheHitPct, 90);
  assert.equal(projects[0].conversations[0].title, 'One');
});

test('groups missing workspaces under Outside Project', () => {
  assert.equal(projectKeyFromWorkspaceUris(null, 'outside-of-project').projectName, '无工作区 (Outside Project)');
});

test('refreshes only new or step-count-changed cached conversations unless forced', () => {
  assert.equal(needsConversationRefresh({ stepCount: 8 }, { step_count: 8 }, false), false);
  assert.equal(needsConversationRefresh({ stepCount: 8 }, { step_count: 9 }, false), true);
  assert.equal(needsConversationRefresh(undefined, { step_count: 8 }, false), true);
  assert.equal(needsConversationRefresh({ stepCount: 8 }, { step_count: 8 }, true), true);
});

test('extracts only Antigravity cascade UUIDs from conversation paths', () => {
  assert.equal(cascadeIdFromPath('/c/3d8e7039-10eb-4cf4-ace0-3166560388d6'), '3d8e7039-10eb-4cf4-ace0-3166560388d6');
  assert.equal(cascadeIdFromPath('/settings'), null);
});

test('uses the latest valid trajectory step rather than trailing empty metadata', () => {
  const result = calculateTrajectoryMetrics({ generatorMetadata: [
    { chatModel: { usage: { inputTokens: 10, cacheReadTokens: 90 }, chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 100, maxContextTokens: 1000 } } } },
    { chatModel: {} },
  ] });
  assert.equal(result.contextPct, 10);
  assert.equal(result.latestCacheHitPct, 90);
});

test('parses wrapped RetrieveUserQuotaSummary response.groups and sorts ISO timestamps', () => {
  const q = parseQuotaSummary({
    response: {
      groups: [{
        displayName: 'Gemini Models',
        buckets: [
          { window: 'weekly', bucketId: 'gemini-weekly', remainingFraction: 0.39023, resetTime: '2026-12-03T07:51:09Z' },
          { window: '5h', bucketId: 'gemini-5h', remainingFraction: 0.8844, resetTime: '2026-11-27T13:24:22Z' },
        ],
      }],
    },
  });
  assert.equal(q.fiveHour.remainingPct, 88.4);
  assert.equal(q.weekly.remainingPct, 39);

  const grouped = groupProjectConversations([
    { conversationId: 'old', title: 'Old', projectKey: 'a', projectName: 'Alpha', workspacePath: 'd:/Alpha', calls: 1, cacheReadTokens: 50, uncachedInputTokens: 50, outputTokens: 10, lastModifiedTime: '2026-11-26 08:31:15.136+00:00' },
    { conversationId: 'new', title: 'New', projectKey: 'b', projectName: 'Beta', workspacePath: 'd:/Beta', calls: 1, cacheReadTokens: 90, uncachedInputTokens: 10, outputTokens: 10, lastModifiedTime: '2026-11-27 11:17:40.753+00:00' },
  ]);
  assert.equal(grouped[0].projectName, 'Beta');
  assert.ok(grouped[0].lastActiveTime > grouped[1].lastActiveTime);
});

test('calculates step cost, session total cost, unit price, and project total cost', () => {
  const rate = resolveModelPrice('MODEL_PLACEHOLDER_M532');
  assert.deepEqual(rate, { input: 3, cache: 0.15, output: 15 });

  const step = calculateStepCost({ model: 'gemini-4-neon', inputTokens: 100000, cacheReadTokens: 1000000, outputTokens: 10000 });
  // 0.1M * 3 + 1M * 0.15 + 0.01M * 15 = 0.3 + 0.15 + 0.15 = 0.6
  assert.equal(Math.round(step.costUsd * 1000) / 1000, 0.6);

  const traj = calculateTrajectoryMetrics({
    generatorMetadata: [
      { chatModel: { responseModel: 'gemini-4-neon', usage: { inputTokens: '100000', cacheReadTokens: '1000000', outputTokens: '10000' } } },
      { chatModel: { responseModel: 'gemini-4-neon', usage: { inputTokens: '50000', cacheReadTokens: '1000000', outputTokens: '10000' } } },
    ],
  });
  assert.equal(traj.latestStepCostUsd, 0.45);
  assert.equal(traj.sessionTotalCostUsd, 1.05);
  assert.deepEqual(traj.unitPrice, { input: 3, cache: 0.15, output: 15 });
});

test('aggregates session totalTokens and per-day daily token usage', () => {
  const traj = calculateTrajectoryMetrics({
    steps: [
      { metadata: { createdAt: '2026-11-26T04:00:00Z' } },
      { metadata: { createdAt: '2026-11-27T04:00:00Z' } },
    ],
    generatorMetadata: [
      { stepIndices: [0], chatModel: { responseModel: 'gemini-4-neon', usage: { inputTokens: '100', cacheReadTokens: '900', outputTokens: '50' } } },
      { stepIndices: [1], chatModel: { responseModel: 'gemini-4-neon', usage: { inputTokens: '200', cacheReadTokens: '1800', outputTokens: '100' } } },
    ],
  });
  assert.equal(traj.totalTokens, 3150);
  assert.equal(traj.dailyBuckets.length, 2);

  const agg = aggregateDailyUsage([{ dailyBuckets: traj.dailyBuckets }], Date.parse('2026-11-27T05:00:00Z'));
  assert.equal(agg.allTimeTotalTokens, 3150);
  assert.equal(agg.daily[0].date, '2026-11-27');
  assert.equal(agg.daily[0].totalTokens, 2100);
  assert.equal(agg.today.totalTokens, 2100);
});

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}
function encodeTag(field, wire) {
  return encodeVarint((field << 3) | wire);
}
function encodeLenDelim(field, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([encodeTag(field, 2), encodeVarint(buf.length), buf]);
}
function encodeVarField(field, val) {
  return Buffer.concat([encodeTag(field, 0), encodeVarint(val)]);
}

test('decodes CLI SQLite gen_metadata and step timestamp protobufs', () => {
  const usageBuf = Buffer.concat([
    encodeVarField(2, 2902),
    encodeVarField(3, 236),
    encodeVarField(5, 14701),
    encodeVarField(9, 103),
  ]);
  const ctxWinBuf = Buffer.concat([encodeVarField(1, 24744), encodeVarField(4, 512000)]);
  const chatStartBuf = encodeLenDelim(10, ctxWinBuf);
  const mapEntryBuf = Buffer.concat([encodeLenDelim(1, 'model_enum'), encodeLenDelim(2, 'MODEL_PLACEHOLDER_M526')]);
  const chatModelBuf = Buffer.concat([
    encodeLenDelim(4, usageBuf),
    encodeLenDelim(9, chatStartBuf),
    encodeLenDelim(19, 'gemini-4-hydrogen'),
    encodeLenDelim(20, mapEntryBuf),
  ]);
  const gmBuf = Buffer.concat([
    encodeLenDelim(2, Buffer.concat([encodeVarint(1), encodeVarint(2)])),
    encodeLenDelim(1, chatModelBuf),
  ]);

  const parsed = parseGeneratorMetadataProto(gmBuf);
  assert.deepEqual(parsed.stepIndices, [1, 2]);
  assert.equal(parsed.chatModel.responseModel, 'gemini-4-hydrogen');
  assert.equal(parsed.chatModel.model, 'MODEL_PLACEHOLDER_M526');
  assert.equal(parsed.chatModel.usage.inputTokens, '2902');
  assert.equal(parsed.chatModel.usage.cacheReadTokens, '14701');
  assert.equal(parsed.chatModel.usage.outputTokens, '236');
  assert.equal(parsed.chatModel.chatStartMetadata.contextWindowMetadata.estimatedTokensUsed, 24744);
  assert.equal(parsed.chatModel.chatStartMetadata.contextWindowMetadata.maxContextTokens, 512000);

  const stepMetaBuf = encodeLenDelim(1, encodeVarField(1, 1796108454));
  const ts = parseStepMetadataTimestamps(stepMetaBuf);
  assert.equal(ts.createdAt, new Date(1796108454 * 1000).toISOString());

  const traj = calculateTrajectoryMetrics({
    steps: [null, { metadata: ts }],
    generatorMetadata: [parsed],
  });
  assert.equal(traj.stepCount, 1);
  assert.equal(traj.totalTokens, 2902 + 14701 + 236);
  assert.equal(traj.model, 'gemini-4-hydrogen');
});

test('merges desktop and CLI summary rows and self-heals zero-token cached sessions', () => {
  const merged = mergeSummaryRows([
    [{ conversation_id: 'c1', title: 'Desktop Title', step_count: 10, last_modified_time: '2026-12-01 08:00:00Z' }],
    [
      { conversation_id: 'c1', title: '', step_count: 14, last_modified_time: '2026-12-01 09:00:00Z' },
      { conversation_id: 'c2', title: '', step_count: 5, last_modified_time: '2026-12-01 09:30:00Z' },
    ],
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].conversation_id, 'c2');
  assert.equal(merged[1].conversation_id, 'c1');
  assert.equal(merged[1].step_count, 14);
  assert.equal(merged[1].title, 'Desktop Title');

  assert.equal(
    needsConversationRefresh({ stepCount: 141, calls: 0, totalTokens: 0 }, { step_count: 141 }, false),
    true
  );
  assert.equal(
    needsConversationRefresh({ stepCount: 141, calls: 62, totalTokens: 500000 }, { step_count: 141 }, false),
    false
  );
});

test('detects agy CLI host environments so CLI MCP instances stay passive', () => {
  assert.equal(isCliHost({ ANTIGRAVITY_APP_DATA_DIR: 'C:/Users/Administrator/.gemini/antigravity' }), false);
  assert.equal(isCliHost({ ANTIGRAVITY_APP_DATA_DIR: 'C:/Users/Administrator/.gemini/antigravity-cli' }), true);
  assert.equal(isCliHost({ ANTIGRAVITY_AGENTAPI_EXE: 'C:\\Users\\a\\.gemini\\antigravity-cli\\bin\\ls.exe' }), true);
  assert.equal(isCliHost({ ANTIGRAVITY_CLI: '1' }), true);
  assert.equal(
    isCliHost({ ANTIGRAVITY_APP_DATA_DIR: 'C:/Users/a/.gemini/antigravity-cli', AGY_CAPSULE_FORCE_BOOT: '1' }),
    false
  );
});

test('replies JSON-RPC -32601 to unknown MCP requests with id and ignores notifications', () => {
  assert.deepEqual(handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'resources/list' }), {
    jsonrpc: '2.0',
    id: 7,
    error: { code: -32601, message: 'Method not found' },
  });
  assert.equal(handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), {
    jsonrpc: '2.0',
    id: 2,
    result: { tools: [] },
  });
});
