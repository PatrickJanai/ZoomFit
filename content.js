/**
 * content.js — ZoomSense 位置监视器
 *
 * 在每个标签页的 document_start 阶段运行。每 500ms 轮询一次
 * window.screenX / window.screenY。当这些值发生变化时，说明窗口已被拖动或
 * 吸附到新位置 —— 可能移动到了另一台显示器上。我们会立即通知后台 Service
 * Worker，使其在大约 500ms 内重新评估显示器分配并更新缩放，而不是等待最长
 * 60 秒的定时器。
 *
 * 为什么用 screenX / screenY？
 *   它们是标准的 DOM 属性，报告窗口像素位置相对于主屏幕左上角的位置。
 *   当窗口从一台显示器移动到另一台时，这些值会改变。读取它们无需任何特殊
 *   权限。
 *
 * 为什么不用 screen.availLeft？
 *   screen.availLeft 报告窗口当前所在屏幕的「可用区域」左边缘 —— 当窗口
 *   跨越显示器边界时它会改变，但仅在部分浏览器/平台上如此。screenX 在各种
 *   操作系统 / Chrome 版本之间更加普遍可靠。
 *
 * 成本：可忽略不计。每 500ms 仅两次属性读取加一次比较。
 * 只有当位置真正发生变化时才发送消息，因此正常浏览时不会骚扰后台 worker。
 */

(function () {
  'use strict';

  // 不在 iframe 内运行 —— 只有顶层文档才跟踪位置。
  if (window.self !== window.top) return;

  let lastX = window.screenX;
  let lastY = window.screenY;

  // 跟踪连续失败次数，避免扩展被重载时刷屏日志。
  let failCount = 0;
  const MAX_FAILS = 5;

  const INTERVAL_MS = 500;

  const intervalId = setInterval(() => {
    const x = window.screenX;
    const y = window.screenY;

    if (x === lastX && y === lastY) return; // 未发生移动

    lastX = x;
    lastY = y;

    // 防护：扩展被重载时，扩展上下文可能失效（标签页仍打开着）。
    // 若发生此情况则停止轮询。
    if (!chrome.runtime?.id) {
      clearInterval(intervalId);
      return;
    }

    chrome.runtime.sendMessage({ type: 'WINDOW_MOVED', screenX: x, screenY: y }, (resp) => {
      if (chrome.runtime.lastError) {
        failCount++;
        if (failCount >= MAX_FAILS) {
          clearInterval(intervalId);
          console.debug('[ZoomSense] 内容脚本已停止 — 扩展上下文已失效');
        }
      } else {
        failCount = 0; // 成功时重置
      }
    });
  }, INTERVAL_MS);

})();
