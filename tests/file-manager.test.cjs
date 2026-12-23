const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('file manager lists scoped files and rejects unsafe deletion', async t => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, 'files-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reservation = http.createServer();
  await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HERMES_API_KEY: 'test', APP_PASSWORD: '', DATA_DIR: dir, DOWNLOAD_ROOTS: '', HERMES_ENV_FILE: '/nonexistent', TLS_CERT_FILE: '', TLS_KEY_FILE: '' }, stdio: 'ignore' });
  t.after(() => proc.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/config'); break; } catch { await new Promise(r => setTimeout(r, 20)); } }
  const workspace = path.join(dir, 'workspace');
  const uploaded = path.join(workspace, 'chat1', 'uploads', 'test.txt');
  const output = path.join(workspace, 'projects', 'a'.repeat(32), 'outputs', 'nested', 'result.txt');
  for (const f of [uploaded, output]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'hello'); }
  const outside = path.join(dir, 'outside.txt'); fs.writeFileSync(outside, 'keep');
  fs.symlinkSync(outside, path.join(path.dirname(uploaded), 'link'));
  const req = (method, body) => fetch(base + '/api/files/manage', { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const listed = await (await req('GET')).json();
  assert.deepEqual(new Set(listed.files.map(f => f.path)), new Set([uploaded, output]));
  assert.equal((await req('DELETE', { path: outside })).status, 403);
  assert.equal((await req('DELETE', { path: path.join(path.dirname(uploaded), 'link') })).status, 403);
  assert.equal((await req('DELETE', { path: uploaded })).status, 200);
  assert.equal(fs.existsSync(uploaded), false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.equal((await req('DELETE', { path: uploaded })).status, 404);
  assert.equal((await (await req('GET')).json()).files.length, 1);
});
