# Changelog

## 0.2.0

First public release.

- **Gateway:** one MCP server that starts/stops your other MCP servers on demand; tools appear in the same conversation via
  `tools/list_changed`; cached tool lists for clients that freeze their tool list (Codex); idle shutdown that never kills a call in progress;
  cancellation and progress are forwarded; orphaned child servers are cleaned up.
- **Agent-driven setup:** `toolbox_configure` (view, guide, import from Claude Code / Claude Desktop / Codex without exposing secrets,
  add/update/remove servers, profiles, cache, open panel). Changes to what runs are proposals a human approves; approvals are pinned to a hash.
- **Control panel:** local app window with live switches per conversation, approvals with diffs, activity timeline, administrator area, settings (EN / PT-BR).
- **Tray icon (Windows):** status colors and a per-conversation menu, no pop-ups.
- **Administrator access (Windows, off by default):** elevated helper with a human-only dialog, measured facts, known-risk table, write watchdog,
  rate limiting, hardened environment and request validation.
- The installer ends with a self-test: it starts the scheduled task and fails loudly if the helper does not come up.
- Usage log (names and timings only, never arguments), configuration hot reload, automated tests (Node test runner + fake helper).
