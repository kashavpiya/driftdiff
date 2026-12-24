# driftdiff

**`git diff` for LLM model upgrades.**

[![CI](https://github.com/kashavpiya/driftdiff/actions/workflows/ci.yml/badge.svg)](https://github.com/kashavpiya/driftdiff/actions/workflows/ci.yml)
[![Node 20+](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-blue)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Compare two models on the same prompts or replay recorded JSONL traces. See changes in cost, latency, output length, tool calls, JSON validity, required keys and refusal phrases. Runs on Node 20+ with no runtime dependencies.

## Example from a four-prompt run with `gemini-3.1-flash-lite` → `gemini-3.5-flash-lite`

The candidate had **31.8% lower median latency** and used **59.6% more output tokens**. One response changed shape. These numbers describe a single small run and can vary between requests.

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

Two other runs on the same four prompts had no major or breaking changes.

| Baseline → candidate | Median latency | Average output tokens | Minor changes |
| --- | --- | --- | --- |
| GPT-5.4 mini → GPT-5.4 nano | 1332 → 1214.5 ms | 11.5 → 12.5 | 0 |
| Claude Sonnet 4.6 → Claude Haiku 4.5 | 1742.5 → 614.5 ms | 64.3 → 29 | 1 |

## Privacy

Local trace comparisons and the demo run offline. Live requests send your prompts, system instructions and tools to the selected provider and may incur charges.

**Reports include prompts and responses by default.** Use `--redact` for shared terminal logs, JSON and HTML. It replaces identifiers, model labels, tags, text, tool names, key names and detailed reasons. Metrics and row order remain visible. Inspect artifacts before sharing. Redaction does not change live requests or input files. See [SECURITY.md](SECURITY.md).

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

Live requests accept a provider-native `tools` array. Use matching formats for each provider. The runner records tool calls without executing them. For different tool formats, capture separate traces and compare them offline.

## Trace JSONL Format

Give each record a unique string or numeric ID and use the same ID set on both sides. If both files omit IDs entirely, records match by position. Both files must be nonempty. Files and results are held in memory, so split large datasets into matching batches.

JSON checks accept raw or fenced JSON and test required paths such as `customer.name`. They do not validate types or a full JSON Schema. Refusal and hedging checks use phrase matching. Supply `cost_usd` for reliable projections because unknown model prices can fall back to zero.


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

This example assumes a checkout containing the CLI and both trace files. Use anonymized traces in public repositories.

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
            --redact --html driftdiff-report.html \
            --fail-on-regression
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: driftdiff-report
          path: driftdiff-report.html
```

## CLI Reference

| Flag | Description |
| --- | --- |
| `--baseline <spec>` | Baseline JSONL file or `provider:model` |
| `--candidate <spec>` | Candidate JSONL file or `provider:model` |
| `--prompts <file.jsonl>` | Prompt set JSONL (required for live runs) |
| `--monthly-requests <num>` | Monthly traffic projection (default: `100000`) |
| `--html <path>` | Write self-contained interactive HTML report |
| `--redact` | Mask trace text and identifiers in all report formats |
| `--timeout-ms <ms>` | Per-request live timeout in milliseconds (default 60000) |
| `--json` | Emit machine-readable JSON to stdout |
| `--fail-on-regression` | Exit `1` on `major` or `breaking` regressions |
| `--demo` | Run built-in example comparison |
| `--no-color` | Disable ANSI colors |
| `--help`, `-h` | Show help |
| `--version`, `-v` | Show version |

## Exit Codes

- `0` — Success (no `major`/`breaking` regression, or `--fail-on-regression` not set)
- `1` — Regression detected with `--fail-on-regression`
- `2` — Invalid input, incomplete comparison or runtime error, even without `--fail-on-regression`

## Contributing & Development

```bash
npm test
```

PRs welcome for additional provider adapters, JSON schema validators, and anonymized model-upgrade case studies.

## License

MIT © 2026 [Kashav Piya](LICENSE)
