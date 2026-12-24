/**
 * Terminal, JSON, and self-contained interactive HTML reporters for driftdiff.
 */

export function terminalText(value) {
  return String(value ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, ' ');
}

export function redactReport(report) {
  const { meta, summary, pairs } = report;
  const hidden = '[redacted]';
  const mask = (names) => names.map(() => hidden);
  const side = (record) => ({
    ...record, model: hidden, output: hidden, inputTokens: Number(record.inputTokens),
    toolCalls: mask(record.toolCalls), missingKeys: mask(record.missingKeys),
  });
  return {
    meta: { ...meta, baselineLabel: 'baseline', candidateLabel: 'candidate', redacted: true },
    summary,
    pairs: pairs.map((pair, i) => ({
      id: `pair-${i + 1}`, prompt: hidden, tags: [], severity: pair.severity,
      reasons: mask(pair.reasons),
      baseline: side(pair.baseline),
      candidate: side(pair.candidate),
      deltas: {
        ...pair.deltas, toolAdded: mask(pair.deltas.toolAdded),
        toolRemoved: mask(pair.deltas.toolRemoved), missingKeys: mask(pair.deltas.missingKeys),
      },
    })),
  };
}

function makeColorizer(enabled) {
  const wrap = (code) => (str) => (enabled ? `\x1b[${code}m${str}\x1b[0m` : String(str));
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    cyan: wrap('36'),
    magenta: wrap('35'),
    gray: wrap('90'),
    bgRed: wrap('41;37;1'),
    bgYellow: wrap('43;30;1'),
    bgGreen: wrap('42;30;1'),
  };
}

function fmtUsd(value, decimals = 2) {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(decimals)}`;
}

function fmtSigned(value, suffix = '', decimals = 1) {
  const num = Number(value);
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(decimals).replace(/\.0$/, '')}${suffix}`;
}

function truncate(str, max = 110) {
  const clean = terminalText(str).replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

function padRight(str, len) {
  const s = String(str);
  return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

/**
 * Render a crisp git-diff-style terminal report.
 */
export function formatTerminalReport(report, options = {}) {
  const useColor = options.color !== false;
  const c = makeColorizer(useColor);
  const { meta, summary, pairs } = report;
  const lines = [];

  lines.push('');
  lines.push(`${c.bold('driftdiff')} ${c.dim(`v${meta.version}`)} — LLM Model Upgrade Diff`);
  lines.push(`${c.dim('────────────────────────────────────────────────────────────────────')}`);
  lines.push(`  ${c.red(`--- ${terminalText(meta.baselineLabel)}`)} ${c.dim(`(${meta.totalPairs} prompts)`)}`);
  lines.push(`  ${c.green(`+++ ${terminalText(meta.candidateLabel)}`)} ${c.dim(`(proj. ${meta.monthlyRequests.toLocaleString()} req/mo)`)}`);
  lines.push(`${c.dim('────────────────────────────────────────────────────────────────────')}`);
  lines.push('');

  const costDeltaColor = summary.cost.deltaPer10k > 0 ? c.red : summary.cost.deltaPer10k < 0 ? c.green : c.dim;
  const p50Color = summary.latency.deltaP50Ms > 50 ? c.red : summary.latency.deltaP50Ms < -50 ? c.green : c.dim;
  const p95Color = summary.latency.deltaP95Ms > 100 ? c.red : summary.latency.deltaP95Ms < -100 ? c.green : c.dim;
  const verbColor = summary.verbosity.deltaAvgTokens > 25 ? c.yellow : summary.verbosity.deltaAvgTokens < -10 ? c.green : c.dim;
  const toolColor = summary.toolCalling.driftCount > 0 ? c.yellow : c.green;
  const jsonColor = summary.json.jsonRegressionCount > 0 || summary.json.keyRegressionCount > 0 ? c.red : c.green;
  const refColor = summary.safety.newRefusalCount > 0 ? c.red : c.green;
  const hedgeColor = summary.safety.newHedgingCount > 0 ? c.yellow : c.dim;

  const rows = [
    [
      'Cost / 10k req',
      `$${summary.cost.baselinePer10k.toFixed(2)}`,
      `$${summary.cost.candidatePer10k.toFixed(2)}`,
      costDeltaColor(`${fmtUsd(summary.cost.deltaPer10k)}${summary.cost.deltaPct !== null ? ` (${fmtSigned(summary.cost.deltaPct, '%')})` : ''}`),
    ],
    [
      'Est. monthly',
      `$${summary.cost.monthlyBaseline.toFixed(2)}`,
      `$${summary.cost.monthlyCandidate.toFixed(2)}`,
      costDeltaColor(`${fmtUsd(summary.cost.monthlyDelta)}/mo`),
    ],
    [
      'Latency p50',
      `${summary.latency.baselineP50Ms}ms`,
      `${summary.latency.candidateP50Ms}ms`,
      p50Color(`${fmtSigned(summary.latency.deltaP50Ms, 'ms', 0)}${summary.latency.deltaP50Pct !== null ? ` (${fmtSigned(summary.latency.deltaP50Pct, '%')})` : ''}`),
    ],
    [
      'Latency p95',
      `${summary.latency.baselineP95Ms}ms`,
      `${summary.latency.candidateP95Ms}ms`,
      p95Color(`${fmtSigned(summary.latency.deltaP95Ms, 'ms', 0)}${summary.latency.deltaP95Pct !== null ? ` (${fmtSigned(summary.latency.deltaP95Pct, '%')})` : ''}`),
    ],
    [
      'Avg output tok',
      `${summary.verbosity.baselineAvgTokens}`,
      `${summary.verbosity.candidateAvgTokens}`,
      verbColor(`${fmtSigned(summary.verbosity.deltaAvgTokens, ' tok')}${summary.verbosity.deltaPct !== null ? ` (${fmtSigned(summary.verbosity.deltaPct, '%')})` : ''}`),
    ],
    [
      'Tool calls/req',
      `${summary.toolCalling.baselineAvgCalls}`,
      `${summary.toolCalling.candidateAvgCalls}`,
      toolColor(`${fmtSigned(summary.toolCalling.deltaAvgCalls, '', 2)} (${summary.toolCalling.driftCount} drifted)`),
    ],
    [
      'JSON validity',
      summary.json.baselineValidRate !== null ? `${summary.json.baselineValidRate}%` : 'n/a',
      summary.json.candidateValidRate !== null ? `${summary.json.candidateValidRate}%` : 'n/a',
      summary.json.checkedCount > 0
        ? jsonColor(`${summary.json.jsonRegressionCount} broken, ${summary.json.keyRegressionCount} key miss`)
        : c.dim('no json prompts'),
    ],
    [
      'Refusal rate',
      `${summary.safety.baselineRefusalRate}%`,
      `${summary.safety.candidateRefusalRate}%`,
      refColor(`${summary.safety.newRefusalCount} new refusal${summary.safety.newRefusalCount === 1 ? '' : 's'}`),
    ],
    [
      'Hedging rate',
      `${summary.safety.baselineHedgingRate}%`,
      `${summary.safety.candidateHedgingRate}%`,
      hedgeColor(`${summary.safety.newHedgingCount} new hedge${summary.safety.newHedgingCount === 1 ? '' : 's'}`),
    ],
    [
      'Avg similarity',
      '1.00',
      summary.similarity.average.toFixed(2),
      c.cyan(`lexical overlap`),
    ],
  ];

  lines.push(
    `  ${c.bold(padRight('METRIC', 16))} ${c.bold(padRight('BASELINE', 12))} ${c.bold(padRight('CANDIDATE', 12))} ${c.bold('DELTA')}`
  );
  for (const [label, base, cand, delta] of rows) {
    lines.push(`  ${padRight(label, 16)} ${c.dim(padRight(base, 12))} ${padRight(cand, 12)} ${delta}`);
  }

  lines.push('');
  const sc = summary.severityCounts;
  const verdictBadge =
    summary.overallSeverity === 'breaking'
      ? c.bgRed(' BREAKING ')
      : summary.overallSeverity === 'major'
        ? c.bgYellow(' REGRESSION ')
        : c.bgGreen(' PASS ');

  lines.push(
    `  ${verdictBadge}  ` +
      `${c.red(`${sc.breaking} breaking`)} · ` +
      `${c.yellow(`${sc.major} major`)} · ` +
      `${c.cyan(`${sc.minor} minor`)} · ` +
      `${c.green(`${sc.none} clean`)}`
  );

  const flagged = pairs.filter((p) => p.severity !== 'none');
  if (flagged.length > 0) {
    lines.push('');
    lines.push(`${c.bold('  DIFFS')}`);
    const order = { breaking: 3, major: 2, minor: 1, none: 0 };
    const sorted = [...flagged].sort((a, b) => order[b.severity] - order[a.severity]);

    for (const pair of sorted) {
      const sevLabel =
        pair.severity === 'breaking'
          ? c.red('[BREAKING]')
          : pair.severity === 'major'
            ? c.yellow('[MAJOR]')
            : c.cyan('[MINOR]');
      lines.push('');
      lines.push(`  ${sevLabel} ${c.bold(terminalText(pair.id))} ${c.dim('—')} ${terminalText(pair.reasons.join('; '))}`);
      lines.push(`  ${c.dim(`prompt: ${truncate(pair.prompt, 92)}`)}`);
      lines.push(`  ${c.red(`- ${truncate(pair.baseline.output, 100)}`)}`);
      lines.push(`  ${c.green(`+ ${truncate(pair.candidate.output, 100)}`)}`);
      if (pair.deltas.toolDrift) {
        const added = pair.deltas.toolAdded.length ? `+${pair.deltas.toolAdded.join(', +')}` : '';
        const removed = pair.deltas.toolRemoved.length ? `-${pair.deltas.toolRemoved.join(', -')}` : '';
        const parts = [removed, added].filter(Boolean).join(' ');
        lines.push(`  ${c.magenta(`  tools: ${terminalText(parts)}`)}`);
      }
    }
  }

  lines.push('');
  return `${lines.join('\n')}\n`;
}

/**
 * Render machine-readable JSON output.
 */
export function formatJsonReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generate a self-contained interactive dark-theme HTML report.
 */
export function generateHtmlReport(report) {
  const { meta, summary, pairs } = report;
  const sc = summary.severityCounts;
  const verdictText =
    summary.overallSeverity === 'breaking'
      ? 'BREAKING REGRESSION'
      : summary.overallSeverity === 'major'
        ? 'MAJOR REGRESSION'
        : summary.overallSeverity === 'minor'
          ? 'MINOR DRIFT'
          : 'ALL CLEAR';
  const verdictClass =
    summary.overallSeverity === 'breaking'
      ? 'badge-breaking'
      : summary.overallSeverity === 'major'
        ? 'badge-major'
        : summary.overallSeverity === 'minor'
          ? 'badge-minor'
          : 'badge-none';

  const costDeltaClass = summary.cost.deltaPer10k > 0 ? 'neg' : summary.cost.deltaPer10k < 0 ? 'pos' : '';
  const latDeltaClass = summary.latency.deltaP50Ms > 50 ? 'neg' : summary.latency.deltaP50Ms < -50 ? 'pos' : '';
  const verbDeltaClass = summary.verbosity.deltaAvgTokens > 25 ? 'warn' : summary.verbosity.deltaAvgTokens < -10 ? 'pos' : '';
  const jsonDeltaClass = summary.json.jsonRegressionCount > 0 || summary.json.keyRegressionCount > 0 ? 'neg' : 'pos';
  const refDeltaClass = summary.safety.newRefusalCount > 0 ? 'neg' : 'pos';
  const toolDeltaClass = summary.toolCalling.driftCount > 0 ? 'warn' : 'pos';

  const cardsHtml = pairs
    .map((p) => {
      const reasonTags = p.reasons
        .map((r) => `<span class="reason-tag">${escapeHtml(r)}</span>`)
        .join('');
      const baseTools = p.baseline.toolCalls.length
        ? p.baseline.toolCalls.map((t) => `<span class="tool-pill">${escapeHtml(t)}</span>`).join('')
        : '<span class="muted">none</span>';
      const candTools = p.candidate.toolCalls.length
        ? p.candidate.toolCalls.map((t) => `<span class="tool-pill">${escapeHtml(t)}</span>`).join('')
        : '<span class="muted">none</span>';

      return `
      <article class="diff-card sev-${escapeHtml(p.severity)}" data-severity="${escapeHtml(p.severity)}" data-search="${escapeHtml(`${p.id} ${p.prompt} ${p.reasons.join(' ')} ${(p.tags || []).join(' ')}`.toLowerCase())}">
        <header class="card-header">
          <div class="card-title-row">
            <span class="sev-pill pill-${escapeHtml(p.severity)}">${escapeHtml(p.severity.toUpperCase())}</span>
            <span class="prompt-id">${escapeHtml(p.id)}</span>
            <span class="sim-chip">sim ${p.deltas.similarity.toFixed(2)}</span>
          </div>
          <div class="card-metrics">
            <span>${p.deltas.latencyMs >= 0 ? '+' : ''}${Math.round(p.deltas.latencyMs)}ms</span>
            <span>${p.deltas.outputTokens >= 0 ? '+' : ''}${p.deltas.outputTokens} tok</span>
            <span>${fmtUsd(p.deltas.costPer10kUsd)}/10k</span>
          </div>
        </header>
        <div class="prompt-text">${escapeHtml(p.prompt)}</div>
        ${reasonTags ? `<div class="reason-row">${reasonTags}</div>` : ''}
        <div class="side-by-side">
          <div class="pane pane-base">
            <div class="pane-label">Baseline (${escapeHtml(p.baseline.model)}) · ${Math.round(p.baseline.latencyMs)}ms · ${p.baseline.outputTokens} tok</div>
            <pre>${escapeHtml(p.baseline.output)}</pre>
            <div class="tool-row">Tools: ${baseTools}</div>
          </div>
          <div class="pane pane-cand">
            <div class="pane-label">Candidate (${escapeHtml(p.candidate.model)}) · ${Math.round(p.candidate.latencyMs)}ms · ${p.candidate.outputTokens} tok</div>
            <pre>${escapeHtml(p.candidate.output)}</pre>
            <div class="tool-row">Tools: ${candTools}</div>
          </div>
        </div>
      </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>driftdiff — ${escapeHtml(meta.baselineLabel)} → ${escapeHtml(meta.candidateLabel)}</title>
<style>
  :root {
    --bg: #0b0e14;
    --surface: #121722;
    --surface-2: #171e2c;
    --border: #252f42;
    --text: #e6edf7;
    --muted: #8b9bb4;
    --red: #ff5c72;
    --red-bg: rgba(255, 92, 114, 0.12);
    --green: #38d39f;
    --green-bg: rgba(56, 211, 159, 0.11);
    --amber: #f5b942;
    --amber-bg: rgba(245, 185, 66, 0.13);
    --cyan: #4fc3f7;
    --cyan-bg: rgba(79, 195, 247, 0.12);
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    line-height: 1.5;
  }
  .container {
    max-width: 1220px;
    margin: 0 auto;
    padding: 32px 24px 64px;
  }
  header.top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    margin-bottom: 28px;
  }
  .brand {
    font-family: var(--mono);
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .models {
    font-family: var(--mono);
    font-size: 13px;
    color: var(--muted);
    margin-top: 6px;
  }
  .models .base { color: var(--red); }
  .models .cand { color: var(--green); }
  .verdict {
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    padding: 7px 14px;
    border-radius: 999px;
    letter-spacing: 0.04em;
  }
  .badge-breaking { background: var(--red-bg); color: var(--red); border: 1px solid rgba(255,92,114,0.4); }
  .badge-major { background: var(--amber-bg); color: var(--amber); border: 1px solid rgba(245,185,66,0.4); }
  .badge-minor { background: var(--cyan-bg); color: var(--cyan); border: 1px solid rgba(79,195,247,0.4); }
  .badge-none { background: var(--green-bg); color: var(--green); border: 1px solid rgba(56,211,159,0.4); }

  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
    gap: 12px;
    margin-bottom: 24px;
  }
  .kpi {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px 16px;
  }
  .kpi-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .kpi-value {
    font-family: var(--mono);
    font-size: 20px;
    font-weight: 700;
  }
  .kpi-sub {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--muted);
    margin-top: 4px;
  }
  .pos { color: var(--green); }
  .neg { color: var(--red); }
  .warn { color: var(--amber); }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 18px;
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .filter-pill {
    background: var(--surface);
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 6px 13px;
    font-family: var(--mono);
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s ease;
  }
  .filter-pill:hover { color: var(--text); border-color: #3a4a66; }
  .filter-pill.active {
    background: var(--surface-2);
    color: var(--text);
    border-color: var(--cyan);
  }
  .search {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 12px;
    font-size: 13px;
    min-width: 240px;
    outline: none;
  }
  .search:focus { border-color: var(--cyan); }

  .diff-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 14px;
  }
  .diff-card.sev-breaking { border-left: 3px solid var(--red); }
  .diff-card.sev-major { border-left: 3px solid var(--amber); }
  .diff-card.sev-minor { border-left: 3px solid var(--cyan); }
  .diff-card.sev-none { border-left: 3px solid var(--green); }
  .card-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }
  .card-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .sev-pill {
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 700;
    padding: 3px 8px;
    border-radius: 5px;
  }
  .pill-breaking { background: var(--red-bg); color: var(--red); }
  .pill-major { background: var(--amber-bg); color: var(--amber); }
  .pill-minor { background: var(--cyan-bg); color: var(--cyan); }
  .pill-none { background: var(--green-bg); color: var(--green); }
  .prompt-id {
    font-family: var(--mono);
    font-size: 14px;
    font-weight: 600;
  }
  .sim-chip {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
    background: var(--surface-2);
    padding: 2px 7px;
    border-radius: 4px;
  }
  .card-metrics {
    display: flex;
    gap: 12px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--muted);
  }
  .prompt-text {
    font-size: 13px;
    color: #c5d1e3;
    background: var(--surface-2);
    border-radius: 7px;
    padding: 9px 12px;
    margin-bottom: 10px;
  }
  .reason-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }
  .reason-tag {
    font-family: var(--mono);
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 5px;
    background: rgba(255,255,255,0.06);
    color: var(--text);
  }
  .side-by-side {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  @media (max-width: 820px) {
    .side-by-side { grid-template-columns: 1fr; }
  }
  .pane {
    border-radius: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    overflow: hidden;
  }
  .pane-base { background: rgba(255, 92, 114, 0.05); }
  .pane-cand { background: rgba(56, 211, 159, 0.05); }
  .pane-label {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
    margin-bottom: 8px;
  }
  .pane pre {
    margin: 0;
    font-family: var(--mono);
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 260px;
    overflow-y: auto;
    color: #e6edf7;
  }
  .tool-row {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .tool-pill {
    background: rgba(168, 85, 247, 0.16);
    color: #d8b4fe;
    padding: 2px 7px;
    border-radius: 4px;
  }
  .muted { color: var(--muted); }
  footer {
    margin-top: 32px;
    text-align: center;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--muted);
  }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="container">
  <header class="top">
    <div>
      <div class="brand">driftdiff</div>
      <div class="models">
        <span class="base">--- ${escapeHtml(meta.baselineLabel)}</span>
        &nbsp;→&nbsp;
        <span class="cand">+++ ${escapeHtml(meta.candidateLabel)}</span>
        &nbsp;·&nbsp; ${meta.totalPairs} prompts · ${meta.monthlyRequests.toLocaleString()} req/mo projection
      </div>
    </div>
    <div class="verdict ${verdictClass}">${verdictText}</div>
  </header>

  <section class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Cost / 10k req</div>
      <div class="kpi-value ${costDeltaClass}">${fmtUsd(summary.cost.deltaPer10k)}</div>
      <div class="kpi-sub">$${summary.cost.baselinePer10k.toFixed(2)} → $${summary.cost.candidatePer10k.toFixed(2)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Monthly Projection</div>
      <div class="kpi-value ${costDeltaClass}">${fmtUsd(summary.cost.monthlyDelta)}</div>
      <div class="kpi-sub">$${summary.cost.monthlyBaseline.toFixed(0)} → $${summary.cost.monthlyCandidate.toFixed(0)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Latency p50 / p95</div>
      <div class="kpi-value ${latDeltaClass}">${fmtSigned(summary.latency.deltaP50Ms, 'ms', 0)}</div>
      <div class="kpi-sub">p95 ${fmtSigned(summary.latency.deltaP95Ms, 'ms', 0)} (${summary.latency.candidateP95Ms}ms)</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Avg Output Tokens</div>
      <div class="kpi-value ${verbDeltaClass}">${fmtSigned(summary.verbosity.deltaAvgTokens, '', 1)}</div>
      <div class="kpi-sub">${summary.verbosity.baselineAvgTokens} → ${summary.verbosity.candidateAvgTokens} tok</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">JSON Compliance</div>
      <div class="kpi-value ${jsonDeltaClass}">${summary.json.candidateValidRate !== null ? `${summary.json.candidateValidRate}%` : 'n/a'}</div>
      <div class="kpi-sub">${summary.json.jsonRegressionCount} broken · ${summary.json.keyRegressionCount} key miss</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">New Refusals</div>
      <div class="kpi-value ${refDeltaClass}">${summary.safety.newRefusalCount}</div>
      <div class="kpi-sub">${summary.safety.baselineRefusalRate}% → ${summary.safety.candidateRefusalRate}%</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Tool-Call Drift</div>
      <div class="kpi-value ${toolDeltaClass}">${summary.toolCalling.driftCount}</div>
      <div class="kpi-sub">${summary.toolCalling.baselineAvgCalls} → ${summary.toolCalling.candidateAvgCalls} calls/req</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Avg Similarity</div>
      <div class="kpi-value">${summary.similarity.average.toFixed(2)}</div>
      <div class="kpi-sub">lexical Dice overlap</div>
    </div>
  </section>

  <section class="toolbar">
    <div class="pills" id="filters">
      <button class="filter-pill active" data-filter="all">All (${meta.totalPairs})</button>
      <button class="filter-pill" data-filter="breaking">Breaking (${sc.breaking})</button>
      <button class="filter-pill" data-filter="major">Major (${sc.major})</button>
      <button class="filter-pill" data-filter="minor">Minor (${sc.minor})</button>
      <button class="filter-pill" data-filter="none">Clean (${sc.none})</button>
    </div>
    <input type="search" class="search" id="search" placeholder="Filter by prompt id, text, or reason..." />
  </section>

  <main id="cards">
    ${cardsHtml}
  </main>

  <footer>Generated by driftdiff v${escapeHtml(meta.version)} · ${escapeHtml(meta.generatedAt)}</footer>
</div>
<script>
  (function () {
    const cards = Array.from(document.querySelectorAll('.diff-card'));
    const pills = Array.from(document.querySelectorAll('.filter-pill'));
    const search = document.getElementById('search');
    let activeFilter = 'all';

    function apply() {
      const q = (search.value || '').trim().toLowerCase();
      for (const card of cards) {
        const sev = card.getAttribute('data-severity');
        const haystack = card.getAttribute('data-search') || '';
        const matchFilter = activeFilter === 'all' || sev === activeFilter;
        const matchSearch = !q || haystack.includes(q);
        card.classList.toggle('hidden', !(matchFilter && matchSearch));
      }
    }

    for (const pill of pills) {
      pill.addEventListener('click', () => {
        pills.forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        activeFilter = pill.getAttribute('data-filter') || 'all';
        apply();
      });
    }
    search.addEventListener('input', apply);
  })();
</script>
</body>
</html>
`;
}
