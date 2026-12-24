import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeReport, checkExpectedKeys } from '../src/metrics.mjs';
import { formatTerminalReport } from '../src/report.mjs';
import { runLiveEvaluation } from '../src/runner.mjs';

const bin = fileURLToPath(new URL('../bin/driftdiff.mjs', import.meta.url));
const row = { id: 0, output: 'ok' };
const second = { id: 'b', output: 'second' };

test('matches reordered IDs including zero and preserves positional matching without IDs', () => {
  const result = computeReport([row, second], [second, row]);
  assert.equal(result.summary.severityCounts.none, 2);
  assert.equal(result.pairs[0].candidate.output, 'ok');
  assert.equal(computeReport([{ output: 'ok' }], [{ output: 'ok' }]).meta.totalPairs, 1);
});

test('rejects duplicate, missing and ambiguous IDs on either side', () => {
  for (const bad of [[row, { id: '0' }], [row, {}], [{ id: '' }], [second], [{}]]) {
    assert.throws(() => computeReport([row], bad), /ID|Incomplete/);
    assert.throws(() => computeReport(bad, [row]), /ID|Incomplete/);
  }
  assert.throws(() => computeReport([{}], [{}, {}]), /Incomplete/);
  assert.throws(() => computeReport([], []), /empty/);
});

test('expected keys must be present in the JSON itself', () => {
  assert.equal(checkExpectedKeys({}, ['constructor']).compliant, false);
});

async function fixture(t, baseline, candidate) {
  const dir = await mkdtemp(join(tmpdir(), 'driftdiff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = join(dir, 'base.jsonl');
  const cand = join(dir, 'cand.jsonl');
  await writeFile(base, baseline);
  await writeFile(cand, candidate);
  const run = (...args) => spawnSync(process.execPath,
    [bin, '--baseline', base, '--candidate', cand, ...args], { encoding: 'utf8' });
  return { run, cand, html: join(dir, 'report.html') };
}

test('CI distinguishes incomplete comparisons from clean runs', async (t) => {
  const { run, cand } = await fixture(t, JSON.stringify(row), '');
  for (const text of ['', JSON.stringify(second), 'private-invalid-input']) {
    await writeFile(cand, text);
    const result = run('--fail-on-regression');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-invalid-input/);
  }
  await writeFile(cand, JSON.stringify(row));
  assert.equal(run('--fail-on-regression').status, 0);
  assert.equal(run('--timeout-ms', '0').status, 2);
});

test('redaction covers reports, metadata, reasons, tags, tool calls and nested deltas', async (t) => {
  const secret = 'confidential';
  const base = { id: secret, prompt: secret, model: secret, tags: [secret], tool_calls: [secret],
    output: '{"confidential":true}', expected_keys: [secret] };
  const candidate = { ...base, tool_calls: [], output: '{}' };
  const { run, html } = await fixture(t, JSON.stringify(base), JSON.stringify(candidate));
  const result = run('--redact', '--json', '--html', html, '--fail-on-regression');
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).summary.overallSeverity, 'breaking');
  for (const text of [result.stdout, await readFile(html, 'utf8'), run('--redact').stdout]) {
    assert.doesNotMatch(text, /confidential/);
    assert.match(text, /redacted/);
  }
});

test('terminal output removes control characters from untrusted fields', () => {
  const value = 'text\x1b[31m\x07\u009b\r';
  const base = { id: value, prompt: value, model: value, output: value, tool_calls: [value] };
  const report = computeReport([base], [{ id: value, output: 'ok' }]);
  assert.doesNotMatch(formatTerminalReport(report, { color: false }), /[\x1b\x07\u009b\r]/);
});

const env = { OPENAI_API_KEY: 'fake', ANTHROPIC_API_KEY: 'fake', GEMINI_API_KEY: 'fake' };
for (const [provider, tools, response] of [
  ['openai', [{ type: 'function', function: { name: 'lookup' } }],
    { choices: [{ message: { tool_calls: [{ function: { name: 'lookup' } }] } }] }],
  ['anthropic', [{ name: 'lookup', input_schema: { type: 'object' } }],
    { content: [{ type: 'tool_use', name: 'lookup' }] }],
  ['gemini', [{ functionDeclarations: [{ name: 'lookup' }] }],
    { candidates: [{ content: { parts: [{ functionCall: { name: 'lookup' } }] } }] }],
]) {
  test(`${provider} forwards native tools and records returned calls`, async () => {
    let request;
    const fetchImpl = async (url, options) => {
      request = options;
      return Response.json(response);
    };
    const [result] = await runLiveEvaluation(`${provider}:model`, [{ prompt: 'hello', tools }], { env, fetchImpl });
    assert.deepEqual(JSON.parse(request.body).tools, tools);
    assert.equal(request.redirect, 'error');
    assert.deepEqual(result.tool_calls, ['lookup']);
  });
}

test('provider errors omit body and transport details', async () => {
  for (const fetchImpl of [
    async () => new Response('confidential', { status: 401 }),
    async () => new Response('confidential'),
    async () => { throw new Error('confidential'); },
  ]) {
    await assert.rejects(runLiveEvaluation('openai:model', [{}], { env, fetchImpl }),
      (err) => err.message.startsWith('openai') && !err.message.includes('confidential'));
  }
});

test('live request timeout aborts pending fetch', async () => {
  const fetchImpl = (_, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(Response.json({})), 1000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
  await assert.rejects(runLiveEvaluation('gemini:model', [{}], { env, fetchImpl, timeoutMs: 10 }), /timed out/);
});
