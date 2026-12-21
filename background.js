/**
 * background.js — ZoomFit Service Worker v1.2.0
 *
 * v1.2.0 变更：
 *  新增  — 缩放范围（仅指定网站）：新增 siteListMode 与 siteList 设置。
 *          在「仅指定网站」模式下，仅白名单命中的网站应用显示器缩放，
 *          其余网站恢复到 100%。匹配规则支持 DOMAIN（完整域名精确匹配）
 *          与 DOMAIN-SUFFIX（域名后缀匹配，含子域名）两种类型。
 *
 * v1.1.0 变更：
 *  新增  — 内容脚本集成：处理来自 content.js 的 WINDOW_MOVED 消息，
 *          后者以 500ms 间隔轮询 screenX/screenY。这取代了 60 秒定时器，
 *          成为窗口拖动时的主要显示器变更检测器。定时器作为最后的兜底保留。
 *
 *  新增  — 更快的新标签页缩放：在三个时机（而非一个）应用缩放：
 *          1. 在 tabs.onCreated 时立即（无延迟尝试）
 *          2. 在 tabs.onUpdated status:'loading' 时（页面正在初始化）
 *          3. 在 tabs.onUpdated status:'complete' 时（保证最终应用）
 *          这消除了大多数页面可见的缩放跳动。对于非常新的标签页，Chrome 可能会
 *          静默地使第 1 次尝试失败；第 2、3 次尝试即为安全网。
 *
 *  修复  — settingsReady 门控（v1.0 修复 1）：加载存储前不执行缩放。
 *  修复  — 每窗口锁（v1.0 修复 2）：每个窗口不并发处理。
 *  修复  — 缓存中的 appliedZoom（v1.0 修复 3）：检测设置值的变化。
 */

'use strict';

const POLL_ALARM_NAME = 'zoomFit_poll';

const DEFAULT_SETTINGS = {
  enabled:           true,
  externalDisplayId: null,
  laptopZoom:        1.0,
  externalZoom:      1.5,
  siteListMode:      'all',   // 'all' = 缩放所有网站；'whitelist' = 仅缩放指定网站
  siteList:          [],      // 白名单域名/URL 列表
  presets:           [0.75, 1.0, 1.25, 1.5, 1.75, 2.0], // 弹出面板「快速预设」按钮
  displayNames:      {},      // 显示器自定义名称 { displayId: 名称 }
  theme:             'light', // 界面主题：'light' | 'dark'
};

// ─── 设置门控 ────────────────────────────────────────────────────────────────
// 在 init() 调用 _settingsReadyResolve() 之前，不运行任何缩放函数。
let _settingsReadyResolve;
const settingsReady = new Promise((r) => { _settingsReadyResolve = r; });
let settings = { ...DEFAULT_SETTINGS };

// ─── 每窗口处理锁 ─────────────────────────────────────────────────────────────
const processingWindows = new Set();

// ─── 窗口状态缓存：{ displayId, appliedZoom } ────────────────────────────────
const windowStateCache = new Map();

// ─── 最后聚焦的普通窗口（供弹出页诊断使用）──────────────────────────────────
let lastFocusedNormalWindowId = null;

// ─── 存储 ─────────────────────────────────────────────────────────────────────

function loadSettings() {
  return new Promise((r) => chrome.storage.local.get(DEFAULT_SETTINGS, r));
}
function saveSettings(s) {
  return new Promise((r) => chrome.storage.local.set(s, r));
}

// ─── 显示器逻辑 ───────────────────────────────────────────────────────────────

function getDisplays() {
  return new Promise((r) => chrome.system.display.getInfo({}, r));
}

function getDisplayForWindow(win, displays) {
  if (!displays?.length)                             return null;
  if (win.state === 'minimized')                     return null;
  if (displays.length === 1)                         return displays[0];
  if (win.left == null || !win.width || !win.height) return displays[0];

  const cx = win.left + Math.floor(win.width  / 2);
  const cy = win.top  + Math.floor(win.height / 2);

  for (const d of displays) {
    const b = d.bounds;
    if (cx >= b.left && cx < b.left + b.width &&
        cy >= b.top  && cy < b.top  + b.height) return d;
  }

  // 兜底：重叠面积最大者
  let best = null, max = 0;
  for (const d of displays) {
    const b  = d.bounds;
    const xo = Math.max(0, Math.min(win.left + win.width,  b.left + b.width)  - Math.max(win.left, b.left));
    const yo = Math.max(0, Math.min(win.top  + win.height, b.top  + b.height) - Math.max(win.top,  b.top));
    const a  = xo * yo;
    if (a > max) { max = a; best = d; }
  }
  return best || displays[0];
}

function getDesiredZoom(display, s) {
  if (!s.enabled || !display)                                   return null;
  if (s.externalDisplayId && display.id === s.externalDisplayId) return s.externalZoom;
  return s.laptopZoom;
}

// ─── 网站范围（规则白名单）逻辑 ──────────────────────────────────────────────

/**
 * 规则条目：{ type, value }
 *   type: 'DOMAIN'        —— 完整域名：精确匹配该 hostname（忽略 www 前缀，不匹配其他子域名）。
 *         'DOMAIN-SUFFIX' —— 域名后缀：匹配该域名及其所有子域名。
 * 同时兼容旧版纯字符串：'*.x' / '*x' → DOMAIN-SUFFIX；其余 → DOMAIN。
 */

/** 把规则值规范化为纯主机名：小写、去协议/路径、去尾点（不处理 www）。 */
function hostnameOf(input) {
  if (!input) return '';
  const raw = String(input).trim().toLowerCase();
  let host = '';
  try { host = new URL(raw.includes('://') ? raw : 'http://' + raw).hostname.toLowerCase(); }
  catch (_) { host = raw.split('/')[0].toLowerCase(); }
  return host.replace(/\.+$/, '');
}

/** 去掉 www. 前缀。 */
function stripWww(host) {
  return host.startsWith('www.') ? host.slice(4) : host;
}

function normalizeRule(item) {
  if (!item) return null;

  let type, value;
  if (typeof item === 'object') {
    type  = item.type === 'DOMAIN-SUFFIX' ? 'DOMAIN-SUFFIX' : 'DOMAIN';
    value = hostnameOf(item.value);
  } else {
    const raw = String(item).trim().toLowerCase();
    const host = hostnameOf(raw);
    if (!host) return null;
    if (host.startsWith('*.')) { type = 'DOMAIN-SUFFIX'; value = host.slice(2); }
    else if (host.startsWith('*')) { type = 'DOMAIN-SUFFIX'; value = host.slice(1); }
    else { type = 'DOMAIN'; value = host; }
  }

  if (!value) return null;
  return { type, value };
}

/** 从 URL 提取 hostname（小写）。 */
function hostOf(url) {
  if (!url) return '';
  try { return new URL(url).hostname.toLowerCase(); }
  catch (_) { return String(url).split('/')[0].toLowerCase(); }
}

/** 判断单个规则是否命中 host。 */
function ruleMatches(rule, host) {
  if (!rule || !host) return false;
  if (rule.type === 'DOMAIN')        return stripWww(host) === stripWww(rule.value);
  if (rule.type === 'DOMAIN-SUFFIX') return host === rule.value || host.endsWith('.' + rule.value);
  return false;
}

/** 判断 URL 是否命中规则列表。 */
function matchesSiteRules(url, list) {
  if (!url || !Array.isArray(list) || !list.length) return false;
  const host = hostOf(url);
  if (!host) return false;
  return list.some((item) => ruleMatches(normalizeRule(item), host));
}

function shouldZoomUrl(url, s) {
  if (!s.siteListMode || s.siteListMode === 'all') return true; // 默认缩放所有
  return matchesSiteRules(url, s.siteList);
}

/** 规则列表签名，用于缓存变更检测 —— 列表或模式变化时强制重新应用。 */
function siteListSignature(s) {
  const listSig = (s.siteList || [])
    .map((it) => { const r = normalizeRule(it); return r ? r.type + '=' + r.value : ''; })
    .filter(Boolean)
    .sort()
    .join('\u0001');
  return (s.siteListMode || 'all') + '::' + listSig;
}

/**
 * 针对具体标签页计算期望缩放值。
 * 与 getDesiredZoom 的区别：在「仅指定网站」模式下，未命中的标签页
 * 期望值为 1.0（恢复 100% 缩放）。
 */
function getDesiredZoomForTab(tab, display, s) {
  const base = getDesiredZoom(display, s);
  if (base === null) return null;
  return shouldZoomUrl(tab?.url, s) ? base : 1.0;
}

/** 安全读取标签页 —— 标签页关闭时返回 null 而非抛错。 */
function getTab(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(tab);
    });
  });
}

// ─── 缩放应用 ─────────────────────────────────────────────────────────────────

/**
 * 对单个标签页应用缩放。
 *
 * scope:'per-tab' — 仅将缩放限制在此标签页，而非该源的所有标签页。
 * 有意省略 mode —— 默认使用 'automatic'，使 Chrome 正常渲染缩放，且 Ctrl+/- 仍可用。
 * 若设置 mode:'manual'，会在扩展响应 onZoomChange 之前静默丢弃所有缩放输入。
 */
async function applyZoomToTab(tabId, desiredZoom) {
  // 步骤 1：按标签页作用域（非致命 — 某些标签页会拒绝，但可能接受 setZoom）
  try {
    await new Promise((r) => {
      chrome.tabs.setZoomSettings(tabId, { scope: 'per-tab' }, () => {
        chrome.runtime.lastError; // 消费
        r();
      });
    });
  } catch (_) {}

  // 步骤 2：读取 + 条件写入
  try {
    const cur = await new Promise((resolve, reject) => {
      chrome.tabs.getZoom(tabId, (z) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(z);
      });
    });

    if (Math.abs(cur - desiredZoom) > 0.001) {
      await new Promise((resolve, reject) => {
        chrome.tabs.setZoom(tabId, desiredZoom, () => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve();
        });
      });
      console.log(`[ZS] tab ${tabId}: ${cur.toFixed(2)}→${desiredZoom.toFixed(2)}`);
    }
  } catch (err) {
    // chrome://、devtools://、PDF 查看器等 —— 静默跳过
    console.debug(`[ZS] 标签页 ${tabId} 跳过: ${err.message}`);
  }
}

/**
 * 对窗口中的每个标签页应用正确的缩放。
 * 防护：settingsReady + 每窗口锁。
 */
async function applyZoomForWindow(windowId) {
  await settingsReady;

  if (!settings.enabled)                           return;
  if (windowId === chrome.windows.WINDOW_ID_NONE)  return;
  if (processingWindows.has(windowId))             return; // 锁

  processingWindows.add(windowId);
  try {
    const win = await new Promise((resolve, reject) => {
      chrome.windows.get(windowId, { populate: true }, (w) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(w);
      });
    });

    if (!win || win.type !== 'normal') return;

    const displays = await getDisplays();
    const display  = getDisplayForWindow(win, displays);
    const baseZoom = getDesiredZoom(display, settings);
    if (baseZoom === null) return;

    windowStateCache.set(windowId, {
      displayId:   display?.id,
      appliedZoom: baseZoom,
      siteSig:     siteListSignature(settings),
    });

    const jobs = (win.tabs || []).map((t) => {
      const z = getDesiredZoomForTab(t, display, settings);
      return z === null ? null : applyZoomToTab(t.id, z);
    }).filter(Boolean);
    await Promise.all(jobs);

  } catch (err) {
    console.debug(`[ZS] 窗口 ${windowId}: ${err.message}`);
    windowStateCache.delete(windowId);
  } finally {
    processingWindows.delete(windowId);
  }
}

/**
 * 直接对单个标签页应用正确的缩放，绕过窗口锁。
 * 用于新标签页快速通道：我们已知标签页的 windowId，只需尽可能快地设置其
 * 缩放，而无需等待完整的窗口扫描。
 */
async function applyZoomForTab(tabId, windowId) {
  await settingsReady;
  if (!settings.enabled) return;

  try {
    const [tab, win] = await Promise.all([
      getTab(tabId),
      new Promise((resolve, reject) => {
        chrome.windows.get(windowId, { populate: false }, (w) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(w);
        });
      }),
    ]);

    if (!win || win.type !== 'normal') return;

    const displays    = await getDisplays();
    const display     = getDisplayForWindow(win, displays);
    const desiredZoom = getDesiredZoomForTab(tab || {}, display, settings);
    if (desiredZoom === null) return;

    await applyZoomToTab(tabId, desiredZoom);
  } catch (err) {
    console.debug(`[ZS] 快速标签页 ${tabId}: ${err.message}`);
  }
}

/**
 * 检查每个打开的窗口。
 * 仅当自上次检查以来显示器或缩放值发生变化时才重新应用。
 */
async function checkAllWindows() {
  await settingsReady;
  if (!settings.enabled) return;

  const [displays, windows] = await Promise.all([
    getDisplays(),
    new Promise((r) => chrome.windows.getAll({ populate: true }, r)),
  ]);

  const siteSig = siteListSignature(settings);

  for (const win of windows) {
    if (win.type !== 'normal') continue;
    const display  = getDisplayForWindow(win, displays);
    if (!display) continue;
    const baseZoom = getDesiredZoom(display, settings);
    if (baseZoom === null) continue;

    const prev         = windowStateCache.get(win.id);
    const isNew        = !prev;
    const movedDisplay = prev?.displayId   !== display.id;
    const zoomChanged  = prev?.appliedZoom !== baseZoom;
    const siteChanged  = prev?.siteSig     !== siteSig;

    windowStateCache.set(win.id, { displayId: display.id, appliedZoom: baseZoom, siteSig });

    if (isNew || movedDisplay || zoomChanged || siteChanged) {
      const jobs = (win.tabs || []).map((t) => {
        const z = getDesiredZoomForTab(t, display, settings);
        return z === null ? null : applyZoomToTab(t.id, z);
      }).filter(Boolean);
      await Promise.all(jobs);
    }
  }
}

// ─── 初始化 ───────────────────────────────────────────────────────────────────

async function init() {
  settings = await loadSettings();
  _settingsReadyResolve(); // 打开门控
  console.log('[ZS] 就绪。设置：', JSON.stringify(settings));
  await checkAllWindows();
  // 定时器作为最后兜底，用于内容脚本无法覆盖的边缘情况
  // （例如 chrome:// 标签页、最小化的窗口、未改变 screenX 的窗口吸附）
  chrome.alarms.create(POLL_ALARM_NAME, { when: Date.now() + 5000, periodInMinutes: 1 });
}

// ─── 事件 ─────────────────────────────────────────────────────────────────────

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === POLL_ALARM_NAME) checkAllWindows();
});

// 新标签页 —— 三次尝试的快速通道，以最小化可见的缩放跳动：
//  尝试 1：创建时立即执行（标签页可能尚未就绪 —— 没关系，
//          applyZoomToTab 会静默捕获错误）
//  尝试 2：status:'loading' 时 —— 页面正在初始化，Chrome 接受 setZoom
//  尝试 3：status:'complete' 时 —— 保证最终校正
chrome.tabs.onCreated.addListener((tab) => {
  if (!tab.windowId) return;
  // 尝试 1：立即触发，理想情况下赶在页面渲染之前
  applyZoomForTab(tab.id, tab.windowId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab.windowId) return;
  // 尝试 2：页面加载中 —— 在绘制前捕获大多数真实导航
  if (changeInfo.status === 'loading') {
    applyZoomForTab(tabId, tab.windowId);
  }
  // 尝试 3：页面完成 —— 最终保证
  if (changeInfo.status === 'complete') {
    applyZoomForWindow(tab.windowId);
  }
});

chrome.tabs.onActivated.addListener(({ windowId }) => {
  applyZoomForWindow(windowId);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.windows.get(windowId, (w) => {
    if (!chrome.runtime.lastError && w?.type === 'normal') {
      lastFocusedNormalWindowId = windowId;
    }
  });
  applyZoomForWindow(windowId);
});

chrome.windows.onCreated.addListener((w) => {
  if (w.type === 'normal' && w.id != null) {
    // 新窗口稍作延迟 —— 创建瞬间 bounds 有时是 0,0
    setTimeout(() => applyZoomForWindow(w.id), 200);
  }
});

chrome.windows.onRemoved.addListener((id) => {
  windowStateCache.delete(id);
  processingWindows.delete(id);
});

chrome.system.display.onDisplayChanged.addListener(async () => {
  windowStateCache.clear();
  await checkAllWindows();
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  if (!['enabled','externalDisplayId','laptopZoom','externalZoom','siteListMode','siteList'].some((k) => k in changes)) return;
  settings = await loadSettings();
  // 将 appliedZoom 置空，使每个窗口在下一次检查时重新评估
  for (const [id, s] of windowStateCache) windowStateCache.set(id, { ...s, appliedZoom: null });
  await checkAllWindows();
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') {
    await saveSettings(DEFAULT_SETTINGS);
    settings = { ...DEFAULT_SETTINGS };
    chrome.runtime.openOptionsPage();
  }
});

// ─── 消息 ─────────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // ── 来自弹出页/设置页：强制重新检查所有窗口 ──────────────────────────────
  if (msg.type === 'FORCE_CHECK') {
    windowStateCache.clear();
    checkAllWindows().then(() => sendResponse({ ok: true }));
    return true;
  }

  // ── 来自内容脚本：窗口被拖动到新位置 ──────────────────────────────────────
  // 内容脚本检测到 screenX/screenY 变化。我们只需重新检查该标签页所属的
  // 单个窗口 —— 比 checkAllWindows() 开销小得多，且在拖动完成后约 500ms 内完成。
  if (msg.type === 'WINDOW_MOVED') {
    const windowId = sender?.tab?.windowId;
    if (!windowId) return;

    // 仅当窗口实际变更了显示器分配时才处理。
    // 若无变化，applyZoomForWindow 的锁 + 缓存会跳过。
    applyZoomForWindow(windowId);
    // 无需 sendResponse —— 触发后即忘
    return;
  }

  // ── 来自弹出页/设置页：诊断 ──────────────────────────────────────────────
  if (msg.type === 'GET_DIAGNOSTICS') {
    (async () => {
      const displays = await getDisplays();
      const windows  = await new Promise((r) => chrome.windows.getAll({ populate: true }, r));
      const diags    = [];

      for (const win of windows) {
        if (win.type !== 'normal') continue;
        const display     = getDisplayForWindow(win, displays);
        const active      = (win.tabs || []).find((t) => t.active);
        const desiredZoom = display
          ? (active ? getDesiredZoomForTab(active, display, settings) : getDesiredZoom(display, settings))
          : null;
        let actualZoom    = null;
        if (active) {
          actualZoom = await new Promise((r) => {
            chrome.tabs.getZoom(active.id, (z) => { chrome.runtime.lastError; r(z ?? null); });
          });
        }
        diags.push({
          windowId:    win.id,   state:       win.state,
          bounds:      { left: win.left, top: win.top, width: win.width, height: win.height },
          displayId:   display?.id   ?? null,
          displayName: display?.name ?? null,
          desiredZoom, actualZoom,
          activeTabUrl: active?.url ?? null,
          siteMatches:  settings.siteListMode === 'whitelist' ? (active ? shouldZoomUrl(active.url, settings) : null) : null,
          isFocused:    win.focused,
        });
      }

      sendResponse({
        settings,
        lastFocusedWindowId: lastFocusedNormalWindowId,
        displays: displays.map((d) => ({
          id: d.id, name: d.name, bounds: d.bounds,
          isPrimary: d.isPrimary, deviceScaleFactor: d.deviceScaleFactor,
        })),
        windows: diags,
      });
    })();
    return true;
  }
});

// ─── 启动 ─────────────────────────────────────────────────────────────────────
init();
