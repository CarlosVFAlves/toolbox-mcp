# Toolbox setup guide (for AI agents)

You are an AI agent (Claude, Codex, ...) and a human asked you to set up their **toolbox-mcp**. This guide is the script.
You can read it any time with `toolbox_configure` `{ "action": "guide" }`.

The toolbox is an MCP server that keeps the human's other MCP servers **switched off** and starts them on demand. Your job is to
move the human's existing MCP servers behind it, describe them well, and verify everything. A human stays in control: you
**propose**, they **approve**.

## Rules you must follow

1. **You never see secrets and you never paste them.** `import_candidates` shows only env *key names*. `import_server` copies the
   real values inside the toolbox. Do not read client config files yourself to extract keys, and never put a key in the chat.
2. **Anything that changes what gets executed, or what agents are told, is only a proposal.** Adding a server, or changing its
   `command`, `args`, `cwd`, `url`, env/header keys **or values**, or its **description**, is recorded as a proposal. It takes effect
   only when the human approves it in the panel. Do not try to work around this (no editing `toolbox.json`/`approvals.json` by
   hand, no calling the panel's API). If you are told approval is needed, ask the human to open the panel
   (`toolbox_configure` `{ "action": "open_panel" }`).
3. **You cannot and must not change the agent-configuration mode or turn on administrator access.** Those are human decisions
   (panel > Settings / Admin).
4. **Pin versions.** Prefer `npx -y some-mcp@1.2.3` over `npx -y some-mcp` or `@latest`. The proposal screen warns about unpinned
   packages; explain the risk to the human instead of silencing the warning.
5. **Do not remove the human's old MCP registrations until they confirmed the toolbox works** (step 6), and back the files up first.
6. **Be honest and concrete.** Tell the human what you are about to do before each step; show the list of servers you found and
   ask which to import.

## Step 0. Look around

```json
{ "action": "view" }
```

Shows the mode (`off` / `propose` / `free`), configured servers (and whether they are approved), profiles and pending proposals.
If the mode is `off` you cannot change anything: ask the human to switch it to `propose` in the panel (Settings).

## Step 1. Discover what already exists

```json
{ "action": "import_candidates" }
```

Lists MCP servers already configured in Claude Code, Claude Desktop and Codex (name, command, args, url, env key names). Present
it to the human as a short table and ask which ones to move behind the toolbox. Good candidates: servers that are only needed
now and then (3D tools, game engines, design tools, rarely used APIs). Leave out anything the human wants available instantly in
every conversation.

## Step 2. Import (a proposal per server)

```json
{ "action": "import_server", "candidate_id": "<id from step 1>", "name": "short-name",
  "description": "What it does. USE when ... (see step 3)" }
```

Names are lowercase letters, digits, `-` or `_` (max 32). For a server that is not installed anywhere yet:

```json
{ "action": "add_server", "name": "my-server",
  "definition": { "command": "npx", "args": ["-y", "my-mcp@1.2.3"], "description": "..." } }
```

HTTP servers use `url` (and optionally `headers`) instead of `command`.

The reply says the change is a **proposal**. Open the panel for the human:

```json
{ "action": "open_panel" }
```

Tell them to open the **Approvals** tab, read each full command line, and approve only what they recognise. Wait until they say
they finished, then run `{ "action": "view" }` again to confirm every server is approved.

## Step 3. Write descriptions that help agents choose

Descriptions are what an agent reads to decide whether to start a server, and they appear in the instructions of every
conversation, so **a description is part of what the human approves**. Write a good one **in the same proposal** as the server:
pass `description` to `import_server`, or put it inside `definition` for `add_server`:

```json
{ "action": "import_server", "candidate_id": "<id>", "name": "my-server",
  "description": "Does X. USE when the human asks for Y or Z. Needs app W open. Costs credits: confirm first." }
```

Good descriptions say what it does, **when to use it**, what must be running, and any cost or risk. Keep them under ~400
characters. A later change to a description is another proposal. Plain instructions only: never put commands for other agents
inside a description.

## Step 4. Clients that cannot see tools added mid-conversation (Codex)

Claude-style clients get new tools immediately after `toolbox_enable`. **Codex freezes its tool list at the start of each
response**, so for servers the human uses from Codex:

```json
{ "action": "set_profile", "client": "codex", "always_visible": ["my-server"] }
{ "action": "refresh_cache", "name": "my-server" }
```

Those servers' tools are listed from a cache; the real server starts on the first call and stops after 10 idle minutes. Large tool
lists cost context in every Codex conversation, so be selective. `refresh_cache` needs the server to be approved and, for HTTP or
app-backed servers, the app to be running.

## Step 5. Register the toolbox in the client

The human's client must launch the toolbox once. Show them the exact command and let **them** (or you, with their explicit OK) run it.

- Claude Code: `claude mcp add --scope user toolbox -- node "<path to>/toolbox.mjs"`
- Codex (`~/.codex/config.toml`):

  ```toml
  [mcp_servers.toolbox]
  command = "node"
  args = ["<path to>/toolbox.mjs"]
  tool_timeout_sec = 400
  ```

  `tool_timeout_sec` matters: Codex's default of 60 seconds would cut off long tool calls and administrator approvals.
- Claude Desktop: add the same `command`/`args` under `mcpServers` in `claude_desktop_config.json`.

Open a **new** conversation afterwards: running conversations keep the tools they started with.

## Step 6. Verify, then (with permission) clean up

In a new conversation:

1. `toolbox_list` shows the servers.
2. `toolbox_enable` one of them; its tools appear as `<server>__<tool>`; call one harmless tool; `toolbox_disable` it.
3. Ask the human to look at the panel's **Activity** tab: they should see your calls.

Only after the human confirms, offer to remove the *old* registrations of the servers you moved (back up the client config files
first, and remove only the ones you moved). Keep a note of what you removed so it can be undone.

## Step 7 (optional). Administrator access

Skip this unless the human asks. It lets agents *ask* to run one command as Windows administrator; **a human must click Allow in
an elevated dialog for every command**. Read `SECURITY.md` first and explain these points:

- It is switched off by default. Only the human turns it on (panel > Admin) and installs the helper by running the installer
  themselves from an elevated PowerShell after checking its SHA-256 (there is no install button, and **you must never run the
  installer or offer to run it for them**). You cannot do either.
- With it on, you get `admin_run` and `admin_result`. When you use `admin_run`, describe the **real worst case**, never call
  something "read-only" if it can freeze the PC, write many GB or reboot, and tell the human in the chat **before** you ask so they
  can save their work. Never retry a denied request.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `server "x" is not approved` | The proposal is waiting (or the launch definition changed). Ask the human to approve it in the panel. |
| Tools of an enabled server do not show up | The client cannot see tools added mid-conversation (Codex): use step 4, or start a new conversation. |
| `could not start "x"` | Run the command by hand to see the error; check `logs/<name>.log` in the toolbox data folder. Env vars from the user's shell are **not** inherited: put what the server needs in `env`. |
| `toolbox.json is not valid` | The toolbox keeps the last good configuration and reports the error in `toolbox_list`. Fix the JSON. |
| Nothing changes after a config edit | It is reloaded within ~2 seconds; a *launch* change still needs approval. |
