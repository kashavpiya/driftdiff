/**
 * Trace loader & live multi-provider runner for driftdiff.
 * Uses native Node 20+ fetch with zero external dependencies.
 */

import { readFile } from 'node:fs/promises';
import { estimateCostUsd } from './metrics.mjs';

const SUPPORTED_PROVIDERS = new Set(['openai', 'anthropic', 'gemini']);

export function isLiveSpec(spec) {
  if (typeof spec !== 'string') return false;
  const idx = spec.indexOf(':');
  if (idx <= 0) return false;
  const provider = spec.slice(0, idx).toLowerCase();
  return SUPPORTED_PROVIDERS.has(provider);
}

export function parseLiveSpec(spec) {
  const idx = spec.indexOf(':');
  if (idx <= 0) {
    throw new Error(`Invalid live model spec "${spec}". Expected format: <provider>:<model> (e.g. openai:gpt-4.1-mini).`);
  }
  const provider = spec.slice(0, idx).toLowerCase();
  const model = spec.slice(idx + 1).trim();
  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw new Error(`Unsupported provider "${provider}". Supported providers: openai, anthropic, gemini.`);
  }
  if (!model) {
    throw new Error(`Missing model name in live spec "${spec}".`);
  }
  if (!/^[a-zA-Z0-9._:/-]+$/.test(model)) {
    throw new Error(`Invalid model identifier "${model}". Only alphanumeric characters, ., _, :, /, and - are allowed.`);
  }
  return { provider, model };
}

/**
 * Load a JSONL file into an array of objects.
 */
export async function loadJsonl(filePath) {
  const raw = await readFile(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const records = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Each JSONL line must be a JSON object');
      }
      records.push(parsed);
    } catch (err) {
      throw new Error(`Invalid JSONL at ${filePath}:${i + 1}: ${err.message}`);
    }
  }
  return records;
}

function getApiKey(provider, env = process.env) {
  const keyMap = {
    openai: 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
    gemini: 'GEMINI_API_KEY',
  };
  const envVar = keyMap[provider];
  const value = env[envVar];
  if (!value) {
    throw new Error(`Missing ${envVar} environment variable required for "${provider}" live runs.`);
  }
  return value;
}

async function callOpenAI(model, item, apiKey, fetchImpl) {
  const messages = [];
  if (item.system) messages.push({ role: 'system', content: item.system });
  messages.push({ role: 'user', content: item.prompt });

  const body = { model, messages };
  if (item.expect_json) {
    body.response_format = { type: 'json_object' };
  }
  if (Array.isArray(item.tools) && item.tools.length > 0) {
    body.tools = item.tools;
  }

  const start = performance.now();
  const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - start);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenAI API error (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = await res.json();
  const msg = data.choices?.[0]?.message ?? {};
  const inputTokens = data.usage?.prompt_tokens ?? 0;
  const outputTokens = data.usage?.completion_tokens ?? 0;
  const toolCalls = Array.isArray(msg.tool_calls)
    ? msg.tool_calls.map((tc) => tc.function?.name ?? tc.name).filter(Boolean)
    : [];

  return {
    output: typeof msg.content === 'string' ? msg.content : '',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    latency_ms: latencyMs,
    tool_calls: toolCalls,
    cost_usd: estimateCostUsd(model, inputTokens, outputTokens),
  };
}

async function callAnthropic(model, item, apiKey, fetchImpl) {
  const body = {
    model,
    max_tokens: item.max_tokens ?? 1024,
    messages: [{ role: 'user', content: item.prompt }],
  };
  if (item.system) body.system = item.system;
  if (Array.isArray(item.tools) && item.tools.length > 0) {
    body.tools = item.tools;
  }

  const start = performance.now();
  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - start);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = await res.json();
  const blocks = Array.isArray(data.content) ? data.content : [];
  const textOutput = blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  const toolCalls = blocks
    .filter((b) => b.type === 'tool_use')
    .map((b) => b.name)
    .filter(Boolean);
  const inputTokens = data.usage?.input_tokens ?? 0;
  const outputTokens = data.usage?.output_tokens ?? 0;

  return {
    output: textOutput,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    latency_ms: latencyMs,
    tool_calls: toolCalls,
    cost_usd: estimateCostUsd(model, inputTokens, outputTokens),
  };
}

async function callGemini(model, item, apiKey, fetchImpl) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: item.prompt }] }],
  };
  if (item.system) {
    body.systemInstruction = { parts: [{ text: item.system }] };
  }
  if (item.expect_json) {
    body.generationConfig = { responseMimeType: 'application/json' };
  }

  const start = performance.now();
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - start);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = await res.json();
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textOutput = parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n');
  const toolCalls = parts
    .filter((p) => p.functionCall?.name)
    .map((p) => p.functionCall.name);
  const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;

  return {
    output: textOutput,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    latency_ms: latencyMs,
    tool_calls: toolCalls,
    cost_usd: estimateCostUsd(model, inputTokens, outputTokens),
  };
}

/**
 * Run a live model evaluation over a list of prompt records.
 */
export async function runLiveEvaluation(spec, prompts, options = {}) {
  const { provider, model } = parseLiveSpec(spec);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiKey = getApiKey(provider, options.env ?? process.env);

  const callers = {
    openai: callOpenAI,
    anthropic: callAnthropic,
    gemini: callGemini,
  };
  const callProvider = callers[provider];

  const results = [];
  for (let i = 0; i < prompts.length; i += 1) {
    const item = prompts[i];
    const id = item.id ?? `prompt-${i + 1}`;
    const response = await callProvider(model, item, apiKey, fetchImpl);
    results.push({
      id,
      prompt: item.prompt,
      model: `${provider}:${model}`,
      tags: item.tags ?? [],
      expect_json: Boolean(item.expect_json),
      expected_keys: item.expected_keys ?? [],
      ...response,
    });
  }
  return results;
}

/**
 * Load traces from a JSONL file OR execute a live model spec against `promptsPath`.
 */
export async function loadOrRun(spec, promptsPath, options = {}) {
  if (isLiveSpec(spec)) {
    if (!promptsPath) {
      throw new Error(`--prompts <file.jsonl> is required when running live model "${spec}".`);
    }
    const prompts = await loadJsonl(promptsPath);
    if (prompts.length === 0) {
      throw new Error(`No prompts found in ${promptsPath}.`);
    }
    const records = await runLiveEvaluation(spec, prompts, options);
    return { label: spec, records, live: true };
  }

  const records = await loadJsonl(spec);
  const inferredModel = records.find((r) => r.model)?.model;
  return {
    label: inferredModel ? `${inferredModel}` : spec,
    records,
    live: false,
  };
}
