const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const code = source.slice(source.indexOf('function renderSessions() {'), source.indexOf('function sessionMenu('));

test('batch selection respects visible filters, confirmation, running sessions and partial failures', async () => {
  const els = {};
  for (const name of ['search','sessionList','batchCount','batchDelete','batchClear','batchAll','batchCancel','batchControls','manageSessions']) {
    els['#'+name] = { value: '', children: [], append(x) { this.children.push(x); }, set innerHTML(v) { this.children = []; } };
  }
  const S = { sessions: [{id:'a',title:'A'}, {id:'b',title:'B'}, {id:'c',title:'C'}, {id:'run',title:'Running'}], links: {a:'p',b:'p',c:'other',run:'p'}, projects: [], project:'p', current:'a', runs:new Map([['run',{sid:'run'}]]) };
  let consent = false, prompts = [], calls = [], messages = [], newChats = 0;
  const ctx = { S, sessionProjectId: id => S.links[id], sessionFilter:'all', managingSessions:true, batchBusy:false, sessionsLoadVersion:0, selectedSessions:new Set(),
    $: sel => els[sel], document:{querySelector:()=>null}, sessionKind:()=> 'web', isXiaozhi:()=>false, ccLabel:()=>'', ICON:{more:''}, svg:()=>({}), openSession(){}, sessionMenu(){},
    h: (tag, attrs, ...children) => ({tag, attrs, children:children.filter(x=>x != null && x !== false)}),
    askDialog: async (_title, message) => (prompts.push(message), consent),
    api: async (url, options) => { calls.push([url,options.method]); if (url.endsWith('/b')) throw Error('failure'); },
    toast: message => messages.push(message), newChat:()=>{newChats++; S.current=null;}, encodeURIComponent,
  };
  vm.createContext(ctx); vm.runInContext(code,ctx);
  const rows = () => els['#sessionList'].children.filter(x=>x.attrs.class?.startsWith('sess'));
  ctx.renderSessions(); assert.equal(rows().length, 3);
  assert.equal(rows()[2].children[0].attrs.disabled, true);
  els['#batchAll'].onclick(); assert.deepEqual([...ctx.selectedSessions].sort(), ['a','b']);
  S.project = 'other'; ctx.renderSessions(); els['#batchAll'].onclick();
  assert.deepEqual([...ctx.selectedSessions].sort(), ['a','b','c']);
  await ctx.deleteSelectedSessions(); assert.equal(calls.length,0); assert.match(prompts[0], /3/);
  consent=true; await ctx.deleteSelectedSessions();
  assert.deepEqual(calls.map(x=>x[0]), ['/api/sessions/a','/api/sessions/b','/api/sessions/c']);
  assert.deepEqual(S.sessions.map(x=>x.id), ['b','run']); assert.deepEqual([...ctx.selectedSessions], ['b']);
  assert.equal(S.project, 'other'); assert.equal(newChats,1); assert.match(messages[0], /1 個失敗/);
  ctx.setSessionManagement(false); assert.equal(ctx.selectedSessions.size,0); assert.equal(els['#batchControls'].hidden,true);
});
