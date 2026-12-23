'use strict';

(() => {
  const panel = $('#agentsPanel'), body = $('#agentsBody'), status = $('#agentsStatus');
  const badge = $('#agentsCount'), back = $('#agentsBack'), title = $('#agentsTitle');
  const STALE_SECONDS = 600;
  let children = [], listFor = null, viewing = null, viewSnapshot = null, viewCount = null, busy = false, lastFetch = 0, version = 0;

  const label = (s) => (s.title || s.preview || s.id).replace(/^Subagent:\s*/, '');
  const fmtTime = (t) => t ? new Date(t * 1000).toLocaleTimeString() : '';
  const fmtDur = (sec) => { sec = Math.max(0, Math.round(sec)); return sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`; };
  function state(s) {
    if (s.ended_at) return { key: 'done', text: s.end_reason && !/close|complete/.test(s.end_reason) ? `已結束（${s.end_reason}）` : '已完成' };
    const last = s.last_active || s.started_at || 0;
    if (Date.now() / 1000 - last > STALE_SECONDS) return { key: 'stale', text: '無回應' };
    return { key: 'running', text: '執行中' };
  }

  function descendants(all, root) {
    const byParent = new Map();
    for (const s of all) { if (!byParent.has(s.parent_session_id)) byParent.set(s.parent_session_id, []); byParent.get(s.parent_session_id).push(s); }
    const out = [];
    const walk = (pid, depth) => {
      for (const s of (byParent.get(pid) || []).sort((a, b) => (a.started_at || 0) - (b.started_at || 0))) {
        if (out.some((x) => x.id === s.id)) continue;
        out.push({ ...s, depth }); walk(s.id, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }

  async function fetchList() {
    const sid = S.current, v = ++version;
    if (!sid) { children = []; listFor = null; render(); return; }
    const d = await api('/api/sessions?source=subagent&include_children=true&limit=200');
    if (v !== version || sid !== S.current) return;
    children = descendants(d.data || [], sid); listFor = sid; lastFetch = Date.now();
    render();
  }

  function updateBadge() {
    const running = children.filter((s) => state(s).key === 'running').length;
    badge.hidden = !children.length;
    badge.textContent = running ? `${running}▶` : children.length;
    $('#agentsBtn').title = running ? `子 agent：${running} 個執行中，共 ${children.length} 個` : `子 agent：共 ${children.length} 個`;
  }

  function renderList() {
    back.hidden = true; title.textContent = '子 agent';
    body.innerHTML = '';
    if (!S.current) { status.textContent = ''; body.append(h('div', { class: 'note' }, '開啟聊天後，這裡會列出此聊天派出的子 agent。')); return; }
    status.textContent = lastFetch ? `更新於 ${new Date(lastFetch).toLocaleTimeString()}` : '讀取中…';
    if (!children.length) { body.append(h('div', { class: 'note' }, '此聊天尚未派出子 agent。')); return; }
    for (const s of children) {
      const st = state(s);
      const dur = (s.ended_at || Date.now() / 1000) - (s.started_at || 0);
      const meta = `${fmtTime(s.started_at)} 開始 · ${fmtDur(dur)} · ${s.tool_call_count ?? 0} 次工具 · ${s.message_count ?? 0} 則訊息${s.model ? ' · ' + s.model : ''}`;
      body.append(h('button', { type: 'button', class: 'agent-item' + (s.depth ? ' nested' : ''), style: s.depth > 1 ? `margin-left:${s.depth * 16}px;width:calc(100% - ${s.depth * 16}px)` : null, onclick: () => openChild(s.id) },
        h('b', { title: label(s) }, h('i', { class: 'agent-state ' + st.key }, st.text), label(s)),
        h('span', {}, meta)));
    }
  }

  function renderDetailHead() {
    const s = children.find((x) => x.id === viewing) || { id: viewing };
    const st = state(s);
    back.hidden = false; title.textContent = label(s);
    status.textContent = `${st.text} · ${s.tool_call_count ?? 0} 次工具 · ${s.message_count ?? 0} 則訊息 · 更新於 ${new Date().toLocaleTimeString()}`;
  }

  async function loadDetail(quiet) {
    const id = viewing;
    let data;
    try { data = await api(`/api/sessions/${encodeURIComponent(id)}/messages?limit=500`); }
    catch (e) { if (viewing === id) { status.textContent = '讀取失敗：' + e.message; } return; }
    if (viewing !== id) return;
    const msgs = data.data || [];
    const snap = JSON.stringify(msgs);
    renderDetailHead();
    if (quiet && snap === viewSnapshot) return;
    const opened = [...body.querySelectorAll('details')].map((d) => d.open);
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const top = body.scrollTop;
    const box = h('div', { class: 'agent-messages' });
    renderHistory(msgs, box);
    body.innerHTML = ''; body.append(box);
    if (quiet) body.querySelectorAll('details').forEach((d, i) => { if (i < opened.length) d.open = opened[i]; });
    if (!msgs.length) body.append(h('div', { class: 'note' }, '尚無紀錄。'));
    viewSnapshot = snap; viewCount = msgs.length;
    body.scrollTop = !quiet || atBottom ? body.scrollHeight : top;
  }

  function openChild(id) { viewing = id; viewSnapshot = null; body.innerHTML = ''; status.textContent = '讀取中…'; back.hidden = false; loadDetail(false); }
  function render() { updateBadge(); if (panel.hidden) return; if (viewing) renderDetailHead(); else renderList(); }

  async function tick(force) {
    if (busy) return;
    if (listFor !== S.current) { viewing = null; viewSnapshot = null; children = []; lastFetch = 0; updateBadge(); if (!panel.hidden) renderList(); force = true; }
    const running = children.some((s) => state(s).key === 'running') || S.runs.has(S.current);
    const due = force || (!panel.hidden && Date.now() - lastFetch > 4000) || (running && Date.now() - lastFetch > 8000);
    if (!due) return;
    busy = true;
    try {
      await fetchList();
      if (!panel.hidden && viewing) {
        const s = children.find((x) => x.id === viewing);
        if (!viewSnapshot || !s || state(s).key === 'running' || force || s.message_count !== viewCount) await loadDetail(true);
      }
    } catch (e) { if (!panel.hidden) status.textContent = '讀取失敗：' + e.message; }
    finally { busy = false; }
  }

  $('#agentsBtn').addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { $('#filesPanel').hidden = true; render(); tick(true); }
  });
  $('#filesBtn').addEventListener('click', () => { if (!$('#filesPanel').hidden) panel.hidden = true; });
  $('#agentsClose').addEventListener('click', () => { panel.hidden = true; });
  $('#agentsRefresh').addEventListener('click', () => tick(true));
  back.addEventListener('click', () => { viewing = null; viewSnapshot = null; renderList(); });
  window.addEventListener('hermes:subagent', (e) => { if (e.detail?.sid === S.current) { lastFetch = 0; tick(true); } });
  setInterval(() => tick(false), 2000);
  tick(true);
})();
