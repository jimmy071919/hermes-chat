'use strict';

(() => {
  const el = id => document.getElementById(id);
  const dialog = el('hermesStatusDialog'), list = el('hermesStatusList'), search = el('hermesStatusSearch');
  const status = el('hermesStatusMessage'), title = el('hermesStatusDocumentTitle'), content = el('hermesStatusContent');
  let items = [], selected = '', requestVersion = 0;
  const tree = () => ({ folders: new Map(), files: [], count: 0 });
  function draw() {
    const query = search.value.trim().toLowerCase(), root = tree();
    list.textContent = '';
    for (const item of items.filter(x => x.path.toLowerCase().includes(query))) {
      const parts = item.path.split('/'); let node = root; node.count++;
      for (const part of parts.slice(0, -1)) {
        if (!node.folders.has(part)) node.folders.set(part, tree());
        node = node.folders.get(part); node.count++;
      }
      node.files.push({ name: parts.at(-1), item });
    }
    if (!root.count) { list.textContent = '找不到符合的文件。'; return; }
    function render(node, parent, depth) {
      for (const [name, child] of [...node.folders].sort((a, b) => a[0].localeCompare(b[0]))) {
        const folder = document.createElement('details'), summary = document.createElement('summary');
        folder.open = !!query || depth === 0;
        summary.textContent = `${name === '.archive' ? '封存（.archive）' : name}  ${child.count} 份`;
        folder.append(summary); parent.append(folder); render(child, folder, depth + 1);
      }
      for (const file of node.files.sort((a, b) => a.name.localeCompare(b.name))) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = file.name;
        button.setAttribute('aria-pressed', String(file.item.path === selected));
        button.addEventListener('click', () => {
          selected = file.item.path; title.textContent = selected; content.textContent = file.item.text;
          list.querySelectorAll('button[aria-pressed="true"]').forEach(old => old.setAttribute('aria-pressed', 'false'));
          button.setAttribute('aria-pressed', 'true');
        });
        parent.append(button);
      }
    }
    render(root, list, 0);
  }
  async function refresh() {
    const version = ++requestVersion;
    status.textContent = '正在取得資料…';
    try {
      const response = await fetch('/api/hermes-inspect', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(`無法讀取 Hermes 資料（HTTP ${response.status}）。`);
      const data = await response.json();
      if (version !== requestVersion || !dialog.open) return;
      items = [{ path: 'Hermes 設定與文件/設定（白名單與遮蔽）', text: JSON.stringify(data.config, null, 2) }];
      for (const doc of data.documents || []) items.push({ path: `Hermes 設定與文件/${doc.name}`, text: doc.content });
      for (const doc of [...(data.skills || []), ...(data.references || [])]) items.push({ path: `Skills/${doc.path}`, text: doc.content });
      status.textContent = `Profile：${data.profile}；Skills：${(data.skills || []).length}；參考文件：${(data.references || []).length}；快照時間：${new Date(data.timestamp * 1000).toLocaleString()}。${data.limitations}`;
      const current = items.find(item => item.path === selected);
      if (current) content.textContent = current.text;
      else { selected = ''; title.textContent = '選擇文件'; content.textContent = '選擇文件以檢視。'; }
      draw();
    } catch (error) {
      if (version !== requestVersion || !dialog.open) return;
      items = []; selected = ''; list.textContent = ''; title.textContent = '選擇文件'; content.textContent = '選擇文件以檢視。'; status.textContent = error.message;
    }
  }
  function open() { if (dialog.open) return; closeSidebarMobile(); dialog.showModal(); refresh(); }
  el('hermesStatusOpen').addEventListener('click', open);
  el('hermesStatusClose').addEventListener('click', () => dialog.close());
  el('hermesStatusRefresh').addEventListener('click', refresh);
  search.addEventListener('input', draw);
  dialog.addEventListener('close', () => { requestVersion++; items = []; selected = ''; list.textContent = ''; content.textContent = ''; });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  if (location.hash === '#hermes-status') { history.replaceState(null, '', location.pathname + location.search); open(); }
})();
