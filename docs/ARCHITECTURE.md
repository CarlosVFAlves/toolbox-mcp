# Architecture

This document explains how the pieces of toolbox-mcp fit together, where data lives and how the three main flows work:
starting a managed server, approving a configuration change, and running an administrator command. For what each protection does
and does not guarantee, see [SECURITY.md](../SECURITY.md).

## The pieces

```mermaid
flowchart LR
  subgraph Client["Agent client (one per conversation)"]
    A[Claude Code / Codex / Claude Desktop]
  end
  subgraph Gateway["toolbox process (node toolbox.mjs)"]
    G[src/server.mjs]
  end
  A <-- MCP over stdio --> G
  G <-- MCP stdio / HTTP --> S1[managed server A]
  G <-- MCP stdio / HTTP --> S2[managed server B]
  G -- reads / writes --> D[(~/.toolbox)]
  P[Panel: ui/server.mjs + ui/public] -- reads / writes --> D
  T[Tray: windows/tray.ps1] -- reads / writes --> D
  G -- request files --> AD[(C:\ProgramData\ToolboxAdmin)]
  H[Elevated helper: admin-helper.ps1] -- results --> AD
```

| Piece | Files | Role |
| --- | --- | --- |
| Gateway | `toolbox.mjs` (entry point), `src/server.mjs` | The only MCP server the client registers. Exposes the base tools, forwards calls to running children, publishes session state, hot-reloads the configuration, stops idle children. One process per conversation. |
| Configuration | `src/config.mjs` | Loads, normalizes, validates and atomically saves `toolbox.json`. Computes a server's **fingerprint**. Produces safe descriptions for display (no secret values). |
| Approvals and proposals | `src/approvals.mjs` | `approvals.json` (fingerprint per approved server) and `proposals/*.json` (changes agents asked for). |
| Rules agent vs human | `src/ops.mjs` | Every configuration change goes through here with an `actor` (`agent` or `human`). This is where "propose vs apply" is decided. |
| Children | `src/child.mjs` | Connects to a managed server (stdio via the MCP SDK, or Streamable HTTP), lists its tools, exposes names as `<server>__<tool>`, writes the tool cache, pipes stderr to `logs/`. |
| Importer | `src/importer.mjs` | Reads MCP server definitions from Claude Code (`~/.claude.json`), Claude Desktop (`claude_desktop_config.json`) and Codex (`~/.codex/config.toml`, small TOML reader). Shows the agent env/header names only (no values) and masks secret-looking parts of args and URLs; copies the real values server-side. |
| Session state | `src/state.mjs` | `state/<pid>.json` per gateway process (client, cwd, running servers, child PIDs); `control/<pid>.json` for commands from the panel or tray. |
| Orphan cleanup | `src/orphans.mjs` | On Windows, kills children left by a gateway that died hard, after checking the PID's creation time. |
| Usage log | `src/usage.mjs` | Append-only `usage.jsonl`; names and timings, rotated at 2 MB. |
| Administrator (agent side) | `src/admin.mjs` | Writes a request file, triggers the scheduled task, waits for the result, withdraws the request when the call is cancelled. |
| Panel | `ui/server.mjs`, `ui/public/*` | Local HTTP server (127.0.0.1, random port, token) and a dependency-free front end. Human-side operations. |
| Tray | `windows/tray.ps1`, `windows/tray-launch.vbs` | Status icon and per-conversation menu. Started detached through WMI so it outlives the gateway that launched it. |
| Administrator helper | `windows/admin/*`, `windows/i18n/*.json` | Installer, launcher (`helper-launch.vbs`), elevated helper (dialog + execution) and uninstaller. |

## Where data lives

| Location | Written by | Contents |
| --- | --- | --- |
| `~/.toolbox/toolbox.json` (or `$TOOLBOX_HOME`) | gateway, panel (through `src/ops.mjs`) | Configuration, including secret env/header values. `toolbox.json.bak` keeps the previous version. |
| `~/.toolbox/approvals.json` | `src/approvals.mjs` | `{ servers: { name: { hash, approvedAt, by } } }`. `by` is `human` or `free-mode`. |
| `~/.toolbox/proposals/<uuid>.json` | gateway (agent proposals) | Pending proposals; deleted when decided, expired after 7 days. |
| `~/.toolbox/cache/<server>.json` | gateway, panel, `--refresh-cache` | Tool definitions of each server. |
| `~/.toolbox/logs/<server>.log` | gateway | stderr of each child, truncated when over 1 MB. |
| `~/.toolbox/usage.jsonl` | gateway | Activity events. |
| `~/.toolbox/state/`, `control/` | gateway, panel, tray | Live sessions and remote switch commands. |
| `~/.toolbox/ui.json` | panel | Port, token and PID of the running panel. |
| `~/.toolbox/ui-profile/` | browser | Profile of the panel's app window. |
| `~/.toolbox/tray.pid`, `tray.status.json` | tray | Single-instance check and last status. |
| `C:\Program Files\ToolboxAdmin\` | installer (elevated) | Installed copy of the helper, its language catalogs and `lang.txt`. Administrators only. |
| `C:\ProgramData\ToolboxAdmin\pending\` | gateway (agent's user) | Request files. The agent's account can create files here but not delete or replace the folder. |
| `C:\ProgramData\ToolboxAdmin\results\` | helper (elevated) | `<id>.json` results (kept 24 h), `.seen` / `.running` markers, `ratelimit.json`, `audit.log`. Administrators write; the agent's account reads. |
| Scheduled task `ToolboxAdmin` | installer | Runs the helper elevated, on demand. |

## Flow 1: enabling a server

```mermaid
sequenceDiagram
  participant Agent
  participant Gateway as toolbox (gateway)
  participant Child as managed server
  Agent->>Gateway: toolbox_enable { name }
  Gateway->>Gateway: definition exists? fingerprint matches approvals.json?
  Gateway->>Child: spawn (stdio) or connect (HTTP)
  Child-->>Gateway: initialize + tools/list
  Gateway->>Gateway: write cache/<name>.json, state/<pid>.json, usage.jsonl
  Gateway-->>Agent: notifications/tools/list_changed
  Gateway-->>Agent: result: list of <name>__<tool> + server instructions
  Agent->>Gateway: <name>__<tool> { args }
  Gateway->>Child: tools/call (progress and cancellation forwarded)
  Child-->>Gateway: result
  Gateway-->>Agent: result
```

Details:

- A child is started only if `fingerprint(definition)` equals the hash stored in `approvals.json`. The fingerprint
  (`src/config.mjs`) is a SHA-256 of `command`, `args`, `cwd`, `url`, each env var and header **name with a SHA-256 of its value**,
  and the `description` (it is injected into every agent's instructions). Only `autostart` and `idleMinutes` are outside it, so
  rotating an API key needs a new approval.
- Each running child has an `inflight` counter. The idle timer (`idleMinutes`, default 0 = never, 10 for always-visible servers)
  only stops a child with no call in progress.
- A tool call waits up to 10 minutes, and the timeout resets on every progress notification.
- When the conversation ends (stdin closes or the client disconnects), the gateway stops its children and removes its state file.
  If it is killed hard, the next gateway that starts cleans up the orphans recorded in the dead process's state file.
- The panel and the tray switch servers by writing `control/<pid>.json`; the gateway picks it up within a second.

## Why Codex needs a cache

Claude-style clients handle `notifications/tools/list_changed`: after `toolbox_enable`, the new tools are visible in the same
conversation. Codex reads the tool list at the start of each response and does not refresh it until the next one, so a server
enabled mid-response is unusable in that response.

The workaround is a **profile**: `profiles.codex.alwaysVisible` lists servers whose tools are included in every `tools/list`
response, taken from `cache/<server>.json`, even while the server is stopped. When the agent calls one of those tools, the
gateway starts the server (if approved), forwards the call, and stops it again after 10 idle minutes. The cache is refreshed every
time the server runs, from the panel (Settings > Tool cache), with `toolbox_configure` `refresh_cache`, or with
`node toolbox.mjs --refresh-cache [names...]`.

The client kind is detected from the name the client sends in `initialize` (`codex` or `claude` in it); anything else uses no profile.

## Flow 2: an agent changes the configuration

```mermaid
sequenceDiagram
  participant Agent
  participant Gateway as toolbox_configure
  participant Ops as src/ops.mjs
  participant Human
  participant Panel
  Agent->>Gateway: add_server / update_server / import_server
  Gateway->>Ops: setServer(actor = agent)
  alt mode off
    Ops-->>Agent: refused
  else only autostart / idleMinutes changed (fingerprint unchanged)
    Ops->>Ops: save toolbox.json
    Ops-->>Agent: applied
  else fingerprint changes (launch, env/header names or values, description), mode propose
    Ops->>Ops: refuse if 20 proposals are already pending, else write proposals/<uuid>.json
    Ops-->>Agent: proposed (not in effect)
    Agent->>Gateway: open_panel
    Human->>Panel: Approvals tab: reads diff and full command line
    Panel->>Ops: approveProposal(id) only if rev matches what was shown
    Ops->>Ops: save toolbox.json + approvals.json (by: human), delete proposal
  else fingerprint changes, mode free
    Ops->>Ops: save toolbox.json + approvals.json (by: free-mode)
  end
```

`analyzeDefinition(def, current)` adds the warnings shown on each card: unpinned packages, shells, remote URLs, temp folders,
risky env names (`NODE_OPTIONS`, `PATH`, `PYTHON*`, `*_PROXY`, .NET profiler variables...), env values that are remote URLs, and,
for updates, which env/header values changed (names only) and whether the description changed.

Notes:

- `rev` is a hash of the proposal (id, action, name, full definition) computed when the panel loads it. If the proposal file
  changes before the click, the panel refuses the approval and shows the new version.
- `import_server` reads the full definition, secrets included, inside the gateway, and can take a `description` so the server
  and its description are approved together. The agent only sees the candidate list: command, cwd, key names, and args and url
  with secret-looking parts masked (`redactArgs` / `redactText` in `src/importer.mjs`, a heuristic). `view` masks them the same
  way. Descriptions of servers that are not approved are not passed to agents.
- Human-only operations (`approveProposal`, `rejectProposal`, `setAgentMode`, `setAdminEnabled`) are exported by `src/ops.mjs`
  but only the panel calls them; no agent tool reaches them.
- The panel can change description, autostart, idle time and profiles, and approve or reject proposals. It cannot edit how a
  server is launched. Saving a small edit never approves a definition that was not approved before (for example one edited by
  hand): it is saved and stays "not approved" until an agent proposes it and a human reads it.

### Panel security

The panel can approve programs that will run, so it is treated like an admin surface: it listens on 127.0.0.1 only, every `/api`
call needs the token (constant-time comparison), the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS
rebinding), POST bodies must be JSON and a present `Origin` must match, responses carry a strict Content-Security-Policy, and the
front end builds the page with DOM APIs only (no `innerHTML`). The token is passed once in the URL, kept in memory and session
storage, and removed from the address bar. It is also stored in `ui.json`, which any process of the same user can read; that is
the same trust boundary as the configuration files.

## Flow 3: an administrator command (Windows)

```mermaid
sequenceDiagram
  participant Agent
  participant Gateway as toolbox (src/admin.mjs)
  participant Pending as ProgramData\ToolboxAdmin\pending
  participant Task as scheduled task ToolboxAdmin
  participant Helper as admin-helper.ps1 (elevated)
  participant Human
  participant Results as ProgramData\ToolboxAdmin\results
  Agent->>Gateway: admin_run { command, reason, impact, worst_case, undo, writes }
  Gateway->>Gateway: admin.enabled? required fields? helper installed?
  Gateway->>Pending: write <uuid>.json (tmp + rename)
  Gateway->>Task: schtasks /run /tn ToolboxAdmin (again every 6 s until .seen)
  Task->>Helper: wscript helper-launch.vbs (resets env), powershell -NoProfile -File
  Helper->>Results: <uuid>.seen
  Helper->>Helper: read once (size cap), validate, rate limit, risk table, measure disks/CPU/RAM
  Helper->>Human: dialog: command, measured facts, known risks, agent's declared text
  alt Allow (click, after delay, mouse over window, tick box if risky)
    Helper->>Results: <uuid>.running, audit "allowed"
    Helper->>Helper: run from memory (-EncodedCommand or cmd /c), cwd System32, clean env, timeout, write watchdog
    Helper->>Results: <uuid>.json (exit code, output up to 20000 chars), audit "executed"
  else Deny / Esc / Enter / timeout / request withdrawn
    Helper->>Results: <uuid>.json (denied / expired / cancelled), audit
  end
  Gateway->>Results: poll every 500 ms
  Gateway-->>Agent: formatted result
```

Design points:

- **The helper never runs from a folder the agent can write.** The installer copies it to `Program Files`. The task does not
  launch PowerShell directly: it runs `helper-launch.vbs` with `wscript.exe`, a native host that removes known .NET injection
  variables (profiler hooks, startup hooks, `APPDOMAIN_MANAGER_*`, the main `COMPLUS_*` ones) and pins `SystemRoot`, `Path`,
  `PSModulePath`, `TEMP` and similar, because a task running as an interactive user inherits that user's environment, which the
  agent can change. No console window is created; the helper therefore shows its dialog with an explicit `ShowWindow` call
  (Windows ignores the first show request of a process started hidden). `conhost.exe --headless` was tried and rejected: under
  Task Scheduler it exits immediately and takes the helper with it.
- **The helper does not read `$env:`.** Paths come from Windows known folders. The command's child process gets an environment
  built from machine-level variables plus fixed values, and runs in `System32`.
- **The request is untrusted.** It is read once with a size cap measured on the open stream; the command is refused if it has
  hidden, bidirectional, look-alike-space or control characters or a lone carriage return. The command box wraps text, the end
  of the command is repeated on its own line, and padding (15+ spaces) or length (more than 8 lines or 600 characters) adds a
  warning. The agent's text is collapsed to single lines, truncated, and shown after the command and the measured facts, under
  a "declared, not verified" header. The client name is shown only if it is `Claude` or `Codex`.
- **Results are administrator-written.** Markers, results, rate-limit state and the audit log (JSON lines) live in `results`,
  which the agent's account can only read.
- **One request at a time**, in order of first sight by the helper's own clock. Requests waiting more than 5 minutes expire.
  Rate limit: 5 requests per minute; 3 denied or unanswered requests in a row trigger a 5-minute cooldown. Only an allowed command
  resets that count; a withdrawn request does not.
- **Cancellation:** if the agent's call is cancelled, the gateway deletes the request file and the open dialog closes itself.
  If the gateway gives up waiting while a command may still be running, it says so and points to `admin_result`.

The installer (`install-admin.ps1`) is started by a human from an elevated PowerShell; nothing in the toolbox or the panel starts
it. It prints the SHA-256 of the helper and of itself, to compare with `windows/admin/SHA256SUMS.txt` (generated by
`npm run hashes`, checked by a test) and with the values published in the release notes. It rebuilds both folders from scratch, ends with a self-test (starts the task and waits for the helper to report that it is
running),
sets their permissions with `icacls` (code folder: Administrators and SYSTEM full, Users read; data folder: Administrators and
SYSTEM full, the agent's account read; `pending`: the agent's account may create files), then deletes anything that appeared
inside them before the permissions were applied and checks that the owner of each folder is Administrators. Finally it registers
the task with `RunLevel Highest`. `-RunAsUser` and `-AgentUser` are meant to let the task and the agents run under different
accounts; that setup has not been validated end to end.
