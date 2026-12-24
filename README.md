# driftdiff

**`git diff` for LLM model upgrades.**

Zero-dependency Node 20+ CLI that compares a baseline model against a candidate model across your real prompts or recorded JSONL traces — flagging regressions in **cost**, **latency**, **verbosity**, **tool calling**, **JSON/schema compliance**, and **refusal/hedging drift** before you ship.

```bash
npx driftdiff --demo
```

## Why driftdiff?

Every few weeks a new model ships promising lower cost or higher intelligence. Switching model IDs blindly can silently break JSON parsers, double output verbosity (erasing your token savings), trigger extra tool calls, or start refusing benign requests.

`driftdiff` gives you one crisp command for every model-launch day:

- **Cost delta** per 10k requests + monthly traffic projection (`--monthly-requests`)
- **Latency delta** at p50 and p95
- **Verbosity delta** in output tokens
- **Tool-call drift** (added, dropped, and extra tool calls)
- **JSON validity & expected-key compliance**
- **Refusal & hedging rate drift**
- **Lexical similarity** and per-prompt severity (`none`, `minor`, `major`, `breaking`)
- **Self-contained dark-theme HTML report** (`--html`) with filter pills and side-by-side diffs
- **CI-ready** with `--fail-on-regression` and `--json`

Zero runtime dependencies. Pure Node 20+ ESM.

## Quickstart

### 1. Try the built-in demo

```bash
node bin/driftdiff.mjs --demo --html examples/demo-report.html
```

This compares realistic `gpt-4.1-2025-04-14` vs `gpt-4.1-mini-2025-04-14` traces containing a missing JSON key, extra tool calls, higher verbosity, and a false-positive refusal drift.

### 2. Diff pre-recorded JSONL traces

```bash
driftdiff \
  --baseline traces/prod-gpt-4.1.jsonl \
  --candidate traces/staging-candidate.jsonl \
  --monthly-requests 500000 \
  --html report.html \
  --fail-on-regression
```

### 3. Run live model comparisons (OpenAI, Anthropic, Gemini)

Uses native `fetch` — no SDKs required.

```bash
export OPENAI_API_KEY="sk-..."
driftdiff \
  --prompts examples/prompts.jsonl \
  --baseline openai:gpt-4.1 \
  --candidate openai:gpt-4.1-mini \
  --html live-diff.html
```

Supported providers:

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

Gate model-bump PRs automatically:

```yaml
name: Model Upgrade Diff
on:
  pull_request:
    paths:
      - 'prompts/**'
      - 'traces/**'

jobs:
  driftdiff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run driftdiff
        run: |
          npx driftdiff \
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

1. Keep a frozen `prompts.jsonl` of your 20–100 highest-value production prompts (JSON extraction, tool calls, RAG, edge cases).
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

## Development

```bash
node --test
```

## License

MIT © 2026 [Kashav Piya](LICENSE)
