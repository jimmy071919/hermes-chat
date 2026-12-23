const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('picker preserves explicit provider and resets unknown sessions without guessing', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('const LS ='), source.indexOf('// ---------- utils ----------'));
  const store = new Map();
  const nodes = { '#modelName': { append() {} }, '#modelBtn': { setAttribute() {} }, '#modelMenu': { hidden: true, setAttribute() {} } };
  const context = { S: { model: null, effort: '', current: 's1', models: { global: { provider: 'p1', model: 'shared' }, providers: [{ slug: 'p1', models: ['shared'] }, { slug: 'p2', models: ['shared'] }] }, sessions: [{ id: 's2', model: 'shared' }] }, localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }, $: s => nodes[s], h: () => ({}), toast() {} };
  vm.createContext(context);
  vm.runInContext(code, context);
  vm.runInContext("chooseModel({provider:'p2',model:'shared'}); S.effort='high'; persistModelChoice()", context);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('modelRequestFields()', context))), { provider: 'p2', model: 'shared', model_options: { reasoning: { effort: 'high' } } });
  vm.runInContext("applySessionModel('s2')", context);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('modelRequestFields()', context))), {});
  vm.runInContext("applySessionModel('s1')", context);
  assert.equal(context.S.model.provider, 'p2');
  vm.runInContext('chooseModel(null)', context);
  assert.equal(vm.runInContext('modelRequestFields().model', context), undefined);
});

test('clears saved model overrides when their provider is no longer authenticated', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = source.slice(source.indexOf('const LS ='), source.indexOf('// ---------- utils ----------'));
  const store = new Map([['hc.model.s.stale', JSON.stringify({ model: { provider: 'openai-api', model: 'gpt-4o' }, effort: 'high' })]]);
  const nodes = { '#modelName': { append() {} }, '#modelBtn': { setAttribute() {} } };
  const context = { S: { model: null, effort: '', current: 'stale', models: { loaded: true, error: null, global: { provider: 'openai-codex', model: 'gpt-6-luna' }, providers: [{ slug: 'openai-codex', models: ['gpt-6-luna'] }] } }, localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }, $: s => nodes[s], h: () => ({}) };
  vm.createContext(context);
  vm.runInContext(code, context);
  vm.runInContext("applySessionModel('stale')", context);
  assert.equal(context.S.model, null);
  assert.equal(context.S.effort, '');
  assert.equal(store.has('hc.model.s.stale'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('modelRequestFields()', context))), {});
});

test('both proxy run paths forward model and provider without changing them', async t => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const reservation = http.createServer(); await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, 'models-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HERMES_URL: `http://127.0.0.1:${upstream.address().port}`, HERMES_API_KEY: 'test', APP_PASSWORD: '', DATA_DIR: dir, HERMES_ENV_FILE: '/nonexistent', TLS_CERT_FILE: '', TLS_KEY_FILE: '' }, stdio: 'ignore' });
  t.after(() => proc.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/config'); break; } catch { await new Promise(r => setTimeout(r, 20)); } }
  const fields = { model: 'shared', provider: 'p2', model_options: { reasoning: { effort: 'high' } } };
  for (const [url, body] of [['/api/runs', { session_id: 's1', input: 'hello', ...fields }], ['/api/sessions/s1/chat/stream', { message: 'hello', ...fields }]]) {
    const response = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'test' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(seen.map(x => x.url), ['/v1/runs', '/api/sessions/s1/chat/stream']);
  for (const { body } of seen) for (const [key, value] of Object.entries(fields)) assert.deepEqual(body[key], value);
});
