#!/usr/bin/env node
/**
 * driftdiff CLI — git diff for LLM model upgrades.
 * Pure Node 20+ ESM, zero external dependencies.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeReport, VERSION } from '../src/metrics.mjs';
import { loadOrRun } from '../src/runner.mjs';
import {
  terminalText,
  redactReport,
  formatTerminalReport,
  formatJsonReport,
  generateHtmlReport,
} from '../src/report.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PKG_ROOT = resolve(__dirname, '..');

function printHelp() {
  process.stdout.write(`
driftdiff v${VERSION} — git diff for LLM model upgrades

Usage:
  driftdiff --baseline <file|provider:model> --candidate <file|provider:model> [options]
  driftdiff --demo [options]

Options:
  --baseline <spec>         Baseline JSONL trace file or live model (e.g. openai:gpt-4.1)
  --candidate <spec>        Candidate JSONL trace file or live model (e.g. openai:gpt-4.1-mini)
  --prompts <file.jsonl>    Prompt set JSONL (required for live provider:model runs)
  --monthly-requests <num>  Monthly traffic projection for cost delta (default: 100000)
  --html <path>             Write self-contained interactive HTML report to <path>
  --redact                  Hide trace text and identifiers in all reports
  --timeout-ms <ms>         Per live request timeout (default: 60000)
  --json                    Print machine-readable JSON report to stdout
  --fail-on-regression      Exit with code 1 if any major or breaking regression is found
  --demo                    Run built-in example upgrade comparison
  --no-color                Disable ANSI colors in terminal output
  --help, -h                Show this help message
  --version, -v             Show version

Environment variables (live runs only):
  OPENAI_API_KEY            Required for openai:<model>
  ANTHROPIC_API_KEY         Required for anthropic:<model>
  GEMINI_API_KEY            Required for gemini:<model>

Examples:
  driftdiff --demo
  driftdiff --demo --html examples/demo-report.html
  driftdiff --baseline traces/prod.jsonl --candidate traces/new.jsonl --fail-on-regression
  driftdiff --prompts prompts.jsonl --baseline openai:gpt-4.1 --candidate openai:gpt-4.1-mini
`);
}

function parseArgs(argv) {
  const args = {
    baseline: null,
    candidate: null,
    prompts: null,
    monthlyRequests: 100_000,
    html: null,
    json: false,
    failOnRegression: false,
    demo: false,
    noColor: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--version' || arg === '-v') {
      args.version = true;
    } else if (arg === '--redact') {
      args.redact = true;
    } else if (arg === '--timeout-ms') {
      args.timeoutMs = Number(argv[++i]);
      if (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 1 || args.timeoutMs > 2147483647) {
        throw new Error('--timeout-ms requires an integer from 1 to 2147483647.');
      }
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--fail-on-regression') {
      args.failOnRegression = true;
    } else if (arg === '--demo') {
      args.demo = true;
    } else if (arg === '--no-color') {
      args.noColor = true;
    } else if (arg === '--baseline' || arg === '--candidate' || arg === '--prompts' || arg === '--html' || arg === '--monthly-requests') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Flag ${arg} requires a value.`);
      }
      i += 1;
      if (arg === '--baseline') args.baseline = next;
      if (arg === '--candidate') args.candidate = next;
      if (arg === '--prompts') args.prompts = next;
      if (arg === '--html') args.html = next;
      if (arg === '--monthly-requests') {
        const parsed = Number(next);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error(`--monthly-requests must be a positive number, got "${next}".`);
        }
        args.monthlyRequests = parsed;
      }
    } else {
      throw new Error(`Unknown flag "${arg}". Run with --help for usage.`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  let baselineSpec = args.baseline;
  let candidateSpec = args.candidate;
  if (args.demo) {
    baselineSpec = resolve(PKG_ROOT, 'examples', 'baseline.jsonl');
    candidateSpec = resolve(PKG_ROOT, 'examples', 'candidate.jsonl');
  }

  if (!baselineSpec || !candidateSpec) {
    throw new Error('Both --baseline and --candidate are required (or pass --demo). Run with --help for usage.');
  }

  const [baseResult, candResult] = await Promise.all([
    loadOrRun(baselineSpec, args.prompts, { timeoutMs: args.timeoutMs }),
    loadOrRun(candidateSpec, args.prompts, { timeoutMs: args.timeoutMs }),
  ]);

  const comparison = computeReport(baseResult.records, candResult.records, {
    baselineLabel: baseResult.label,
    candidateLabel: candResult.label,
    monthlyRequests: args.monthlyRequests,
  });

  const report = args.redact ? redactReport(comparison) : comparison;

  if (args.html) {
    const htmlPath = resolve(process.cwd(), args.html);
    await mkdir(dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, generateHtmlReport(report), { mode: 0o600 });
    if (!args.json) {
      process.stderr.write(`HTML report written to ${terminalText(args.html)}\n`);
    }
  }

  if (args.json) {
    process.stdout.write(formatJsonReport(report));
  } else {
    const useColor = !args.noColor && !process.env.NO_COLOR && Boolean(process.stdout.isTTY);
    process.stdout.write(formatTerminalReport(report, { color: useColor }));
  }

  if (args.failOnRegression && report.summary.hasRegression) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`driftdiff error: ${terminalText(err.message)}\n`);
  process.exit(2);
});
