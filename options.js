/**
 * options.js — ZoomFit settings page
 */

'use strict';

const DEFAULT_PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const DEFAULTS = { enabled: true, externalDisplayId: null, laptopZoom: 1.0, externalZoom: 1.5, siteListMode: 'all', siteList: [], presets: [...DEFAULT_PRESETS], displayNames: {}, theme: 'light' };

let cfg      = { ...DEFAULTS };
let displays = [];

const $ = (id) => document.getElementById(id);

const enabledToggle  = $('enabledToggle');
const toggleTrack    = document.querySelector('.toggle-track');
const themeBtn       = $('themeBtn');
const themeIcon      = $('themeIcon');
const statusBar      = $('statusBar');
const statusText     = $('statusText');
const laptopRange    = $('laptopRange');
const laptopZoomEl   = $('laptopZoom');
const externalRange  = $('externalRange');
const externalZoomEl = $('externalZoom');
const displayList    = $('displayList');
const refreshBtn     = $('refreshDisplays');
const saveBtn        = $('saveBtn');
const saveMsg        = $('saveMsg');
const diagOutput     = $('diagOutput');
const refreshDiagBtn = $('refreshDiag');
const siteModeInputs = document.querySelectorAll('input[name="siteMode"]');
const siteListWrap   = $('siteListWrap');
const siteInput      = $('siteInput');
const siteType       = $('siteType');
const siteAddBtn     = $('siteAddBtn');
const siteListEl     = $('siteList');
const presetEditor   = $('presetEditor');
const presetAddBtn   = $('presetAddBtn');
const presetResetBtn = $('presetResetBtn');

function fmt(v)   { return pct(v) + '%'; }
function pct(v)   { return Math.round(parseFloat(v) * 100); }
function clamp(v) { return Math.max(0.25, Math.min(5.0, v)); }
function esc(s)   { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  cfg.theme = t;
  document.documentElement.dataset.theme = t;
  themeIcon.src = t === 'dark' ? 'icons/moon.png' : 'icons/light.png';
  themeIcon.alt = t === 'dark' ? '深色模式' : '浅色模式';
  themeBtn.title = t === 'dark' ? '切换到浅色模式' : '切换到深色模式';
  try { localStorage.setItem('theme', t); } catch (_) {}
}

function normalizePresets(arr) {
  const out = [];
  (Array.isArray(arr) ? arr : []).forEach((z) => {
    const v = parseFloat(z);
    if (isNaN(v)) return;
    const c = Math.round(clamp(v) * 100) / 100;
    if (!out.some((x) => Math.abs(x - c) < 0.005)) out.push(c);
  });
  return out; // 保持用户拖动后的顺序，不自动排序
}

function loadCfg()  { return new Promise((r) => chrome.storage.local.get(DEFAULTS, r)); }
function saveCfg(s) { return new Promise((r) => chrome.storage.local.set(s, r)); }
function sendMsg(type) {
  return new Promise((r) => chrome.runtime.sendMessage({ type }, (resp) => {
    chrome.runtime.lastError; r(resp ?? null);
  }));
}

// ── Status ────────────────────────────────────────────────────────────────────

function updateStatus() {
  if (!cfg.enabled) {
    statusBar.className = 'status-bar s-disabled';
    statusText.textContent = '扩展已禁用 — 不会进行任何缩放更改';
  } else if (!cfg.externalDisplayId) {
    statusBar.className = 'status-bar s-warn';
    statusText.textContent = '已启用 — 请在下方选择副显示器';
  } else {
    const d = displays.find((x) => x.id === cfg.externalDisplayId);
    const name = d ? displayNameFor(d) : cfg.externalDisplayId;
    statusBar.className = 'status-bar s-ext';
    statusText.textContent = `已启用 — "${esc(name)}" 为副显示器 (${fmt(cfg.externalZoom)})`;
  }
}

// ── Toggle ────────────────────────────────────────────────────────────────────

function syncToggle() {
  enabledToggle.checked = cfg.enabled;
  toggleTrack.classList.toggle('on', cfg.enabled);
  updateStatus();
}

enabledToggle.addEventListener('change', async () => {
  cfg.enabled = enabledToggle.checked;
  syncToggle();
  await persist();
});

toggleTrack.addEventListener('click', () => {
  enabledToggle.checked = !enabledToggle.checked;
  enabledToggle.dispatchEvent(new Event('change'));
});

themeBtn.addEventListener('click', async () => {
  applyTheme(cfg.theme === 'dark' ? 'light' : 'dark');
  await saveCfg({ theme: cfg.theme });
});

// 其他页面（设置页/弹窗）切换主题时，实时同步本页面，避免主题被旧的 cfg.theme 覆盖。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.theme) return;
  applyTheme(changes.theme.newValue);
});

// ── Zoom controls ─────────────────────────────────────────────────────────────

function syncZoomUI() {
  laptopRange.value    = cfg.laptopZoom;
  laptopZoomEl.value   = pct(cfg.laptopZoom);
  externalRange.value  = cfg.externalZoom;
  externalZoomEl.value = pct(cfg.externalZoom);
  highlightZoomPresets();
}

function highlightZoomPresets() {
  document.querySelectorAll('.zpbtn').forEach((b) => {
    const v   = parseFloat(b.dataset.zoom);
    const key = b.dataset.for === 'external' ? cfg.externalZoom : cfg.laptopZoom;
    b.classList.toggle('on', Math.abs(v - key) < 0.01);
  });
}

function linkSliderNum(rangeEl, numEl, key) {
  rangeEl.addEventListener('input', () => {
    cfg[key] = clamp(parseFloat(rangeEl.value));
    numEl.value = pct(cfg[key]);
    highlightZoomPresets();
    schedulePersist();
  });
  numEl.addEventListener('input', () => {
    const p = parseFloat(numEl.value);
    if (!isNaN(p) && p >= 25 && p <= 500) {
      cfg[key] = clamp(p / 100);
      rangeEl.value = cfg[key];
      highlightZoomPresets();
      schedulePersist();
    }
  });
  numEl.addEventListener('blur', () => {
    let p = parseFloat(numEl.value);
    if (isNaN(p)) p = pct(cfg[key]);
    cfg[key] = clamp(p / 100);
    numEl.value = pct(cfg[key]);
    rangeEl.value = cfg[key];
    highlightZoomPresets();
    persist();
  });
}

document.querySelectorAll('.zpbtn').forEach((b) => {
  b.addEventListener('click', () => {
    const v = parseFloat(b.dataset.zoom);
    if (b.dataset.for === 'laptop') cfg.laptopZoom = v;
    else cfg.externalZoom = v;
    syncZoomUI();
    persist();
  });
});

// ── Display list ──────────────────────────────────────────────────────────────

function displayNameFor(d) {
  const custom = cfg.displayNames && cfg.displayNames[d.id];
  return custom || d.name || '显示器';
}

function editDisplayName(el, displayId) {
  if (el.querySelector('.disp-name-input')) return;
  const current = (cfg.displayNames && cfg.displayNames[displayId]) || '';
  const input = document.createElement('input');
  input.type = 'text';
  input.value = current;
  input.placeholder = '输入名称';
  input.maxLength = 20;
  input.className = 'disp-name-input';

  el.textContent = '';
  el.appendChild(input);

  let done = false;
  function commit() {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (!cfg.displayNames) cfg.displayNames = {};
    if (v) cfg.displayNames[displayId] = v;
    else delete cfg.displayNames[displayId];
    renderDisplayList();
    persist();
  }
  function cancel() {
    if (done) return;
    done = true;
    renderDisplayList();
  }

  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });

  input.focus();
  input.select();
}

function renderDisplayList() {
  if (!displays.length) {
    displayList.innerHTML = '<p class="diag-idle">未检测到显示器。请点击刷新。</p>';
    return;
  }
  displayList.innerHTML = '';

  displays.forEach((d) => {
    const b     = d.bounds;
    const isSel = d.id === cfg.externalDisplayId;
    const card  = document.createElement('div');
    card.className = 'disp-card' + (isSel ? ' ext-sel' : '');

    card.innerHTML = `
      <div class="disp-thumb">
        <svg width="48" height="36" viewBox="0 0 48 36" fill="none">
          <rect x="2" y="2" width="44" height="28" rx="3"
            stroke="${isSel ? 'var(--blue)' : 'var(--border)'}" stroke-width="2"
            fill="${isSel ? 'rgba(59,130,246,0.14)' : 'rgba(var(--sheen-rgb),0.25)'}"/>
          <line x1="16" y1="30" x2="16" y2="33" stroke="${isSel?'var(--blue)':'var(--border)'}" stroke-width="2" stroke-linecap="round"/>
          <line x1="32" y1="30" x2="32" y2="33" stroke="${isSel?'var(--blue)':'var(--border)'}" stroke-width="2" stroke-linecap="round"/>
          <line x1="10" y1="33" x2="38" y2="33" stroke="${isSel?'var(--blue)':'var(--border)'}" stroke-width="2" stroke-linecap="round"/>
          <text x="24" y="19" font-family="inherit" font-size="7" font-weight="700"
            fill="${isSel?'var(--blue)':'var(--txt-3)'}" text-anchor="middle">
            ${isSel ? fmt(cfg.externalZoom) : fmt(cfg.laptopZoom)}
          </text>
        </svg>
      </div>
      <div>
        <div class="disp-name-row">
          <span class="disp-name disp-name-edit" data-id="${esc(d.id)}" title="点击修改名称">
            ${esc(displayNameFor(d))}
            <svg class="disp-edit-ic" width="11" height="11" viewBox="0 0 24 24" fill="none">
              <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" fill="currentColor"/>
            </svg>
          </span>
          ${d.isPrimary ? '<span class="badge badge-primary">主屏</span>' : ''}
          ${isSel       ? '<span class="badge badge-external">副屏</span>' : ''}
        </div>
        <div class="disp-meta">
          <span>${b.width} × ${b.height}</span>
          <span>(${b.left}, ${b.top})</span>
          <span>缩放 ${pct(d.deviceScaleFactor || 1)}%</span>
          <span class="mono">${esc(d.id)}</span>
        </div>
      </div>
      <button class="btn-ext${isSel?' sel':''}" data-id="${esc(d.id)}">
        ${isSel ? '✓ 副屏' : '设为副屏'}
      </button>`;

    displayList.appendChild(card);
  });

  displayList.querySelectorAll('.btn-ext').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.externalDisplayId = cfg.externalDisplayId === btn.dataset.id ? null : btn.dataset.id;
      renderDisplayList();
      syncZoomUI();
      updateStatus();
      persist();
    });
  });

  displayList.querySelectorAll('.disp-name-edit').forEach((el) => {
    el.addEventListener('click', () => editDisplayName(el, el.dataset.id));
  });
}

// ── Zoom scope (site whitelist) ──────────────────────────────────────────────

function parseRule(entry) {
  if (!entry) return null;
  if (typeof entry === 'object') {
    const type  = entry.type === 'DOMAIN-SUFFIX' ? 'DOMAIN-SUFFIX' : 'DOMAIN';
    const value = hostnameOf(entry.value);
    if (!value) return null;
    return { type, value };
  }
  const raw = String(entry).trim().toLowerCase();
  const host = hostnameOf(raw);
  if (host.startsWith('*.')) return { type: 'DOMAIN-SUFFIX', value: host.slice(2) };
  if (host.startsWith('*'))   return { type: 'DOMAIN-SUFFIX', value: host.slice(1) };
  return { type: 'DOMAIN', value: host };
}

/** 把输入规范化为纯主机名：小写、去协议/路径、去尾点（不处理 www）。 */
function hostnameOf(input) {
  if (!input) return '';
  const raw = String(input).trim().toLowerCase();
  let host = '';
  try { host = new URL(raw.includes('://') ? raw : 'http://' + raw).hostname.toLowerCase(); }
  catch (_) { host = raw.split('/')[0].toLowerCase(); }
  return host.replace(/\.+$/, '');
}

function renderSiteList() {
  siteModeInputs.forEach((r) => { r.checked = (r.value === cfg.siteListMode); });
  siteListWrap.hidden = cfg.siteListMode !== 'whitelist';

  const list = cfg.siteList || [];
  siteListEl.innerHTML = '';
  if (!list.length) {
    siteListEl.innerHTML = '<span class="site-empty">尚未添加任何规则 — 此模式下不会对任何网页应用缩放</span>';
    return;
  }
  list.forEach((entry, i) => {
    const rule = parseRule(entry);
    if (!rule) return;
    const chip = document.createElement('span');
    chip.className = 'site-chip';
    chip.innerHTML = `
      <span class="site-chip-type">${rule.type === 'DOMAIN-SUFFIX' ? 'SUFFIX' : 'DOMAIN'}</span>
      <span class="site-chip-code">${esc(rule.value)}</span>
      <button class="site-chip-remove" data-idx="${i}" title="移除">×</button>`;
    siteListEl.appendChild(chip);
  });
  siteListEl.querySelectorAll('.site-chip-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.siteList.splice(parseInt(btn.dataset.idx, 10), 1);
      renderSiteList();
      persist();
    });
  });
}

function addSite() {
  const v = hostnameOf(siteInput.value);
  if (!v) return;
  const type = siteType.value === 'DOMAIN-SUFFIX' ? 'DOMAIN-SUFFIX' : 'DOMAIN';
  if (!cfg.siteList) cfg.siteList = [];
  const exists = cfg.siteList.some((entry) => {
    const r = parseRule(entry);
    return r && r.type === type && r.value.toLowerCase() === v.toLowerCase();
  });
  if (!exists) cfg.siteList.push({ type, value: v });
  siteInput.value = '';
  renderSiteList();
  persist();
}

// ── Quick presets (弹出面板「快速预设」) ─────────────────────────────────────

function renderPresetEditor() {
  if (!Array.isArray(cfg.presets)) cfg.presets = [...DEFAULT_PRESETS];
  presetEditor.innerHTML = '';

  if (!cfg.presets.length) {
    presetEditor.innerHTML = '<p class="site-empty">暂无预设</p>';
    return;
  }

  cfg.presets.forEach((z, i) => {
    const v = clamp(parseFloat(z));
    const cell = document.createElement('div');
    cell.className = 'preset-cell';
    cell.dataset.idx = String(i);
    cell.innerHTML = `
      <span class="preset-grip" title="拖动排序" draggable="true">
        <svg width="6" height="14" viewBox="0 0 6 14" fill="none">
          <circle cx="1.5" cy="2" r="1.3" fill="currentColor"/>
          <circle cx="4.5" cy="2" r="1.3" fill="currentColor"/>
          <circle cx="1.5" cy="7" r="1.3" fill="currentColor"/>
          <circle cx="4.5" cy="7" r="1.3" fill="currentColor"/>
          <circle cx="1.5" cy="12" r="1.3" fill="currentColor"/>
          <circle cx="4.5" cy="12" r="1.3" fill="currentColor"/>
        </svg>
      </span>
      <input type="number" class="preset-num" min="25" max="500" step="1"
             value="${Math.round(v * 100)}" data-idx="${i}" inputmode="numeric">
      <button class="preset-remove" data-idx="${i}" title="移除">×</button>`;
    presetEditor.appendChild(cell);
  });

  presetEditor.querySelectorAll('.preset-num').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = parseInt(inp.dataset.idx, 10);
      const p   = parseInt(inp.value, 10);
      if (!isNaN(p) && p >= 25 && p <= 500) cfg.presets[idx] = p / 100;
    });
    inp.addEventListener('blur', () => {
      cfg.presets = normalizePresets(cfg.presets);
      renderPresetEditor();
      persist();
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    });
  });

  presetEditor.querySelectorAll('.preset-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.idx, 10);
      if (idx >= 0 && idx < cfg.presets.length) cfg.presets.splice(idx, 1);
      cfg.presets = normalizePresets(cfg.presets);
      renderPresetEditor();
      persist();
    });
  });

  let dragIdx = null;
  presetEditor.querySelectorAll('.preset-grip').forEach((grip) => {
    grip.addEventListener('dragstart', (e) => {
      dragIdx = parseInt(grip.closest('.preset-cell').dataset.idx, 10);
      grip.closest('.preset-cell').classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(dragIdx)); } catch (_) {}
    });
    grip.addEventListener('dragend', () => {
      presetEditor.querySelectorAll('.preset-cell').forEach((c) => c.classList.remove('dragging', 'drag-over'));
      dragIdx = null;
    });
  });

  presetEditor.querySelectorAll('.preset-cell').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      presetEditor.querySelectorAll('.preset-cell').forEach((c) => c.classList.remove('drag-over'));
      cell.classList.add('drag-over');
    });
    cell.addEventListener('drop', (e) => {
      e.preventDefault();
      presetEditor.querySelectorAll('.preset-cell').forEach((c) => c.classList.remove('drag-over'));
      const to = parseInt(cell.dataset.idx, 10);
      if (dragIdx == null || dragIdx === to) return;
      const [moved] = cfg.presets.splice(dragIdx, 1);
      cfg.presets.splice(to, 0, moved);
      renderPresetEditor();
      persist();
    });
  });
}

function addPreset() {
  if (!Array.isArray(cfg.presets)) cfg.presets = [];
  let v = 1.0;
  const used = new Set(cfg.presets.map((z) => Math.round(parseFloat(z) * 100)));
  for (let p = 25; p <= 500; p += 25) {
    if (!used.has(p)) { v = p / 100; break; }
  }
  cfg.presets.push(v);
  cfg.presets = normalizePresets(cfg.presets);
  renderPresetEditor();
  persist();
}

function resetPresets() {
  cfg.presets = [...DEFAULT_PRESETS];
  renderPresetEditor();
  persist();
}

// ── Auto-save / Force apply ──────────────────────────────────────────────

let saveMsgTimer;
function showSaveMsg(txt) {
  saveMsg.textContent = txt;
  saveMsg.classList.add('show');
  clearTimeout(saveMsgTimer);
  saveMsgTimer = setTimeout(() => saveMsg.classList.remove('show'), 2500);
}

// 规范化快照：使用固定键序，避免对象键序差异导致误判「已变更」。
function snapshot(s) {
  return JSON.stringify({
    enabled: s.enabled,
    externalDisplayId: s.externalDisplayId,
    laptopZoom: s.laptopZoom,
    externalZoom: s.externalZoom,
    siteListMode: s.siteListMode,
    siteList: s.siteList,
    presets: normalizePresets(s.presets),
    displayNames: s.displayNames || {},
  });
}

let persistedSnap = null;

let persistTimer;
function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persist, 300);
}

// 每次设置变更后：自动保存 + 立即强制应用到所有窗口 + 弹出「已保存」提示。
async function persist(force = false) {
  clearTimeout(persistTimer);
  const snap = snapshot(cfg);
  if (!force && snap === persistedSnap) return;
  persistedSnap = snap;
  await saveCfg(cfg);
  await sendMsg('FORCE_CHECK');
  renderDisplayList();
  showSaveMsg('✓ 已保存');
}

async function handleSave() {
  saveBtn.disabled = true;
  await persist(true);
  setTimeout(() => saveBtn.disabled = false, 2500);
}

// ── Diagnostics ───────────────────────────────────────────────────────────────

async function runDiag() {
  diagOutput.innerHTML = `<div class="disp-loading"><div class="spin"></div>查询中…</div>`;
  const data = await sendMsg('GET_DIAGNOSTICS');

  if (!data) {
    diagOutput.innerHTML = `<div class="diag-err">⚠ 无法连接到 Service Worker。请在 chrome://extensions 重新加载扩展，然后重新打开此页面。</div>`;
    return;
  }

  const { settings: sw, displays: dps, windows: wins } = data;
  let h = '';

  h += `<div class="diag-sl">Service Worker 中的设置</div>`;
  h += row('已启用', sw.enabled ? '是' : '否（缩放已暂停）', sw.enabled ? 'ok' : 'warn');
  h += row('副显示器 ID', sw.externalDisplayId || '无', sw.externalDisplayId ? '' : 'warn');
  h += row('主显示器缩放', fmt(sw.laptopZoom));
  h += row('副显示器缩放', fmt(sw.externalZoom));
  const modeTxt = sw.siteListMode === 'whitelist' ? '仅指定网站' : '所有网站';
  const sites   = (sw.siteList || []).map((it) => {
    const r = parseRule(it);
    return r ? `${r.type}:${r.value}` : '';
  }).filter(Boolean).join('、');
  h += row('缩放范围', modeTxt, sw.siteListMode === 'whitelist' ? 'ok' : '');
  h += row('网站列表', sites || '（空）', sw.siteListMode === 'whitelist' && !sites ? 'warn' : '');
  h += row('快速预设', (sw.presets || []).map((z) => fmt(z)).join('、') || '（空）');

  h += `<div class="diag-sl">已连接的显示器 (${dps.length})</div>`;
  dps.forEach((d) => {
    const isExt = d.id === sw.externalDisplayId;
    h += row(
      `<span class="mono">${esc(d.id)}</span>`,
      `${esc(d.name||'?')} — ${d.bounds.width}×${d.bounds.height} @ (${d.bounds.left},${d.bounds.top}) 缩放 ${pct(d.deviceScaleFactor||1)}%`
      + (isExt ? ' <span class="tag tag-ext">副屏</span>' : '')
      + (d.isPrimary ? ' <span class="tag" style="background:rgba(var(--sheen-rgb),0.4);color:var(--txt-3)">主屏</span>' : '')
    );
  });

  h += `<div class="diag-sl">Chrome 窗口 (${wins.length})</div>`;
  if (!wins.length) h += `<p class="diag-idle">未找到正常的 Chrome 窗口。</p>`;

  wins.forEach((w) => {
    const zok = w.desiredZoom !== null && w.actualZoom !== null
      ? Math.abs(w.actualZoom - w.desiredZoom) < 0.001 : null;
    const zstat = w.desiredZoom === null
      ? `<span class="dv warn">不适用</span>`
      : zok === null ? `<span class="dv warn">无法读取</span>`
      : zok ? `<span class="dv ok">✓ ${fmt(w.actualZoom)} 正确</span>`
      : `<span class="dv err">✗ 不匹配 — 期望 ${fmt(w.desiredZoom)}，实际 ${fmt(w.actualZoom)}</span>`;

    h += `<div class="diag-win${w.isFocused?' focused':''}">
      <div class="diag-win-title">
        窗口 ${w.windowId}
        ${w.isFocused ? '<span class="tag tag-foc">聚焦</span>' : ''}
        <span style="font-size:10px;color:var(--txt-3);font-weight:600">${w.state}</span>
      </div>
      ${row('边界', `<span class="mono">${w.bounds.left},${w.bounds.top} — ${w.bounds.width}×${w.bounds.height}</span>`)}
      ${row('显示器', w.displayId ? `<span class="mono">${esc(w.displayId)}</span> ${esc(w.displayName||'')}` : '<span class="dv warn">未检测到</span>')}
      ${row('标签页 URL', `<span class="mono" style="font-size:10px">${esc((w.activeTabUrl||'').slice(0,72))}</span>`)}
      ${w.siteMatches !== null ? row('命中规则', w.siteMatches ? '是 — 应用显示器缩放' : '否 — 恢复 100%', w.siteMatches ? 'ok' : 'err') : ''}
      ${row('缩放', zstat)}
    </div>`;
  });

  diagOutput.innerHTML = h;
}

function row(k, v, cls = '') {
  return `<div class="diag-row"><span class="dk">${k}</span><span class="dv${cls?' '+cls:''}">${v}</span></div>`;
}

// ── Init ──────────────────────────────────────────────────────────────────────

async function fetchDisplays() {
  return new Promise((r) => chrome.system.display.getInfo({}, r));
}

async function init() {
  [cfg, displays] = await Promise.all([loadCfg(), fetchDisplays()]);
  cfg.presets = normalizePresets(cfg.presets);
  persistedSnap = snapshot(cfg);
  applyTheme(cfg.theme);
  syncToggle();
  syncZoomUI();
  renderDisplayList();
  renderSiteList();
  renderPresetEditor();
  linkSliderNum(laptopRange, laptopZoomEl, 'laptopZoom');
  linkSliderNum(externalRange, externalZoomEl, 'externalZoom');
  siteModeInputs.forEach((r) => r.addEventListener('change', () => {
    if (r.checked) { cfg.siteListMode = r.value; renderSiteList(); persist(); }
  }));
  siteAddBtn.addEventListener('click', addSite);
  presetAddBtn.addEventListener('click', addPreset);
  presetResetBtn.addEventListener('click', resetPresets);
  siteInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addSite(); }
  });
  saveBtn.addEventListener('click', handleSave);
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    displays = await fetchDisplays();
    renderDisplayList();
    refreshBtn.disabled = false;
  });
  refreshDiagBtn.addEventListener('click', runDiag);
  runDiag();
}

init();
