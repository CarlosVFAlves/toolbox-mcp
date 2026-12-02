# Security policy and threat model

toolbox-mcp sits between AI agents and programs on your computer, and one optional feature (`admin_run`) lets an agent *ask* to
run a command as Windows administrator. This document says plainly what is protected, what is not, and how to run it safely.

## The short version

- toolbox-mcp is designed to protect you from **mistakes, over-eager agents and prompt injection** (an agent that read a hostile
  web page or file and was tricked into asking for something harmful).
- It is **not** designed to contain a **malicious program that already runs as your Windows user**. Such a program can read and
  write everything your user can, and, on an administrator account with default UAC settings, public UAC bypasses exist. Windows
  itself does not treat UAC as a security boundary.
- The administrator feature is **off by default**, **experimental**, and you enable it on purpose, at your own risk.
- For stronger isolation, run your agents under a **separate, standard (non-administrator) Windows account**. The installer has
  `-RunAsUser` / `-AgentUser` for that, but **that setup has not been validated end to end yet** (the agent account must be allowed
  to start the helper's scheduled task). Treat it as guidance, not as a tested guarantee.

## Trust model

| Actor | Trusted? | Notes |
| --- | --- | --- |
| You (the human at the keyboard) | Yes | Every approval is a human click: in the panel (new/changed servers) or in the elevated dialog (administrator commands). |
| The AI agent and everything it reads | **No** | It can be wrong, over-eager or manipulated by prompt injection. It runs as your Windows user. |
| Third-party MCP servers you add | **No more than any program you run** | The toolbox starts them with your privileges. Approve only what you recognise and pin versions. |
| Files in the toolbox data folder (`~/.toolbox`) | Partly | Same-user files: they are not tamper-proof against code running as you. |

## What each protection does and does not do

### Agent-driven configuration (`toolbox_configure`)

- An agent can only **propose** a new server or a change to a server. A proposal takes effect when a human approves it in the panel.
  The approval is pinned to a hash of **exactly what will run and what agents will be told**: command, args, cwd, url, the env and
  header names **and values** (as hashes), and the **description** (it is injected into every agent's instructions).
  If a proposal changes after you opened it, the panel refuses and asks you to review again.
- A server whose definition has no matching approval **cannot start**, including one added or changed by editing `toolbox.json`
  by hand (see the limit below: whoever can edit that file can also edit the approvals file). Descriptions of servers that are
  not approved are not passed to agents, and a small edit in the panel never approves an unapproved definition. Rotating an API
  key counts as a change and needs a new approval: that is deliberate, because a changed value can redirect a secret
  (`BASE_URL=...`) or change how code loads (`NODE_OPTIONS=...`). The panel shows only names, never values, and warns about
  risky variable names and values that point to remote hosts.
- Agent configuration has three modes (`off`, `propose` default, `free`). Only a human can change the mode or enable administrator
  access; neither is reachable through any agent tool. Autostart, idle time and always-visible profiles apply immediately; agents
  can also remove a server without approval, and are limited to 20 pending proposals.
- **Limit:** `approvals.json` and `toolbox.json` are ordinary files owned by the same user as the agent. A *malicious program* (or
  an agent that is allowed to write arbitrary files and is set on bypassing this) can edit both, or read the panel token in
  `ui.json`. The design stops mistakes and shallow prompt injection, not a determined attacker with your user's file access. Do
  not give an agent broad file-write permission in an unattended session if you care about this boundary.
- Secrets: env and header **values** are stored in `toolbox.json` in plain text (as MCP clients do in their own configs) and are never
  shown to agents or sent to the panel. Importing from other clients copies them inside the toolbox; the list shown to the agent masks
  values that look like secrets in arguments and URLs, but that masking is a heuristic. Referencing environment variables instead of
  storing values is on the roadmap.

### The control panel

- Local web server on `127.0.0.1` only, random port, random token, `Host`/`Origin` checks, strict Content-Security-Policy, no cookies.
- The panel can approve or reject proposals, flip switches and edit a server's description, autostart and idle time; it **cannot edit what a server runs**, and it
  has **no button that runs the administrator installer** (see below).
- **Limit:** another process of the same user can read `~/.toolbox/ui.json` (the token) and call the panel's API. That includes
  approving proposals and switching modes. This is the same trust boundary as the files above.

### Administrator access (`admin_run`, Windows only)

How it works: the agent writes a request file; an elevated scheduled task (the "helper") validates it, shows the **exact command**
in a dialog together with facts it measures itself, and runs it only if a person clicks Allow.

What is hardened:

- The helper is installed in `Program Files` (administrator-writable only). It never reads environment variables (the user-level
  environment can be changed by the agent without approval and the task would inherit it). The scheduled task starts it through
  a small script run by `wscript.exe` (a native program) that **resets known code-injection variables** (.NET profiler hooks, `APPDOMAIN_MANAGER_*`, `COMPLUS_*` essentials,
  startup hooks) and pins the system paths. That is a mitigation for known techniques, **not a guarantee** that the task's
  environment is clean. The command you approve runs in a hermetic environment built from the machine's settings, always in `System32`.
- The request file is **untrusted data**: size-capped (measured on the open stream), parsed defensively, the command refused if it
  contains hidden, bidi, look-alike-space or control characters or a lone carriage return, assistant-written text shown in separate
  labeled controls. The command box wraps text, and the end of the command is always shown on its own line, so padding cannot hide it.
- Markers, results, rate-limit state and the audit log live in a folder only administrators can write; the agent's user can only
  create request files. The audit log is one JSON object per line (text cannot forge extra lines).
- Enter and Esc **deny**. Allow needs a click, a delay, the mouse over the window and (when a risk is detected) a tick box. Clicks and
  keystrokes sent by programs of lower integrity cannot reach the elevated dialog (UIPI). Note: "the mouse must be over the window"
  is a convenience guard; any process can move the pointer, so it is not a security control by itself.
- Rate limit and cooldown after repeated denials or expiries (withdrawing requests does not reset the count); unanswered requests expire.
- A write watchdog aborts commands that write more than the declared limit or fill the system disk (it cannot see kernel-level actions).

What it does **not** do:

- It does not understand commands. The risk table is a **warning** based on text patterns and is easy to evade
  (`b^cdedit`, string concatenation, `Start-Process`...). **Read the command.**
- `admin.enabled` in `toolbox.json` is **not a security control**. It only shows or hides the tools. The real controls are that the helper
  is installed (a human, elevated action) and that every command needs a human click in the dialog.
- It does not stop a malicious same-account program: UAC auto-elevation bypasses, COM/DLL hijacks and similar techniques documented
  publicly are out of scope for a same-account design.
- The "declared impact" fields are written by the agent and are **not verified**. An agent can be wrong or dishonest.
- An approved command runs with the full power of an administrator.

A real incident that shaped the design: an agent asked for a kernel live dump described as "read-only". The human allowed it; the PC
froze for minutes and wrote 11 GB. The dialog showed the right command; the *explanation* was misleading. That is why the dialog now
shows measured facts and known risks separately from what the agent claims, and why the request requires an honest worst case.

## Installing the administrator helper safely

The installer runs elevated, so it is **never started from a button** and **an agent must not run it for you**.

1. Read `windows/admin/install-admin.ps1` and `admin-helper.ps1` (a few hundred lines each). Do not install a copy an agent modified.
2. Compare the SHA-256 of both files with `windows/admin/SHA256SUMS.txt` **and with the values published in the release notes of
   a release you trust** (a checkout an agent can edit can also edit its own SHA256SUMS).
3. Run `install-admin.ps1` yourself from an elevated PowerShell. It prints the helper's and its own SHA-256 and asks you to type YES.

Uninstall: `windows/admin/uninstall-admin.ps1`, elevated. The audit log is copied to your user folder first.

## Known limitations

- Windows-first: the tray, the administrator helper and the installer are Windows only. The gateway, panel and tests run on Node.js
  on other systems, but that is not a supported target yet.
- Only MCP **tools** pass through the toolbox. Resources, prompts, sampling and elicitation of child servers do not.
- Child servers get a minimal environment plus the `env` you configure (the user's full shell environment is not inherited).
- Codex cannot see tools added mid-response; use `profiles.codex.alwaysVisible` (cached) and set `tool_timeout_sec` generously.
- Tool names are shortened with a hash when too long; renaming a server changes its tool names (permissions that name tools must follow).
- The usage log and the tool cache are same-user files: they can be forged by a program running as you.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** (Security tab of the repository) instead of a public issue. Include steps to
reproduce, the Windows/Node versions and whether the administrator helper was installed. We aim to acknowledge within 7 days.
