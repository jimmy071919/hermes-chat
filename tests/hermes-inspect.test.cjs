const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function launch(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'hermes-inspect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ profile: 'test', timestamp: 1, documents: [{ name: 'SOUL.md', content: 'fixture' }], skills: [], references: [], config: {}, limitations: 'fixture' }));
  const probe = http.createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', HERMES_API_KEY: 'test', APP_PASSWORD: options.password ?? 'test-password', DATA_DIR: dir, HERMES_INSPECT_FILE: file, HERMES_ENV_FILE: '/nonexistent', TLS_CERT_FILE: '', TLS_KEY_FILE: '' };
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  t.after(() => proc.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/login'); return { base, file }; } catch { await new Promise(r => setTimeout(r, 20)); } }
  throw Error('test server did not start');
}

test('snapshot requires login and fails closed for bad files', async t => {
  const { base, file } = await launch(t);
  const get = cookie => fetch(base + '/api/hermes-inspect', { headers: cookie ? { cookie } : {} });
  assert.equal((await get()).status, 401);
  assert.equal((await get('hermes_chat=invalid')).status, 401);
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await get(cookie);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).documents[0].content, 'fixture');
  assert.equal((await fetch(base + '/hermes-inspect.json', { headers: { cookie } })).status, 404);
  fs.writeFileSync(file, '{'); assert.equal((await get(cookie)).status, 503);
  fs.unlinkSync(file); fs.symlinkSync(path.join(__dirname, '../server.mjs'), file); assert.equal((await get(cookie)).status, 503);
});

test('snapshot is unavailable when password protection is disabled', async t => {
  const { base } = await launch(t, { password: '' });
  assert.equal((await fetch(base + '/api/hermes-inspect')).status, 503);
});
