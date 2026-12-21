/**
 * popup.js — ZoomFit popup controller
 */

'use strict';

const DEFAULTS = { enabled: true, externalDisplayId: null, laptopZoom: 1.0, externalZoom: 1.5, presets: [0.75, 1.0, 1.25, 1.5, 1.75, 2.0], displayNames: {}, theme: 'light' };
const STEP = 0.01, MIN = 0.25, MAX = 5.0;

let cfg  = { ...DEFAULTS };
let diag = null;

const $  = (id) => document.getElementById(id);
const enabledToggle    = $('enabledToggle');
const toggleTrack      = document.querySelector('.toggle-track');
const themeBtn         = $('themeBtn');
const themeIcon        = $('themeIcon');
const statusBar        = $('statusBar');
const statusText       = $('statusText');
const laptopCard       = $('laptopCard');
const externalCard     = $('externalCard');
const laptopCardZoom   = $('laptopCardZoom');
const externalCardZoom = $('externalCardZoom');
const externalCardName = $('externalCardName');
const laptopCardName   = $('laptopCardName');
const laptopMinus      = $('laptopMinus');
const laptopPlus       = $('laptopPlus');
const externalMinus    = $('externalMinus');
const externalPlus     = $('externalPlus');
const presets          = $('presets');
const presetsHeader    = $('presetsHeader');
const settingsBtn      = $('settingsBtn');
const toast            = $('toast');

function fmt(v) { return Math.round(parseFloat(v) * 100) + '%'; }
function clamp(v) { return Math.max(MIN, Math.min(MAX, Math.round(v * 100) / 100)); }
function truncName(n) { return n && n.length > 11 ? n.slice(0, 10) + '…' : n; }

let toastTimer;
function showToast(msg, type = 'ok') {
  toast.textContent = msg;
  toast.className   = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  cfg.theme = t;
  document.documentElement.dataset.theme = t;
  themeIcon.src = t === 'dark' ? 'icons/moon.png' : 'icons/light.png';
  themeIcon.alt = t === 'dark' ? '深色模式' : '浅色模式';
  themeBtn.title = t === 'dark' ? '切换到浅色模式' : '切换到深色模式';
  try { localStorage.setItem('theme', t); } catch (_) {}
}

function loadCfg() { return new Promise((r) => chrome.storage.local.get(DEFAULTS, r)); }
function saveCfg(s) { return new Promise((r) => chrome.storage.local.set(s, r)); }
function sendMsg(type) {
  return new Promise((r) => chrome.runtime.sendMessage({ type }, (resp) => {
    chrome.runtime.lastError; r(resp ?? null);
  }));
}

function renderPresets() {
  presets.innerHTML = '';
  const list = Array.isArray(cfg.presets) ? cfg.presets : [];
  const empty = list.length === 0;
  presetsHeader.hidden = empty;
  presets.hidden       = empty;
  list.forEach((z) => {
    const v = clamp(parseFloat(z));
    if (isNaN(v)) return;
    const b = document.createElement('button');
    b.className = 'pbtn';
    b.dataset.zoom = String(v);
    b.textContent = fmt(v);
    b.classList.toggle('on', Math.abs(v - cfg.externalZoom) < 0.01);
    presets.appendChild(b);
  });
}

function editZoom(el, key) {
  if (el.querySelector('.zoom-edit')) return; // 已在编辑中
  const input = document.createElement('input');
  input.type = 'number';
  input.min = 25;
  input.max = 500;
  input.step = 1;
  input.value = Math.round(cfg[key] * 100);
  input.className = 'zoom-edit';
  input.inputMode = 'numeric';

  el.textContent = '';
  el.classList.add('editing');
  el.appendChild(input);

  let done = false;
  function finish() {
    el.classList.remove('editing');
    render();
  }
  function commit() {
    if (done) return;
    done = true;
    const p = parseInt(input.value, 10);
    if (!isNaN(p)) cfg[key] = clamp(p / 100);
    finish();
    applyNow();
  }
  function cancel() {
    if (done) return;
    done = true;
    finish();
  }

  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });

  input.focus();
  input.select();
}

function render() {
  enabledToggle.checked = cfg.enabled;
  toggleTrack.classList.toggle('on', cfg.enabled);

  laptopCardZoom.textContent   = fmt(cfg.laptopZoom);
  externalCardZoom.textContent = cfg.externalDisplayId ? fmt(cfg.externalZoom) : '未设置';

  laptopMinus.disabled   = cfg.laptopZoom   <= MIN;
  laptopPlus.disabled    = cfg.laptopZoom   >= MAX;
  externalMinus.disabled = !cfg.externalDisplayId || cfg.externalZoom <= MIN;
  externalPlus.disabled  = !cfg.externalDisplayId || cfg.externalZoom >= MAX;

  let laptopName = '主显示器';
  let extName    = '副显示器';
  if (diag && cfg.displayNames) {
    const primary = diag.displays.find((d) => d.isPrimary);
    if (primary && cfg.displayNames[primary.id]) laptopName = cfg.displayNames[primary.id];
    if (cfg.externalDisplayId && cfg.displayNames[cfg.externalDisplayId]) extName = cfg.displayNames[cfg.externalDisplayId];
  }
  laptopCardName.textContent   = truncName(laptopName);
  externalCardName.textContent = truncName(extName);

  let activeDisplayId = null;
  if (diag) {
    const focused = diag.windows.find((w) => w.windowId === diag.lastFocusedWindowId)
                 || diag.windows.find((w) => w.isFocused);
    if (focused) activeDisplayId = focused.displayId;
  }

  const onExt    = cfg.externalDisplayId && activeDisplayId === cfg.externalDisplayId;
  const onLaptop = !onExt && activeDisplayId !== null;

  laptopCard.className   = 'dcard' + (onLaptop ? ' active' : '');
  externalCard.className = 'dcard dcard-ext' + (onExt ? ' active' : '') + (!cfg.externalDisplayId ? ' unset' : '');

  if (!cfg.enabled) {
    statusBar.className = 'status-bar s-disabled';
    statusText.textContent = '扩展已禁用';
  } else if (!diag) {
    statusBar.className = 'status-bar s-loading';
    statusText.textContent = '检测中…';
  } else if (!cfg.externalDisplayId) {
    statusBar.className = 'status-bar s-warn';
    statusText.textContent = '未设置副显示器 — 请打开完整设置';
  } else if (onExt) {
    statusBar.className = 'status-bar s-ext';
    statusText.textContent = `副显示器 → ${fmt(cfg.externalZoom)} 缩放生效中`;
  } else if (onLaptop) {
    statusBar.className = 'status-bar s-laptop';
    statusText.textContent = `主显示器 → ${fmt(cfg.laptopZoom)} 缩放生效中`;
  } else {
    statusBar.className = 'status-bar';
    statusText.textContent = '未检测到窗口';
  }

  renderPresets();
}

async function applyNow() {
  await saveCfg(cfg);
  await sendMsg('FORCE_CHECK');
  diag = await sendMsg('GET_DIAGNOSTICS');
  render();
  showToast('✓ 缩放已应用到窗口');
}

enabledToggle.addEventListener('change', async () => {
  cfg.enabled = enabledToggle.checked;
  render();
  await saveCfg(cfg);
});

toggleTrack.addEventListener('click', () => {
  enabledToggle.checked = !enabledToggle.checked;
  enabledToggle.dispatchEvent(new Event('change'));
});

laptopMinus.addEventListener('click',   () => { cfg.laptopZoom   = clamp(cfg.laptopZoom   - STEP); render(); applyNow(); });
laptopPlus.addEventListener('click',    () => { cfg.laptopZoom   = clamp(cfg.laptopZoom   + STEP); render(); applyNow(); });
externalMinus.addEventListener('click', () => { cfg.externalZoom = clamp(cfg.externalZoom - STEP); render(); applyNow(); });
externalPlus.addEventListener('click',  () => { cfg.externalZoom = clamp(cfg.externalZoom + STEP); render(); applyNow(); });

laptopCardZoom.addEventListener('click', () => editZoom(laptopCardZoom, 'laptopZoom'));
externalCardZoom.addEventListener('click', () => {
  if (cfg.externalDisplayId) editZoom(externalCardZoom, 'externalZoom');
});

presets.addEventListener('click', (e) => {
  const b = e.target.closest('.pbtn');
  if (b) { cfg.externalZoom = parseFloat(b.dataset.zoom); render(); applyNow(); }
});

settingsBtn.addEventListener('click', () => { chrome.runtime.openOptionsPage(); window.close(); });

themeBtn.addEventListener('click', async () => {
  applyTheme(cfg.theme === 'dark' ? 'light' : 'dark');
  await saveCfg({ theme: cfg.theme });
});

// 其他页面（设置页/弹窗）切换主题时，实时同步本页面，避免主题被旧的 cfg.theme 覆盖。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.theme) return;
  applyTheme(changes.theme.newValue);
});

async function init() {
  [cfg, diag] = await Promise.all([loadCfg(), sendMsg('GET_DIAGNOSTICS')]);
  applyTheme(cfg.theme);
  render();
}

init();
