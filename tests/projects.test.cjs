const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
test('project persistence, grouping, shared files and both instruction paths', async t => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    if (chunks.length) seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r)); t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const reservation = http.createServer(); await new Promise(r => reservation.listen(0, '127.0.0.1', r)); const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, 'projects-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = `http://127.0.0.1:${port}`;
  let proc;
  async function start() {
    proc = spawn(process.execPath, ['server.mjs'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HERMES_URL: `http://127.0.0.1:${upstream.address().port}`, HERMES_API_KEY: 'test', APP_PASSWORD: '', DATA_DIR: dir, DOWNLOAD_ROOTS: '', HERMES_ENV_FILE: '/nonexistent', TLS_CERT_FILE: '', TLS_KEY_FILE: '' }, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/config'); return; } catch { await sleep(20); } } throw Error('server did not start');
  }
  async function stop() { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  t.after(() => proc?.kill()); await start();
  async function req(url, method = 'GET', body) { return fetch(base + url, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'test' }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  const defaults = (await (await req('/api/projects')).json()).projects;
  assert.equal(defaults.length, 1); assert.equal(defaults[0].name, '日常'); assert.equal(defaults[0].default, true);
  const daily = defaults[0];
  assert.equal((await req('/api/projects/' + daily.id, 'DELETE')).status, 400);
  assert.equal((await req('/api/projects/' + daily.id, 'PUT', { name: '每日', instructions: 'daily', skills: [], mcps: [] })).status, 200);
  assert.equal((await (await req('/api/projects/' + daily.id)).json()).default, true);
  const loose = await (await fetch(base + '/api/files/upload?session=loose&name=d.txt', { method: 'PUT', body: 'd' })).json();
  assert.ok(loose.path.startsWith(path.join(daily.path, 'uploads') + path.sep));
  const p = await (await req('/api/projects', 'POST', { name: 'Alpha' })).json();
  const q = await (await req('/api/projects', 'POST', { name: 'Beta' })).json();
  assert.notEqual(p.id, q.id); assert.equal(p.path, path.join(dir, 'workspace', 'projects', p.id));
  const names = async () => (await (await req('/api/projects')).json()).projects.map(x => x.name);
  assert.deepEqual(await names(), ['每日', 'Alpha', 'Beta']);
  assert.equal((await req('/api/projects/order', 'PUT', { ids: [q.id, daily.id, p.id] })).status, 200);
  assert.deepEqual(await names(), ['每日', 'Beta', 'Alpha']);
  assert.equal((await req('/api/projects/order', 'PUT', { ids: ['../x'] })).status, 400);
  await stop(); await start();
  assert.deepEqual(await names(), ['每日', 'Beta', 'Alpha']);
  assert.equal((await req('/api/projects/order', 'PUT', { ids: [p.id, q.id] })).status, 200);
  const settings = { name: 'Alpha', instructions: '# Project rules\nUse blue.', skills: ['design'], mcps: ['example'] };
  assert.equal((await req('/api/projects/' + p.id, 'PUT', settings)).status, 200);
  assert.equal(fs.readFileSync(path.join(p.path, 'AGENTS.md'), 'utf8'), settings.instructions);
  for (const id of ['one', 'two']) assert.equal((await req(`/api/sessions/${id}/project`, 'PUT', { projectId: p.id })).status, 200);
  await req('/api/sessions/three/project', 'PUT', { projectId: q.id });
  const legacy = path.join(dir, 'workspace', 'one', 'uploads'); fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, 'old.txt'), 'old');
  for (const id of ['.hidden', 'projects']) {
    const old = path.join(dir, 'workspace', id, 'uploads'); fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'old.txt'), id);
    const listing = await (await req('/api/files/list?session=' + id)).json();
    assert.equal(listing.files[0].path, path.join(old, 'old.txt'));
    assert.equal(await (await req('/api/files/download?path=' + encodeURIComponent(listing.files[0].path))).text(), id);
  }
  const races = await Promise.all(Array.from({ length: 12 }, (_, i) => fetch(base + '/api/files/upload?session=one&name=race.txt', { method: 'PUT', body: 'content-' + i })));
  assert.ok(races.every(r => r.status === 200));
  const uploaded = await Promise.all(races.map(r => r.json()));
  assert.equal(new Set(uploaded.map(x => x.path)).size, 12);
  assert.deepEqual(uploaded.map(x => fs.readFileSync(x.path, 'utf8')).sort(), Array.from({ length: 12 }, (_, i) => 'content-' + i).sort());
  const upload = await fetch(base + '/api/files/upload?session=one&name=../../file.txt', { method: 'PUT', body: 'hello' });
  const f = await upload.json(); assert.ok(f.path.startsWith(path.join(p.path, 'uploads') + path.sep));
  const files = await (await req('/api/files/list?session=two')).json(); assert.ok(files.files.some(x => x.path === f.path));
  assert.equal((await (await req('/api/files/list?session=three')).json()).files.length, 0);
  await req('/api/runs', 'POST', { session_id: 'one' }); await req('/api/sessions/two/chat/stream', 'POST', {});
  for (const item of seen) { const text = item.body.instructions || item.body.system_message; assert.match(text, /Use blue/); assert.match(text, /skill_view/); assert.match(text, /example/); assert.ok(text.includes(p.path)); assert.match(text, /preferences only/); }
  assert.equal(seen.length, 2);
  assert.equal((await req('/api/sessions/../project', 'PUT', { projectId: p.id })).status, 404);
  assert.equal((await req('/api/sessions/%2e%2e%2fescape/project', 'PUT', { projectId: p.id })).status, 400);
  assert.equal((await req('/api/sessions/one/project', 'PUT', { projectId: '../escape' })).status, 400);
  assert.equal((await req('/api/files/list?session=..')).status, 400);
  assert.equal((await req('/api/files/download?path=' + encodeURIComponent(path.join(dir, '..', 'outside')))).status, 403);
  const outside = path.join(dir, 'outside'); fs.mkdirSync(outside);
  fs.mkdirSync(path.join(q.path, 'outputs')); fs.symlinkSync(outside, path.join(q.path, 'uploads'));
  assert.equal((await fetch(base + '/api/files/upload?session=three&name=x', { method: 'PUT', body: 'x' })).status, 403);
  assert.equal((await req('/api/files/list?session=three')).status, 403);
  await stop(); await start();
  assert.equal((await (await req('/api/projects/' + p.id)).json()).instructions, settings.instructions);
  assert.deepEqual((await (await req('/api/session-projects')).json()).links, { one: p.id, two: p.id, three: q.id });
  assert.ok((await (await req('/api/files/list?session=two')).json()).files.some(x => x.path === f.path));
  await req('/api/sessions/one/project', 'PUT', { projectId: q.id });
  // Remove the deliberate unsafe symlink before checking historical roots.
  fs.unlinkSync(path.join(q.path, 'uploads'));
  let moved = (await (await req('/api/files/list?session=one')).json()).files;
  assert.ok(moved.some(x => x.path === f.path)); assert.ok(moved.some(x => x.path === path.join(legacy, 'old.txt')));
  assert.ok((await (await req('/api/files/list?session=two')).json()).files.some(x => x.path === f.path));
  await req('/api/sessions/one/project', 'PUT', { projectId: p.id });
  await req('/api/sessions/one/project', 'PUT', { projectId: null });
  await stop(); await start();
  moved = (await (await req('/api/files/list?session=one')).json()).files;
  assert.ok(moved.some(x => x.path === f.path)); assert.equal(moved.filter(x => x.path === f.path).length, 1);
  await req('/api/sessions/two/project', 'PUT', { projectId: null });
  assert.equal((await (await req('/api/session-projects')).json()).links.two, undefined);
  const direct = await (await fetch(base + '/api/files/upload?project=' + p.id + '&name=direct.txt', { method: 'PUT', body: 'project file' })).json();
  const scoped = (await (await req('/api/files/manage?project=' + p.id)).json()).files;
  assert.ok(scoped.some(x => x.path === direct.path));
  assert.equal((await (await req('/api/files/manage?project=' + q.id)).json()).files.some(x => x.path === direct.path), false);
  assert.equal((await req('/api/files/manage?project=' + q.id, 'DELETE', { path: direct.path })).status, 403);
  assert.equal((await req('/api/files/manage?project=' + p.id, 'DELETE', { path: direct.path })).status, 200);
  await req('/api/sessions/two/project', 'PUT', { projectId: p.id });
  assert.equal((await req('/api/projects/' + p.id, 'DELETE')).status, 200);
  assert.equal((await req('/api/projects/' + p.id)).status, 404);
  assert.equal((await (await req('/api/projects')).json()).projects.some(x => x.id === p.id), false);
  assert.equal((await (await req('/api/session-projects')).json()).links.two, undefined);
  assert.equal((await req('/api/sessions/three/project', 'PUT', { projectId: p.id })).status, 404);
  assert.equal((await req('/api/files/manage?project=' + p.id)).status, 404);
  assert.ok((await (await req('/api/files/list?session=two')).json()).files.some(x => x.path === f.path));
  assert.equal(await (await req('/api/files/download?path=' + encodeURIComponent(f.path))).text(), 'hello');
  await stop(); await start();
  assert.deepEqual((await (await req('/api/projects')).json()).projects.filter(x => x.default).map(x => x.id), [daily.id]);
  assert.equal((await req('/api/projects/' + daily.id, 'DELETE')).status, 400);
  assert.equal((await (await req('/api/session-projects')).json()).links.two, undefined);
  assert.ok((await (await fetch(base + '/api/files/upload?session=two&name=n.txt', { method: 'PUT', body: 'n' })).json()).path.startsWith(daily.path + path.sep));
  assert.ok((await (await req('/api/files/list?session=two')).json()).files.some(x => x.path === f.path));
});

test('sidebar shows only the selected project and unassigned chats under the default project', () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const render = source.slice(source.indexOf('function renderSessions() {'), source.indexOf('\nfunction sessionMenu(', source.indexOf('function renderSessions() {')));
  const list = { children: [], set innerHTML(_v) { this.children = []; }, append(x) { this.children.push(x); } };
  const S = { sessions: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }], links: { a: 'p1', b: 'p2', c: 'gone' }, projects: [{ id: 'd', name: '日常', default: true }, { id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }], project: 'd', runs: new Map() };
  S.sessions.push({ id: 'e', title: 'E' });
  const ctx = { S, sessionProjectId: id => S.projects.some(p => p.id === S.links[id]) ? S.links[id] : 'd', managingSessions: false, sessionFilter: 'all', sessionKind: () => 'web', isXiaozhi: () => false, ccLabel: () => '', ICON: { more: '' }, svg: () => ({}), openSession() {}, sessionMenu() {}, $: s => s === '#search' ? { value: '' } : list,
    h: (tag, attrs, ...children) => ({ tag, attrs, children: children.filter(x => x != null && x !== false) }) };
  vm.runInNewContext(render + '; this.renderSessions = renderSessions', ctx);
  const rows = () => list.children.filter(x => x.attrs.class?.startsWith('sess'));
  ctx.renderSessions(); assert.deepEqual(rows().map(r => r.children[0].children[0]), ['C', 'E']);
  S.project = 'p2'; ctx.renderSessions(); assert.equal(rows().length, 1); assert.equal(rows()[0].children[0].children[0], 'B');
  S.project = 'p1'; ctx.renderSessions(); assert.equal(rows().length, 1); assert.equal(rows()[0].children[0].children[0], 'A');
});


test('session creation captures project before asynchronous requests', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('let sessionCreating = null;'), source.indexOf('\nasync function startUpload', source.indexOf('let sessionCreating = null;')));
  let resolveCreate, resolveAssign; const calls = [];
  const S = { current: null, project: 'first', links: {}, sessions: [] };
  const ctx = { S, api: (url, options) => { calls.push({ url, options }); return new Promise(r => { if (url === '/api/sessions') resolveCreate = r; else resolveAssign = r; }); }, persistModelChoice() {}, renderSessions() {}, history: { replaceState() {} } };
  vm.runInNewContext(code + '; this.ensureSession = ensureSession', ctx);
  const pending = ctx.ensureSession('hello'); S.project = 'second'; resolveCreate({ id: 's' });
  await new Promise(r => setImmediate(r)); assert.equal(JSON.parse(calls[1].options.body).projectId, 'first');
  S.project = 'third'; resolveAssign({}); await pending; assert.equal(S.links.s, 'first');
});


test('project move dialog supports consecutive moves, cancellation and retry', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('function assignProject(s) {'), source.indexOf('\nasync function editProject(', source.indexOf('function assignProject(s) {')));
  const dialogs = [], calls = []; let fail = false;
  const h = (tag, attrs = {}, ...children) => {
    const node = { tag, attrs, children, value: '', disabled: false, hidden: !!attrs.hidden, open: false, append(...items) { this.children.push(...items); }, addEventListener() {}, showModal() { this.open = true; }, close() { this.open = false; }, remove() { dialogs.splice(dialogs.indexOf(this), 1); } };
    return node;
  };
  const S = { projects: [{ id: 'p1', name: 'Alpha' }], links: {}, current: null };
  const ctx = { S, h, sessionProjectId: id => S.links[id] || 'd', document: { body: { append(d) { dialogs.push(d); } } }, api: async (url, options) => { calls.push({ url, options }); if (fail) throw Error('network'); }, renderSessions() {}, refreshFiles() {} };
  vm.runInNewContext('let sessionsLoadVersion = 0; ' + code + '; this.assignProject = assignProject', ctx);
  const open = id => { ctx.assignProject({ id, title: id }); return dialogs[0]; };
  const controls = dialog => dialog.children[6].children;
  let dialog = open('one'); dialog.children[3].value = 'p1'; await controls(dialog)[1].attrs.onclick();
  assert.equal(S.links.one, 'p1'); assert.equal(dialogs.length, 0);
  dialog = open('two'); dialog.children[3].value = 'p1'; fail = true; await controls(dialog)[1].attrs.onclick();
  assert.equal(dialogs.length, 1); assert.equal(dialog.children[5].hidden, false); assert.equal(controls(dialog)[1].disabled, false);
  fail = false; await controls(dialog)[1].attrs.onclick(); assert.equal(S.links.two, 'p1'); assert.equal(dialogs.length, 0);
  dialog = open('one'); controls(dialog)[0].attrs.onclick(); assert.equal(dialogs.length, 0); assert.equal(calls.length, 3);
});


test('project rows open management for the correct project without selecting it', () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('function renderProjects() {'), source.indexOf('\nfunction selectProject(', source.indexOf('function renderProjects() {')));
  const list = { children: [], set innerHTML(v) { this.children = []; }, append(x) { this.children.push(x); } };
  const context = { hidden: false }, contextName = { textContent: '' };
  const S = { projects: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }], project: 'b' };
  let opened, selection;
  const ctx = { S, $: x => x === '#projectList' ? list : x === '#projectContext' ? context : contextName, selectProject: x => { selection = x; }, editProject: (p, menu) => { opened = { p, menu }; }, h: (tag, attrs, ...children) => ({ tag, attrs, children }) };
  vm.runInNewContext(code + '; this.renderProjects = renderProjects', ctx);
  ctx.renderProjects();
  const [first, second] = list.children;
  first.children[1].attrs.onclick();
  assert.equal(opened.p.id, 'a');
  assert.equal(opened.menu, first.children[1]);
  assert.equal(S.project, 'b');
  second.children[0].attrs.onclick();
  assert.equal(selection, 'b');
  assert.equal(contextName.textContent, 'Beta');
});
