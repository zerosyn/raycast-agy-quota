# Antigravity Quota (Raycast Widget)

Standalone Raycast widget extension that displays Antigravity model quota usage via `agy usage --json` (falls back to `agy -p /usage --output-format json` on older CLI versions).

## Setup in Raycast

1. Make sure `agy` is installed and signed in (`agy` in Terminal).
2. Clone this repository, run `npm install`, and run `npm run dev` (or `npm run build` / Raycast **Import Extension**) to load it into Raycast.
3. Open Raycast → **Manage Widgets** (or Root Search) and enable **Antigravity Quota**.

## Preferences

- **Display Mode**: `Used (%)` or `Remaining (%)`
- **Quota Window**: `Weekly Limit`, `5-Hour Limit`, or `Both (Weekly & 5-Hour)`
- **agy CLI Path**: Optional custom path to `agy` (auto-detects `/opt/homebrew/bin/agy`, `/usr/local/bin/agy`, `~/.local/bin/agy`)
- **Proxy URL**: Optional proxy URL (auto-detects macOS System Proxy when empty)
- **Isolate Keychain**: Enabled by default (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`) so background refreshes do not touch Antigravity Desktop's shared macOS Keychain credential. Run `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy login` once if you have not authenticated file-based CLI storage yet.

## Development

```bash
npm install
npm run typecheck
npm run lint
npm run build
```
