// ==UserScript==
// @name         YouTube Gemini 面板全屏
// @namespace    https://github.com/Pilrymage/userscripts
// @version      1.0.0
// @description  看视频只用 Gemini（Ask / 询问此视频）时，一键把右侧 #panels 里的 Gemini 面板铺满整个浏览器窗口，直接和 Gemini 对话让它讲解视频；视频画面被遮住但声音继续，再点一次或按 Esc 还原。
// @author       Pilrymage
// @license      MIT
// @homepageURL  https://github.com/Pilrymage/userscripts
// @downloadURL  https://raw.githubusercontent.com/Pilrymage/userscripts/main/youtube-gemini-fullscreen.user.js
// @updateURL    https://raw.githubusercontent.com/Pilrymage/userscripts/main/youtube-gemini-fullscreen.user.js
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* 实现说明（2026-12 调研）：
 * 1. 观看页右栏是 #secondary > #panels，里面每个工具都是一个
 *    ytd-engagement-panel-section-list-renderer，靠 target-id 区分；新架构
 *    下同名 view-model 元素也可能出现，所以两种标签都扫。
 * 2. Gemini / Ask 面板没有公开文档，登出态也拿不到它的节点（要登录 + 实验
 *    开关才下发）。社区脚本（YT Toolkit、youtube-ask-maximizer）给出的标识是
 *    target-id="PAyouchat"，面板内部有 #conversation-scroll-container /
 *    #input-panel。本脚本按「target-id 关键词 → 标题文案 → 内部聊天结构」三级
 *    判定，并显式排除 comments / transcript / description 等已知面板，避免把
 *    评论区也放大。
 * 3. 全屏不用浏览器 Fullscreen API：原生全屏会和 YouTube 自己的播放器全屏、
 *    迷你播放器打架，而且 Esc 由浏览器接管后无法只退出面板。改用 position:fixed
 *    覆盖层，Esc 自己处理，视频元素不动 → 声音照常播放。
 * 4. fixed 定位会被祖先的 transform / filter / contain / overflow 劫持成局部
 *    坐标系（YouTube 切迷你播放器时就会加 transform），所以进入全屏时给面板的
 *    整条祖先链打 data-ytgf-anc，把这些属性一并压掉，退出时清干净。
 * 5. YouTube 会整棵替换面板节点，MutationObserver + 定时重扫双保险；面板被关闭
 *    或 SPA 跳转时自动退出全屏，避免把下一个页面也盖住。
 */

(function () {
  'use strict';

  const VERSION = '1.0.0';

  const PANEL_SEL = [
    'ytd-engagement-panel-section-list-renderer',
    'yt-engagement-panel-section-list-view-model',
  ].join(',');

  const FS_ATTR = 'data-ytgf-full';   // 面板本体：进入全屏
  const ANC_ATTR = 'data-ytgf-anc';   // 面板祖先链：解除 fixed 的劫持
  const BTN_SEL = '[data-ytgf-btn]';
  const HTML_CLS = 'ytgf-on';         // <html>：锁页面滚动

  // 明确不是 Gemini 的面板，先排除再谈别的
  const NOT_AI = /comments|transcript|description|chapters|ads|error|shopping|playlist|clip|live[-_]?chat|stream/;
  // 已知的 Gemini / Ask 标识
  const IS_AI = /youchat|ai[-_]?chat|gemini|ask[-_]?(about|this|video)/;
  // 标题文案兜底（中英 + 常见变体）
  const AI_TEXT = /gemini|\bask\b.*(video|this)|ask about this video|询问(此|该)?视频|提问|聊聊(这个|此)?视频|关于(此|该)视频/;

  const ICON_MAX =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11V3h-8v2h4.59L11 11.59 12.41 13 19 6.41V11h2zM3 13v8h8v-2H6.41L13 12.41 11.59 11 5 17.59V13H3z"/></svg>';
  const ICON_MIN =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 3.41 16.71 8.7 20 12h-8V4l3.29 3.29L20.59 2 22 3.41zM3.41 22l5.29-5.29L12 20v-8H4l3.29 3.29L2 20.59 3.41 22z"/></svg>';

  const CSS = `
html.ytgf-on { overflow: hidden !important; }
html.ytgf-on body { overscroll-behavior: none !important; }

/* 解除祖先对 position:fixed 的坐标系劫持与层叠上下文隔离 */
[data-ytgf-anc] {
  overflow: visible !important;
  contain: none !important;
  transform: none !important;
  filter: none !important;
  perspective: none !important;
  will-change: auto !important;
  clip-path: none !important;
  isolation: auto !important;
  z-index: auto !important;
}

/* 面板本体：铺满整个视口，盖住页头和视频 */
[data-ytgf-full] {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  height: 100dvh !important;
  min-width: 0 !important;
  min-height: 0 !important;
  max-width: none !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-sizing: border-box !important;
  z-index: 2100 !important;
  display: flex !important;
  flex-direction: column !important;
  background-color: var(--ytgf-bg, var(--yt-spec-base-background, var(--yt-spec-general-background-a, #fff))) !important;
  box-shadow: none !important;
}

/* 头部固定高度，正文吃掉剩余空间 */
[data-ytgf-full] #header { flex: 0 0 auto !important; }
[data-ytgf-full] #content {
  flex: 1 1 auto !important;
  min-height: 0 !important;
  height: auto !important;
  max-height: none !important;
  max-width: none !important;
  width: 100% !important;
  box-sizing: border-box !important;
  overflow: auto !important;
  padding-left: max(16px, calc((100vw - var(--ytgf-content-width, 1040px)) / 2)) !important;
  padding-right: max(16px, calc((100vw - var(--ytgf-content-width, 1040px)) / 2)) !important;
}

/* 聊天内部原来按 400px 栏宽写死的上限全部放开 */
[data-ytgf-full] #content > *,
[data-ytgf-full] #conversation-scroll-container,
[data-ytgf-full] #conversation-list,
[data-ytgf-full] #input-panel,
[data-ytgf-full] #input-container,
[data-ytgf-full] ytd-ai-chat-panel {
  max-width: none !important;
  max-height: none !important;
}
[data-ytgf-full] #conversation-scroll-container {
  height: 100% !important;
  overflow-y: auto !important;
}
[data-ytgf-full] #input-panel,
[data-ytgf-full] #input-container { flex: 0 0 auto !important; }

/* 正文大一点，长时间读总结更舒服 */
[data-ytgf-full] #conversation-list,
[data-ytgf-full] yt-attributed-string,
[data-ytgf-full] .yt-core-attributed-string {
  font-size: var(--ytgf-font-size, 17px) !important;
  line-height: 1.65 !important;
}

/* 头部按钮 */
.ytgf-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 40px;
  height: 40px;
  margin: 0 4px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--ytgf-btn-color, var(--yt-spec-text-primary, #0f0f0f));
  cursor: pointer;
  vertical-align: middle;
  -webkit-tap-highlight-color: transparent;
}
/* 2026 年的 color-version v2 主题不再暴露 --yt-spec-text-primary，暗色单独兜底 */
html[dark] .ytgf-btn,
ytd-app[dark] .ytgf-btn { color: var(--ytgf-btn-color, #f1f1f1); }
.ytgf-btn:hover { background: rgba(128, 128, 128, 0.2); }
.ytgf-btn:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
.ytgf-btn svg { width: 24px; height: 24px; fill: currentColor; pointer-events: none; }
.ytgf-btn--end { margin-left: auto; }
.ytgf-btn--float {
  position: absolute;
  top: 8px;
  right: 56px;
  z-index: 5;
  background: rgba(128, 128, 128, 0.18);
}
`;

  // ---------- 工具 ----------

  function injectStyle() {
    if (document.getElementById('ytgf-style')) return;
    const style = document.createElement('style');
    style.id = 'ytgf-style';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function isOpen(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function panelTitle(panel) {
    const header = panel.querySelector('#header, ytd-engagement-panel-title-header-renderer');
    return ((header && header.getAttribute('aria-label')) || '') + ' ' + ((header && header.textContent) || '');
  }

  function isAiPanel(panel) {
    const id = (panel.getAttribute('target-id') || '').toLowerCase();
    if (IS_AI.test(id)) return true;
    if (id && NOT_AI.test(id)) return false;
    // 有些版本 target-id 是空的，靠标题文案和内部聊天结构判断
    if (AI_TEXT.test(panelTitle(panel))) return true;
    if (panel.querySelector('#conversation-scroll-container, ytd-ai-chat-panel, #conversation-list')) return true;
    return false;
  }

  // ---------- 全屏状态 ----------

  let active = null;          // 当前全屏的面板
  let panelObserver = null;   // 盯住 active 面板被关掉 / 被替换

  function markAncestors(panel, on) {
    let node = panel.parentElement;
    while (node && node !== document.documentElement) {
      if (on) node.setAttribute(ANC_ATTR, '');
      else node.removeAttribute(ANC_ATTR);
      node = node.parentElement;
    }
  }

  function paintButtons(panel, on) {
    panel.querySelectorAll(BTN_SEL).forEach((btn) => {
      const label = on ? '退出全屏（Esc）' : 'Gemini 面板全屏';
      btn.innerHTML = on ? ICON_MIN : ICON_MAX;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('aria-pressed', String(!!on));
    });
  }

  function focusInput(panel) {
    const input = panel.querySelector(
      '#input-panel textarea, #input-panel [contenteditable="true"], ' +
      '#input-container textarea, #content textarea, #content [contenteditable="true"]'
    );
    if (!input) return;
    try { input.focus({ preventScroll: true }); } catch { try { input.focus(); } catch {} }
  }

  function scrollToBottom(panel) {
    const scroller = panel.querySelector('#conversation-scroll-container, #conversation-list');
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  function watchPanel(panel) {
    if (panelObserver) panelObserver.disconnect();
    panelObserver = new MutationObserver(() => {
      if (!active) return;
      if (!active.isConnected || !isOpen(active)) exitFullscreen();
    });
    panelObserver.observe(panel, {
      attributes: true,
      attributeFilter: ['hidden', 'visibility', 'style', 'class'],
    });
  }

  // 主题底色不写死：从页面自身取（YouTube 2026 的 v2 主题不再保证有 --yt-spec-base-background）
  function sampleCanvasColor() {
    const probes = [document.body, document.querySelector('ytd-app'), document.documentElement];
    for (const el of probes) {
      if (!el) continue;
      const c = getComputedStyle(el).backgroundColor;
      const m = /^rgba?\(([^)]+)\)$/.exec(c || '');
      if (!m) continue;
      const [r, g, b, a = 1] = m[1].split(',').map((v) => parseFloat(v));
      if (!a) continue;
      return { color: `rgb(${r}, ${g}, ${b})`, dark: 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 };
    }
    return null;
  }

  function enterFullscreen(panel) {
    if (active === panel && panel.hasAttribute(FS_ATTR)) return;
    exitFullscreen();

    active = panel;
    panel.setAttribute(FS_ATTR, '');
    markAncestors(panel, true);
    document.documentElement.classList.add(HTML_CLS);

    // 面板自己是透明的话，用页面底色补上，避免视频画面透出来
    const canvas = sampleCanvasColor();
    const own = getComputedStyle(panel).backgroundColor;
    if (canvas) {
      if (!own || own === 'transparent' || own === 'rgba(0, 0, 0, 0)') panel.style.setProperty('--ytgf-bg', canvas.color);
      panel.style.setProperty('--ytgf-btn-color', canvas.dark ? '#f1f1f1' : '#0f0f0f');
    }

    paintButtons(panel, true);
    watchPanel(panel);

    requestAnimationFrame(() => {
      if (active !== panel) return;
      scrollToBottom(panel);
      focusInput(panel);
    });
  }

  function exitFullscreen() {
    if (panelObserver) { panelObserver.disconnect(); panelObserver = null; }
    document.querySelectorAll('[' + FS_ATTR + ']').forEach((el) => {
      el.removeAttribute(FS_ATTR);
      el.style.removeProperty('--ytgf-bg');
      el.style.removeProperty('--ytgf-btn-color');
    });
    document.querySelectorAll('[' + ANC_ATTR + ']').forEach((el) => el.removeAttribute(ANC_ATTR));
    document.documentElement.classList.remove(HTML_CLS);
    if (active) paintButtons(active, false);
    active = null;
  }

  function toggleFullscreen(panel) {
    if (panel.hasAttribute(FS_ATTR)) exitFullscreen();
    else enterFullscreen(panel);
  }

  // ---------- 按钮注入 ----------

  function createButton(panel) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytgf-btn';
    btn.setAttribute('data-ytgf-btn', '');
    btn.innerHTML = ICON_MAX;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleFullscreen(panel);
    });
    return btn;
  }

  function ensureButton(panel) {
    if (panel.querySelector(BTN_SEL)) return;

    const btn = createButton(panel);
    // 优先贴在面板自带的关闭按钮左边：位置稳定，也符合 YouTube 头部按钮的观感
    const close = panel.querySelector(
      '#visibility-button, ytd-engagement-panel-title-header-renderer #visibility-button, ' +
      'ytd-engagement-panel-title-header-renderer [aria-label="Close" i], ' +
      '[aria-label="Close" i]:not([aria-label*="closed caption" i])'
    );
    const header = panel.querySelector('#header, ytd-engagement-panel-title-header-renderer');
    if (close && close.parentNode) {
      close.parentNode.insertBefore(btn, close);
    } else if (header) {
      btn.classList.add('ytgf-btn--end');
      header.appendChild(btn);
    } else {
      // 头部结构认不出来时，浮在面板右上角，至少还能点
      btn.classList.add('ytgf-btn--float');
      panel.appendChild(btn);
    }
    // 头部被 YouTube 重渲染后补回来的按钮，要跟上当前全屏状态
    paintButtons(panel, panel === active);
  }

  // ---------- 扫描 ----------

  function scan() {
    injectStyle();
    let anyOpen = null;
    document.querySelectorAll(PANEL_SEL).forEach((panel) => {
      if (!isAiPanel(panel)) return;
      ensureButton(panel);
      if (!anyOpen && isOpen(panel)) anyOpen = panel;
    });

    if (active) {
      if (!active.isConnected || !isOpen(active)) {
        exitFullscreen();
      } else if (!active.hasAttribute(FS_ATTR)) {
        // YouTube 整棵替换过节点：把状态补回去
        active.setAttribute(FS_ATTR, '');
        markAncestors(active, true);
        document.documentElement.classList.add(HTML_CLS);
        paintButtons(active, true);
        watchPanel(active);
      }
    }
    return { anyOpen };
  }

  let scheduled = false;
  function scheduleScan() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      try { scan(); } catch (err) { console.warn('[ytgf] scan failed', err); }
    }, 150);
  }

  // ---------- 诊断 / 菜单 ----------

  function findAnyAiPanel() {
    let first = null;
    for (const panel of document.querySelectorAll(PANEL_SEL)) {
      if (!isAiPanel(panel)) continue;
      if (isOpen(panel)) return panel;
      first = first || panel;
    }
    return first;
  }

  function diagnose() {
    const rows = [...document.querySelectorAll(PANEL_SEL)].map((panel) => {
      const r = panel.getBoundingClientRect();
      return {
        tag: panel.tagName.toLowerCase(),
        targetId: panel.getAttribute('target-id') || '',
        visibility: panel.getAttribute('visibility') || '',
        hidden: panel.hidden,
        open: isOpen(panel),
        ai: isAiPanel(panel),
        button: !!panel.querySelector(BTN_SEL),
        size: Math.round(r.width) + 'x' + Math.round(r.height),
      };
    });
    console.log('[ytgf] version', VERSION, 'active:', active ? (active.getAttribute('target-id') || '(no target-id)') : null);
    console.table(rows);
    if (!rows.length) {
      console.log('[ytgf] 没找到任何 engagement panel。请先点开 Gemini / Ask 面板再诊断；' +
        '若面板在 shadow root 里，把 outerHTML 贴回来就能补选择器。');
    }
    return rows;
  }

  function registerMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand('Gemini 全屏：切换', () => {
      const panel = active || findAnyAiPanel();
      if (!panel) { console.warn('[ytgf] 没有找到 Gemini 面板'); return; }
      toggleFullscreen(panel);
    });
    GM_registerMenuCommand('Gemini 全屏：诊断面板结构', diagnose);
  }

  // ---------- 事件 ----------

  window.addEventListener('keydown', (e) => {
    if (!active) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      // 抢在 YouTube 的 Esc 处理（关面板/退全屏）之前：只退出我们的覆盖层
      e.preventDefault();
      e.stopImmediatePropagation();
      exitFullscreen();
    }
  }, true);

  // SPA 换视频：旧的 Gemini 面板会跟着换掉，先退出全屏，别盖住新页面
  window.addEventListener('yt-navigate-finish', () => {
    if (active) exitFullscreen();
    scheduleScan();
  }, true);
  document.addEventListener('yt-navigate-finish', () => {
    if (active) exitFullscreen();
    scheduleScan();
  }, true);

  window.addEventListener('pagehide', () => {
    if (active) exitFullscreen();
  });

  // ---------- 启动 ----------

  injectStyle();
  registerMenu();
  new MutationObserver(scheduleScan).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  // YouTube 有些状态变化不发 DOM 变更（例如面板靠 visibility 属性显隐），补一个低频轮询
  setInterval(() => {
    if (active || document.querySelector(PANEL_SEL)) scheduleScan();
  }, 1500);

  scan();

  // 调试入口：控制台里 __ytgf.diagnose() 能看到每个面板被判成了什么
  try {
    window.__ytgf = { version: VERSION, scan, diagnose, enter: enterFullscreen, exit: exitFullscreen };
  } catch {}
})();
