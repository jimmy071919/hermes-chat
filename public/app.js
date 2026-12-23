/* Hermes Chat — frontend (no build step) */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const svg = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = d; return s; };
const ICON = {
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  dl: '<path d="M12 4v12M6 11l6 6 6-6M5 20h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
};

const S = {
  sessions: [],
  projects: [], links: {}, project: null,
  current: null,          // session id
  runs: new Map(),
  skillRefs: [],
  attachments: [],        // { id, file, isImage, preview, modelUrl, status, uploaded, xhr }
  config: { downloadRoots: [] },
  pendingApproval: null,
  models: { providers: [], global: null, loaded: false },
  model: null,            // { provider, model } or null = Hermes default
  effort: '',             // '' | low | medium | high
};

// ---------- model picker ----------
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const PROVIDER_SHORT = { anthropic: 'Anthropic', 'openai-codex': 'ChatGPT 訂閱', 'openai-api': 'OpenAI API' };

async function loadModelOptions(refresh) {
  try {
    const d = await api(`/api/model/options${refresh ? '?refresh=1' : ''}`);
    S.models = {
      loaded: true,
      global: d.model ? { provider: d.provider, model: d.model } : null,
      providers: (d.providers || []).filter((p) => p.authenticated && (p.models || []).length).map((p) => ({
        slug: p.slug, name: p.name, current: p.is_current,
        models: p.models.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean),
        caps: p.capabilities || {},
      })),
    };
  } catch (e) { S.models.loaded = true; S.models.error = e.message; console.warn('model options', e); }
  updateModelButton();
  if (!$('#modelMenu').hidden) renderModelMenu();
}

function effectiveModel() { return S.model || S.models.global; }
function modelCaps(sel) {
  if (!sel) return {};
  return S.models.providers.find((p) => p.slug === sel.provider)?.caps?.[sel.model] || {};
}
function updateModelButton() {
  const sel = effectiveModel();
  const name = $('#modelName');
  name.textContent = S.model ? sel.model : '未指定模型';
  const effLabel = { low: '低', medium: '中', high: '高' }[S.effort];
  if (effLabel) name.append(h('span', { class: 'eff' }, ` · ${effLabel}`));
  $('#modelBtn').title = S.model ? `要求使用 ${PROVIDER_SHORT[sel.provider] || sel.provider} · ${sel.model}` : '未指定模型；由 Hermes 決定';
}

function renderModelMenu() {
  const list = $('#modelList'); list.innerHTML = '';
  const q = $('#modelSearch').value.trim().toLowerCase();
  const sel = effectiveModel();
  const check = () => { const s = svg(ICON.check); s.setAttribute('class', 'ck'); return s; };
  const g = S.models.global;
  if (!q) {
    list.append(h('button', { type: 'button', class: 'mm-item' + (!S.model ? ' sel' : ''), onclick: () => chooseModel(null) },
      h('span', { class: 'nm' }, '不指定模型', g ? h('span', { class: 'sub' }, `全域預設：${PROVIDER_SHORT[g.provider] || g.provider} · ${g.model}`) : null), check()));
  }
  if (S.models.error) list.append(h('div', { class: 'mm-empty' }, '模型清單載入失敗，請重新整理。'));
  for (const p of S.models.providers) {
    const models = p.models.filter((m) => !q || m.toLowerCase().includes(q) || p.name.toLowerCase().includes(q));
    if (!models.length) continue;
    list.append(h('div', { class: 'mm-group' }, p.name));
    for (const m of models) {
      const caps = p.caps[m] || {};
      const isSel = S.model && sel && sel.provider === p.slug && sel.model === m;
      list.append(h('button', { type: 'button', role: 'option', class: 'mm-item' + (isSel ? ' sel' : ''), onclick: () => chooseModel({ provider: p.slug, model: m }) },
        h('span', { class: 'nm' }, m),
        caps.reasoning ? h('span', { class: 'tag' }, '推理') : null,
        caps.fast ? h('span', { class: 'tag' }, 'fast') : null,
        check()));
    }
  }
  if (!list.children.length) list.append(h('div', { class: 'mm-empty' }, S.models.loaded ? '沒有符合的模型' : '載入中…'));
  // effort segment
  const seg = $('#effortSeg');
  seg.classList.toggle('disabled', sel ? modelCaps(sel).reasoning === false : false);
  seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.effort));
}

function chooseModel(sel) {
  S.model = sel;
  persistModelChoice();
  updateModelButton(); closeModelMenu();
  toast(sel ? `下次訊息將要求使用 ${PROVIDER_SHORT[sel.provider] || sel.provider} · ${sel.model}` : '下次訊息不指定模型或供應商');
}
function persistModelChoice() {
  const v = { model: S.model, effort: S.effort };
  LS.set('hc.model.last', v);
  if (S.current) LS.set(`hc.model.s.${S.current}`, v);
}
function openModelMenu() {
  $('#modelMenu').hidden = false; $('#modelBtn').setAttribute('aria-expanded', 'true');
  $('#modelSearch').value = ''; renderModelMenu();
  if (!isMobile()) $('#modelSearch').focus();
  if (!S.models.loaded) loadModelOptions();
}
function closeModelMenu() { $('#modelMenu').hidden = true; $('#modelBtn').setAttribute('aria-expanded', 'false'); }

function applySessionModel(sessionId) {
  const key = sessionId ? `hc.model.s.${sessionId}` : 'hc.model.last';
  const saved = LS.get(key);
  const selected = saved?.model;
  const provider = selected && S.models.providers.find((p) => p.slug === selected.provider);
  if (selected && S.models.loaded && !S.models.error && !provider?.models.includes(selected.model)) {
    LS.set(key, null);
    S.model = null;
    S.effort = '';
  } else if (saved) { S.model = saved.model || null; S.effort = saved.effort || ''; }
  else {
    S.effort = '';
    S.model = null;
  }
  updateModelButton();
}
function modelRequestFields() {
  const f = {};
  if (S.model) Object.assign(f, { model: S.model.model, provider: S.model.provider });
  if (S.effort) f.model_options = { reasoning: { effort: S.effort } };
  return f;
}

// ---------- utils ----------
const api = async (path, opts = {}) => {
  const r = await fetch(path, {
    ...opts,
    headers: { ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
  });
  if (r.status === 401) { location.href = '/login'; throw new Error('login required'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || `HTTP ${r.status}`);
  return data;
};
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
const extOf = (name) => (name.match(/\.([A-Za-z0-9]{1,6})$/)?.[1] || 'FILE').toUpperCase();
const IMG_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const dlUrl = (p, inline) => `/api/files/download?path=${encodeURIComponent(p)}${inline ? '&inline=1' : ''}`;
const basename = (p) => p.split('/').filter(Boolean).pop() || p;
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
function isMobile() { return matchMedia('(max-width: 820px)').matches; }

function fileChip(name, { href, size, sub } = {}) {
  return h(href ? 'a' : 'div', { class: 'file-chip', href, download: href ? name : null, title: name },
    h('span', { class: 'ico' }, extOf(name).slice(0, 4)),
    h('span', { class: 'meta' }, h('b', {}, name), h('span', {}, sub || (size != null ? fmtSize(size) : '檔案'))),
    href ? h('span', { class: 'dl' }, svg(ICON.dl)) : null);
}

// ---------- markdown ----------
marked.setOptions({ gfm: true, breaks: true });
const PATH_CHARS = "[^\\s`'\"<>()\\[\\]{}，。、；：！？「」]";
const PATH_RE = new RegExp(`(/(?:${PATH_CHARS}+/)*${PATH_CHARS}+\\.[A-Za-z0-9]{1,8})(?![A-Za-z0-9/])`, 'g');

function isDownloadable(p) {
  if (p.split('/').some((seg) => seg.length > 1 && seg.startsWith('.'))) return false;
  return S.config.downloadRoots.some((r) => p === r || p.startsWith(r + '/'));
}

function preprocessMedia(text) {
  // MEDIA:/abs/path tags → inline image / link (Hermes convention for "send this file")
  return text.replace(/(^|\s)MEDIA:\s*(\/[^\s]+)/g, (m, pre, p) => {
    p = p.replace(/[.,;:!?)\]]+$/, '');
    if (!isDownloadable(p)) return m;
    return IMG_RE.test(p) ? `${pre}\n\n![${basename(p)}](${dlUrl(p, true)})\n\n` : `${pre}[${basename(p)}](${dlUrl(p)})`;
  });
}

function renderMarkdown(text, el, { final = true } = {}) {
  const html = DOMPurify.sanitize(marked.parse(preprocessMedia(text || '')), { ADD_ATTR: ['target', 'download'] });
  el.innerHTML = html;
  const found = new Set();
  // links to local absolute paths / file:// → download links
  el.querySelectorAll('a[href]').forEach((a) => {
    let href = a.getAttribute('href');
    if (href.startsWith('file://')) href = decodeURIComponent(href.slice(7));
    if (href.startsWith('/') && !href.startsWith('/api/') && isDownloadable(href)) {
      a.href = dlUrl(href); a.setAttribute('download', basename(href)); found.add(href);
    } else if (/^https?:/.test(href)) { a.target = '_blank'; a.rel = 'noopener'; }
    if (a.getAttribute('href')?.startsWith('/api/files/download')) {
      const p = new URL(a.href, location.href).searchParams.get('path'); if (p) found.add(p);
    }
  });
  el.querySelectorAll('img').forEach((img) => img.addEventListener('click', () => openLightbox(img.src)));
  // code blocks: header + highlight
  el.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement;
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || '';
    if (final) { try { hljs.highlightElement(code); } catch {} }
    const btn = h('button', { type: 'button', onclick: () => { navigator.clipboard.writeText(code.innerText); btn.textContent = '已複製'; setTimeout(() => (btn.textContent = '複製'), 1500); } }, '複製');
    pre.prepend(h('div', { class: 'code-head' }, h('span', {}, lang || 'code'), btn));
  });
  // absolute paths in text / inline code → links
  if (final) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.parentElement.closest('pre, a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const t = node.nodeValue; PATH_RE.lastIndex = 0;
      if (!PATH_RE.test(t)) continue;
      PATH_RE.lastIndex = 0;
      const frag = document.createDocumentFragment(); let last = 0, m;
      while ((m = PATH_RE.exec(t))) {
        if (!isDownloadable(m[1])) continue;
        frag.append(t.slice(last, m.index));
        frag.append(h('a', { href: dlUrl(m[1]), download: basename(m[1]), title: '下載 ' + m[1] }, m[1]));
        found.add(m[1]); last = m.index + m[0].length;
      }
      if (last === 0) continue;
      frag.append(t.slice(last));
      node.replaceWith(frag);
    }
    const downloads = [...found].filter((p) => !IMG_RE.test(p) || !el.querySelector(`img[src="${CSS.escape(dlUrl(p, true))}"]`));
    if (downloads.length) {
      el.append(h('div', { class: 'files', style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px' },
        downloads.map((p) => fileChip(basename(p), { href: dlUrl(p), sub: '點擊下載' }))));
    }
  }
}

// ---------- attachments in user text ----------
const ATT_LINE = /^\[附件\] (.+?) — (\/.+)$/;
function splitUserText(text) {
  const files = []; const keep = []; let hermesImages = 0;
  for (const line of String(text || '').split('\n')) {
    const m = line.match(ATT_LINE);
    if (m) files.push({ name: m[1], path: m[2] });
    // Hermes rewrites inline images into these notes when it stores the turn
    else if (/^\[Image attached at: .+\]$/.test(line.trim())) hermesImages++;
    else if (/^\[(screenshot|image|photo)\]$/i.test(line.trim())) continue;
    else keep.push(line);
  }
  return { text: keep.join('\n').trim(), files, hermesImages };
}

function renderUser(content) {
  let text = '', images = [];
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part.type === 'text' || part.type === 'input_text') text += (text ? '\n' : '') + part.text;
      else if (part.type === 'image_url' || part.type === 'input_image') images.push(typeof part.image_url === 'string' ? part.image_url : part.image_url?.url);
    }
  } else text = String(content ?? '');
  const { text: body, files, hermesImages } = splitUserText(text);
  const imgFiles = files.filter((f) => IMG_RE.test(f.name));
  const otherFiles = files.filter((f) => !IMG_RE.test(f.name));
  if (!images.length && imgFiles.length) images = imgFiles.map((f) => dlUrl(f.path, true));
  if (!images.length && hermesImages) otherFiles.push(...Array.from({ length: hermesImages }, () => ({ name: '圖片', path: null })));
  const wrap = h('div', { class: 'msg user' });
  if (images.length) wrap.append(h('div', { class: 'imgs' }, images.filter(Boolean).map((src) => h('img', { src, alt: '', onclick: () => openLightbox(src) }))));
  if (otherFiles.length) wrap.append(h('div', { class: 'files' }, otherFiles.map((f) => fileChip(f.name, { href: f.path ? dlUrl(f.path) : null, sub: f.path ? '附件' : '已傳送的圖片' }))));
  if (body) wrap.append(h('div', { class: 'bubble' }, body));
  wrap.append(h('div', { class: 'actions' }, actBtn(ICON.copy, '複製', () => copyText(body))));
  return wrap;
}

function actBtn(icon, title, fn) { return h('button', { type: 'button', title, onclick: fn }, svg(icon)); }
async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('已複製'); } catch { toast('無法複製'); } }

const PETS = {
  ditto: { name: 'Ditto', gif: '/assets/ditto-idle.gif', still: '/assets/ditto-static.png' },
  dog: { name: '小汪', gif: '/assets/puppy-idle.gif', still: '/assets/puppy-static.png' },
  penguin: { name: '企鵝', gif: '/assets/penguin-idle.gif', still: '/assets/penguin-static.png' },
};
const PET_REACTIONS = {
  ditto: ['啵！軟綿綿～', '一起加油！', '想看我變身嗎？'],
  dog: ['汪！來玩吧！', '摸摸頭～', '尾巴搖呀搖！'],
  penguin: ['啾！你好呀！', '一起去滑冰嗎？', '企鵝敬禮！'],
};
const BUILTIN_PETS = new Set(Object.keys(PETS));
let hiddenPets = new Set();
let selectedPet = 'ditto', petPickerOpen = false, petMessage = '', petTimer = 0;
const petReactionIndex = {};
function setPetAsset(id) {
  const pet = PETS[id] || PETS.ditto;
  const image = $('#petImage'), still = $('#petStill'), button = $('#petButton'), companion = $('#petCompanion');
  companion.dataset.pet = id;
  image.src = pet.gif;
  still.srcset = pet.still;
  button.title = `點我和${pet.name}互動`;
  button.setAttribute('aria-label', `和${pet.name}互動`);
}
function renderPetPicker() {
  const picker = $('#petPicker');
  picker.innerHTML = '';
  for (const [id, pet] of Object.entries(PETS)) {
    if (hiddenPets.has(id)) continue;
    picker.append(h('button', { type: 'button', class: 'pet-option', 'aria-pressed': String(id === selectedPet), onclick: () => selectPet(id) }, h('img', { src: pet.still, alt: '' }), h('span', {}, pet.name)));
  }
}
function closePetPicker() {
  petPickerOpen = false;
  const picker = $('#petPicker'), button = $('#petPickerButton'), bubble = $('#petBubble');
  if (!picker) return;
  picker.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  bubble.hidden = !petMessage;
}
function togglePetPicker() {
  petPickerOpen = !petPickerOpen;
  $('#petPicker').hidden = !petPickerOpen;
  $('#petPickerButton').setAttribute('aria-expanded', String(petPickerOpen));
  $('#petBubble').hidden = petPickerOpen || !petMessage;
}
function selectPet(id) {
  if (!PETS[id]) return;
  selectedPet = id;
  LS.set('hc.pet', id);
  setPetAsset(id);
  renderPetPicker();
  closePetPicker();
  setPetState('play', `${PETS[id].name}來陪你啦！`, 2200);
}
function reactToPet() {
  if (petPickerOpen) closePetPicker();
  const reactions = PET_REACTIONS[selectedPet] || [`${PETS[selectedPet]?.name || ''}來囉！`, '一起加油！', '摸摸～'];
  if (!reactions.length) return;
  const index = petReactionIndex[selectedPet] || 0;
  petReactionIndex[selectedPet] = (index + 1) % reactions.length;
  setPetState('play', reactions[index], 1900);
}
function initPet() {
  const saved = LS.get('hc.pet');
  selectedPet = PETS[saved] ? saved : 'ditto';
  setPetAsset(selectedPet);
  renderPetPicker();
  $('#petButton').addEventListener('click', reactToPet);
  $('#petPickerButton').addEventListener('click', togglePetPicker);
  document.addEventListener('click', (event) => { if (!$('#petCompanion').contains(event.target)) closePetPicker(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closePetPicker(); });
}
const PET_SCALE_MIN = 0.5, PET_SCALE_MAX = 3;
function setPetScale(v, save = true) {
  const scale = Math.round(Math.min(PET_SCALE_MAX, Math.max(PET_SCALE_MIN, Number(v) || 1)) * 100) / 100;
  $('#petCompanion').style.setProperty('--pet-scale', scale);
  $('#petResize').setAttribute('aria-valuenow', String(Math.round(scale * 100)));
  if (save) LS.set('hc.petScale', scale === 1 ? null : scale);
  for (const el of document.querySelectorAll('.pet-size-input')) { el.value = String(Math.round(scale * 100)); el.nextElementSibling.textContent = `${Math.round(scale * 100)}%`; }
  return scale;
}
const petScale = () => Number(getComputedStyle($('#petCompanion')).getPropertyValue('--pet-scale')) || 1;
function initPetResize() {
  const handle = $('#petResize'), companion = $('#petCompanion');
  setPetScale(LS.get('hc.petScale') || 1, false);
  let start = null;
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); handle.setPointerCapture(e.pointerId);
    const r = companion.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, scale: petScale(), w: r.width, h: r.height };
    companion.classList.add('resizing');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!start) return;
    const grow = Math.max((start.x - e.clientX) / start.w, (e.clientY - start.y) * -1 / start.h);
    setPetScale(start.scale * (1 + grow), false);
  });
  const end = () => { if (!start) return; start = null; companion.classList.remove('resizing'); setPetScale(petScale()); };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', () => setPetScale(1));
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowUp: 0.1, ArrowRight: 0.1, ArrowDown: -0.1, ArrowLeft: -0.1 }[e.key];
    if (step) { e.preventDefault(); setPetScale(petScale() + step); } else if (e.key === 'Home') { e.preventDefault(); setPetScale(1); }
  });
}
async function loadPets() {
  let d;
  try { d = await api('/api/pets'); } catch { return; }
  for (const id of Object.keys(PETS)) if (!BUILTIN_PETS.has(id)) delete PETS[id];
  for (const p of d.pets || []) PETS[p.id] = { name: p.name, custom: true, meta: p, gif: `/api/pets/${p.id}/idle.gif?v=${p.updated}`, still: `/api/pets/${p.id}/still.png?v=${p.updated}` };
  hiddenPets = new Set((d.hidden || []).filter((id) => PETS[id]));
  const visible = Object.keys(PETS).filter((id) => !hiddenPets.has(id));
  const saved = LS.get('hc.pet');
  selectedPet = PETS[saved] && !hiddenPets.has(saved) ? saved : visible.includes(selectedPet) ? selectedPet : visible[0] || 'ditto';
  setPetAsset(selectedPet);
  renderPetPicker();
}
function setPetState(state, message, duration = 0) {
  const pet = $('#petCompanion'), bubble = $('#petBubble');
  if (!pet || !bubble) return;
  clearTimeout(petTimer);
  pet.dataset.state = state;
  petMessage = message;
  bubble.textContent = message;
  bubble.hidden = !message || petPickerOpen;
  if (duration) petTimer = setTimeout(() => { pet.dataset.state = 'idle'; petMessage = ''; bubble.textContent = ''; bubble.hidden = true; }, duration);
}
function updatePetStatus(text) {
  if (text.includes('核准')) setPetState('approval', '等你點頭…');
  else if (text.includes('執行：')) setPetState('tool', '我去找答案！');
  else if (/連線|確認工作/.test(text)) setPetState('reconnect', '我在找回連線…');
  else if (text.includes('回覆')) setPetState('reply', '來囉，正在回覆！');
  else if (text.includes('思考')) setPetState('thinking', '我想一下…');
}

class AssistantView {
  constructor() {
    this.text = ''; this.tools = new Map(); this.toolSeq = 0;
    this.toolsEl = h('div', { class: 'tools' });
    this.thinkEl = null;
    this.body = h('div', { class: 'body' });
    this.progressText = h('span');
    this.progress = h('div', { class: 'run-progress', role: 'status', 'aria-live': 'polite', hidden: true }, this.progressText, h('div', { class: 'run-progress-track', 'aria-hidden': 'true' }, h('i')));
    this.actions = h('div', { class: 'actions' }, actBtn(ICON.copy, '複製', () => copyText(this.text)));
    this.el = h('div', { class: 'msg assistant' }, this.toolsEl, this.body, this.progress, this.actions);
    this.raf = 0;
  }
  setStreaming(on) { this.body.classList.toggle('cursor', on && !this.text); this.streaming = on; this.progress.hidden = !on; if (on) this.status('正在思考…'); }
  status(text) { this.progressText.textContent = text; updatePetStatus(text); }
  delta(d) { this.status('正在回覆…'); this.text += d; this.schedule(); }
  setText(t) { this.text = t; this.schedule(true); }
  schedule(final) {
    if (final) { cancelAnimationFrame(this.raf); this.raf = 0; renderMarkdown(this.text, this.body, { final: true }); this.body.classList.remove('cursor'); return; }
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0; renderMarkdown(this.text, this.body, { final: false });
      this.body.classList.toggle('cursor', this.streaming);
      stickToBottom();
    });
  }
  thinking(d) {
    if (!this.thinkEl) {
      this.thinkText = h('div');
      this.thinkEl = h('details', { class: 'thinking' }, h('summary', {}, '思考中…'), this.thinkText);
      this.toolsEl.before(this.thinkEl);
    }
    this.thinkText.textContent += d;
  }
  toolStart(name, preview, args, key) {
    const k = key || `${name}#${++this.toolSeq}`;
    const pre = h('pre', {}, preview || (args ? JSON.stringify(args, null, 2) : ''));
    const el = h('details', { class: 'tool running' }, h('summary', {}, h('span', { class: 'st' }), toolLabel(name, preview)), pre);
    this.toolsEl.append(el);
    this.tools.set(k, { name, el, pre });
    if (this.streaming) this.status(`正在執行：${name || '工具'}…`);
    return k;
  }
  toolEnd(name, ok, preview, key) {
    let entry = key && this.tools.get(key);
    if (!entry) for (const e of this.tools.values()) if (e.name === name && e.el.classList.contains('running')) { entry = e; break; }
    if (!entry) { const k = this.toolStart(name, ''); entry = this.tools.get(k); }
    entry.el.classList.remove('running'); entry.el.classList.add(ok ? 'done' : 'failed');
    if (this.streaming) {
      const active = [...this.tools.values()].find((e) => e.el.classList.contains('running'));
      this.status(active ? `正在執行：${active.name || '工具'}…` : '正在思考…');
    }
    if (preview) appendToolResult(entry.pre, preview);
  }
  finishTools() { for (const e of this.tools.values()) if (e.el.classList.contains('running')) { e.el.classList.remove('running'); e.el.querySelector('summary').append('（結果未知）'); } if (this.thinkEl) this.thinkEl.querySelector('summary').textContent = '思考過程'; }
  commentary(t) { this.toolsEl.append(h('div', { class: 'thinking' }, t)); }
  error(msg) { this.el.append(h('div', { class: 'err-box' }, msg)); }
  meta(t) { this.el.append(h('div', { class: 'meta-line' }, t)); }
}
// Tool output is untrusted: keep it as text, link only explicit HTTP(S) URLs.
function appendToolResult(pre, result) {
  if (pre.textContent) pre.append(document.createTextNode('\n\n── 結果 ──\n'));
  const re = /https?:\/\/[^\s<>"'\\]+/gi;
  let last = 0, match;
  while ((match = re.exec(result))) {
    const url = match[0].replace(/[.,;:!?\)\]]+$/, '');
    pre.append(document.createTextNode(result.slice(last, match.index)));
    pre.append(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url));
    last = match.index + url.length;
  }
  pre.append(document.createTextNode(result.slice(last)));
}
function toolLabel(name, preview) {
  const short = (preview || '').replace(/\s+/g, ' ').slice(0, 70);
  return `${name || 'tool'}${short ? ' · ' + short : ''}`;
}

// ---------- scrolling ----------
const chatEl = () => $('#chat');
let autoStick = true;
function stickToBottom(force) {
  const c = chatEl();
  if (force || autoStick) c.scrollTop = c.scrollHeight;
}

// Project selection filters the sidebar and determines where new chats are created.
async function loadProjects() {
  try {
    S.projects = (await api('/api/projects')).projects;
    if (!S.projects.some(p => p.id === S.project)) S.project = S.current ? sessionProjectId(S.current) : defaultProjectId();
    renderProjects(); renderSessions();
  }
  catch (e) { toast('載入專案失敗：' + e.message); }
}
function defaultProjectId() { return S.projects.find(p => p.default)?.id || null; }
function sessionProjectId(id) { return S.projects.some(p => p.id === S.links[id]) ? S.links[id] : defaultProjectId(); }
function renderProjects() {
  const active = S.projects.find(p => p.id === S.project);
  $('#projectContext').hidden = !active;
  $('#projectContextName').textContent = active?.name || '';
  const list = $('#projectList'); list.innerHTML = '';
  for (const p of S.projects) {
    const selected = S.project === p.id;
    const handle = p.default ? h('span', { class: 'project-handle', 'aria-hidden': 'true' }, '▱') : h('span', { class: 'project-handle draggable', title: '拖曳調整順序', onpointerdown: e => dragProject(e, p.id) }, '▱');
    const item = h('button', { type: 'button', class: 'project-row' + (selected ? ' active' : ''), onclick: () => selectProject(p.id), onkeydown: e => moveProjectKey(e, p.id), title: p.name, 'aria-pressed': String(selected) }, handle, h('span', { class: 'project-name' }, p.name));
    const menu = h('button', { type: 'button', class: 'project-row-menu', 'aria-label': `${p.name} 專案管理`, 'aria-haspopup': 'dialog', title: '專案管理', onclick: () => editProject(p, menu) }, '⋯');
    list.append(h('div', { class: 'project-item', 'data-id': p.id }, item, menu));
  }
}
async function saveProjectOrder(ids) {
  const before = S.projects;
  S.projects = [...S.projects.filter(p => p.default), ...ids.map(id => S.projects.find(p => p.id === id && !p.default)).filter(Boolean)];
  renderProjects();
  try { S.projects = (await api('/api/projects/order', { method: 'PUT', body: JSON.stringify({ ids: S.projects.filter(p => !p.default).map(p => p.id) }) })).projects; renderProjects(); }
  catch (e) { S.projects = before; renderProjects(); toast('儲存順序失敗：' + e.message); }
}
function moveProjectKey(e, id) {
  if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const ids = S.projects.filter(p => !p.default).map(p => p.id), i = ids.indexOf(id), j = i + (e.key === 'ArrowUp' ? -1 : 1);
  if (i < 0 || j < 0 || j >= ids.length) return;
  e.preventDefault(); [ids[i], ids[j]] = [ids[j], ids[i]];
  saveProjectOrder(ids).then(() => document.querySelector(`#projectList [data-id="${id}"] .project-row`)?.focus());
}
function dragProject(e, id) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const list = $('#projectList'), row = list.querySelector(`[data-id="${id}"]`);
  if (!row) return;
  let moved = false;
  row.classList.add('dragging');
  const onMove = ev => {
    const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.project-item');
    if (!target || target === row || target.parentNode !== list) return;
    if (S.projects.find(p => p.id === target.dataset.id)?.default) { if (row !== list.children[1]) { list.insertBefore(row, target.nextSibling); moved = true; } return; }
    const box = target.getBoundingClientRect();
    list.insertBefore(row, ev.clientY < box.top + box.height / 2 ? target : target.nextSibling); moved = true;
  };
  const onUp = () => {
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp); document.removeEventListener('pointercancel', onUp);
    row.classList.remove('dragging');
    if (moved) { row.addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true }); setTimeout(() => saveProjectOrder([...list.children].map(el => el.dataset.id))); }
  };
  document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', onUp); document.addEventListener('pointercancel', onUp);
}
function selectProject(id) {
  S.project = id; renderProjects();
  if (S.current && sessionProjectId(S.current) !== id) newChat(); else renderSessions();
}
function askDialog(title, message, inputLabel, action, initial = '') {
  return new Promise(resolve => {
    const dialog = h('dialog', { class: 'project-dialog project-move-dialog', 'aria-label': title });
    const input = inputLabel ? h('input', { 'aria-label': inputLabel, maxlength: '200', required: true, value: initial }) : null;
    const close = value => { if (dialog.open) dialog.close(); dialog.remove(); resolve(value); };
    const cancel = h('button', { type: 'button', onclick: () => close(null) }, '取消');
    const accept = h('button', { type: 'button', onclick: () => { if (input && !input.value.trim()) { input.focus(); return; } close(input ? input.value.trim() : true); } }, action);
    if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); accept.click(); } });
    dialog.append(h('h2', {}, title), h('p', {}, message), ...(input ? [h('label', {}, inputLabel, input)] : []), h('div', { class: 'project-actions' }, cancel, accept));
    dialog.addEventListener('cancel', e => { e.preventDefault(); close(null); });
    document.body.append(dialog); dialog.showModal(); if (input) input.focus();
  });
}
async function createProject() {
  const name = await askDialog('建立專案', '將聊天與檔案集中在同一個專案。', '專案名稱', '建立');
  if (!name) return;
  try { const p = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) }); S.project = p.id; await loadProjects(); newChat(); }
  catch (e) { toast('建立失敗：' + e.message); }
}
async function deleteProject(project = S.projects.find(p => p.id === S.project)) {
  if (!project || project.default) return;
  if (!await askDialog('刪除專案', `刪除「${project.name}」後，聊天會移至「${S.projects.find(p => p.default)?.name || '日常'}」；原有檔案保留，先前聊天仍可存取。`, null, '刪除專案')) return;
  try {
    await api(`/api/projects/${project.id}`, { method: 'DELETE' });
    sessionsLoadVersion++; for (const id of Object.keys(S.links)) if (S.links[id] === project.id) delete S.links[id];
    if (S.project === project.id) S.project = defaultProjectId(); await loadProjects(); renderSessions(); if (S.current) refreshFiles(); toast('專案已刪除，檔案已保留');
  } catch (e) { toast('刪除失敗：' + e.message); }
}
function assignProject(s) {
  const dialog = h('dialog', { class: 'project-dialog project-move-dialog', 'aria-labelledby': 'moveProjectTitle' });
  const select = h('select', { 'aria-label': '目標專案' });
  for (const p of S.projects) select.append(h('option', { value: p.id }, p.name));
  select.value = sessionProjectId(s.id);
  const error = h('p', { class: 'project-move-error', role: 'alert', hidden: true });
  const close = () => { dialog.close(); dialog.remove(); };
  const cancel = h('button', { type: 'button', onclick: close }, '取消');
  const save = h('button', { type: 'button', onclick: async () => {
    const id = select.value;
    if (!id || sessionProjectId(s.id) === id) { close(); return; }
    save.disabled = true; cancel.disabled = true; select.disabled = true; error.hidden = true;
    sessionsLoadVersion++;
    try {
      await api(`/api/sessions/${encodeURIComponent(s.id)}/project`, { method: 'PUT', body: JSON.stringify({ projectId: id }) });
      sessionsLoadVersion++;
      S.links[s.id] = id;
      renderSessions(); if (S.current === s.id) refreshFiles();
      close();
    } catch (e) {
      error.textContent = '移動失敗：' + e.message; error.hidden = false;
      save.disabled = false; cancel.disabled = false; select.disabled = false;
    }
  } }, '移動');
  dialog.append(h('h2', { id: 'moveProjectTitle' }, '移動聊天至專案'), h('p', { class: 'project-move-name' }, s.title || s.preview || '新聊天'),
    h('label', { for: 'moveProjectSelect' }, '目標專案'), select,
    h('p', {}, '移動後仍可看到此聊天先前的專案檔案；新檔案會儲存在新的位置。先前專案中的其他聊天仍可存取共用檔案。'), error,
    h('div', { class: 'project-actions' }, cancel, save));
  select.id = 'moveProjectSelect';
  document.body.append(dialog); dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('cancel', e => { if (save.disabled) e.preventDefault(); });
  dialog.showModal();
}
async function editProject(project, menu) {
  if (!project || !menu) return;
  const dialog = h('dialog', { class: 'project-dialog project-popover', 'aria-label': '專案管理' });
  const name = h('input', { value: project.name, maxlength: '200' });
  const instructions = h('textarea', { rows: '12' }); instructions.value = project.instructions;
  const skills = h('div', { class: 'project-choices' }, '載入中…'), mcps = h('div', { class: 'project-choices' }, '載入中…');
  const chosenSkills = new Set(project.skills), chosenMcps = new Set(project.mcps);
  function choices(box, items, selected) {
    box.innerHTML = '';
    const names = [...new Set([...items.map((x) => x.name).filter(Boolean), ...selected])];
    if (!names.length) box.append('無可用項目');
    for (const n of names) { const input = h('input', { type: 'checkbox' }); input.checked = selected.has(n); input.addEventListener('change', () => input.checked ? selected.add(n) : selected.delete(n)); box.append(h('label', {}, input, ' ' + n)); }
  }
  const controls = $('#fileManagerControls'), filesBody = $('#managerFilesBody'), originalManager = $('#fileManagerPane');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true; managerVersion++;
    originalManager.append(controls, filesBody);
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  const save = h('button', { type: 'button', class: 'abtn primary', onclick: async () => { try { await api(`/api/projects/${project.id}`, { method: 'PUT', body: JSON.stringify({ name: name.value, instructions: instructions.value, skills: [...chosenSkills], mcps: [...chosenMcps] }) }); await loadProjects(); renderSessions(); close(); } catch (e) { toast('儲存失敗：' + e.message); } } }, '儲存');
  const settings = h('div', { class: 'project-pane' }, h('label', {}, '名稱', name), h('label', {}, 'AGENTS.md', instructions), h('p', { class: 'project-note' }, '以下僅為偏好，不限制其他 skills 或 MCP，也不變更全域設定。'), h('b', {}, 'Skills'), skills, h('b', {}, 'MCP'), mcps, h('div', { class: 'project-actions' }, save), project.default ? null : h('div', { class: 'project-danger-zone' }, h('button', { type: 'button', class: 'abtn danger', onclick: async () => { close(); await deleteProject(project); } }, '刪除專案')));
  const files = h('div', { class: 'project-pane project-files', hidden: true });
  const refresh = h('button', { type: 'button', class: 'abtn', onclick: refreshManagedFiles }, '重新整理');
  files.append(h('div', { class: 'project-file-toolbar' }, refresh), controls, filesBody);
  const tabs = h('nav', { class: 'admin-tabs', role: 'tablist', 'aria-label': '專案管理' });
  for (const [label, pane] of [['設定', settings], ['檔案管理', files]]) {
    const button = h('button', { type: 'button', role: 'tab', class: pane === settings ? 'on' : '', 'aria-selected': pane === settings ? 'true' : 'false', onclick: () => {
      settings.hidden = pane !== settings; files.hidden = pane !== files;
      for (const tab of tabs.children) { const selected = tab === button; tab.setAttribute('aria-selected', String(selected)); tab.classList.toggle('on', selected); }
      if (pane === files && (!files.dataset.loaded || managerProject !== project.id)) { files.dataset.loaded = '1'; initManagedFiles(project.id); }
    } }, label); tabs.append(button);
  }
  const closeButton = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '關閉', onclick: close }, svg(ICON.x));
  dialog.append(h('header', { class: 'admin-head' }, h('strong', {}, project.name), tabs, closeButton), h('div', { class: 'admin-body project-body' }, settings, files));
  document.body.append(dialog); dialog.addEventListener('close', close); dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
  dialog.showModal();
  api('/api/admin/api/skills').then((d) => choices(skills, d, chosenSkills)).catch((e) => { skills.textContent = '無法載入：' + e.message; });
  api('/api/admin/api/mcp/servers').then((d) => choices(mcps, d.servers || [], chosenMcps)).catch((e) => { mcps.textContent = '無法載入：' + e.message; });
}

// ---------- sessions sidebar ----------
let sessionsLoadVersion = 0;
async function loadSessions() {
  if (batchBusy) return;
  const version = ++sessionsLoadVersion;
  try {
    const [data, assignments] = await Promise.all([api('/api/sessions?limit=200'), api('/api/session-projects')]);
    if (version !== sessionsLoadVersion || batchBusy) return;
    S.links = assignments.links;
    S.sessions = (data.data || []).filter((s) => !s.hidden && !s.is_internal_child);
    renderSessions();
  } catch (e) { console.warn(e); }
}

// Xiaozhi talks to Hermes through /v1/chat/completions, whose sessions get a derived
// id "api-<16 hex>"; sessions this web UI creates are "api_<ts>_<hex>".
const XIAOZHI_ID_RE = /^api-[0-9a-f]{16}$/;
const ccLabel = () => S.config.chatCompletionsLabel || '';
const isXiaozhi = (s) => !!ccLabel() && !!s && (s.source || 'api_server') === 'api_server' && XIAOZHI_ID_RE.test(s.id || '');
function sessionKind(s) { return isXiaozhi(s) ? 'xiaozhi' : s.source === 'api_server' || !s.source ? 'web' : 'other'; }
let sessionFilter = 'all';
let managingSessions = false, batchBusy = false;
const selectedSessions = new Set();

function renderSessions() {
  const q = $('#search').value.trim().toLowerCase();
  const list = $('#sessionList'); list.innerHTML = '';
  const now = Date.now() / 1000; const day = 86400;
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0); const t0 = startOfToday / 1000;
  const groups = [['已釘選', []], ['今天', []], ['昨天', []], ['過去 7 天', []], ['過去 30 天', []], ['更早', []]];
  for (const s of S.sessions) {
    const title = s.title || s.preview || '新聊天';
    if (q && !(`${title} ${s.preview || ''}`.toLowerCase().includes(q))) continue;
    if (sessionFilter !== 'all' && sessionKind(s) !== sessionFilter) continue;
    if (sessionProjectId(s.id) !== S.project) continue;
    const t = s.last_active || s.started_at || now;
    const g = s.pinned ? 0 : t >= t0 ? 1 : t >= t0 - day ? 2 : t >= now - 7 * day ? 3 : t >= now - 30 * day ? 4 : 5;
    groups[g][1].push(s);
  }
  const visible = groups.flatMap(([, items]) => items).filter((s) => !S.runs.has(s.id));
  if (managingSessions) {
    for (const id of S.runs.keys()) selectedSessions.delete(id);
    $('#batchCount').textContent = `已選 ${selectedSessions.size} 個（可跨篩選）`;
    $('#batchDelete').disabled = batchBusy || !selectedSessions.size;
    $('#batchClear').disabled = batchBusy || !selectedSessions.size;
    $('#batchAll').disabled = batchBusy || !visible.length;
    $('#batchCancel').disabled = batchBusy;
    $('#batchAll').onclick = () => { visible.forEach((s) => selectedSessions.add(s.id)); renderSessions(); };
  }
  for (const [label, items] of groups) {
    if (!items.length) continue;
    list.append(h('div', { class: 'group-label' }, label));
    for (const s of items) {
      const title = s.title || s.preview || '新聊天';
      const running = S.runs.has(s.id);
      const toggle = () => { if (batchBusy || running) return; selectedSessions.has(s.id) ? selectedSessions.delete(s.id) : selectedSessions.add(s.id); renderSessions(); };
      const checkbox = managingSessions ? h('input', { type: 'checkbox', 'aria-label': `選取 ${title}`, disabled: batchBusy || running, onclick: (e) => e.stopPropagation(), onchange: toggle }) : null;
      if (checkbox) checkbox.checked = selectedSessions.has(s.id) && !running;
      const row = h('div', { class: 'sess' + (s.id === S.current ? ' active' : ''), title: `${title}\n${s.message_count || 0} 則訊息 · ${s.model || ''}${running && managingSessions ? ' · 執行中，無法刪除' : ''}`, onclick: () => managingSessions ? toggle() : openSession(s.id) },
        checkbox,
        h('span', { class: 'name' }, title),
        isXiaozhi(s) ? h('span', { class: 'src xz' }, ccLabel()) : s.source && s.source !== 'api_server' ? h('span', { class: 'src' }, s.source) : null,
        managingSessions ? (running ? h('span', { class: 'src' }, '執行中') : null) : h('button', { class: 'more', type: 'button', 'aria-label': '選項', onclick: (e) => { e.stopPropagation(); sessionMenu(e.currentTarget, s); } }, svg(ICON.more)));
      list.append(row);
    }
  }
  if (!list.children.length) list.append(h('div', { class: 'group-label' }, q ? '找不到符合的聊天' : '還沒有聊天'));
}

function setSessionManagement(on) {
  if (batchBusy) return;
  managingSessions = on; selectedSessions.clear();
  $('#batchControls').hidden = !on; $('#manageSessions').hidden = on;
  closeSessionMenu(); renderSessions();
}

async function deleteSelectedSessions() {
  if (batchBusy) return;
  for (const id of S.runs.keys()) selectedSessions.delete(id);
  const ids = [...selectedSessions];
  if (!ids.length) { renderSessions(); return; }
  if (!await askDialog('刪除聊天', `刪除已選的 ${ids.length} 個聊天（包含其他篩選中已選的聊天）？此動作無法復原。`, null, '刪除')) return;
  batchBusy = true; sessionsLoadVersion++; renderSessions();
  const failed = [];
  for (const id of ids) {
    if (S.runs.has(id)) { failed.push(id); continue; }
    try {
      await api(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      S.sessions = S.sessions.filter((s) => s.id !== id);
      delete S.links[id]; selectedSessions.delete(id);
      if (S.current === id) newChat();
    } catch (e) { failed.push(id); }
  }
  batchBusy = false; renderSessions();
  if (failed.length) toast(`已刪除 ${ids.length - failed.length} 個；${failed.length} 個失敗或執行中，請重試。`);
  else toast(`已刪除 ${ids.length} 個聊天`);
}

let closeSessionMenu = () => {};
function sessionMenu(anchor, s) {
  closeSessionMenu();
  const r = anchor.getBoundingClientRect();
  const menu = h('div', { class: 'sess-menu', style: `top:${r.bottom + 4}px;left:${Math.min(r.left, innerWidth - 160)}px` },
    h('button', { type: 'button', onclick: () => { closeSessionMenu(); renameSession(s); } }, svg(ICON.edit), '重新命名'),
    h('button', { type: 'button', onclick: () => { closeSessionMenu(); assignProject(s); } }, '移動至專案'),
    h('button', { type: 'button', class: 'danger', onclick: () => { closeSessionMenu(); deleteSession(s); } }, svg(ICON.trash), '刪除'));
  const outside = (e) => { if (!menu.contains(e.target)) closeSessionMenu(); };
  closeSessionMenu = () => { document.removeEventListener('click', outside); menu.remove(); closeSessionMenu = () => {}; };
  document.body.append(menu);
  document.addEventListener('click', outside);
}

async function renameSession(s) {
  const title = await askDialog('重新命名聊天', '', '新的名稱', '儲存', s.title || '');
  if (title == null || !title.trim()) return;
  try { await api(`/api/sessions/${encodeURIComponent(s.id)}`, { method: 'PATCH', body: JSON.stringify({ title: title.trim() }) }); s.title = title.trim(); renderSessions(); if (s.id === S.current) setTitle(s.title); }
  catch (e) { toast('改名失敗：' + e.message); }
}
async function deleteSession(s) {
  if (!await askDialog('刪除聊天', `刪除「${s.title || '這個聊天'}」？此動作無法復原。`, null, '刪除')) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
    S.sessions = S.sessions.filter((x) => x.id !== s.id);
    if (s.id === S.current) newChat(); else renderSessions();
  } catch (e) { toast('刪除失敗：' + e.message); }
}

function setTitle(t) { $('#title').textContent = t || '';document.title = t ? `${t} · Hermes Chat` : 'Hermes Chat'; }

// ---------- open / new ----------
function newChat() {
  historyRequest++; historySnapshot = null;
  S.current = null; history.replaceState(null, '', '/');
  $('#title').classList.remove('xz-title');
  $('#historyStatus').hidden = true;
  $('#messages').innerHTML = ''; chatEl().classList.remove('has-messages');
  setTitle(''); clearAttachments(); renderSessions(); updateFilesBadge(0); applySessionModel(null); updateSendState();
  if (!$('#filesPanel').hidden) renderFiles();
  closeSidebarMobile(); $('#input').focus();
}

let historyRequest = 0, historySnapshot = null, historyPolling = false;
async function openSession(id, { quiet } = {}) {
  const request = ++historyRequest;
  if (!quiet) historySnapshot = null;
  S.current = id;
  if (!quiet && S.projects.length && sessionProjectId(id) !== S.project) { S.project = sessionProjectId(id); renderProjects(); }
  if (!quiet) { history.replaceState(null, '', `#/s/${encodeURIComponent(id)}`); renderSessions(); closeSidebarMobile(); }
  const s = S.sessions.find((x) => x.id === id);
  setTitle(s?.title || s?.preview || '聊天');
  $('#title').classList.toggle('xz-title', isXiaozhi(s ?? { id }));
  $('#title').dataset.label = ccLabel();
  $('#historyStatus').hidden = !isXiaozhi(s ?? { id });
  if (!quiet) { applySessionModel(id); updateSendState(); }
  const box = $('#messages');
  if (!quiet) box.innerHTML = '';
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(id)}/messages?limit=500`);
    if (S.current !== id || request !== historyRequest || (quiet && S.runs.has(id))) return;
    const messages = data.data || [];
    const snapshot = JSON.stringify(messages);
    if (quiet && snapshot === historySnapshot) { $('#historyStatus').textContent = '每 10 秒更新已儲存紀錄'; return; }
    const opened = quiet ? [...box.querySelectorAll('details')].map((d) => d.open) : [];
    const scrollTop = chatEl().scrollTop, wasAtBottom = autoStick;
    box.innerHTML = '';
    renderHistory(messages);
    historySnapshot = snapshot;
    if (isXiaozhi(s)) $('#historyStatus').textContent = '每 10 秒更新已儲存紀錄';
    if (quiet) box.querySelectorAll('details').forEach((d, i) => { d.open = !!opened[i]; });
    chatEl().classList.toggle('has-messages', box.children.length > 0);
    if (!quiet || wasAtBottom) stickToBottom(true); else chatEl().scrollTop = scrollTop;
  } catch (e) {
    if (S.current !== id || request !== historyRequest) return;
    if (quiet) { console.warn('更新聊天失敗', e); $('#historyStatus').textContent = '更新失敗，稍後重試'; }
    else { box.innerHTML = ''; box.append(h('div', { class: 'err-box' }, '載入失敗：' + e.message)); }
  }
  if (!quiet && S.current === id && request === historyRequest) { refreshFiles(); resumeRun(id); }
}

function parseMaybeJson(v) { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } }

function isInternalDelegationNotice(m) {
  return m.role === 'user' && typeof m.content === 'string' &&
    /^\[ASYNC DELEGATION BATCH COMPLETE — deleg_[a-zA-Z0-9]+\]\nA background fan-out unit you dispatched earlier — \d+ subagent\(s\) — has finished;/.test(m.content);
}

function renderHistory(msgs, box = $('#messages')) {
  msgs = [...msgs].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  let cur = null; // AssistantView for grouped assistant/tool msgs
  const flush = () => { if (cur) { cur.setText(cur.text); cur.finishTools(); cur = null; } };
  for (const m of msgs) {
    if (isInternalDelegationNotice(m)) continue;
    if (m.role === 'user') {
      flush();
      box.append(renderUser(parseMaybeJson(m.content)));
    } else if (m.role === 'assistant') {
      if (!cur) { cur = new AssistantView(); box.append(cur.el); }
      const reasoning = m.reasoning || m.reasoning_content;
      if (reasoning) cur.thinking(reasoning + '\n');
      const calls = parseMaybeJson(m.tool_calls);
      if (Array.isArray(calls)) for (const c of calls) {
        const fn = c.function || c; const args = parseMaybeJson(fn.arguments);
        cur.toolStart(fn.name, typeof args === 'string' ? args : JSON.stringify(args, null, 2), null, c.id);
      }
      const content = parseMaybeJson(m.content);
      const text = Array.isArray(content) ? content.map((p) => p.text || '').join('') : (content || '');
      if (text) cur.text = cur.text ? `${cur.text}\n\n${text}` : text;
    } else if (m.role === 'tool') {
      if (!cur) { cur = new AssistantView(); box.append(cur.el); }
      const out = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      cur.toolEnd(m.tool_name, !/^\s*\{?\s*"?error/i.test(out || ''), out || '', m.tool_call_id);
    }
  }
  flush();
}

// ---------- attachments ----------
let attSeq = 0;
function addFiles(fileList) {
  for (const file of fileList) {
    if (!file || !file.size && !file.name) continue;
    const isImage = /^image\/(png|jpeg|gif|webp|bmp)$/.test(file.type);
    const a = { id: ++attSeq, file, isImage, status: 'pending', progress: 0 };
    if (isImage) a.preview = URL.createObjectURL(file);
    S.attachments.push(a);
    startUpload(a);
  }
  renderAttachments(); updateSendState();
}

function renderAttachments() {
  const box = $('#attachments'); box.innerHTML = '';
  for (const a of S.attachments) {
    const rm = h('button', { class: 'x', type: 'button', 'aria-label': '移除', onclick: () => removeAttachment(a) }, svg(ICON.x));
    const prog = a.status === 'uploading' ? h('div', { class: 'prog' }, h('i', { style: `width:${Math.round(a.progress * 100)}%` })) : null;
    const inner = a.isImage ? h('img', { src: a.preview, alt: a.file.name }) : fileChip(a.file.name, { size: a.file.size, sub: a.ref ? `專案檔案 · ${fmtSize(a.file.size)}` : a.status === 'error' ? '上傳失敗' : a.status === 'uploading' ? '上傳中…' : fmtSize(a.file.size) });
    box.append(h('div', { class: 'att' + (a.status === 'uploading' ? ' uploading' : ''), title: a.file.name }, inner, rm, prog));
  }
  for (const name of S.skillRefs) {
    const rm = h('button', { class: 'x', type: 'button', 'aria-label': '移除', onclick: () => { S.skillRefs = S.skillRefs.filter((n) => n !== name); renderAttachments(); updateSendState(); } }, svg(ICON.x));
    box.append(h('div', { class: 'att skill-att', title: name }, h('div', { class: 'file-chip' }, h('div', { class: 'ico' }, '技能'), h('div', { class: 'meta' }, h('b', {}, name), h('span', {}, '呼叫技能'))), rm));
  }
}
async function pickSkills() {
  let skills;
  try { skills = (await api('/api/admin/api/skills')).filter((s) => s.enabled !== false); } catch (e) { toast('讀取技能失敗：' + e.message); return; }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  const picked = new Set(S.skillRefs);
  const dialog = h('dialog', { class: 'project-dialog ref-dialog', 'aria-label': '呼叫技能' });
  const search = h('input', { type: 'search', placeholder: '搜尋技能', 'aria-label': '搜尋技能' });
  const list = h('div', { class: 'ref-list' });
  const accept = h('button', { type: 'button' }, '加入');
  const close = () => { if (dialog.open) dialog.close(); dialog.remove(); };
  const render = () => {
    list.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const shown = skills.filter((s) => `${s.name} ${s.description || ''} ${s.category || ''}`.toLowerCase().includes(q));
    for (const s of shown) {
      const box = h('input', { type: 'checkbox', 'aria-label': '選取 ' + s.name });
      box.checked = picked.has(s.name);
      box.addEventListener('change', () => { box.checked ? picked.add(s.name) : picked.delete(s.name); });
      list.append(h('label', { class: 'managed-file skill-pick' }, box, h('div', { class: 'meta' }, h('b', {}, s.name), h('span', {}, s.description || ''))));
    }
    if (!shown.length) list.append(h('div', { class: 'note' }, '沒有符合的技能。'));
  };
  accept.addEventListener('click', () => { S.skillRefs = skills.map((s) => s.name).filter((n) => picked.has(n)); close(); renderAttachments(); updateSendState(); $('#input').focus(); });
  search.addEventListener('input', render);
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dialog.append(h('h2', {}, '呼叫技能'), h('p', {}, '選取的技能會隨訊息送出，Hermes 會先載入再回答。'), search, list, h('div', { class: 'project-actions' }, h('button', { type: 'button', onclick: close }, '取消'), accept));
  document.body.append(dialog); render(); dialog.showModal(); search.focus();
}
function removeAttachment(a) {
  a.xhr?.abort(); if (a.preview && !a.ref) URL.revokeObjectURL(a.preview);
  S.attachments = S.attachments.filter((x) => x !== a); renderAttachments(); updateSendState();
}
async function addProjectRefs(files) {
  for (const f of files) {
    if (S.attachments.some((a) => a.uploaded?.path === f.path)) continue;
    const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name);
    const a = { id: ++attSeq, ref: true, file: { name: basename(f.path), size: f.size }, isImage, status: isImage ? 'pending' : 'done', progress: 0, uploaded: { name: basename(f.path), path: f.path, size: f.size } };
    if (isImage) a.preview = dlUrl(f.path, true);
    S.attachments.push(a);
    if (isImage) fetch(a.preview).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }).then(imageForModel).then((u) => { a.modelUrl = u; }).catch(() => {}).finally(() => { a.status = 'done'; renderAttachments(); updateSendState(); });
  }
  renderAttachments(); updateSendState();
}
async function pickProjectFiles() {
  const projectId = S.current ? sessionProjectId(S.current) : S.project;
  if (!projectId) { toast('沒有可用的專案'); return; }
  let files;
  try { files = (await api(`/api/files/manage?project=${encodeURIComponent(projectId)}`)).files || []; } catch (e) { toast('讀取專案檔案失敗：' + e.message); return; }
  const picked = new Set();
  const dialog = h('dialog', { class: 'project-dialog ref-dialog', 'aria-label': '引用專案檔案' });
  const search = h('input', { type: 'search', placeholder: '搜尋檔案', 'aria-label': '搜尋檔案' });
  const list = h('div', { class: 'ref-list' });
  const accept = h('button', { type: 'button' }, '引用');
  const close = () => { if (dialog.open) dialog.close(); dialog.remove(); };
  const render = () => {
    list.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const shown = files.filter((f) => f.name.toLowerCase().includes(q));
    for (const f of shown) {
      const box = h('input', { type: 'checkbox', 'aria-label': '選取 ' + f.name });
      box.checked = picked.has(f.path);
      box.addEventListener('change', () => { box.checked ? picked.add(f.path) : picked.delete(f.path); accept.textContent = picked.size ? `引用 (${picked.size})` : '引用'; });
      list.append(h('label', { class: 'managed-file' }, box, fileChip(f.name, { sub: `${f.kind === 'upload' ? '上傳' : '產出'} · ${fmtSize(f.size)} · ${new Date(f.mtime).toLocaleString()}` })));
    }
    if (!shown.length) list.append(h('div', { class: 'note' }, files.length ? '沒有符合的檔案。' : '這個專案還沒有檔案。'));
  };
  accept.addEventListener('click', () => { const chosen = files.filter((f) => picked.has(f.path)); close(); if (chosen.length) addProjectRefs(chosen); });
  search.addEventListener('input', render);
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dialog.append(h('h2', {}, '引用專案檔案'), h('p', {}, '選取同專案其他聊天上傳或產生的檔案，直接附給 Hermes 讀取，不需重新上傳。'), search, list, h('div', { class: 'project-actions' }, h('button', { type: 'button', onclick: close }, '取消'), accept));
  document.body.append(dialog); render(); dialog.showModal(); search.focus();
}
function clearAttachments() { for (const a of S.attachments) if (a.preview && !a.ref) URL.revokeObjectURL(a.preview); S.attachments = []; renderAttachments(); updateSendState(); }

let sessionCreating = null;
async function ensureSession(titleHint) {
  if (S.current) return S.current;
  if (!sessionCreating) {
    const project = S.project;
    sessionCreating = api('/api/sessions', { method: 'POST', body: JSON.stringify({ title: (titleHint || '新聊天').slice(0, 60) }) })
      .then(async (d) => {
        const s = d.session || d;
        if (project) { await api(`/api/sessions/${encodeURIComponent(s.id)}/project`, { method: 'PUT', body: JSON.stringify({ projectId: project }) }); S.links[s.id] = project; } S.sessions.unshift(s); S.current = s.id; persistModelChoice();
        history.replaceState(null, '', `#/s/${encodeURIComponent(s.id)}`); renderSessions(); return s.id;
      }).finally(() => { sessionCreating = null; });
  }
  return sessionCreating;
}

async function startUpload(a) {
  try {
    const sid = await ensureSession(a.file.name);
    a.status = 'uploading'; renderAttachments();
    a.uploaded = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); a.xhr = xhr;
      xhr.open('PUT', `/api/files/upload?session=${encodeURIComponent(sid)}&name=${encodeURIComponent(a.file.name)}`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { a.progress = e.loaded / e.total; const bar = document.querySelector(`#attachments .att:nth-child(${S.attachments.indexOf(a) + 1}) .prog i`); if (bar) bar.style.width = `${Math.round(a.progress * 100)}%`; } };
      xhr.onload = () => xhr.status < 300 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error(JSON.parse(xhr.responseText || '{}')?.error?.message || `HTTP ${xhr.status}`));
      xhr.onerror = () => reject(new Error('網路錯誤'));
      xhr.onabort = () => reject(new Error('aborted'));
      xhr.send(a.file);
    });
    if (a.isImage) a.modelUrl = await imageForModel(a.file);
    a.status = 'done';
  } catch (e) {
    if (e.message !== 'aborted') { a.status = 'error'; toast(`${a.file.name} 上傳失敗：${e.message}`); }
  }
  renderAttachments(); updateSendState();
}

// Downscale big images so the inline data URL stays reasonable for the model.
async function imageForModel(file) {
  const MAX = 2048;
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  if (bmp.width <= MAX && bmp.height <= MAX && file.size < 3.5 * 1048576) {
    return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  }
  const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}

// ---------- send / stream ----------
function activeRun() { return S.runs.get(S.current) || null; }

function updateSendState() {
  const btn = $('#sendBtn');
  const st = activeRun();
  if (st) { btn.disabled = !!st.monitoring; btn.classList.add('stop'); btn.setAttribute('aria-label', st.monitoring ? '等待已儲存紀錄' : '停止'); return; }
  btn.classList.remove('stop'); btn.setAttribute('aria-label', '送出');
  const uploading = S.attachments.some((a) => a.status === 'uploading' || a.status === 'pending');
  const has = $('#input').value.trim() || S.attachments.some((a) => a.status === 'done') || S.skillRefs.length;
  btn.disabled = !has || uploading;
}

async function send() {
  if (activeRun()) return;
  const input = $('#input');
  const text = input.value.trim();
  const atts = S.attachments.filter((a) => a.status === 'done');
  const skillRefs = [...S.skillRefs];
  if (!text && !atts.length && !skillRefs.length) return;
  if (S.attachments.some((a) => a.status === 'uploading' || a.status === 'pending')) { toast('檔案還在上傳中'); return; }

  let sid;
  try { sid = await ensureSession(text || atts[0]?.file.name); } catch (e) { setPetState('error', '聊天沒建立成功', 4000); toast('建立聊天失敗：' + e.message); return; }

  const lines = [...skillRefs.map((n) => `[技能] ${n}`), ...atts.map((a) => `[附件] ${a.uploaded.name} — ${a.uploaded.path}`)];
  const fullText = [text || (atts.length ? '（請查看附件）' : skillRefs.length ? '（請使用指定技能）' : ''), lines.length ? '\n' + lines.join('\n') : ''].join('\n').trim();
  const images = atts.filter((a) => a.isImage && a.modelUrl);
  const message = images.length
    ? [{ type: 'text', text: fullText }, ...images.map((a) => ({ type: 'image_url', image_url: { url: a.modelUrl } }))]
    : fullText;

  input.value = ''; autoResize(); clearAttachments(); S.skillRefs = []; renderAttachments();
  const box = $('#messages'); chatEl().classList.add('has-messages');
  box.append(renderUser(message));
  const view = new AssistantView(); box.append(view.el); view.setStreaming(true);
  autoStick = true; stickToBottom(true);
  const st = { sid, view, runId: null, seq: -1, ctrl: new AbortController(), stopRequested: false };
  S.runs.set(sid, st); updateSendState(); if (managingSessions) renderSessions();
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const payload = JSON.stringify({ input: typeof message === 'string' ? message : [{ role: 'user', content: message }], session_id: sid, ...modelRequestFields() });
  // A lost admission response is retried with the same key and exact payload.
  let admissionNotice = false;
  for (;;) {
    try {
      const r = await fetch('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: payload });
      if (r.status === 401) { location.href = '/login'; return; }
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw Object.assign(new Error(d?.error?.message || `HTTP ${r.status}`), { definitive: r.status < 500 }); }
      const d = await r.json(); st.runId = d.run_id;
      if (!st.runId) throw new Error('回應缺少 run_id');
      try { localStorage.setItem(`hc.run.${sid}`, st.runId); } catch {}
      if (st.stopRequested) await stopRun(st);
      break;
    } catch (e) {
      if (e.definitive) { view.error(e.message); setPetState('error', '這次好像卡住了', 4000); view.setStreaming(false); S.runs.delete(sid); updateSendState(); if (managingSessions) renderSessions(); return; }
      if (!admissionNotice) { view.status('正在確認工作是否已建立…'); view.meta('連線中斷，正在確認工作是否已建立…'); admissionNotice = true; }
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  await followRun(st);
}

async function followRun(st) {
  const view = st.view;
  let finished = false, disconnectNotice = false, expired = false, expiredNotice = false;
  while (!finished) {
    if (!expired) try {
      const r = await fetch(`/api/runs/${encodeURIComponent(st.runId)}/events?last_seq=${st.seq}`, { signal: st.ctrl.signal });
      if (r.status === 401) { location.href = '/login'; return; }
      if (r.status === 404) expired = true;
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      if (disconnectNotice) { view.status('已重新連線，等待執行狀態…'); disconnectNotice = false; }
      for await (let [event, data] of sseEvents(r.body)) {
        event = data.event || event;
        if (Number.isInteger(data.seq)) { if (data.seq <= st.seq) continue; st.seq = data.seq; }
        switch (event) {
          case 'message.delta':
          case 'assistant.delta': view.delta(data.delta || ''); break;
          case 'message.interim':
          case 'assistant.commentary': if (!data.already_streamed) view.commentary(data.text); break;
          case 'tool.progress': if (data.tool_name === '_thinking') view.thinking(data.delta || ''); break;
          case 'tool.started': view.toolStart(data.tool || data.tool_name, data.preview, data.args); break;
          case 'tool.completed': view.toolEnd(data.tool || data.tool_name, !data.error, data.preview); break;
          case 'tool.failed': view.toolEnd(data.tool || data.tool_name, false, data.preview); break;
          case 'approval.request': view.status('等待你的核准…'); if (S.current === st.sid) showApproval(data); break;
          case 'assistant.completed': view.setText(data.content ?? view.text); break;
          case 'subagent.start':
          case 'subagent.complete': window.dispatchEvent(new CustomEvent('hermes:subagent', { detail: { sid: st.sid, event: data.event, child: data.child_session_id || null } })); break;
          case 'replay.truncated': view.meta('部分即時紀錄已過期，完成後請查看聊天紀錄'); break;
          case 'run.completed': finished = true; setPetState('celebrate', '答覆完成！', 2600); if (typeof data.output === 'string') view.setText(data.output); break;
          case 'run.interrupted': finished = true; setPetState('error', '這次好像中斷了', 4000); view.error('工作因後端重新啟動而中斷'); break;
          case 'run.failed': finished = true; setPetState('error', '這次好像卡住了', 4000); view.error('執行失敗：' + (data.error || data.message || data.reason || '未知錯誤')); break;
          case 'run.cancelled': finished = true; setPetState('stopped', '收到，先休息一下', 2600); view.meta('已停止'); break;
        }
      }
    } catch (e) { console.warn('run reconnect', e); }
    if (!finished) {
      try {
        const status = await api(`/api/runs/${encodeURIComponent(st.runId)}`);
        if (['completed', 'failed', 'cancelled', 'interrupted'].includes(status.status)) {
          finished = true;
          if (status.status === 'completed') setPetState('celebrate', '答覆完成！', 2600);
          else if (status.status === 'cancelled') setPetState('stopped', '收到，先休息一下', 2600);
          else setPetState('error', '這次好像中斷了', 4000);
          if (status.status !== 'completed') view.meta(status.status === 'cancelled' ? '已停止' : '執行失敗或中斷');
          if (typeof status.output === 'string') view.setText(status.output);
        }
      } catch (e) { console.warn('run status', e); }
    }
    if (!finished && expired) {
      if (!expiredNotice) { view.status('即時進度已過期，工作仍在執行中…'); view.meta('即時進度已過期，工作仍在執行中，完成後會自動載入完整紀錄'); expiredNotice = true; }
      await new Promise(r => setTimeout(r, 3000));
      continue;
    }
    if (!finished) { if (!disconnectNotice) { view.status('連線中斷，正在重新連線…'); view.meta('連線中斷，正在重新連線…'); disconnectNotice = true; } await new Promise(r => setTimeout(r, 2000)); }
  }
  try { localStorage.removeItem(`hc.run.${st.sid}`); } catch {}
  view.setStreaming(false); view.finishTools(); if (S.current === st.sid) hideApproval();
  if (S.runs.get(st.sid) === st) S.runs.delete(st.sid);
  updateSendState(); loadSessions(); refreshFiles();
  if (expired && S.current === st.sid) openSession(st.sid, { quiet: true });
}

function resumeRun(sid) {
  const existing = S.runs.get(sid);
  if (existing) { $('#messages').append(existing.view.el); updateSendState(); return; }
  let runId; try { runId = localStorage.getItem(`hc.run.${sid}`); } catch {}
  if (!runId) return;
  const view = new AssistantView(); $('#messages').append(view.el); view.setStreaming(true);
  const st = { sid, runId, view, seq: -1, ctrl: new AbortController(), stopRequested: false };
  S.runs.set(sid, st); updateSendState(); if (managingSessions) renderSessions(); followRun(st);
}

async function* sseEvents(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value.replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, i); buf = buf.slice(i + 2);
      let event = 'message'; const data = [];
      for (const line of raw.split('\n')) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue;
      let parsed; try { parsed = JSON.parse(data.join('\n')); } catch { parsed = { raw: data.join('\n') }; }
      yield [event, parsed];
    }
  }
}

async function stopRun(st = activeRun()) {
  if (!st) return;
  st.stopRequested = true;
  if (!st.runId) { toast('等待工作建立後停止'); return; }
  try { await api(`/api/runs/${encodeURIComponent(st.runId)}/stop`, { method: 'POST', body: '{}' }); }
  catch (e) { st.stopRequested = false; toast('停止請求失敗：' + e.message); }
}

// ---------- approvals ----------
const CHOICE_LABEL = { once: '允許一次', session: '此聊天都允許', always: '永遠允許', deny: '拒絕' };
function showApproval(ev) {
  const box = $('#approval'); box.innerHTML = '';
  const runId = ev.run_id || activeRun()?.runId;
  const choices = (Array.isArray(ev.choices) && ev.choices.length ? ev.choices : ['once', 'deny']).map((c) => typeof c === 'string' ? c : c.id || c.value || c.choice);
  box.append(h('div', {}, h('strong', {}, '⚠️ Hermes 要求核准'), ev.description ? h('div', { style: 'font-size:13px;color:var(--text-2);margin-top:4px' }, ev.description) : null));
  if (ev.command) box.append(h('div', { class: 'cmd' }, ev.command));
  box.append(h('div', { class: 'btns' }, choices.map((c) => h('button', {
    type: 'button', class: c === 'deny' ? 'no' : c === 'once' ? 'ok' : '',
    onclick: async () => {
      try { await api(`/api/runs/${runId}/approval`, { method: 'POST', body: JSON.stringify({ choice: c, ...(ev.request_id ? { request_id: ev.request_id } : {}) }) }); hideApproval(); }
      catch (e) { toast('送出失敗：' + e.message); }
    },
  }, CHOICE_LABEL[c] || c))));
  box.hidden = false;
}
function hideApproval() { $('#approval').hidden = true; $('#approval').innerHTML = ''; }

// ---------- files panel ----------
let filesCache = [];
let managedFiles = [], selectedFiles = new Set(), managerProject = null, managerVersion = 0;
function initManagedFiles(projectId = null) {
  managerProject = projectId; managerVersion++; managedFiles = []; selectedFiles.clear();
  $('#fileManagerTitle').textContent = projectId ? `專案檔案：${S.projects.find(p => p.id === projectId)?.name || ''}` : '檔案管理';
  $('#projectUpload').hidden = !projectId; $('#fileSearch').value = ''; $('#fileKind').value = '';
  renderManagedFiles(); refreshManagedFiles();
}
function openFileManager(projectId = null) {
  openAdmin('files', projectId);
}
function visibleManagedFiles() {
  const q = $('#fileSearch').value.trim().toLowerCase(), kind = $('#fileKind').value;
  return managedFiles.filter(f => (!kind || f.kind === kind) && `${f.name} ${f.scope}`.toLowerCase().includes(q));
}
async function refreshManagedFiles() {
  const version = ++managerVersion, projectId = managerProject;
  try {
    const result = await api('/api/files/manage' + (projectId ? `?project=${encodeURIComponent(projectId)}` : ''));
    if (version !== managerVersion) return;
    managedFiles = result.files || [];
    const present = new Set(managedFiles.map(f => f.path));
    selectedFiles = new Set([...selectedFiles].filter(p => present.has(p)));
    if ((!$('#admin').hidden && $('#adminBody').contains($('#managerFilesBody'))) || document.querySelector('.project-popover[open]')) renderManagedFiles();
  } catch (e) { toast('讀取檔案失敗：' + e.message); }
}
function renderManagedFiles() {
  const body = $('#managerFilesBody'); body.innerHTML = '';
  const visible = visibleManagedFiles();
  $('#fileSummary').textContent = `共 ${managedFiles.length} 個檔案，${fmtSize(managedFiles.reduce((n, f) => n + f.size, 0))}；已選 ${selectedFiles.size} 個`;
  for (const f of visible) {
    const box = h('input', { type: 'checkbox', 'aria-label': '選取 ' + f.name });
    box.checked = selectedFiles.has(f.path);
    box.addEventListener('change', () => { box.checked ? selectedFiles.add(f.path) : selectedFiles.delete(f.path); renderManagedFiles(); });
    body.append(h('div', { class: 'managed-file' }, box, fileChip(f.name, { href: dlUrl(f.path), sub: `${f.kind === 'upload' ? '上傳' : '產出'} · ${f.scope} · ${fmtSize(f.size)} · ${new Date(f.mtime).toLocaleString()}` })));
  }
  if (!visible.length) body.append(h('div', { class: 'note' }, '沒有符合的檔案。'));
}
async function refreshFiles() {
  if (!S.current) { filesCache = []; updateFilesBadge(0); if (!$('#filesPanel').hidden) renderFiles(); return; }
  try {
    const d = await api(`/api/files/list?session=${encodeURIComponent(S.current)}`);
    filesCache = d.files || []; S.fileDirs = d.dirs;
    updateFilesBadge(filesCache.filter((f) => f.kind === 'output').length);
    if (!$('#filesPanel').hidden) renderFiles();
  } catch (e) { console.warn(e); }
}
function updateFilesBadge(n) { const b = $('#filesCount'); b.hidden = !n; b.textContent = n; }
function renderFiles() {
  const body = $('#filesBody'); body.innerHTML = '';
  if (!S.current) { body.append(h('div', { class: 'note' }, '開始聊天後，這裡會列出你上傳的檔案和 Hermes 產生的檔案。')); return; }
  const out = filesCache.filter((f) => f.kind === 'output'), up = filesCache.filter((f) => f.kind === 'upload');
  const item = (f) => fileChip(f.name, { href: dlUrl(f.path), sub: `${fmtSize(f.size)} · ${new Date(f.mtime).toLocaleString()}` });
  body.append(h('h4', {}, `Hermes 產生的檔案 (${out.length})`));
  out.length ? out.forEach((f) => body.append(item(f))) : body.append(h('div', { class: 'note' }, '尚無。請 Hermes 把要給你的檔案存到：' + (S.fileDirs?.outputs || '')));
  body.append(h('h4', {}, `你上傳的檔案 (${up.length})`));
  up.length ? up.forEach((f) => body.append(item(f))) : body.append(h('div', { class: 'note' }, '尚無'));
}

// ---------- misc UI ----------
function openLightbox(src) { const lb = $('#lightbox'); lb.querySelector('img').src = src; lb.hidden = false; }
function autoResize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, innerHeight * 0.4) + 'px'; }
function closeSidebarMobile() { if (isMobile()) $('#app').classList.remove('side-open'); }

async function checkHealth() {
  const el = $('#health');
  try {
    const h2 = await api('/api/health');
    el.className = 'health ok'; el.querySelector('.txt').textContent = `Hermes 已連線${h2.version ? ' · v' + h2.version : ''}`;
  } catch (e) { el.className = 'health bad'; el.querySelector('.txt').textContent = 'Hermes 無法連線'; }
}

function bind() {
  const input = $('#input');
  input.addEventListener('input', () => { autoResize(); updateSendState(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!activeRun()) send(); }
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); activeRun() ? stopRun() : send(); });
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#refBtn').addEventListener('click', pickProjectFiles);
  $('#skillBtn').addEventListener('click', pickSkills);
  $('#fileInput').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  $('#newChat').addEventListener('click', newChat);
  $('#manageSessions').addEventListener('click', () => setSessionManagement(true));
  $('#batchCancel').addEventListener('click', () => setSessionManagement(false));
  $('#batchClear').addEventListener('click', () => { selectedSessions.clear(); renderSessions(); });
  $('#batchDelete').addEventListener('click', deleteSelectedSessions);
  $('#search').addEventListener('input', renderSessions);
  $('#projectCreate').addEventListener('click', createProject);
  $('#projectContextFiles').addEventListener('click', () => openFileManager(S.project));
  $('#openSidebar').addEventListener('click', () => {
    if (isMobile()) $('#app').classList.add('side-open'); else $('#app').classList.toggle('side-collapsed');
  });
  $('#closeSidebar').addEventListener('click', closeSidebarMobile);
  $('#modelBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#modelMenu').hidden ? openModelMenu() : closeModelMenu(); });
  $('#modelMenu').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', closeModelMenu);
  $('#modelSearch').addEventListener('input', renderModelMenu);
  $('#modelSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModelMenu();
    if (e.key === 'Enter') { e.preventDefault(); $('#modelList .mm-item:not(.sel)')?.click() || $('#modelList .mm-item')?.click(); }
  });
  $('#modelRefresh').addEventListener('click', () => { S.models.loaded = false; renderModelMenu(); loadModelOptions(true); });
  $('#effortSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.effort = b.dataset.v; persistModelChoice(); updateModelButton(); renderModelMenu();
  });
  $('#scrim').addEventListener('click', closeSidebarMobile);
  $('#filesBtn').addEventListener('click', () => { const p = $('#filesPanel'); p.hidden = !p.hidden; if (!p.hidden) { renderFiles(); refreshFiles(); } });
  $('#projectUpload').addEventListener('click', () => $('#projectUploadInput').click());
  $('#projectUploadInput').addEventListener('change', async e => {
    const projectId = managerProject, files = [...e.target.files]; e.target.value = '';
    if (!projectId || !files.length) return;
    $('#projectUpload').disabled = true; let failed = 0;
    for (const file of files) {
      try { await api(`/api/files/upload?project=${encodeURIComponent(projectId)}&name=${encodeURIComponent(file.name)}`, { method: 'PUT', body: file }); } catch { failed++; }
    }
    $('#projectUpload').disabled = false; toast(failed ? `${failed} 個檔案上傳失敗` : `已上傳 ${files.length} 個檔案`);
    if (managerProject === projectId) refreshManagedFiles();
  });
  $('#refreshManager').addEventListener('click', refreshManagedFiles);
  $('#fileSearch').addEventListener('input', renderManagedFiles);
  $('#fileKind').addEventListener('change', renderManagedFiles);
  $('#fileSelectAll').addEventListener('click', () => { visibleManagedFiles().forEach(f => selectedFiles.add(f.path)); renderManagedFiles(); });
  $('#fileDelete').addEventListener('click', async () => {
    const paths = [...selectedFiles];
    const projectId = managerProject;
    if (!paths.length || !await askDialog('刪除檔案', `確定永久刪除選取的 ${paths.length} 個檔案？專案共用檔案也會被刪除，無法復原。`, null, '刪除')) return;
    let failed = 0;
    for (const path of paths) {
      try { await api('/api/files/manage' + (projectId ? `?project=${encodeURIComponent(projectId)}` : ''), { method: 'DELETE', body: JSON.stringify({ path }) }); selectedFiles.delete(path); }
      catch { failed++; }
    }
    toast(failed ? `刪除完成，${failed} 個失敗；保留選取供重試。` : `已刪除 ${paths.length} 個檔案。`);
    await refreshManagedFiles();
    refreshFiles();
  });
  $('#closeFiles').addEventListener('click', () => { $('#filesPanel').hidden = true; });
  $('#refreshFiles').addEventListener('click', refreshFiles);
  $('#lightbox').addEventListener('click', () => { $('#lightbox').hidden = true; });
  $('#logout').addEventListener('click', async () => { await fetch('/api/logout'); location.href = '/login'; });
  chatEl().addEventListener('scroll', () => { const c = chatEl(); autoStick = c.scrollHeight - c.scrollTop - c.clientHeight < 80; });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); newChat(); }
    if (e.key === 'Escape') { $('#lightbox').hidden = true; }
  });
  // drag & drop
  const main = $('#main'); let depth = 0;
  main.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth++; main.classList.add('dragging'); } });
  main.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; main.classList.remove('dragging'); } });
  main.addEventListener('dragover', (e) => e.preventDefault());
  main.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; main.classList.remove('dragging'); if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]); });
}

async function init() {
  initPet();
  initPetResize();
  loadPets();
  setPetState('idle', '點我互動・爪印換寵物', 3200);
  bind();
  try { S.config = await api('/api/config'); } catch {}
  await Promise.all([loadProjects(), loadSessions(), loadModelOptions()]);
  const m = location.hash.match(/^#\/s\/(.+)$/);
  if (m) openSession(decodeURIComponent(m[1])); else { applySessionModel(null); $('#input').focus(); }
  checkHealth(); setInterval(checkHealth, 30000);
  setInterval(() => { if (!managingSessions && document.visibilityState === 'visible') loadSessions(); }, 20000);
  // Poll saved history only for the selected Xiaozhi session; this is not a live stream.
  setInterval(async () => {
    const s = S.sessions.find((x) => x.id === S.current);
    if (historyPolling || S.runs.has(S.current) || document.visibilityState !== 'visible' || !isXiaozhi(s)) return;
    historyPolling = true;
    try { await openSession(s.id, { quiet: true }); } finally { historyPolling = false; }
  }, 10000);
}
init();
