// Mock of the toolbox panel API, for developing the UI without the real toolbox.
//   node ui/dev/mock-server.mjs 5177
//   http://127.0.0.1:5177/?t=dev                    full scenario (default)
//   http://127.0.0.1:5177/?t=dev&scenario=empty     fresh install
//   http://127.0.0.1:5177/?t=dev&scenario=many      34 servers, 12 conversations
//   http://127.0.0.1:5177/?t=dev&scenario=error     every API call fails with 500
//   http://127.0.0.1:5177/?t=dev&scenario=expired   every API call answers 401
//   http://127.0.0.1:5177/__fail?on=1               make the API fail (0 = recover), keeping the data
// Loading "/" with ?scenario= resets the data. The only valid token is "dev".
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.argv[2]) || 5177;
const TOKEN = 'dev';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

const MIN = 60_000;
const HOUR = 60 * MIN;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

let scenario = 'full';
let forceFail = false;
let data = build('full');
let ticks = 0;

// ---- data -------------------------------------------------------------------------

function build(name) {
  const now = Date.now();
  if (name === 'empty') {
    return {
      language: null, agentMode: 'propose', servers: [], profiles: { codex: { alwaysVisible: [] }, claude: { alwaysVisible: [] } },
      sessions: [], usage: [], proposals: [], admin: { enabled: false, installed: false, install: { command: 'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\tools\\toolbox-mcp\\windows\\admin\\install-admin.ps1"', installerSha256: '3f1d9c0a7b2e4d58a1c6e9b04f7a2d3e8c5b1a60d9e7f4c2b8a5d3e1f6c90b47', helperSha256: '9a4e1b7c2d6f08a3e5c1b9d7f2a4e6c8b0d3f5a7c9e1b2d4f6a8c0e2b4d6f819' }, pending: [], recent: [] },
    };
  }

  const base = [
    ['docs-search', 'Searches library documentation. USE when the user asks how an API works.', 'stdio', 'npx -y docs-mcp@2.4.1', 9],
    ['image-gen', 'Generates images from text prompts. Costs credits.', 'stdio', 'npx -y image-mcp@0.6.13 --api-key ********', 21],
    ['diagram-editor', 'Draws and edits diagrams (flowcharts, sequence diagrams) and exports them as images.', 'stdio', 'node C:\\tools\\diagrams\\server.js', 64],
    ['task-board', 'Kanban board: cards, columns and due dates.', 'stdio', 'node C:\\tools\\task-board\\mcp.mjs --home C:\\Users\\me\\.task-board', 33],
    ['db-explorer', 'Read-only SQL explorer for local databases.', 'stdio', 'C:\\tools\\db-explorer\\dbx.exe --mcp', 24],
    ['notes-vault', 'Searches and edits local markdown notes.', 'stdio', 'node C:\\code\\notes-vault\\mcp.mjs', null],
    ['design-app', 'Controls an open design application (layers, exports). Needs its plugin running.', 'stdio', 'uvx design-mcp', 17],
    ['game-engine', 'Game engine editor: scripts, scenes, playtest.', 'stdio', 'C:\\tools\\engine\\engine-mcp.exe', 12],
    ['remote-docs', 'Hosted documentation search for the team.', 'http', 'https://docs.example.com/mcp (token ********)', 5],
    ['flaky', 'Always fails to start. Used to try the inline error.', 'stdio', 'node ./does-not-exist.js', null],
    ['an-extremely-long-server-name-that-keeps-going-and-going-to-test-ellipsis', 'A very long description that will not fit on a single line, and goes on and on so we can check the ellipsis and the tooltip with the full text in the matrix.', 'stdio', 'node ./long.js', 3],
  ];
  const extra = name === 'many'
    ? Array.from({ length: 23 }, (_, i) => [`server-${String(i + 1).padStart(2, '0')}`, `Generated server number ${i + 1}.`, i % 4 === 0 ? 'http' : 'stdio', `node ./gen-${i + 1}.js`, i % 5 === 0 ? null : 3 + i])
    : [];
  const servers = [...base, ...extra].map(([n, description, kind, target, toolCount], i) => ({
    name: n, description, kind, target, autostart: i === 0, idleMinutes: i % 3 === 0 ? 30 : 0, toolCount,
    lastUsed: i < 6 ? now - (i * 7 + 1) * MIN : null, callsToday: i < 6 ? 40 - i * 6 : 0, totalCalls: i < 6 ? 900 - i * 120 : 0,
  }));

  const mk = (pid, client, version, cwd, ageMin, running) => ({
    pid, client, version, cwd, startedAt: now - ageMin * MIN, lastActivity: now - Math.min(ageMin, 2) * 1000 * 20, calls: ageMin * 2, adminPending: false,
    servers: Object.fromEntries(servers.map((s) => [s.name, running.includes(s.name)])),
  });
  const sessions = [
    mk(4120, 'Claude', '2.1.330', 'C:\\Users\\me\\code\\web-app', 190, ['docs-search', 'task-board']),
    mk(7788, 'Codex', '0.9.2', 'C:\\Users\\me\\code\\toolbox-mcp', 42, ['image-gen']),
    mk(9012, 'Claude', '2.1.330', 'D:\\work\\a-very\\deeply\\nested\\folder\\structure\\with-a-long-project-name-here', 8, []),
  ];
  if (name === 'many') {
    for (let i = 0; i < 9; i++) sessions.push(mk(9100 + i, i % 2 ? 'Codex' : 'Claude', '1.0.0', `C:\\projects\\app-${i + 1}`, 5 + i * 11, [servers[i % 8].name]));
  }
  sessions[1].adminPending = true;

  const usage = [];
  const kinds = ['call', 'call', 'call', 'call', 'enabled', 'disabled', 'call', 'admin'];
  for (let i = 0; i < 70; i++) {
    const ses = sessions[i % 3];
    const srv = servers[i % 6];
    const type = kinds[i % kinds.length];
    usage.push({
      ts: now - (i * 7 + 2) * MIN - i * 1000 * 13 - (i > 45 ? 14 * HOUR : 0), pid: ses.pid, client: ses.client, type,
      server: type === 'admin' ? null : srv.name, tool: type === 'call' ? pick(['list_projects', 'get_page', 'render', 'search', 'create_item']) : null,
      ms: type === 'call' ? 60 + Math.floor(Math.random() * 900) : null, ok: type === 'call' ? i % 9 !== 4 : null,
      detail: type === 'admin' ? 'asked to run: Get-Service foo' : null,
    });
  }

  const proposals = [
    {
      id: randomUUID(), createdAt: now - 3 * MIN, client: 'Claude', action: 'add', name: 'docs-search',
      description: 'Search library documentation from the editor.', current: null,
      proposed: { kind: 'stdio', command: 'npx', args: ['-y', '@example/docs-mcp'], url: null, cwd: null, envKeys: ['DOCS_API_KEY'] },
      warnings: ['uses npx without a pinned version: whatever is newest will run'],
    },
    {
      id: randomUUID(), createdAt: now - 11 * MIN, client: 'Codex', action: 'update', name: 'task-board',
      description: 'Kanban board: cards, columns and due dates.',
      current: { kind: 'stdio', command: 'node', args: ['C:\\tools\\task-board\\mcp.mjs'], url: null, cwd: null, envKeys: ['TASK_BOARD_HOME'] },
      proposed: { kind: 'stdio', command: 'node', args: ['C:\\tools\\task-board\\mcp.mjs', '--port', '4521', '--allow-write', '--data-dir', 'C:\\Users\\me\\Documents\\My Boards\\the very long folder name\\with\\many\\levels\\to\\test\\scrolling\\of\\the\\command\\block'], url: null, cwd: 'C:\\tools\\task-board', envKeys: ['TASK_BOARD_HOME', 'TASK_BOARD_TOKEN'] },
      warnings: ['adds the argument --allow-write, which lets the server modify files', 'adds a new environment variable name: TASK_BOARD_TOKEN'],
    },
    {
      id: randomUUID(), createdAt: now - 25 * MIN, client: 'Claude', action: 'add', name: 'remote-notes',
      description: 'Team notes hosted on a remote server.', current: null,
      proposed: { kind: 'http', command: null, args: [], url: 'https://notes.example.com/mcp', cwd: null, envKeys: ['NOTES_TOKEN'] },
      warnings: ['connects to a host outside this computer'],
    },
  ];

  return {
    language: null, agentMode: 'propose', servers,
    profiles: { codex: { alwaysVisible: ['docs-search'] }, claude: { alwaysVisible: [] } },
    sessions, usage, proposals,
    admin: {
      enabled: true, installed: false, install: { command: 'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\tools\\toolbox-mcp\\windows\\admin\\install-admin.ps1"', installerSha256: '3f1d9c0a7b2e4d58a1c6e9b04f7a2d3e8c5b1a60d9e7f4c2b8a5d3e1f6c90b47', helperSha256: '9a4e1b7c2d6f08a3e5c1b9d7f2a4e6c8b0d3f5a7c9e1b2d4f6a8c0e2b4d6f819' },
      pending: [{ id: randomUUID(), hash: 'ab12cd34', client: 'Codex', summary: 'Get-Service foo | Restart-Service -Force', createdAt: now - 50_000 }],
      recent: [
        { id: randomUUID(), hash: '9f31aa07', decision: 'permitted', exitCode: 0, aborted: null, client: 'Claude', summary: 'netsh advfirewall show allprofiles', when: now - 2 * HOUR },
        { id: randomUUID(), hash: '51c0de88', decision: 'denied', exitCode: null, aborted: null, client: 'Codex', summary: 'Remove-Item C:\\Windows\\Temp\\* -Recurse', when: now - 5 * HOUR },
        { id: randomUUID(), hash: '0badf00d', decision: 'expired', exitCode: null, aborted: 'nobody answered in 120 s', client: 'Claude', summary: 'sc config foo start= auto', when: now - 26 * HOUR },
        { id: randomUUID(), hash: '77aa21e0', decision: 'permitted', exitCode: 1, aborted: null, client: 'Claude', summary: 'choco upgrade nodejs -y', when: now - 27 * HOUR },
      ],
    },
  };
}

function logEvent(session, type, server = null, extra = {}) {
  data.usage.unshift({ ts: Date.now(), pid: session.pid, client: session.client, type, server, tool: null, ms: null, ok: null, detail: null, ...extra });
  data.usage.length = Math.min(data.usage.length, 300);
}

/** Things that change by themselves, so the panel can be seen updating. */
function tick() {
  ticks++;
  if (scenario === 'empty') return;
  const pairs = data.sessions.flatMap((s) => Object.entries(s.servers).filter(([, on]) => on).map(([name]) => [s, data.servers.find((x) => x.name === name)]));
  if (pairs.length && ticks % 2 === 0) {
    const [session, server] = pick(pairs);
    const ok = Math.random() > 0.1;
    session.calls++; session.lastActivity = Date.now();
    server.callsToday++; server.totalCalls++; server.lastUsed = Date.now();
    logEvent(session, 'call', server.name, { tool: pick(['list_projects', 'get_page', 'render', 'search']), ms: 40 + Math.floor(Math.random() * 600), ok });
  }
  // a Codex conversation comes and goes every ~30 s
  if (ticks % 15 === 0) {
    const index = data.sessions.findIndex((s) => s.pid === 5555);
    if (index >= 0) { logEvent(data.sessions[index], 'disconnected'); data.sessions.splice(index, 1); }
    else {
      const session = { pid: 5555, client: 'Codex', version: '0.9.2', cwd: 'C:\\Users\\me\\code\\sandbox', startedAt: Date.now(), lastActivity: Date.now(), calls: 0, adminPending: false, servers: Object.fromEntries(data.servers.map((s) => [s.name, false])) };
      data.sessions.push(session);
      logEvent(session, 'connected');
    }
  }
  // the pending admin request expires after ~45 s, a new one shows up later
  if (ticks === 22 && data.admin.pending.length) {
    const p = data.admin.pending.shift();
    data.admin.recent.unshift({ ...p, decision: 'expired', exitCode: null, aborted: 'nobody answered in 120 s', when: Date.now() });
  }
  if (ticks === 50) {
    data.admin.pending.push({ id: randomUUID(), hash: 'c0ffee12', client: 'Claude', summary: 'Set-Service -Name Spooler -StartupType Manual', createdAt: Date.now() });
  }
}
setInterval(tick, 2000);

// ---- API ------------------------------------------------------------------------------

const ok = () => ({ ok: true });
const fail = (error) => ({ ok: false, error });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const findServer = (name) => data.servers.find((s) => s.name === name);

const posts = {
  async '/api/session/server'({ pid, name, enabled }) {
    const session = data.sessions.find((s) => s.pid === pid);
    if (!session) return fail('That conversation is no longer connected.');
    if (!findServer(name)) return fail(`Unknown server "${name}".`);
    await wait(250);
    if (name === 'flaky' && enabled) return fail('Could not start flaky: command not found (node ./does-not-exist.js).');
    session.servers[name] = !!enabled;
    logEvent(session, enabled ? 'enabled' : 'disabled', name);
    return ok();
  },
  async '/api/profile'({ client, alwaysVisible }) {
    if (!data.profiles[client]) return fail('Unknown client.');
    data.profiles[client].alwaysVisible = alwaysVisible.filter((n) => findServer(n));
    return ok();
  },
  async '/api/server'({ name, ...fields }) {
    const server = findServer(name);
    if (!server) return fail(`Unknown server "${name}".`);
    for (const key of ['autostart', 'idleMinutes', 'description']) if (key in fields) server[key] = fields[key];
    return ok();
  },
  async '/api/admin'({ enabled }) { data.admin.enabled = !!enabled; return ok(); },
  async '/api/agent-config'({ mode }) {
    if (!['off', 'propose', 'free'].includes(mode)) return fail('Unknown mode.');
    data.agentMode = mode;
    return ok();
  },
  async '/api/cache/refresh'({ name }) {
    const server = findServer(name);
    if (!server) return fail(`Unknown server "${name}".`);
    await wait(900);
    if (name === 'flaky') return fail('Could not start flaky to read its tools.');
    server.toolCount = (server.toolCount ?? 10) + 1;
    return ok();
  },
  async '/api/language'({ language }) { data.language = language; return ok(); },
  async '/api/proposal'({ id, decision }) {
    const index = data.proposals.findIndex((p) => p.id === id);
    if (index < 0) return fail('This proposal no longer exists.');
    if (!['approve', 'reject'].includes(decision)) return fail('Unknown decision.');
    await wait(300);
    const [proposal] = data.proposals.splice(index, 1);
    if (decision === 'approve' && proposal.action === 'add') {
      data.servers.push({ name: proposal.name, description: proposal.description, kind: proposal.proposed.kind, target: `${proposal.proposed.command ?? proposal.proposed.url} …`, autostart: false, idleMinutes: 0, toolCount: null, lastUsed: null, callsToday: 0, totalCalls: 0 });
      data.sessions.forEach((s) => { s.servers[proposal.name] = false; });
    }
    return ok();
  },
};

function stateJson() {
  const now = Date.now();
  return {
    version: '0.2.0', now, language: data.language, agentConfig: { mode: data.agentMode },
    servers: data.servers, profiles: data.profiles, sessions: data.sessions, proposals: data.proposals,
    admin: data.admin, usage: data.usage,
  };
}

async function handleApi(req, res, url) {
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  if (scenario === 'expired' || req.headers['x-toolbox-token'] !== TOKEN) return send(401, fail('unauthorized'));
  if (scenario === 'error' || forceFail) return send(500, fail('internal error (mock)'));
  if (req.method === 'GET' && url.pathname === '/api/state') return send(200, stateJson());
  const handler = req.method === 'POST' && posts[url.pathname];
  if (!handler) return send(404, fail('not found'));
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    return send(200, await handler(JSON.parse(body || '{}')));
  } catch (e) {
    return send(400, fail(`bad request: ${e.message}`));
  }
}

// ---- static files -------------------------------------------------------------------------

async function handleStatic(res, url) {
  const wanted = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.join(PUBLIC_DIR, path.normalize(wanted));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/__fail') { forceFail = url.searchParams.get('on') === '1'; res.writeHead(200); return res.end(`fail=${forceFail}`); }
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  if (url.pathname === '/' && url.searchParams.get('scenario')) {
    scenario = url.searchParams.get('scenario');
    forceFail = false; ticks = 0; data = build(scenario);
  }
  return handleStatic(res, url);
}).listen(PORT, '127.0.0.1', () => console.log(`toolbox panel mock on http://127.0.0.1:${PORT}/?t=${TOKEN}  (scenario: ${scenario})`));
