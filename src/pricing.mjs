const PLACEHOLDER_TO_MODEL = {
  MODEL_PLACEHOLDER_M532: 'gemini-4-neon',
  MODEL_PLACEHOLDER_M533: 'gemini-4-neon',
  MODEL_PLACEHOLDER_M534: 'gemini-4-neon',
  MODEL_PLACEHOLDER_M535: 'gemini-4-neon',
  MODEL_PLACEHOLDER_M537: 'gemini-4-neon',
  MODEL_PLACEHOLDER_M427: 'gemini-4-carbon',
  MODEL_PLACEHOLDER_M429: 'gemini-4-carbon',
  MODEL_PLACEHOLDER_M437: 'gemini-4-carbon',
  MODEL_PLACEHOLDER_M438: 'gemini-4-carbon',
  MODEL_PLACEHOLDER_M667: 'gemini-4-carbon',
  MODEL_PLACEHOLDER_M417: 'gemini-4-argon',
  MODEL_PLACEHOLDER_M418: 'gemini-4-argon',
  MODEL_PLACEHOLDER_M419: 'gemini-4-argon',
  MODEL_PLACEHOLDER_M681: 'gemini-4-argon',
  MODEL_PLACEHOLDER_M525: 'gemini-4-hydrogen',
  MODEL_PLACEHOLDER_M526: 'gemini-4-hydrogen',
  MODEL_PLACEHOLDER_M527: 'gemini-4-hydrogen',
  MODEL_PLACEHOLDER_M528: 'gemini-4-hydrogen',
  MODEL_PLACEHOLDER_M669: 'gemini-4-hydrogen',
  MODEL_PLACEHOLDER_M318: 'gemini-3.8-flash-high',
  MODEL_PLACEHOLDER_M319: 'gemini-3.8-flash-high',
  MODEL_PLACEHOLDER_M320: 'gemini-3.8-flash-low',
  MODEL_PLACEHOLDER_M37: 'gemini-3.1-pro',
  MODEL_PLACEHOLDER_M36: 'gemini-3.1-pro',
  MODEL_PLACEHOLDER_M406: 'claude-opus-5-5',
  MODEL_PLACEHOLDER_M402: 'claude-opus-5-5',
  MODEL_PLACEHOLDER_M401: 'claude-opus-5-5',
  MODEL_PLACEHOLDER_M400: 'claude-opus-5-5',
  MODEL_PLACEHOLDER_M368: 'claude-opus-5-5',
  MODEL_PLACEHOLDER_M407: 'claude-sonnet-5-5',
  MODEL_PLACEHOLDER_M405: 'claude-sonnet-5-5',
  MODEL_PLACEHOLDER_M404: 'claude-sonnet-5-5',
  MODEL_PLACEHOLDER_M403: 'claude-sonnet-5-5',
};

const PRICING_RULES = [
  [/neon/i, { input: 3, cache: 0.15, output: 15 }],
  [/carbon|argon/i, { input: 2, cache: 0.1, output: 10 }],
  [/hydrogen/i, { input: 1.5, cache: 0.075, output: 7.5 }],
  [/helix/i, { input: 0.3, cache: 0.015, output: 2.5 }],
  [/3\.8-flash-low/i, { input: 0.3, cache: 0.03, output: 2.5 }],
  [/3\.8-flash/i, { input: 0.75, cache: 0.075, output: 3.75 }],
  [/3\.5-flash/i, { input: 1.5, cache: 0.15, output: 9 }],
  [/3\.1-pro/i, { input: 2, cache: 0.2, output: 12 }],
  [/3\.1-flash-lite/i, { input: 0.25, cache: 0.025, output: 1.5 }],
  [/3\.1-flash|3-flash/i, { input: 0.5, cache: 0.05, output: 3 }],
  [/2\.5-pro/i, { input: 1.25, cache: 0.125, output: 10 }],
  [/2\.5-flash-lite/i, { input: 0.1, cache: 0.01, output: 0.4 }],
  [/2\.5-flash/i, { input: 0.3, cache: 0.03, output: 2.5 }],
  [/opus-5-5|opus-5\.5/i, { input: 4, cache: 0.2, output: 20 }],
  [/fable-5-2/i, { input: 8, cache: 0.2, output: 40 }],
  [/fable-5/i, { input: 10, cache: 0.25, output: 50 }],
  [/opus-5|opus-4/i, { input: 5, cache: 0.5, output: 25 }],
  [/sonnet-5-5|sonnet-5\.5/i, { input: 2, cache: 0.1, output: 10 }],
  [/sonnet-5/i, { input: 2, cache: 0.2, output: 10 }],
  [/sonnet-4/i, { input: 3, cache: 0.3, output: 15 }],
  [/haiku-5-5|haiku-5\.5/i, { input: 0.1, cache: 0.01, output: 0.5 }],
  [/haiku/i, { input: 1, cache: 0.1, output: 5 }],
  [/gpt-6\.1-sol/i, { input: 2, cache: 0.1, output: 10 }],
  [/gpt-6\.1-terra/i, { input: 1, cache: 0.05, output: 5 }],
  [/gpt-5\.6-terra/i, { input: 2, cache: 0.2, output: 12 }],
  [/gpt-5\.6/i, { input: 4, cache: 0.4, output: 20 }],
  [/gemini/i, { input: 2, cache: 0.1, output: 10 }],
];

export function normalizeModelName(rawModel) {
  if (!rawModel) return null;
  const s = String(rawModel).trim();
  return PLACEHOLDER_TO_MODEL[s] || s;
}

export function resolveModelPrice(rawModel) {
  const name = normalizeModelName(rawModel);
  if (!name) return null;
  for (const [pattern, rate] of PRICING_RULES) {
    if (pattern.test(name)) return { ...rate };
  }
  return null;
}

export function calculateStepCost({ model, inputTokens = 0, cacheReadTokens = 0, outputTokens = 0 }) {
  const unitPrice = resolveModelPrice(model);
  if (!unitPrice) return { costUsd: null, savedUsd: null, unitPrice: null };
  const inTok = Number(inputTokens) || 0;
  const cacheTok = Number(cacheReadTokens) || 0;
  const outTok = Number(outputTokens) || 0;
  const costUsd = (inTok * unitPrice.input + cacheTok * unitPrice.cache + outTok * unitPrice.output) / 1e6;
  const savedUsd = (cacheTok * Math.max(0, unitPrice.input - unitPrice.cache)) / 1e6;
  return { costUsd, savedUsd, unitPrice };
}
