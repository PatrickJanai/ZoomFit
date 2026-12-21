/**
 * theme.js — 在页面绘制前同步应用已保存的主题，避免浅色/深色闪烁。
 *
 * 通过 <script src="theme.js"> 在 <head> 中阻塞加载（早于首帧执行），
 * 不依赖内联脚本，符合 MV3 扩展 CSP（script-src 'self'）。
 *
 * 弹窗与设置页同属 chrome-extension://<id> 源，localStorage 可同步读写且两页共享。
 */
'use strict';

(function () {
  function setTheme(t) {
    if (t !== 'dark' && t !== 'light') return false;
    document.documentElement.dataset.theme = t;
    return true;
  }

  // 1) 同步读取 localStorage 缓存，保证首帧即正确（避免 FOUC 闪烁）。
  try {
    setTheme(localStorage.getItem('theme'));
  } catch (_) {}

  // 2) 异步权威读取 chrome.storage.local，修正潜在差异并回填缓存。
  try {
    chrome.storage.local.get({ theme: 'light' }, function (s) {
      var v = s.theme === 'dark' ? 'dark' : 'light';
      setTheme(v);
      try { localStorage.setItem('theme', v); } catch (_) {}
    });
  } catch (_) {}
})();
