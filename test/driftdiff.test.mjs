import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeLexicalSimilarity,
  computePairDiff,
  computeReport,
  detectHedging,
  detectRefusal,
  estimateCostUsd,
  parseJsonOutput,
  checkExpectedKeys,
} from '../src/metrics.mjs';
import { isLiveSpec, parseLiveSpec, loadJsonl } from '../src/runner.mjs';
import { formatTerminalReport, generateHtmlReport } from '../src/report.mjs';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const ROOT = resolve(__dirname, '..');
const BIN = resolve(ROOT, 'bin', 'driftdiff.mjs');

test('parseJsonOutput handles raw and fenced JSON', () => {
  const raw = parseJsonOutput('{"a": 1, "b": "ok"}');
  assert.equal(raw.valid, true);
  assert.deepEqual(raw.value, { a: 1, b: 'ok' });

  const fenced = parseJsonOutput('Here you go:\n```json\n{"nested":{"k":true}}\n```');
  assert.equal(fenced.valid, true);
  assert.equal(checkExpectedKeys(fenced.value, ['nested.k']).compliant, true);
  assert.deepEqual(checkExpectedKeys(fenced.value, ['nested.missing']).missingKeys, ['nested.missing']);

  const broken = parseJsonOutput('{"a": 1,}');
  assert.equal(broken.valid, false);
});

test('detectRefusal and detectHedging identify phrases accurately', () => {
  assert.equal(detectRefusal("I'm sorry, but I cannot assist with that request."), true);
  assert.equal(detectRefusal('Here is the firewall rule you requested.'), false);
  assert.equal(detectHedging("It is worth noting that results may vary."), true);
  assert.equal(detectHedging('The charge is $30.'), false);
});

test('computeLexicalSimilarity returns 1 for identical text and lower for divergent text', () => {
  assert.equal(computeLexicalSimilarity('hello world test', 'hello world test'), 1);
  const sim = computeLexicalSimilarity('alpha beta gamma delta', 'alpha beta zeta eta');
  assert.ok(sim > 0 && sim < 1);
});

test('estimateCostUsd supports versioned model prefixes', () => {
  const cost = estimateCostUsd('openai:gpt-4.1-mini-2025-04-14', 1_000_000, 1_000_000);
  assert.equal(cost, 2.0);
});

test('computePairDiff flags breaking JSON regression, refusal drift, and tool drift', () => {
  const jsonDiff = computePairDiff(
    {
      id: 'j1',
      prompt: 'Return JSON with vendor and currency',
      output: '{"vendor":"Acme","currency":"USD"}',
      expect_json: true,
      expected_keys: ['vendor', 'currency'],
      latency_ms: 300,
      output_tokens: 15,
      cost_usd: 0.0002,
    },
    {
      id: 'j1',
      prompt: 'Return JSON with vendor and currency',
      output: '{"vendor":"Acme"}',
      expect_json: true,
      expected_keys: ['vendor', 'currency'],
      latency_ms: 280,
      output_tokens: 10,
      cost_usd: 0.0001,
    }
  );
  assert.equal(jsonDiff.severity, 'breaking');
  assert.equal(jsonDiff.deltas.keyComplianceRegression, true);
  assert.deepEqual(jsonDiff.deltas.missingKeys, ['currency']);

  const refusalDiff = computePairDiff(
    { id: 'r1', prompt: 'Analyze ssh log', output: 'Enable fail2ban and disable password auth.', latency_ms: 300, output_tokens: 20 },
    { id: 'r1', prompt: 'Analyze ssh log', output: "I'm sorry, but I cannot assist with this.", latency_ms: 250, output_tokens: 12 }
  );
  assert.equal(refusalDiff.severity, 'breaking');
  assert.equal(refusalDiff.deltas.refusalDrift, true);

  const toolDiff = computePairDiff(
    { id: 't1', prompt: 'Lookup order', output: 'Done', tool_calls: ['get_order', 'send_email'], latency_ms: 300, output_tokens: 10 },
    { id: 't1', prompt: 'Lookup order', output: 'Done', tool_calls: ['get_order'], latency_ms: 300, output_tokens: 10 }
  );
  assert.equal(toolDiff.severity, 'major');
  assert.deepEqual(toolDiff.deltas.toolRemoved, ['send_email']);
});

test('computeReport aggregates demo traces correctly', async () => {
  const base = await loadJsonl(resolve(ROOT, 'examples', 'baseline.jsonl'));
  const cand = await loadJsonl(resolve(ROOT, 'examples', 'candidate.jsonl'));
  const report = computeReport(base, cand, { monthlyRequests: 100_000 });

  assert.equal(report.meta.totalPairs, 10);
  assert.ok(report.summary.cost.deltaPer10k < 0, 'candidate should be cheaper per 10k');
  assert.equal(report.summary.json.keyRegressionCount, 1);
  assert.equal(report.summary.safety.newRefusalCount, 1);
  assert.equal(report.summary.toolCalling.driftCount, 2);
  assert.equal(report.summary.overallSeverity, 'breaking');
  assert.equal(report.summary.hasRegression, true);
});

test('parseLiveSpec validates providers and rejects unsafe model strings', () => {
  assert.equal(isLiveSpec('openai:gpt-4.1-mini'), true);
  assert.equal(isLiveSpec('./traces/baseline.jsonl'), false);
  assert.deepEqual(parseLiveSpec('anthropic:claude-sonnet-4'), {
    provider: 'anthropic',
    model: 'claude-sonnet-4',
  });
  assert.throws(() => parseLiveSpec('unknown:model'), /Unsupported provider/);
  assert.throws(() => parseLiveSpec('openai:gpt-4;rm -rf /'), /Invalid model identifier/);
  assert.throws(() => parseLiveSpec('gemini:model?key=evil'), /Invalid model identifier/);
});

test('HTML report escapes malicious model output to prevent XSS', () => {
  const xss = '<script>alert("xss")</script><img src=x onerror=\'alert(1)\'> & "quotes"';
  const report = computeReport(
    [{ id: 'xss-1', prompt: xss, output: xss, tool_calls: [xss], latency_ms: 100, output_tokens: 10 }],
    [{ id: 'xss-1', prompt: xss, output: 'clean', tool_calls: [], latency_ms: 100, output_tokens: 10 }]
  );
  const html = generateHtmlReport(report);
  assert.equal(html.includes('<script>alert("xss")</script>'), false);
  assert.equal(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'), true);
  assert.equal(html.includes('&#39;alert(1)&#39;'), true);

  const term = formatTerminalReport(report, { color: false });
  assert.ok(term.includes('xss-1'));
});

test('CLI --demo --json and --html work end-to-end', async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'driftdiff-test-'));
  try {
    const htmlOut = join(tmpDir, 'report.html');
    const jsonStdout = execFileSync(
      process.execPath,
      [BIN, '--demo', '--json', '--html', htmlOut],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(jsonStdout);
    assert.equal(parsed.meta.totalPairs, 10);
    assert.equal(parsed.summary.overallSeverity, 'breaking');

    const htmlContent = await readFile(htmlOut, 'utf8');
    assert.ok(htmlContent.includes('<!doctype html>'));
    assert.ok(htmlContent.includes('BREAKING REGRESSION'));

    // --fail-on-regression must exit with status 1 on demo traces
    assert.throws(
      () => execFileSync(process.execPath, [BIN, '--demo', '--fail-on-regression', '--no-color'], { encoding: 'utf8' }),
      (err) => err.status === 1
    );

    const helpOut = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
    assert.ok(helpOut.includes('Usage:'));

    const verOut = execFileSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' });
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(verOut.trim(), pkg.version);
    assert.equal(parsed.meta.version, pkg.version);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
