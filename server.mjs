// Hermes Chat — a ChatGPT-style web UI on top of the Hermes API server.
// Zero dependencies: Node >= 20 (uses built-in fetch, streams, crypto).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { convertAseprite } from './pets.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));

// ---------- config ----------
function loadEnvFile(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      out[m[1]] = v;
    }
  } catch { /* missing file is fine */ }
  return out;
}

const env = { ...loadEnvFile(path.join(APP_DIR, '.env')), ...process.env };
const HERMES_ENV_FILE = env.HERMES_ENV_FILE || path.join(os.homedir(), '.hermes', '.env');
const hermesEnv = loadEnvFile(HERMES_ENV_FILE);

const CFG = {
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 9120),
  hermesUrl: (env.HERMES_URL || `http://${hermesEnv.API_SERVER_HOST || '127.0.0.1'}:${hermesEnv.API_SERVER_PORT || 8642}`).replace(/\/+$/, ''),
  hermesKey: env.HERMES_API_KEY || hermesEnv.API_SERVER_KEY || '',
  password: env.APP_PASSWORD || '',
  inspectFile: env.HERMES_INSPECT_FILE || '',
  // HTTPS: PEM certificate (leaf + intermediates) and key. Both set = serve HTTPS on PORT.
  tlsCert: env.TLS_CERT_FILE || '',
  tlsKey: env.TLS_KEY_FILE || '',
  dataDir: path.resolve(APP_DIR, env.DATA_DIR || 'data'),
  maxUploadBytes: Number(env.MAX_UPLOAD_MB || 200) * 1024 * 1024,
  // Language Hermes should answer in (e.g. "Traditional Chinese (繁體中文, Taiwan usage)"); empty = follow the user.
  replyLanguage: (env.REPLY_LANGUAGE || '').trim(),
  // Tag for sessions created through /v1/chat/completions by another client (e.g. a voice assistant); empty = no tag.
  chatCompletionsLabel: (env.CHAT_COMPLETIONS_LABEL || '').trim(),
};
CFG.workspace = path.join(CFG.dataDir, 'workspace');
// Extra roots the browser may download from (besides the workspace). Paths with a
// dot-segment (.ssh, .hermes/.env, ...) are always refused.
CFG.downloadRoots = [CFG.workspace, ...(env.DOWNLOAD_ROOTS ?? `${os.homedir()}:/tmp`).split(':').filter(Boolean)]
  .map((p) => path.resolve(p));

if (!CFG.hermesKey) {
  console.error('[hermes-chat] No Hermes API key: set HERMES_API_KEY or API_SERVER_KEY in', HERMES_ENV_FILE);
  process.exit(1);
}
fs.mkdirSync(CFG.workspace, { recursive: true });

// ---------- Hermes dashboard client (MCP / skills management) ----------
// The API server has no MCP/skills write endpoints; the dashboard does. Auth, in order:
//   DASHBOARD_TOKEN / DASHBOARD_TOKEN_FILE  -> deployment session token (HERMES_DASHBOARD_SESSION_TOKEN)
//   DASHBOARD_USER + DASHBOARD_PASSWORD     -> basic_auth password login, cookie session
const DASH = {
  url: (env.DASHBOARD_URL || `http://${hermesEnv.API_SERVER_HOST || '127.0.0.1'}:9119`).replace(/\/+$/, ''),
  token: env.DASHBOARD_TOKEN || '',
  tokenFile: env.DASHBOARD_TOKEN_FILE || '',
  user: env.DASHBOARD_USER || '',
  pass: env.DASHBOARD_PASSWORD || '',
  cookies: new Map(),
  loggingIn: null,
};
function dashToken() {
  if (DASH.token) return DASH.token;
  if (DASH.tokenFile) { try { return fs.readFileSync(DASH.tokenFile, 'utf8').trim(); } catch { return ''; } }
  return '';
}
function dashMode() { return dashToken() ? 'token' : DASH.user && DASH.pass ? 'password' : ''; }
function absorbCookies(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair, ...attrs] = c.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
    const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || !value;
    if (expired) DASH.cookies.delete(name); else DASH.cookies.set(name, value);
  }
}
async function dashLogin() {
  if (!DASH.loggingIn) {
    DASH.loggingIn = (async () => {
      DASH.cookies.clear();
      const r = await fetch(`${DASH.url}/auth/password-login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: DASH.url },
        body: JSON.stringify({ provider: 'basic', username: DASH.user, password: DASH.pass, next: '/' }),
      });
      absorbCookies(r);
      if (!r.ok) throw Object.assign(new Error(`Dashboard login failed (HTTP ${r.status})`), { status: 502 });
    })().finally(() => { DASH.loggingIn = null; });
  }
  return DASH.loggingIn;
}
async function dashFetch(pathAndQuery, { method = 'GET', body } = {}, retried = false) {
  const mode = dashMode();
  if (!mode) throw Object.assign(new Error('Dashboard access is not configured'), { status: 503 });
  const headers = { Accept: 'application/json', Origin: DASH.url };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (mode === 'token') headers.Authorization = `Bearer ${dashToken()}`;
  else {
    if (!DASH.cookies.size) await dashLogin();
    headers.Cookie = [...DASH.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  const r = await fetch(DASH.url + pathAndQuery, { method, headers, body, redirect: 'manual' });
  absorbCookies(r);
  if (mode === 'password' && r.status === 401 && !retried) {
    DASH.cookies.clear();
    return dashFetch(pathAndQuery, { method, body }, true);
  }
  return r;
}
// Only these dashboard routes are reachable through Hermes Chat.
const DASH_ROUTES = [
  ['GET', /^\/api\/mcp\/servers$/], ['POST', /^\/api\/mcp\/servers$/],
  ['DELETE', /^\/api\/mcp\/servers\/[^/]+$/], ['POST', /^\/api\/mcp\/servers\/[^/]+\/(test|auth)$/],
  ['PUT', /^\/api\/mcp\/servers\/[^/]+\/enabled$/],
  ['GET', /^\/api\/mcp\/oauth\/flows\/[^/]+$/], ['DELETE', /^\/api\/mcp\/oauth\/flows\/[^/]+$/],
  ['GET', /^\/api\/mcp\/oauth\/callback\/[^/]+$/],  // hand-off of a pasted loopback redirect
  ['GET', /^\/api\/mcp\/catalog$/], ['POST', /^\/api\/mcp\/catalog\/install$/],
  ['GET', /^\/api\/skills$/], ['POST', /^\/api\/skills$/], ['GET', /^\/api\/skills\/content$/],
  ['PUT', /^\/api\/skills\/(content|toggle|lock)$/],
  ['GET', /^\/api\/skills\/hub\/(search|preview|scan|updates|sources)$/],
  ['POST', /^\/api\/skills\/hub\/(install|uninstall|update)$/],
  ['GET', /^\/api\/actions\/[A-Za-z0-9_.-]+\/status$/],
  ['POST', /^\/api\/gateway\/restart$/],
  ['GET', /^\/api\/tools\/toolsets$/],
  // model settings
  ['GET', /^\/api\/model\/(info|options|auxiliary)$/], ['POST', /^\/api\/model\/set$/],
  ['POST', /^\/api\/providers\/validate$/],
  ['PUT', /^\/api\/env$/], ['DELETE', /^\/api\/env$/],  // provider API keys only, see providerKeyGuard
];

// Writes to the Hermes .env through the dashboard are limited to provider API-key variables
// that Hermes itself declares (key_env of an api_key provider), so this UI can never touch
// API_SERVER_KEY, gateway tokens or anything else in that file.
async function providerKeyGuard(rawBody) {
  let key = '';
  try { key = String(JSON.parse(rawBody || '{}').key || ''); } catch { return 'Invalid JSON'; }
  if (!/^[A-Z][A-Z0-9_]{1,80}$/.test(key)) return 'Invalid key name';
  let allowed;
  try {
    const r = await fetch(`${CFG.hermesUrl}/api/model/options`, { headers: hermesHeaders() });
    const d = await r.json();
    allowed = new Set((d.providers || []).filter((p) => p.auth_type === 'api_key' && p.key_env).map((p) => p.key_env));
    for (const p of d.providers || []) if (p.authenticated && p.key_env) allowed.add(p.key_env);
  } catch { return 'Could not load the provider list from Hermes'; }
  return allowed.has(key) ? '' : `${key} is not a provider API key and cannot be changed here`;
}

// ---------- helpers ----------
const SESSION_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.:-]{1,200}$/;
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': isBuf || typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(data);
}

async function readBody(req, limit = 32 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

const projectsRoot = path.join(CFG.workspace, 'projects');
const linksRoot = path.join(CFG.dataDir, 'session-projects');
fs.mkdirSync(projectsRoot, { recursive: true });
fs.mkdirSync(linksRoot, { recursive: true });
const PROJECT_ID_RE = /^[a-f0-9]{32}$/;
const petsRoot = path.join(CFG.dataDir, 'pets');
fs.mkdirSync(petsRoot, { recursive: true });
const PET_ID_RE = /^c_[a-f0-9]{16}$/;
const petSettingsFile = path.join(petsRoot, 'settings.json');
function petDir(id) {
  if (!PET_ID_RE.test(id || '')) throw Object.assign(new Error('bad pet id'), { status: 400 });
  const dir = path.join(petsRoot, id);
  if (!fs.existsSync(path.join(dir, 'meta.json')) || fs.existsSync(path.join(dir, '.deleted'))) throw Object.assign(new Error('pet not found'), { status: 404 });
  return dir;
}
function listPets() {
  const out = [];
  for (const id of fs.readdirSync(petsRoot)) {
    if (!PET_ID_RE.test(id) || fs.existsSync(path.join(petsRoot, id, '.deleted'))) continue;
    try { out.push(JSON.parse(fs.readFileSync(path.join(petsRoot, id, 'meta.json'), 'utf8'))); } catch {}
  }
  return out.sort((a, b) => a.created - b.created);
}
function petSettings() {
  try { const s = JSON.parse(fs.readFileSync(petSettingsFile, 'utf8')); return { hidden: Array.isArray(s.hidden) ? s.hidden : [] }; } catch { return { hidden: [] }; }
}
const petName = (v) => typeof v === 'string' && v.trim() && v.trim().length <= 40 ? v.trim() : null;
function writePet(dir, meta, buf) {
  let r;
  try { r = convertAseprite(buf); } catch (e) { throw Object.assign(new Error(e.status ? e.message : '無法解析 Aseprite 檔案：' + e.message), { status: 400 }); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'source.aseprite'), buf);
  fs.writeFileSync(path.join(dir, 'idle.gif'), r.gif);
  fs.writeFileSync(path.join(dir, 'still.png'), r.png);
  const out = { ...meta, width: r.width, height: r.height, frames: r.frames, updated: Date.now() };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(out));
  return out;
}
function projectDir(id) {
  if (!PROJECT_ID_RE.test(id || '')) throw Object.assign(new Error('bad project id'), { status: 400 });
  return path.join(projectsRoot, id);
}
function readProject(id) {
  const dir = projectDir(id);
  try {
    if (fs.lstatSync(dir).isSymbolicLink() || ['project.json', 'AGENTS.md'].some((file) => fs.lstatSync(path.join(dir, file)).isSymbolicLink())) throw Object.assign(new Error('unsafe project storage'), { status: 403 });
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
    return { ...data, instructions: fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), path: dir };
  } catch (e) { if (e.code === 'ENOENT') throw Object.assign(new Error('project not found'), { status: 404 }); throw e; }
}
function projectDeleted(id) { return fs.existsSync(path.join(projectDir(id), '.deleted')); }
function activeProject(id) {
  const project = readProject(id);
  if (projectDeleted(id)) throw Object.assign(new Error('project not found'), { status: 404 });
  return project;
}
function ensureDefaultProject() {
  for (const id of fs.readdirSync(projectsRoot)) {
    if (!PROJECT_ID_RE.test(id) || projectDeleted(id)) continue;
    try { if (readProject(id).default === true) return id; } catch {}
  }
  const id = crypto.randomBytes(16).toString('hex'), dir = projectDir(id);
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'AGENTS.md'), '');
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ id, name: '日常', default: true, skills: [], mcps: [] }));
  return id;
}
const DEFAULT_PROJECT = ensureDefaultProject();
const projectOrderFile = path.join(CFG.dataDir, 'project-order.json');
function listProjects() {
  let order = [];
  try { const saved = JSON.parse(fs.readFileSync(projectOrderFile, 'utf8')); if (Array.isArray(saved)) order = saved; } catch {}
  const rank = (p) => p.default === true ? -1 : order.includes(p.id) ? order.indexOf(p.id) : order.length;
  const projects = fs.readdirSync(projectsRoot).filter((id) => PROJECT_ID_RE.test(id) && !projectDeleted(id)).map(readProject);
  return projects.map((p, i) => [p, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || (a[0].created || 0) - (b[0].created || 0) || a[1] - b[1]).map(([p]) => p);
}
function linkFile(id) { return path.join(linksRoot, crypto.createHash('sha256').update(id).digest('hex') + '.json'); }
function sessionLink(id) {
  try { const link = JSON.parse(fs.readFileSync(linkFile(id), 'utf8')); return link.sessionId === id ? link : {}; }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}
function sessionProject(id) { const project = sessionLink(id).projectId; return PROJECT_ID_RE.test(project || '') && !projectDeleted(project) ? project : DEFAULT_PROJECT; }
function legacyBase(id) { return path.join(CFG.workspace, id.replace(/[^A-Za-z0-9_.-]/g, '_')); }
function sessionDirs(sessionId) {
  const projectId = sessionProject(sessionId);
  // The projects directory itself is reserved, but its old uploads/outputs remain readable.
  const base = projectId ? readProject(projectId).path : sessionId === 'projects' ? path.join(CFG.workspace, 'session-' + crypto.createHash('sha256').update(sessionId).digest('hex')) : legacyBase(sessionId);
  return { base, uploads: path.join(base, 'uploads'), outputs: path.join(base, 'outputs') };
}
function fileBases(id) {
  const link = sessionLink(id);
  return [...new Set([sessionDirs(id).base, legacyBase(id), ...(PROJECT_ID_RE.test(link.projectId || '') && projectDeleted(link.projectId) ? [projectDir(link.projectId)] : []), ...(Array.isArray(link.priorProjects) ? link.priorProjects.filter(p => PROJECT_ID_RE.test(p)).map(projectDir) : [])])];
}

async function ensureWorkspaceDir(dir, base) {
  await fsp.mkdir(dir, { recursive: true });
  const realBase = await fsp.realpath(base), realDir = await fsp.realpath(dir);
  const workspace = await fsp.realpath(CFG.workspace);
  if (realBase !== path.join(workspace, path.relative(CFG.workspace, base)) || !realBase.startsWith(workspace + path.sep) || !realDir.startsWith(realBase + path.sep)) throw Object.assign(new Error('unsafe workspace directory'), { status: 403 });
}

function safeFileName(name) {
  let n = String(name || 'file').normalize('NFC').replace(/[\/\\\0]/g, '_').replace(/[\x00-\x1f]/g, '').trim();
  n = n.replace(/^\.+/, '_');
  if (!n) n = 'file';
  if (Buffer.byteLength(n) > 200) {
    const ext = path.extname(n).slice(0, 20);
    n = n.slice(0, 120) + ext;
  }
  return n;
}

async function openUnique(dir, name) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 0; ; i++) {
    const target = path.join(dir, i ? `${stem} (${i})${ext}` : name);
    try { return { target, handle: await fsp.open(target, 'wx') }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

function isDownloadAllowed(p) {
  const resolved = path.resolve(p);
  const relative = path.relative(CFG.workspace, resolved).split(path.sep);
  const legacyHidden = relative.length >= 3 && relative[0].startsWith('.') && SESSION_ID_RE.test(relative[0]) && ['uploads', 'outputs'].includes(relative[1]) && !relative.slice(1).some(seg => seg.startsWith('.'));
  return CFG.downloadRoots.some((root) => {
    if (resolved !== root && !resolved.startsWith(root + path.sep)) return false;
    return (root === CFG.workspace && legacyHidden) || !path.relative(root, resolved).split(path.sep).some(seg => seg.startsWith('.') && seg.length > 1);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.zip': 'application/zip', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2',
};
const mimeOf = (p) => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';

// ---------- auth ----------
const COOKIE = 'hermes_chat';
const authToken = CFG.password
  ? crypto.createHmac('sha256', CFG.password).update('hermes-chat-v1').digest('hex')
  : '';

function isAuthed(req) {
  if (!CFG.password) return true;
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((c) => {
    const i = c.indexOf('=');
    return [c.slice(0, i).trim(), c.slice(i + 1).trim()];
  }));
  const got = Buffer.from(cookies[COOKIE] || '');
  const want = Buffer.from(authToken);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---------- Hermes proxy ----------
function hermesHeaders(extra = {}) {
  return { Authorization: `Bearer ${CFG.hermesKey}`, ...extra };
}

const runKeepers = new Map();
const RUN_TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const KEEPER_MAX_MS = 24 * 60 * 60 * 1000;
function keepRun(runId) {
  if (runKeepers.has(runId)) return;
  const ac = new AbortController();
  runKeepers.set(runId, ac);
  (async () => {
    const started = Date.now();
    let seq = -1;
    while (!ac.signal.aborted && Date.now() - started < KEEPER_MAX_MS) {
      let closed = false;
      try {
        const r = await fetch(`${CFG.hermesUrl}/v1/runs/${runId}/events?last_seq=${seq}`, { headers: hermesHeaders(), signal: ac.signal });
        if (r.status === 404) break;
        if (r.ok && r.body) {
          const decoder = new TextDecoder();
          let buf = '';
          for await (const chunk of r.body) {
            buf += decoder.decode(chunk, { stream: true });
            const lines = buf.split('\n'); buf = lines.pop();
            for (const line of lines) {
              const id = line.match(/^id:\s*(\d+)/);
              if (id) seq = Math.max(seq, Number(id[1]));
              if (line.startsWith(': stream closed')) closed = true;
            }
          }
        }
      } catch {}
      if (closed || ac.signal.aborted) break;
      try {
        const s = await fetch(`${CFG.hermesUrl}/v1/runs/${runId}`, { headers: hermesHeaders(), signal: ac.signal });
        if (s.status === 404 || (s.ok && RUN_TERMINAL.has((await s.json()).status))) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 3000));
    }
  })().finally(() => { if (runKeepers.get(runId) === ac) runKeepers.delete(runId); });
}

async function proxy(req, res, upstreamPath, { body, method } = {}) {
  const init = { method: method || req.method, headers: hermesHeaders() };
  if (body !== undefined) {
    init.body = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  } else if (!['GET', 'HEAD', 'DELETE'].includes(init.method)) {
    init.body = await readBody(req);
    init.headers['Content-Type'] = 'application/json';
  }
  const ac = new AbortController();
  if (!(upstreamPath === '/v1/runs' && init.method === 'POST')) {
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    init.signal = ac.signal;
  }
  if (upstreamPath === '/v1/runs' && req.headers['idempotency-key']) init.headers['Idempotency-Key'] = req.headers['idempotency-key'];
  let up;
  try {
    up = await fetch(CFG.hermesUrl + upstreamPath, init);
  } catch (e) {
    if (ac.signal.aborted) return;
    return send(res, 502, { error: { message: `Cannot reach Hermes at ${CFG.hermesUrl}: ${e.message}` } });
  }
  const headers = { 'Content-Type': up.headers.get('content-type') || 'application/json' };
  const isSse = headers['Content-Type'].includes('text/event-stream');
  if (isSse) Object.assign(headers, { 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  res.writeHead(up.status, headers);
  if (!up.body) return res.end();
  try {
    await pipeline(Readable.fromWeb(up.body), res);
  } catch { /* client went away */ }
}

// Resolve a pending command approval. When the gateway runs with a session authority, Hermes
// only accepts exactly {request_id, execution_generation, choice}, where request_id is the
// pending prompt's id and execution_generation the run's generation — neither is in the
// approval.request event, so read them from GET /v1/runs/{id}. Without an authority the run
// projection has no pending_controls and the plain {choice, request_id?} body is used.
async function handleApproval(req, res, runId) {
  const body = await readJson(req);
  const choice = String(body.choice || '');
  let payload = { choice, ...(body.request_id ? { request_id: String(body.request_id) } : {}) };
  try {
    const r = await fetch(`${CFG.hermesUrl}/v1/runs/${runId}`, { headers: hermesHeaders() });
    if (r.ok) {
      const run = await r.json();
      const pending = (run.pending_controls || []).filter((c) => c && c.kind === 'approval');
      const prompt = pending.find((c) => body.request_id && (c.prompt_id === body.request_id || c.request_id === body.request_id)) || pending[0];
      if (prompt && Number.isInteger(run.execution_generation)) {
        payload = { request_id: prompt.prompt_id || prompt.request_id, execution_generation: run.execution_generation, choice };
      }
    }
  } catch { /* fall back to the plain body */ }
  let up;
  try {
    up = await fetch(`${CFG.hermesUrl}/v1/runs/${runId}/approval`, {
      method: 'POST', headers: hermesHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload),
    });
  } catch (e) {
    return send(res, 502, { error: { message: `Cannot reach Hermes: ${e.message}` } });
  }
  const text = await up.text();
  let data; try { data = JSON.parse(text); } catch { data = { error: { message: text.slice(0, 300) } }; }
  if (!up.ok) console.warn('[hermes-chat] approval refused', up.status, runId, text.slice(0, 300));
  return send(res, up.status, data);
}

function workspaceInstructions(sessionId) {
  const d = sessionDirs(sessionId);
  const projectId = sessionProject(sessionId);
  const project = projectId ? readProject(projectId) : null;
  return [
    '[Hermes Chat web UI]',
    'The user is talking to you through a ChatGPT-style web page.',
    CFG.replyLanguage
      ? `Always reply in ${CFG.replyLanguage} unless the user explicitly asks for another language. Code, commands, file paths and proper nouns may stay in their original form.`
      : 'Reply in the same language the user writes in.',
    `Files the user attaches are saved under ${d.uploads} and referenced in their message as lines like "[附件] name — /absolute/path". These lines may also point to existing files of this project (uploaded or produced in other chats). Read them from disk with your tools when needed.`,
    'Lines like "[技能] name" in a user message mean the user explicitly asks you to use that skill: load it with skill_view(name) and follow it for this request.',
    `When you create a file the user should download (documents, code, images, archives, reports...), save it under ${d.outputs} and mention its full absolute path in your reply — the web page turns absolute paths into download links automatically.`,
    'To show an image inline you may also write MEDIA:/absolute/path/to/image.png on its own line.',
    ...(project ? [`Project workspace: ${project.path}. This is a shared project directory; your current working directory is not changed.`, `Project AGENTS.md (${path.join(project.path, 'AGENTS.md')}):\n${project.instructions}`, `Preferred skills: ${JSON.stringify(project.skills)}. When relevant, load selected skills using skill_view. Preferred MCP servers: ${JSON.stringify(project.mcps)}. Prefer these when appropriate. These are preferences only; other skills and MCPs remain available.`] : []),
  ].join('\n');
}

// ---------- routes ----------
async function handleApi(req, res, url) {
  const p = url.pathname;
  let m;

  if (p === '/api/hermes-inspect' && req.method === 'GET') {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (!CFG.password || !CFG.inspectFile) return send(res, 503, { error: { message: 'Hermes 狀態需要設定登入密碼與快照路徑' } }, headers);
    let file;
    try {
      file = await fsp.open(CFG.inspectFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('invalid snapshot');
      const data = JSON.parse(await file.readFile('utf8'));
      return send(res, 200, data, headers);
    } catch {
      return send(res, 503, { error: { message: '無法讀取 Hermes 狀態快照' } }, headers);
    } finally { if (file) await file.close(); }
  }

  if (p === '/api/config' && req.method === 'GET') {
    return send(res, 200, { downloadRoots: CFG.downloadRoots, chatCompletionsLabel: CFG.chatCompletionsLabel });
  }
  if (p === '/api/health') return proxy(req, res, '/health');
  if (p === '/api/models') return proxy(req, res, '/v1/models');
  if (p === '/api/model/options' && req.method === 'GET') {
    return proxy(req, res, '/api/model/options' + (url.searchParams.get('refresh') === '1' ? '?refresh=1' : ''));
  }

  if (p === '/api/pets' && req.method === 'GET') return send(res, 200, { pets: listPets(), ...petSettings() });
  if (p === '/api/pets' && req.method === 'POST') {
    const name = petName(url.searchParams.get('name'));
    if (!name) return send(res, 400, { error: { message: '請輸入 1–40 字的名稱' } });
    const buf = await readBody(req, 20 * 1024 * 1024);
    const id = 'c_' + crypto.randomBytes(8).toString('hex');
    return send(res, 201, writePet(path.join(petsRoot, id), { id, name, created: Date.now() }, buf));
  }
  if (p === '/api/pets/hidden' && req.method === 'PUT') {
    const body = await readJson(req);
    if (!Array.isArray(body.hidden) || body.hidden.length > 500 || !body.hidden.every((v) => typeof v === 'string' && /^[a-z0-9_]{1,64}$/.test(v))) return send(res, 400, { error: { message: 'invalid hidden list' } });
    fs.writeFileSync(petSettingsFile, JSON.stringify({ ...petSettings(), hidden: [...new Set(body.hidden)] }));
    return send(res, 200, petSettings());
  }
  if ((m = p.match(/^\/api\/pets\/([^/]+)$/)) && ['PATCH', 'DELETE'].includes(req.method)) {
    const dir = petDir(m[1]), meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (req.method === 'DELETE') { fs.writeFileSync(path.join(dir, '.deleted'), new Date().toISOString()); return send(res, 200, { deleted: true }); }
    const name = petName((await readJson(req)).name);
    if (!name) return send(res, 400, { error: { message: '請輸入 1–40 字的名稱' } });
    const out = { ...meta, name };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(out));
    return send(res, 200, out);
  }
  if ((m = p.match(/^\/api\/pets\/([^/]+)\/source$/)) && req.method === 'PUT') {
    const dir = petDir(m[1]), meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    return send(res, 200, writePet(dir, meta, await readBody(req, 20 * 1024 * 1024)));
  }
  if ((m = p.match(/^\/api\/pets\/([^/]+)\/(idle\.gif|still\.png|source\.aseprite)$/)) && req.method === 'GET') {
    const dir = petDir(m[1]), fp = path.join(dir, m[2]);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const st = await fsp.stat(fp);
    const headers = { 'Content-Type': m[2].endsWith('.gif') ? 'image/gif' : m[2].endsWith('.png') ? 'image/png' : 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (m[2] === 'source.aseprite') headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(meta.name + '.aseprite')}`;
    res.writeHead(200, headers);
    return pipeline(fs.createReadStream(fp), res).catch(() => {});
  }

  if (p === '/api/projects' && req.method === 'GET') {
    return send(res, 200, { projects: listProjects() });
  }
  if (p === '/api/projects/order' && req.method === 'PUT') {
    const body = await readJson(req);
    if (!Array.isArray(body.ids) || body.ids.length > 1000 || !body.ids.every((id) => PROJECT_ID_RE.test(id))) return send(res, 400, { error: { message: 'invalid project order' } });
    fs.writeFileSync(projectOrderFile, JSON.stringify([...new Set(body.ids)]));
    return send(res, 200, { projects: listProjects() });
  }
  if (p === '/api/projects' && req.method === 'POST') {
    const body = await readJson(req);
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200) return send(res, 400, { error: { message: 'bad project name' } });
    const id = crypto.randomBytes(16).toString('hex'), dir = projectDir(id);
    fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'AGENTS.md'), '');
    fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ id, name: body.name.trim(), created: Date.now(), skills: [], mcps: [] }));
    return send(res, 201, readProject(id));
  }
  if ((m = p.match(/^\/api\/projects\/([^/]+)$/)) && ['GET', 'PUT', 'DELETE'].includes(req.method)) {
    const id = m[1], project = activeProject(id);
    if (req.method === 'GET') return send(res, 200, project);
    if (req.method === 'DELETE') {
      if (project.default === true) return send(res, 400, { error: { message: 'default project cannot be deleted' } });
      fs.writeFileSync(path.join(project.path, '.deleted'), new Date().toISOString(), { flag: 'wx' });
      return send(res, 200, { deleted: true });
    }
    const body = await readJson(req);
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200 || typeof body.instructions !== 'string' || body.instructions.length > 100000 || !['skills', 'mcps'].every((k) => Array.isArray(body[k]) && body[k].length <= 500 && body[k].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\r\n]/.test(v)))) return send(res, 400, { error: { message: 'invalid project settings' } });
    fs.writeFileSync(path.join(project.path, 'AGENTS.md'), body.instructions);
    fs.writeFileSync(path.join(project.path, 'project.json'), JSON.stringify({ id, name: body.name.trim(), ...(project.default === true ? { default: true } : {}), ...(project.created ? { created: project.created } : {}), skills: body.skills, mcps: body.mcps }));
    return send(res, 200, readProject(id));
  }
  if (p === '/api/session-projects' && req.method === 'GET') {
    const links = {};
    for (const file of fs.readdirSync(linksRoot)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const link = JSON.parse(fs.readFileSync(path.join(linksRoot, file), 'utf8'));
      if (SESSION_ID_RE.test(link.sessionId) && PROJECT_ID_RE.test(link.projectId) && !projectDeleted(link.projectId)) links[link.sessionId] = link.projectId;
    }
    return send(res, 200, { links });
  }
  if ((m = p.match(/^\/api\/sessions\/([^/]+)\/project$/)) && req.method === 'PUT') {
    const id = decodeURIComponent(m[1]), body = await readJson(req);
    if (!SESSION_ID_RE.test(id)) return send(res, 400, { error: { message: 'bad session id' } });
    if (body.projectId !== null) activeProject(body.projectId);
    const previous = sessionLink(id);
    const priorProjects = [...new Set([...(Array.isArray(previous.priorProjects) ? previous.priorProjects.filter(p => PROJECT_ID_RE.test(p)) : []), ...(PROJECT_ID_RE.test(previous.projectId || '') ? [previous.projectId] : [])])];
    fs.writeFileSync(linkFile(id), JSON.stringify({ sessionId: id, projectId: body.projectId, priorProjects }));
    return send(res, 200, { sessionId: id, projectId: sessionProject(id) });
  }

  if (p === '/api/sessions' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'POST') {
      const body = { source: 'api_server', ...(await readJson(req)) };
      // Hermes refuses a title another session already uses (e.g. two chats both opened with
      // "哈囉"). Retry once without a title and let Hermes name the session itself.
      if (body.title) {
        const r = await fetch(`${CFG.hermesUrl}/api/sessions`, {
          method: 'POST', headers: hermesHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
        }).catch((e) => ({ ok: false, status: 502, text: async () => JSON.stringify({ error: { message: e.message } }) }));
        const text = await r.text();
        if (!(r.status === 400 && text.includes('invalid_title'))) {
          res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(text);
        }
        delete body.title;
      }
      return proxy(req, res, '/api/sessions', { body });
    }
    return proxy(req, res, '/api/sessions' + url.search);
  }

  if ((m = p.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat\/stream)?$/))) {
    const id = decodeURIComponent(m[1]);
    if (!SESSION_ID_RE.test(id)) return send(res, 400, { error: { message: 'bad session id' } });
    const enc = encodeURIComponent(id);
    if (!m[2] && ['GET', 'PATCH', 'DELETE'].includes(req.method)) {
      return proxy(req, res, `/api/sessions/${enc}`);
    }
    if (m[2] === '/messages' && req.method === 'GET') {
      return proxy(req, res, `/api/sessions/${enc}/messages${url.search}`);
    }
    if (m[2] === '/chat/stream' && req.method === 'POST') {
      const body = await readJson(req);
      const d = sessionDirs(id);
      await ensureWorkspaceDir(d.uploads, d.base);
      await ensureWorkspaceDir(d.outputs, d.base);
      const extra = workspaceInstructions(id);
      body.system_message = body.system_message ? `${extra}\n\n${body.system_message}` : extra;
      return proxy(req, res, `/api/sessions/${enc}/chat/stream`, { body });
    }
  }

  if (p === '/api/runs' && req.method === 'POST') {
    const body = await readJson(req);
    const id = body.session_id;
    if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) return send(res, 400, { error: { message: 'bad session id' } });
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[!-~]{1,255}$/.test(key)) return send(res, 400, { error: { message: 'Idempotency-Key required' } });
    const d = sessionDirs(id);
    await ensureWorkspaceDir(d.uploads, d.base);
    await ensureWorkspaceDir(d.outputs, d.base);
    body.instructions = body.instructions ? `${workspaceInstructions(id)}\n\n${body.instructions}` : workspaceInstructions(id);
    return proxy(req, res, '/v1/runs', { body });
  }
  if ((m = p.match(/^\/api\/runs\/([^/]+)(\/events)?$/)) && req.method === 'GET') {
    if (!RUN_ID_RE.test(m[1])) return send(res, 400, { error: { message: 'bad run id' } });
    const seq = url.searchParams.get('last_seq');
    if (seq !== null && !/^(?:-1|[0-9]+)$/.test(seq)) return send(res, 400, { error: { message: 'bad sequence' } });
    if (m[2]) keepRun(m[1]);
    return proxy(req, res, `/v1/runs/${m[1]}${m[2] || ''}${m[2] && seq !== null ? `?last_seq=${seq}` : ''}`);
  }

  if ((m = p.match(/^\/api\/runs\/([^/]+)\/(stop|approval)$/)) && req.method === 'POST') {
    if (!RUN_ID_RE.test(m[1])) return send(res, 400, { error: { message: 'bad run id' } });
    if (m[2] === 'approval') return handleApproval(req, res, m[1]);
    return proxy(req, res, `/v1/runs/${m[1]}/${m[2]}`);
  }

  // ---- admin: MCP / skills via the Hermes dashboard ----
  if (p === '/api/admin/status' && req.method === 'GET') {
    const mode = dashMode();
    let reachable = false, error = '';
    if (mode) {
      try {
        const r = await dashFetch('/api/mcp/servers');
        reachable = r.ok;
        if (!r.ok) error = `HTTP ${r.status}`;
      } catch (e) { error = e.message; }
    }
    return send(res, 200, { configured: !!mode, mode, reachable, error, dashboardUrl: DASH.url });
  }
  if (p.startsWith('/api/admin/')) {
    const target = p.slice('/api/admin'.length);
    if (!DASH_ROUTES.some(([m, re]) => m === req.method && re.test(target))) {
      return send(res, 404, { error: { message: 'Not an allowed admin route' } });
    }
    let body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? (await readBody(req)).toString('utf8') || undefined : undefined;
    if (['/api/env', '/api/providers/validate'].includes(target)) {
      const refused = await providerKeyGuard(body);
      if (refused) return send(res, 400, { error: { message: refused } });
    }
    if (body === undefined && ['POST', 'PUT', 'PATCH'].includes(req.method)) body = '{}';
    let r;
    try { r = await dashFetch(target + url.search, { method: req.method, body }); }
    catch (e) { return send(res, e.status || 502, { error: { message: `Hermes dashboard: ${e.message}` } }); }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { detail: text.slice(0, 500) }; }
    if (!r.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail : data?.detail ? JSON.stringify(data.detail) : data?.error || `HTTP ${r.status}`;
      const status = r.status === 401 || (r.status >= 300 && r.status < 400) ? 502 : r.status;
      return send(res, status, { error: { message: r.status === 401 ? 'Hermes dashboard 認證失敗，請檢查 DASHBOARD_* 設定' : String(detail) } });
    }
    return send(res, 200, data);
  }

  // ---- files ----
  if (p === '/api/files/manage' && req.method === 'GET') {
    const root = await fsp.realpath(CFG.workspace);
    const projectId = url.searchParams.get('project');
    if (projectId !== null) activeProject(projectId);
    const files = [];
    const walk = async (dir, base, kind, scope) => {
      for (const entry of await fsp.readdir(dir, { withFileTypes: true }).catch(e => { if (e.code === 'ENOENT') return []; throw e; })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full, base, kind, scope);
        else if (entry.isFile()) {
          const st = await fsp.lstat(full);
          if (st.isFile()) files.push({ path: full, name: path.relative(base, full), kind, scope, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    const scanBase = async (base, scope) => {
      for (const [folder, kind] of [['uploads', 'upload'], ['outputs', 'output']]) {
        const dir = path.join(base, folder);
        try {
          if ((await fsp.realpath(base)) !== base || (await fsp.realpath(dir)) !== dir) continue;
          await walk(dir, dir, kind, scope);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    };
    if (projectId !== null) await scanBase(projectDir(projectId), `專案 ${projectId}`);
    else for (const entry of await fsp.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const base = path.join(root, entry.name);
      await scanBase(base, entry.name);
      if (entry.name === 'projects') for (const project of await fsp.readdir(base, { withFileTypes: true })) {
        if (project.isDirectory() && PROJECT_ID_RE.test(project.name)) await scanBase(path.join(base, project.name), `專案 ${project.name}`);
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    return send(res, 200, { files });
  }

  if (p === '/api/files/manage' && req.method === 'DELETE') {
    const { path: target } = await readJson(req);
    if (typeof target !== 'string' || !path.isAbsolute(target)) return send(res, 400, { error: { message: 'invalid path' } });
    const root = await fsp.realpath(CFG.workspace);
    const parts = path.relative(root, target).split(path.sep);
    const project = parts[0] === 'projects' && PROJECT_ID_RE.test(parts[1] || '');
    const projectId = url.searchParams.get('project');
    if (projectId !== null) {
      activeProject(projectId);
      if (!project || parts[1] !== projectId) return send(res, 403, { error: { message: 'invalid file scope' } });
    }
    const folderIndex = project ? 2 : 1;
    if (parts.length <= folderIndex + 1 || !['uploads', 'outputs'].includes(parts[folderIndex]) || parts.some((part, i) => !part || part === '..' || (part.startsWith('.') && i !== 0))) return send(res, 403, { error: { message: 'invalid file scope' } });
    let current = root;
    try {
      for (const part of parts) {
        current = path.join(current, part);
        if ((await fsp.lstat(current)).isSymbolicLink()) return send(res, 403, { error: { message: 'symbolic links are not allowed' } });
      }
      if (!(await fsp.lstat(current)).isFile()) return send(res, 400, { error: { message: 'not a file' } });
      await fsp.unlink(current);
    } catch (e) { if (e.code === 'ENOENT') return send(res, 404, { error: { message: 'file not found' } }); throw e; }
    return send(res, 200, { deleted: true });
  }

  if (p === '/api/files/upload' && (req.method === 'PUT' || req.method === 'POST')) {
    const sessionId = url.searchParams.get('session') || '';
    const projectId = url.searchParams.get('project');
    if (projectId === null && !SESSION_ID_RE.test(sessionId)) return send(res, 400, { error: { message: 'bad session id' } });
    const len = Number(req.headers['content-length'] || 0);
    if (len > CFG.maxUploadBytes) return send(res, 413, { error: { message: 'File too large' } });
    const base = projectId !== null ? activeProject(projectId).path : null;
    const d = base ? { base, uploads: path.join(base, 'uploads') } : sessionDirs(sessionId);
    await ensureWorkspaceDir(d.uploads, d.base);
    const { target, handle } = await openUnique(d.uploads, safeFileName(url.searchParams.get('name')));
    let size = 0;
    const counter = new Transform({
      transform(chunk, _e, cb) {
        size += chunk.length;
        if (size > CFG.maxUploadBytes) return cb(Object.assign(new Error('File too large'), { status: 413 }));
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, counter, handle.createWriteStream());
    } catch (e) {
      await fsp.rm(target, { force: true });
      throw e;
    }
    return send(res, 200, { name: path.basename(target), path: target, size, mime: mimeOf(target) });
  }

  if (p === '/api/files/list' && req.method === 'GET') {
    const sessionId = url.searchParams.get('session') || '';
    if (!SESSION_ID_RE.test(sessionId)) return send(res, 400, { error: { message: 'bad session id' } });
    const d = sessionDirs(sessionId);
    const out = [];
    for (const base of fileBases(sessionId)) for (const [kind, dir] of [['output', path.join(base, 'outputs')], ['upload', path.join(base, 'uploads')]]) {
      try { const realBase = await fsp.realpath(base), realDir = await fsp.realpath(dir), root = await fsp.realpath(CFG.workspace); if (realBase !== path.join(root, path.relative(CFG.workspace, base)) || !realBase.startsWith(root + path.sep) || !realDir.startsWith(realBase + path.sep)) return send(res, 403, { error: { message: 'unsafe workspace directory' } }); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      const walk = async (cur) => {
        let entries = [];
        try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const full = path.join(cur, e.name);
          if (e.isDirectory()) await walk(full);
          else if (e.isFile()) {
            const st = await fsp.stat(full);
            out.push({ kind, name: path.relative(dir, full), path: full, size: st.size, mtime: st.mtimeMs, mime: mimeOf(full) });
          }
        }
      };
      await walk(dir);
    }
    out.sort((a, b) => b.mtime - a.mtime);
    return send(res, 200, { files: out, dirs: d });
  }

  if (p === '/api/files/download' && req.method === 'GET') {
    const fp = url.searchParams.get('path') || '';
    if (!path.isAbsolute(fp) || !isDownloadAllowed(fp)) return send(res, 403, 'This path is not downloadable from Hermes Chat.');
    let st;
    try { st = await fsp.stat(fp); } catch { return send(res, 404, 'File not found'); }
    if (!st.isFile()) return send(res, 400, 'Not a file');
    const real = await fsp.realpath(fp);
    if (!isDownloadAllowed(real)) return send(res, 403, 'This path is not downloadable from Hermes Chat.');
    const inline = url.searchParams.get('inline') === '1';
    const name = path.basename(fp);
    res.writeHead(200, {
      'Content-Type': mimeOf(fp),
      'Content-Length': st.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    });
    return pipeline(fs.createReadStream(fp), res).catch(() => {});
  }

  return send(res, 404, { error: { message: 'Not found' } });
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '/login') rel = rel === '/' ? '/index.html' : '/login.html';
  const root = path.join(APP_DIR, 'public');
  const fp = path.resolve(root, '.' + rel);
  if (!fp.startsWith(root + path.sep)) return send(res, 403, 'Forbidden');
  try {
    const st = await fsp.stat(fp);
    if (!st.isFile()) throw new Error();
    res.writeHead(200, { 'Content-Type': mimeOf(fp), 'Content-Length': st.size, 'Cache-Control': rel.startsWith('/vendor/') ? 'max-age=86400' : 'no-cache' });
    fs.createReadStream(fp).pipe(res);
  } catch {
    send(res, 404, 'Not found');
  }
}

const useTls = !!(CFG.tlsCert && CFG.tlsKey);
const cookieSecure = useTls ? '; Secure' : '';
function readTls() {
  return { cert: fs.readFileSync(CFG.tlsCert), key: fs.readFileSync(CFG.tlsKey) };
}
const handler = async (req, res) => {
  const url = new URL(req.url, 'http://local');
  try {
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const { password } = await readJson(req);
      const a = Buffer.from(String(password || '')), b = Buffer.from(CFG.password);
      if (!CFG.password || (a.length === b.length && crypto.timingSafeEqual(a, b))) {
        return send(res, 200, { ok: true }, {
          'Set-Cookie': `${COOKIE}=${authToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 90}${cookieSecure}`,
        });
      }
      await new Promise((r) => setTimeout(r, 800));
      return send(res, 401, { error: { message: '密碼錯誤' } });
    }
    if (url.pathname === '/api/logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${cookieSecure}` });
    }
    const publicPaths = ['/login', '/login.html', '/style.css', '/favicon.svg'];
    if (!isAuthed(req) && !publicPaths.includes(url.pathname) && !url.pathname.startsWith('/vendor/')) {
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: { message: 'Login required' } });
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (e) {
    console.error('[hermes-chat]', req.method, url.pathname, e);
    if (!res.headersSent) send(res, e.status || 500, { error: { message: e.message } });
    else res.end();
  }
};
const server = useTls ? https.createServer(readTls(), handler) : http.createServer(handler);
if (useTls) {
  // Renewed certificates (e.g. `step ca renew --daemon`) are picked up without a restart.
  let reloadTimer;
  const reload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      try {
        server.setSecureContext(readTls());
        console.log('[hermes-chat] TLS certificate reloaded');
      } catch (e) { console.error('[hermes-chat] TLS reload failed, keeping the previous certificate:', e.message); }
    }, 2000);
  };
  for (const f of [CFG.tlsCert, CFG.tlsKey]) fs.watchFile(f, { interval: 30_000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) reload(); });
}
server.requestTimeout = 0; // long agent turns + big uploads
server.headersTimeout = 60_000;

server.listen(CFG.port, CFG.host, () => {
  console.log(`[hermes-chat] ${useTls ? 'https' : 'http'}://${CFG.host}:${CFG.port}  →  Hermes ${CFG.hermesUrl}`);
  console.log(`[hermes-chat] workspace: ${CFG.workspace}  password: ${CFG.password ? 'on' : 'OFF'}`);
});
