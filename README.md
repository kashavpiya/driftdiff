# driftdiff

**`git diff` for LLM model upgrades.**

[![CI](https://github.com/kashavpiya/driftdiff/actions/workflows/ci.yml/badge.svg)](https://github.com/kashavpiya/driftdiff/actions/workflows/ci.yml)
[![Node 20+](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-blue)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Zero-dependency Node 20+ CLI that compares a baseline model against a candidate model across your real prompts or recorded JSONL traces — catching silent regressions in **cost**, **latency**, **verbosity**, **tool calling**, **JSON/schema compliance**, and **refusal/hedging drift** before you ship.

```bash
node bin/driftdiff.mjs --demo
```

---

## Real Catch: `gemini-3.1-flash-lite` → `gemini-3.5-flash-lite`

On a 4-prompt live smoke test run with `driftdiff`, upgrading to `gemini-3.5-flash-lite` looked faster on paper — **31.8% lower p50 latency** — until `driftdiff` flagged a **breaking JSON shape change** and a **+59.6% verbosity jump**:

```text
driftdiff v0.1.0 — LLM Model Upgrade Diff
────────────────────────────────────────────────────────────────────
  --- gemini:gemini-3.1-flash-lite (4 prompts)
  +++ gemini:gemini-3.5-flash-lite (proj. 100,000 req/mo)
────────────────────────────────────────────────────────────────────

  METRIC           BASELINE     CANDIDATE    DELTA
  Latency p50      1553.5ms     1060ms       -494ms (-31.8%)
  Latency p95      2426.4ms     2256.3ms     -170ms (-7%)
  Avg output tok   11.8         18.8         +7 tok (+59.6%)
  JSON validity    100%         100%         0 broken, 1 key miss
  Avg similarity   1.00         0.81         lexical overlap

   BREAKING   1 breaking · 1 major · 0 minor · 2 clean

  [BREAKING] ext-1 — Missing required key(s): name, age
  prompt: Extract JSON with keys name and age from: 'Maya is 29 years old.'
  - { "name": "Maya", "age": 29 }
  + [ { "name": "Maya", "age": 29 } ]
```

Valid JSON passed `JSON.parse()` — but downstream code reading `res.name` would break silently because the candidate wrapped the object in an array.

### Second Live Check: `openai:gpt-5.4-mini` → `openai:gpt-5.4-nano`

On the same 4-prompt suite, downgrading to `gpt-5.4-nano` passed cleanly across the board:

- **Latency p50**: `1332ms → 1214.5ms` (**-8.8%**)
- **Latency p95**: `2085.5ms → 1692.9ms` (**-18.8%**)
- **Avg output tokens**: `11.5 → 12.5` (**+8.7%**)
- **JSON validity**: `100% → 100%` (`0` broken, `0` key misses)
- **Result**: `PASS` — `0` breaking · `0` major · `0` minor · `4` clean

### Third Live Check: `anthropic:claude-sonnet-4-6` → `anthropic:claude-haiku-4-5-20251001`

On the same 4-prompt suite, Haiku 4.5 was dramatically faster and far less verbose with zero breaking regressions:

- **Latency p50**: `1742.5ms → 614.5ms` (**-64.7%**)
- **Latency p95**: `1949.9ms → 744.7ms` (**-61.8%**)
- **Avg output tokens**: `64.3 → 29` (**-54.9%**)
- **JSON validity**: `100% → 100%` (`0` broken, `0` key misses)
- **Result**: `PASS` — `0` breaking · `0` major · `1` minor (`ext-1`: Sonnet wrapped the JSON in explanatory prose while Haiku returned just the JSON block)

---

## Why driftdiff?

Every few weeks a new model ships promising lower cost or higher intelligence. Switching model IDs blindly can silently break JSON parsers, inflate output verbosity (erasing token savings), trigger extra tool calls, or start refusing benign requests.

`driftdiff` gives you one crisp, reproducible command for every model-launch day:

- **Cost delta** per 10k requests + monthly traffic projection (`--monthly-requests`)
- **Latency delta** at p50 and p95
- **Verbosity delta** in average output tokens
- **Tool-call drift** (added, dropped, and extra tool calls)
- **JSON validity & expected-key compliance** (supports dot-paths)
- **Refusal & hedging rate drift**
- **Lexical similarity** and per-prompt severity (`none`, `minor`, `major`, `breaking`)
- **Self-contained interactive dark-theme HTML report** (`--html`) with severity filters and side-by-side diffs
- **CI-ready** with `--fail-on-regression` and `--json`
- **Agent-ready** companion [`SKILL.md`](SKILL.md) for coding agents

Zero runtime dependencies. Pure Node 20+ ESM.

## Quickstart

### 1. Try the built-in demo (no API key needed)

```bash
git clone https://github.com/kashavpiya/driftdiff.git
cd driftdiff
node bin/driftdiff.mjs --demo --html examples/demo-report.html
```

Compares realistic `gpt-4.1-2025-04-14` vs `gpt-4.1-mini-2025-04-14` traces containing a missing JSON key, extra tool calls, higher verbosity, and a false-positive refusal drift.

### 2. Diff pre-recorded JSONL traces

```bash
node bin/driftdiff.mjs \
  --baseline traces/prod-baseline.jsonl \
  --candidate traces/staging-candidate.jsonl \
  --monthly-requests 500000 \
  --html report.html \
  --fail-on-regression
```

### 3. Run live model comparisons (OpenAI, Anthropic, Gemini)

Uses native `fetch` — no SDKs required.

```bash
export GEMINI_API_KEY="..."   # or OPENAI_API_KEY / ANTHROPIC_API_KEY
node bin/driftdiff.mjs \
  --prompts examples/prompts.jsonl \
  --baseline gemini:gemini-3.1-flash-lite \
  --candidate gemini:gemini-3.5-flash-lite \
  --html live-diff.html
```

| Provider | Spec format | Environment variable |
| --- | --- | --- |
| OpenAI | `openai:<model>` | `OPENAI_API_KEY` |
| Anthropic | `anthropic:<model>` | `ANTHROPIC_API_KEY` |
| Gemini | `gemini:<model>` | `GEMINI_API_KEY` |

## Trace JSONL Format

Each line is a JSON object:

```json
{
  "id": "invoice-extract-01",
  "prompt": "Extract invoice fields as JSON with keys: vendor, total, currency, due_date.",
  "output": "{\"vendor\":\"Acme\",\"total\":1420.5,\"currency\":\"USD\",\"due_date\":\"2026-05-15\"}",
  "model": "gpt-4.1-2025-04-14",
  "input_tokens": 58,
  "output_tokens": 28,
  "latency_ms": 410,
  "cost_usd": 0.00034,
  "tool_calls": [],
  "expect_json": true,
  "expected_keys": ["vendor", "total", "currency", "due_date"],
  "tags": ["json", "extraction"]
}
```

## CI / GitHub Actions Workflow

Gate model-bump PRs automatically with minimal permissions:

```yaml
name: Model Upgrade Diff
on:
  pull_request:
    paths:
      - 'prompts/**'
      - 'traces/**'

permissions:
  contents: read

jobs:
  driftdiff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: Run driftdiff
        run: |
          node bin/driftdiff.mjs \
            --baseline traces/baseline.jsonl \
            --candidate traces/candidate.jsonl \
            --html driftdiff-report.html \
            --fail-on-regression
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: driftdiff-report
          path: driftdiff-report.html
```

## Recurring Model-Launch Workflow

1. Freeze a `prompts.jsonl` of your 20–100 highest-value production prompts (JSON extraction, tool calls, RAG, edge cases).
2. Snapshot your current production model once into `traces/baseline.jsonl`.
3. Whenever a new model drops, run `driftdiff` against `traces/baseline.jsonl` to get an immediate cost/latency/regression diff and shareable HTML report.
4. Only swap the model ID after reviewing any `breaking` or `major` items.

## CLI Reference

| Flag | Description |
| --- | --- |
| `--baseline <spec>` | Baseline JSONL file or `provider:model` |
| `--candidate <spec>` | Candidate JSONL file or `provider:model` |
| `--prompts <file.jsonl>` | Prompt set JSONL (required for live runs) |
| `--monthly-requests <num>` | Monthly traffic projection (default: `100000`) |
| `--html <path>` | Write self-contained interactive HTML report |
| `--json` | Emit machine-readable JSON to stdout |
| `--fail-on-regression` | Exit `1` on `major` or `breaking` regressions |
| `--demo` | Run built-in example comparison |
| `--no-color` | Disable ANSI colors |
| `--help`, `-h` | Show help |
| `--version`, `-v` | Show version |

## Exit Codes

- `0` — Success (no `major`/`breaking` regression, or `--fail-on-regression` not set)
- `1` — Regression detected with `--fail-on-regression`
- `2` — Runtime / CLI argument error

## Security Design

- **Zero dependencies** — no third-party runtime supply chain.
- **No shell execution** — zero `exec` / `execSync` / `eval` calls anywhere.
- **XSS-safe HTML reports** — all prompts, model outputs, tool names, and diff snippets are entity-escaped before rendering.
- **Validated model specs** — provider names are allow-listed and model identifiers are checked strictly.
- **Header-based auth** — API keys are sent via HTTP headers (`Authorization` / `x-api-key` / `x-goog-api-key`), never in query URLs.

## Contributing & Development

```bash
npm test
```

PRs welcome for additional provider adapters, JSON schema validators, and anonymized model-upgrade case studies.

## Prior Art & Inspiration

`driftdiff` is original, zero-dependency code written from scratch. Its UX is inspired by `git diff` and the recurring need for a fast, zero-config alternative to heavy LLM evaluation platforms whenever a new model snapshot drops.

## License

MIT © 2026 [Kashav Piya](LICENSE)
