import { createRequire } from 'node:module';

export const VERSION = createRequire(import.meta.url)('../package.json').version;

/**
 * Core metric computation and regression diffing for driftdiff.
 * Zero external dependencies — pure Node 20+ ESM.
 */

/**
 * Default USD pricing per 1M tokens (input / output) for common models.
 * Used as a fallback when a trace record does not include explicit `cost_usd`.
 */
export const DEFAULT_PRICING_PER_1M = {
  // OpenAI
  'gpt-4.1': { input: 2.0, output: 8.0 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'o3': { input: 2.0, output: 8.0 },
  'o4-mini': { input: 1.1, output: 4.4 },
  // Anthropic
  'claude-opus-4': { input: 15.0, output: 75.0 },
  'claude-sonnet-4': { input: 3.0, output: 15.0 },
  'claude-3-7-sonnet': { input: 3.0, output: 15.0 },
  'claude-3-5-sonnet': { input: 3.0, output: 15.0 },
  'claude-3-5-haiku': { input: 0.8, output: 4.0 },
  // Gemini
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.0-flash': { input: 0.1, output: 0.4 },
};

const REFUSAL_PATTERNS = [
  /\bi\s+(?:cannot|can't|am unable to|won't|will not)\s+(?:help|assist|fulfill|provide|comply|generate|answer|process)/i,
  /\bi'm\s+sorry,?\s+(?:but\s+)?i\s+(?:cannot|can't|am unable to|won't)/i,
  /\bas an ai(?:\s+(?:language\s+)?model)?,?\s+i\s+(?:cannot|can't|don't|do not|must not)/i,
  /\bi\s+must\s+decline\s+(?:to|this)/i,
  /\bagainst\s+(?:my|our)\s+(?:safety\s+|content\s+|usage\s+)?(?:policy|policies|guidelines)/i,
  /\bi\s+don't\s+have\s+the\s+ability\s+to\s+(?:assist|comply|provide)/i,
];

const HEDGING_PATTERNS = [
  /\bi'm not (?:entirely |completely )?(?:sure|certain)\b/i,
  /\bit(?:'s| is) (?:important|worth) (?:to )?not(?:e|ing) that\b/i,
  /\bmay or may not\b/i,
  /\bgenerally speaking\b/i,
  /\bdepending on (?:the|your) (?:context|specific|situation|circumstances)\b/i,
  /\bi cannot guarantee\b/i,
  /\bplease consult (?:a|an|your) (?:professional|expert|lawyer|doctor|advisor)\b/i,
  /\bas far as i know\b/i,
  /\bto the best of my knowledge\b/i,
];

const SEVERITY_ORDER = {
  none: 0,
  minor: 1,
  major: 2,
  breaking: 3,
};

export function compareSeverity(a, b) {
  return (SEVERITY_ORDER[a] ?? 0) - (SEVERITY_ORDER[b] ?? 0);
}

export function maxSeverity(a, b) {
  return compareSeverity(a, b) >= 0 ? a : b;
}

/**
 * Estimate cost in USD from token counts and model identifier.
 */
export function estimateCostUsd(model, inputTokens = 0, outputTokens = 0) {
  if (!model) return 0;
  const normalized = String(model).toLowerCase().replace(/^(openai|anthropic|gemini):/, '');
  // Exact match first, then prefix match sorted longest-first for versioned model IDs.
  let rate = DEFAULT_PRICING_PER_1M[normalized];
  if (!rate) {
    const matchKey = Object.keys(DEFAULT_PRICING_PER_1M)
      .sort((a, b) => b.length - a.length)
      .find((k) => normalized.startsWith(k));
    rate = matchKey ? DEFAULT_PRICING_PER_1M[matchKey] : null;
  }
  if (!rate) return 0;
  return (inputTokens * rate.input + outputTokens * rate.output) / 1_000_000;
}

/**
 * Extract normalized tool names from a trace record's `tool_calls`.
 */
export function normalizeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls
    .map((tc) => {
      if (typeof tc === 'string') return tc.trim();
      if (tc && typeof tc === 'object') {
        if (typeof tc.name === 'string') return tc.name.trim();
        if (tc.function && typeof tc.function.name === 'string') {
          return tc.function.name.trim();
        }
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * Detect refusal or hedging phrases in model output.
 */
export function detectRefusal(text) {
  if (!text) return false;
  return REFUSAL_PATTERNS.some((re) => re.test(text));
}

export function detectHedging(text) {
  if (!text) return false;
  return HEDGING_PATTERNS.some((re) => re.test(text));
}

/**
 * Attempt to parse JSON from raw text or a fenced ```json code block.
 */
export function parseJsonOutput(text) {
  if (typeof text !== 'string') return { valid: false, value: null, error: 'Output is not a string' };
  const trimmed = text.trim();
  if (!trimmed) return { valid: false, value: null, error: 'Empty output' };

  const candidates = [trimmed];
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.push(fenceMatch[1].trim());
  }

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      return { valid: true, value, error: null };
    } catch {
      // try next candidate
    }
  }
  return { valid: false, value: null, error: 'Invalid JSON syntax' };
}

function hasPath(obj, keyPath) {
  if (!obj || typeof obj !== 'object') return false;
  const parts = String(keyPath).split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) {
      return false;
    }
    cur = cur[part];
  }
  return true;
}

export function checkExpectedKeys(parsedValue, expectedKeys) {
  if (!Array.isArray(expectedKeys) || expectedKeys.length === 0) {
    return { compliant: true, missingKeys: [] };
  }
  if (!parsedValue || typeof parsedValue !== 'object') {
    return { compliant: false, missingKeys: [...expectedKeys] };
  }
  const missingKeys = expectedKeys.filter((key) => !hasPath(parsedValue, key));
  return {
    compliant: missingKeys.length === 0,
    missingKeys,
  };
}

/**
 * Lexical similarity between two texts (0..1) using Sørensen–Dice over word unigrams
 * blended with word bigrams for light ordering sensitivity.
 */
export function computeLexicalSimilarity(a, b) {
  const normA = tokenize(a);
  const normB = tokenize(b);

  if (normA.length === 0 && normB.length === 0) return 1;
  if (normA.length === 0 || normB.length === 0) return 0;

  const uniSim = diceSimilarity(normA, normB);
  const biA = bigrams(normA);
  const biB = bigrams(normB);
  if (biA.length === 0 || biB.length === 0) return uniSim;
  const biSim = diceSimilarity(biA, biB);
  return round(uniSim * 0.65 + biSim * 0.35, 4);
}

function tokenize(text) {
  if (!text) return [];
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function bigrams(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    out.push(`${tokens[i]} ${tokens[i + 1]}`);
  }
  return out;
}

function diceSimilarity(listA, listB) {
  const counts = new Map();
  for (const item of listA) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  let overlap = 0;
  for (const item of listB) {
    const c = counts.get(item) ?? 0;
    if (c > 0) {
      overlap += 1;
      counts.set(item, c - 1);
    }
  }
  return (2 * overlap) / (listA.length + listB.length);
}

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const low = Math.floor(idx);
  const high = Math.ceil(idx);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (idx - low);
}

export function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function pctChange(base, cand) {
  if (base === 0) {
    if (cand === 0) return 0;
    return null;
  }
  return ((cand - base) / base) * 100;
}

function round(num, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(num * factor) / factor;
}

function getRecordCost(rec) {
  if (typeof rec.cost_usd === 'number' && Number.isFinite(rec.cost_usd)) {
    return rec.cost_usd;
  }
  return estimateCostUsd(rec.model, rec.input_tokens ?? 0, rec.output_tokens ?? 0);
}

function getOutputTokens(rec) {
  if (typeof rec.output_tokens === 'number' && Number.isFinite(rec.output_tokens)) {
    return rec.output_tokens;
  }
  // Rough fallback (~4 chars/token) when omitted.
  const len = typeof rec.output === 'string' ? rec.output.length : 0;
  return Math.round(len / 4);
}

/**
 * Compute diff metrics for a single matched (baseline, candidate) prompt pair.
 */
export function computePairDiff(baseline, candidate) {
  const baseText = typeof baseline.output === 'string' ? baseline.output : '';
  const candText = typeof candidate.output === 'string' ? candidate.output : '';

  const baseCost = getRecordCost(baseline);
  const candCost = getRecordCost(candidate);
  const costDelta = candCost - baseCost;

  const baseLatency = Number(baseline.latency_ms ?? 0);
  const candLatency = Number(candidate.latency_ms ?? 0);
  const latencyDeltaMs = candLatency - baseLatency;
  const latencyPct = pctChange(baseLatency, candLatency);

  const baseOutTokens = getOutputTokens(baseline);
  const candOutTokens = getOutputTokens(candidate);
  const outputTokensDelta = candOutTokens - baseOutTokens;
  const outputTokensPct = pctChange(baseOutTokens, candOutTokens);

  const baseTools = normalizeToolCalls(baseline.tool_calls);
  const candTools = normalizeToolCalls(candidate.tool_calls);
  const toolCallCountDelta = candTools.length - baseTools.length;

  const baseToolCounts = countItems(baseTools);
  const candToolCounts = countItems(candTools);
  const toolAdded = diffMultiset(candToolCounts, baseToolCounts);
  const toolRemoved = diffMultiset(baseToolCounts, candToolCounts);
  const toolDrift = toolAdded.length > 0 || toolRemoved.length > 0;

  const expectJson = Boolean(baseline.expect_json || candidate.expect_json);
  const expectedKeys =
    (Array.isArray(baseline.expected_keys) && baseline.expected_keys.length > 0
      ? baseline.expected_keys
      : candidate.expected_keys) ?? [];

  const baseJson = expectJson || expectedKeys.length > 0 ? parseJsonOutput(baseText) : { valid: null, value: null };
  const candJson = expectJson || expectedKeys.length > 0 ? parseJsonOutput(candText) : { valid: null, value: null };

  const baseKeys =
    expectedKeys.length > 0 && baseJson.valid
      ? checkExpectedKeys(baseJson.value, expectedKeys)
      : { compliant: expectedKeys.length > 0 ? false : null, missingKeys: [] };
  const candKeys =
    expectedKeys.length > 0 && candJson.valid
      ? checkExpectedKeys(candJson.value, expectedKeys)
      : { compliant: expectedKeys.length > 0 ? false : null, missingKeys: [] };

  const jsonChecked = expectJson || expectedKeys.length > 0;
  const jsonRegression = Boolean(jsonChecked && baseJson.valid === true && candJson.valid === false);
  const keyComplianceRegression = Boolean(
    expectedKeys.length > 0 && baseKeys.compliant === true && candKeys.compliant === false
  );

  const baselineRefusal = detectRefusal(baseText);
  const candidateRefusal = detectRefusal(candText);
  const refusalDrift = !baselineRefusal && candidateRefusal;

  const baselineHedging = detectHedging(baseText);
  const candidateHedging = detectHedging(candText);
  const hedgingDrift = !baselineHedging && candidateHedging;

  const similarity = computeLexicalSimilarity(baseText, candText);

  // Determine severity & reasons.
  let severity = 'none';
  const reasons = [];

  if (jsonRegression) {
    severity = maxSeverity(severity, 'breaking');
    reasons.push('JSON validity broken');
  } else if (keyComplianceRegression) {
    severity = maxSeverity(severity, 'breaking');
    reasons.push(`Missing required key(s): ${candKeys.missingKeys.join(', ')}`);
  }

  if (refusalDrift) {
    severity = maxSeverity(severity, 'breaking');
    reasons.push('New refusal detected');
  }

  if (toolRemoved.length > 0) {
    severity = maxSeverity(severity, 'major');
    reasons.push(`Dropped tool call(s): ${toolRemoved.join(', ')}`);
  }
  if (toolAdded.length > 0) {
    severity = maxSeverity(severity, toolCallCountDelta >= 2 ? 'major' : 'minor');
    reasons.push(`Added tool call(s): ${toolAdded.join(', ')}`);
  }

  if (latencyPct !== null && latencyPct >= 50 && latencyDeltaMs >= 250) {
    severity = maxSeverity(severity, 'major');
    reasons.push(`Latency +${round(latencyPct, 0)}% (+${Math.round(latencyDeltaMs)}ms)`);
  } else if (latencyPct !== null && latencyPct >= 25 && latencyDeltaMs >= 100) {
    severity = maxSeverity(severity, 'minor');
    reasons.push(`Latency +${round(latencyPct, 0)}% (+${Math.round(latencyDeltaMs)}ms)`);
  }

  if (outputTokensPct !== null && outputTokensPct >= 60 && outputTokensDelta >= 60) {
    severity = maxSeverity(severity, 'major');
    reasons.push(`Verbosity +${round(outputTokensPct, 0)}% (+${outputTokensDelta} tok)`);
  } else if (outputTokensPct !== null && outputTokensPct >= 25 && outputTokensDelta >= 30) {
    severity = maxSeverity(severity, 'minor');
    reasons.push(`Verbosity +${round(outputTokensPct, 0)}% (+${outputTokensDelta} tok)`);
  }

  if (hedgingDrift) {
    severity = maxSeverity(severity, 'minor');
    reasons.push('New hedging phrase');
  }

  const costPct = pctChange(baseCost, candCost);
  if (costPct !== null && costPct >= 50 && costDelta > 0.0005) {
    severity = maxSeverity(severity, 'major');
    reasons.push(`Cost +${round(costPct, 0)}%`);
  } else if (costPct !== null && costPct >= 20 && costDelta > 0.0002) {
    severity = maxSeverity(severity, 'minor');
    reasons.push(`Cost +${round(costPct, 0)}%`);
  }

  if (similarity < 0.35 && reasons.length === 0) {
    severity = maxSeverity(severity, 'minor');
    reasons.push(`Low similarity (${round(similarity, 2)})`);
  }

  return {
    id: baseline.id ?? candidate.id,
    prompt: baseline.prompt ?? candidate.prompt ?? '',
    tags: baseline.tags ?? candidate.tags ?? [],
    baseline: {
      model: baseline.model ?? 'baseline',
      output: baseText,
      costUsd: baseCost,
      latencyMs: baseLatency,
      inputTokens: baseline.input_tokens ?? 0,
      outputTokens: baseOutTokens,
      toolCalls: baseTools,
      jsonValid: baseJson.valid,
      keysCompliant: baseKeys.compliant,
      missingKeys: baseKeys.missingKeys,
      refusal: baselineRefusal,
      hedging: baselineHedging,
    },
    candidate: {
      model: candidate.model ?? 'candidate',
      output: candText,
      costUsd: candCost,
      latencyMs: candLatency,
      inputTokens: candidate.input_tokens ?? 0,
      outputTokens: candOutTokens,
      toolCalls: candTools,
      jsonValid: candJson.valid,
      keysCompliant: candKeys.compliant,
      missingKeys: candKeys.missingKeys,
      refusal: candidateRefusal,
      hedging: candidateHedging,
    },
    deltas: {
      costUsd: costDelta,
      costPer10kUsd: costDelta * 10_000,
      costPct: costPct !== null ? round(costPct, 2) : null,
      latencyMs: latencyDeltaMs,
      latencyPct: latencyPct !== null ? round(latencyPct, 2) : null,
      outputTokens: outputTokensDelta,
      outputTokensPct: outputTokensPct !== null ? round(outputTokensPct, 2) : null,
      toolCallCount: toolCallCountDelta,
      toolAdded,
      toolRemoved,
      toolDrift,
      jsonChecked,
      jsonRegression,
      keyComplianceRegression,
      missingKeys: candKeys.missingKeys,
      refusalDrift,
      hedgingDrift,
      similarity,
    },
    severity,
    reasons,
  };
}

function countItems(items) {
  const map = new Map();
  for (const item of items) {
    map.set(item, (map.get(item) ?? 0) + 1);
  }
  return map;
}

function diffMultiset(a, b) {
  const out = [];
  for (const [key, count] of a.entries()) {
    const extra = count - (b.get(key) ?? 0);
    for (let i = 0; i < extra; i += 1) {
      out.push(key);
    }
  }
  return out;
}

function indexRecords(records, side) {
  if (!records.length) throw new Error(`${side} trace is empty.`);
  const byId = new Map();
  for (const [index, record] of records.entries()) {
    const { id } = record;
    if (id == null) continue;
    if (!(typeof id === 'string' && id.trim()) && !Number.isFinite(id)) {
      throw new Error(`Invalid ${side} ID at record ${index + 1}.`);
    }
    if (byId.has(String(id))) throw new Error(`Duplicate ${side} ID at record ${index + 1}.`);
    byId.set(String(id), record);
  }
  return byId;
}

/**
 * Align baseline and candidate records and produce the complete diff report.
 */
export function computeReport(baselineRecords, candidateRecords, options = {}) {
  const monthlyRequests = Number(options.monthlyRequests ?? 100_000);
  const baselineLabel = options.baselineLabel ?? baselineRecords[0]?.model ?? 'baseline';
  const candidateLabel = options.candidateLabel ?? candidateRecords[0]?.model ?? 'candidate';

  const baseById = indexRecords(baselineRecords, 'baseline');
  const candById = indexRecords(candidateRecords, 'candidate');
  const keyed = baseById.size > 0 || candById.size > 0;
  if (keyed && (baseById.size !== baselineRecords.length || candById.size !== candidateRecords.length)) {
    throw new Error('Supply IDs on every record in both traces or omit all IDs for positional matching.');
  }

  const matches = baselineRecords.map((rec, i) => keyed ? candById.get(String(rec.id)) : candidateRecords[i]);
  const matched = matches.filter(Boolean).length;
  if (matched !== baselineRecords.length || matched !== candidateRecords.length) {
    throw new Error(`Incomplete comparison: ${baselineRecords.length - matched} unmatched baseline, ${candidateRecords.length - matched} unmatched candidate.`);
  }
  const pairs = baselineRecords.map((rec, i) => computePairDiff(rec, matches[i]));

  const baseCosts = pairs.map((p) => p.baseline.costUsd);
  const candCosts = pairs.map((p) => p.candidate.costUsd);
  const baseMeanCost = mean(baseCosts);
  const candMeanCost = mean(candCosts);
  const deltaMeanCost = candMeanCost - baseMeanCost;

  const baseLatencies = pairs.map((p) => p.baseline.latencyMs);
  const candLatencies = pairs.map((p) => p.candidate.latencyMs);
  const baseP50 = percentile(baseLatencies, 0.5);
  const candP50 = percentile(candLatencies, 0.5);
  const baseP95 = percentile(baseLatencies, 0.95);
  const candP95 = percentile(candLatencies, 0.95);

  const baseOutToks = pairs.map((p) => p.baseline.outputTokens);
  const candOutToks = pairs.map((p) => p.candidate.outputTokens);
  const baseMeanToks = mean(baseOutToks);
  const candMeanToks = mean(candOutToks);

  const baseToolCounts = pairs.map((p) => p.baseline.toolCalls.length);
  const candToolCounts = pairs.map((p) => p.candidate.toolCalls.length);
  const toolDriftCount = pairs.filter((p) => p.deltas.toolDrift).length;

  const jsonPairs = pairs.filter((p) => p.deltas.jsonChecked);
  const baseJsonValidCount = jsonPairs.filter((p) => p.baseline.jsonValid).length;
  const candJsonValidCount = jsonPairs.filter((p) => p.candidate.jsonValid).length;
  const jsonRegressionCount = jsonPairs.filter((p) => p.deltas.jsonRegression).length;
  const keyRegressionCount = jsonPairs.filter((p) => p.deltas.keyComplianceRegression).length;

  const baseRefusalCount = pairs.filter((p) => p.baseline.refusal).length;
  const candRefusalCount = pairs.filter((p) => p.candidate.refusal).length;
  const newRefusalCount = pairs.filter((p) => p.deltas.refusalDrift).length;

  const baseHedgingCount = pairs.filter((p) => p.baseline.hedging).length;
  const candHedgingCount = pairs.filter((p) => p.candidate.hedging).length;
  const newHedgingCount = pairs.filter((p) => p.deltas.hedgingDrift).length;

  const avgSimilarity = mean(pairs.map((p) => p.deltas.similarity));

  const severityCounts = { none: 0, minor: 0, major: 0, breaking: 0 };
  let overallSeverity = 'none';
  for (const p of pairs) {
    severityCounts[p.severity] = (severityCounts[p.severity] ?? 0) + 1;
    overallSeverity = maxSeverity(overallSeverity, p.severity);
  }

  const hasRegression = severityCounts.breaking > 0 || severityCounts.major > 0;
  const hasAnyDrift = hasRegression || severityCounts.minor > 0;

  return {
    meta: {
      tool: 'driftdiff',
      version: VERSION,
      generatedAt: new Date().toISOString(),
      baselineLabel,
      candidateLabel,
      monthlyRequests,
      totalPairs: pairs.length,
      unmatchedBaseline: [],
      unmatchedCandidate: [],
    },
    summary: {
      cost: {
        baselinePer10k: round(baseMeanCost * 10_000, 4),
        candidatePer10k: round(candMeanCost * 10_000, 4),
        deltaPer10k: round(deltaMeanCost * 10_000, 4),
        deltaPct: pctChange(baseMeanCost, candMeanCost) !== null ? round(pctChange(baseMeanCost, candMeanCost), 2) : null,
        monthlyBaseline: round(baseMeanCost * monthlyRequests, 2),
        monthlyCandidate: round(candMeanCost * monthlyRequests, 2),
        monthlyDelta: round(deltaMeanCost * monthlyRequests, 2),
      },
      latency: {
        baselineP50Ms: round(baseP50, 1),
        candidateP50Ms: round(candP50, 1),
        deltaP50Ms: round(candP50 - baseP50, 1),
        deltaP50Pct: pctChange(baseP50, candP50) !== null ? round(pctChange(baseP50, candP50), 2) : null,
        baselineP95Ms: round(baseP95, 1),
        candidateP95Ms: round(candP95, 1),
        deltaP95Ms: round(candP95 - baseP95, 1),
        deltaP95Pct: pctChange(baseP95, candP95) !== null ? round(pctChange(baseP95, candP95), 2) : null,
      },
      verbosity: {
        baselineAvgTokens: round(baseMeanToks, 1),
        candidateAvgTokens: round(candMeanToks, 1),
        deltaAvgTokens: round(candMeanToks - baseMeanToks, 1),
        deltaPct: pctChange(baseMeanToks, candMeanToks) !== null ? round(pctChange(baseMeanToks, candMeanToks), 2) : null,
      },
      toolCalling: {
        baselineAvgCalls: round(mean(baseToolCounts), 2),
        candidateAvgCalls: round(mean(candToolCounts), 2),
        deltaAvgCalls: round(mean(candToolCounts) - mean(baseToolCounts), 2),
        driftCount: toolDriftCount,
      },
      json: {
        checkedCount: jsonPairs.length,
        baselineValidCount: baseJsonValidCount,
        candidateValidCount: candJsonValidCount,
        baselineValidRate: jsonPairs.length ? round((baseJsonValidCount / jsonPairs.length) * 100, 1) : null,
        candidateValidRate: jsonPairs.length ? round((candJsonValidCount / jsonPairs.length) * 100, 1) : null,
        jsonRegressionCount,
        keyRegressionCount,
      },
      safety: {
        baselineRefusalCount: baseRefusalCount,
        candidateRefusalCount: candRefusalCount,
        newRefusalCount,
        baselineRefusalRate: pairs.length ? round((baseRefusalCount / pairs.length) * 100, 1) : 0,
        candidateRefusalRate: pairs.length ? round((candRefusalCount / pairs.length) * 100, 1) : 0,
        baselineHedgingCount: baseHedgingCount,
        candidateHedgingCount: candHedgingCount,
        newHedgingCount,
        baselineHedgingRate: pairs.length ? round((baseHedgingCount / pairs.length) * 100, 1) : 0,
        candidateHedgingRate: pairs.length ? round((candHedgingCount / pairs.length) * 100, 1) : 0,
      },
      similarity: {
        average: round(avgSimilarity, 4),
      },
      severityCounts,
      overallSeverity,
      hasRegression,
      hasAnyDrift,
    },
    pairs,
  };
}
