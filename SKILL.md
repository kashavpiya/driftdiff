---
name: driftdiff
description: Compare baseline vs. candidate LLM model outputs or JSONL traces to detect cost, latency, verbosity, tool-call, JSON validity, and refusal regressions before upgrading a model.
---

# driftdiff Agent Skill

Use `driftdiff` whenever the user asks to evaluate a model upgrade, compare two LLM models on a prompt suite, audit model drift, or check for JSON/tool-calling/refusal regressions.

Use `--redact` for shared reports and logs. Exit code 2 means the comparison failed. Check for empty traces, duplicate IDs or unmatched records before interpreting results.

## Commands

- Quick demo:
  ```bash
  node bin/driftdiff.mjs --demo
  ```
- Compare two JSONL trace files with HTML artifact and CI exit code:
  ```bash
  driftdiff --baseline <baseline.jsonl> --candidate <candidate.jsonl> --redact --html report.html --fail-on-regression
  ```
- Machine-readable JSON output for automated triage:
  ```bash
  driftdiff --baseline <baseline.jsonl> --candidate <candidate.jsonl> --json
  ```
- Live comparison across OpenAI, Anthropic, or Gemini (requires matching API key env var):
  ```bash
  driftdiff --prompts <prompts.jsonl> --baseline openai:gpt-4.1 --candidate openai:gpt-4.1-mini --redact --html report.html
  ```

## How to interpret results

- **`breaking`**: JSON syntax failure, missing required `expected_keys`, or new refusal phrase on a previously answered prompt. Block the upgrade until fixed.
- **`major`**: Dropped tool call, >=2 extra tool calls, or large spikes in latency, verbosity, or cost. Review each flagged prompt.
- **`minor`**: Single extra tool call, moderate verbosity/latency/cost increase, new hedging phrase, or low lexical similarity. Usually acceptable with awareness.
- **`none`**: Clean match with no significant drift.
