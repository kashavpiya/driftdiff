# Security policy

Please report issues against the latest release. Use **Report a vulnerability** in the repository’s Security tab when available. If that option is missing, open an issue titled “Private security contact requested” and include only a way to reach you privately. Wait for a private channel before sharing technical details.

Include the package version, Node version, impact and a minimal example using synthetic data. Keep credentials, real traces and customer information out of reports.

## Handling traces

- Use synthetic or anonymized inputs in public repositories. Local file comparisons and the demo run offline.
- Live runs send prompt data, system instructions and supplied tool definitions to the selected provider. Only use data you have permission to send.
- Reports contain trace text by default. Use `--redact` before uploading artifacts and inspect the result. Metrics, counts and ordering can still reveal information. File paths may appear in diagnostics.
- Keep API keys in environment variables. Never store them in JSONL or commit them to Git.
