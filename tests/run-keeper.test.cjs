const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'), {spawn} = require('node:child_process'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('server keeps an upstream subscription alive after the browser disconnects', async t => {
  let state = 'running', open = 0, requests = [];
  const streams = [];
  const upstream = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url.startsWith('/v1/runs/run_k/events')) {
      open++; streams.push(res);
      req.on('close', () => open--);
      res.writeHead(200, {'content-type': 'text/event-stream'});
      res.write(': open\n\n');
      if (req.url.includes('last_seq=-1')) res.write('id: 0\ndata: {"event":"message.delta","seq":0,"delta":"a"}\n\n');
      return;
    }
    if (req.url === '/v1/runs/run_k') { res.writeHead(200, {'content-type': 'application/json'}); return res.end(JSON.stringify({status: state})); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r)); t.after(() => upstream.closeAllConnections()); t.after(() => upstream.close());
  const reservation = http.createServer(); await new Promise(r => reservation.listen(0, '127.0.0.1', r)); const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'chat-test-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const proc = spawn(process.execPath, ['server.mjs'], {cwd: path.join(__dirname, '..'), env: {...process.env, PORT: String(port), HOST: '127.0.0.1', HERMES_URL: `http://127.0.0.1:${upstream.address().port}`, HERMES_API_KEY: 'k', APP_PASSWORD: '', DATA_DIR: dir, HERMES_ENV_FILE: '/nonexistent', TLS_CERT_FILE: '', TLS_KEY_FILE: ''}, stdio: 'ignore'}); t.after(() => proc.kill());
  const base = `http://127.0.0.1:${port}`; for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/config'); break; } catch { await sleep(20); } }
  const ac = new AbortController();
  const r = await fetch(base + '/api/runs/run_k/events?last_seq=-1', {signal: ac.signal});
  await r.body.getReader().read();
  await sleep(100);
  assert.equal(open, 2);
  ac.abort(); await sleep(150);
  assert.equal(open, 1);
  await fetch(base + '/api/runs/run_k/events?last_seq=0').then(x => x.body.cancel()).catch(() => {});
  await sleep(100);
  const keeperUrls = requests.filter(u => u.startsWith('/v1/runs/run_k/events'));
  assert.equal(keeperUrls.length, 3);
  for (const s of streams.splice(0)) s.end();
  await sleep(3400);
  assert.ok(requests.includes('/v1/runs/run_k'));
  assert.equal(open, 1);
  assert.equal(requests.filter(u => u.startsWith('/v1/runs/run_k/events?last_seq=0')).length, 2);
  state = 'completed';
  for (const s of streams.splice(0)) s.end();
  await sleep(300);
  assert.equal(open, 0);
  const before = requests.length; await sleep(3300);
  assert.equal(requests.length, before);
});

test('expired run transport shows running state and reloads history when done', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('function activeRun()'), source.indexOf('// ---------- approvals'));
  let polls = 0, opened = [], metas = [], statuses = [];
  const S = {runs: new Map(), current: 's', skillRefs: [], attachments: []};
  const view = {setStreaming() {}, finishTools() {}, status(t) { statuses.push(t); }, meta(t) { metas.push(t); }, setText() {}, error(t) { throw Error(t); }};
  const ctx = {S, console, JSON, encodeURIComponent, AbortController, managingSessions: false,
    localStorage: {removeItem() {}}, $: () => ({value: '', disabled: false, classList: {add() {}, remove() {}}, setAttribute() {}}), hideApproval() {}, updateSendState() {}, loadSessions() {}, refreshFiles() {}, setPetState() {},
    openSession: (id, o) => opened.push([id, o]), setTimeout: fn => queueMicrotask(fn),
    fetch: async () => ({status: 404, ok: false}),
    api: async () => ({status: ++polls < 3 ? 'running' : 'completed', output: 'done'})};
  vm.createContext(ctx); vm.runInContext(code, ctx);
  const st = {sid: 's', runId: 'run_x', view, seq: 5, ctrl: new AbortController()};
  S.runs.set('s', st);
  await ctx.followRun(st);
  assert.equal(polls, 3);
  assert.ok(metas.some(m => m.includes('仍在執行中')));
  assert.ok(!metas.some(m => m.includes('連線中斷')));
  assert.ok(!statuses.some(m => m.includes('連線中斷')));
  assert.equal(JSON.stringify(opened), JSON.stringify([['s', {quiet: true}]]));
  assert.equal(S.runs.size, 0);
});
