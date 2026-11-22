// ==UserScript==
// @name         知乎隐藏两侧栏
// @namespace    https://github.com/Pilrymage/userscripts
// @version      1.0.0
// @description  隐藏知乎新版三栏布局的左侧导航栏与右侧边栏（热搜「大家都在搜」、创作中心、盐言作者平台、广告海报等），内容列保持原宽居中，www / zhuanlan 全站生效。定位靠语义类名 + data-za 埋点 + 导航链接 / 卡片文本 / 几何位置多重兜底，不依赖 emotion 哈希类名；Violentmonkey 菜单一键切换显示。
// @author       Pilrymage
// @license      MIT
// @homepageURL  https://github.com/Pilrymage/userscripts
// @downloadURL  https://raw.githubusercontent.com/Pilrymage/userscripts/main/zhihu-hide-sidebars.user.js
// @updateURL    https://raw.githubusercontent.com/Pilrymage/userscripts/main/zhihu-hide-sidebars.user.js
// @match        https://www.zhihu.com/*
// @match        https://zhuanlan.zhihu.com/*
// @exclude      https://www.zhihu.com/signin*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==

/* 实现说明（选择器结论调研自知乎净界 / 知乎增强 / 知乎美化增强 Pro / zhihu-custom 四家脚本，2026-11）：
 * 1. 知乎栏级容器一直用语义类名 + data-za-detail-view-path-module 埋点属性，emotion 的
 *    .css-xxxxx 哈希类只出现在叶子装饰层且随构建变化，本脚本全程不引用。
 * 2. 只 display:none 栏本体不够：新版布局里栏外面还有一层 flex 槽位（折叠 58px / 展开 176px，
 *    哈希类节点，CSS 选择器够不着）和带 min-width:1242px 的外壳，不把槽位一并归零正文就会
 *    偏在左边。所以用 JS 从栏本体向上爬到外壳后打 data-* 标记，CSS 按标记处理槽位与外壳。
 * 3. 知乎的 React 会在滚动 / SPA 路由切换时整棵替换栏节点，替换上来的新节点没有标记，
 *    用 MutationObserver + 路由钩子 + 前期定时重扫三重补偿。
 * 4. 语义类名全部失配时（知乎改版）退到内容兜底：左栏按导航链接文本 / href 聚类，
 *    右栏按卡片标题（大家都在搜 / 创作中心 / 盐言作者平台…）聚类，再加几何位置校验。
 */

(function () {
  'use strict';

  // ---------- 常量 ----------
  const HTML_CLS = 'zh-nosb-on';            // <html> 上的总开关类，所有 CSS 挂在它下面，开关零成本
  const RAIL_ATTR = 'data-zh-nosb-rail';    // 左栏本体
  const COL_ATTR = 'data-zh-nosb-col';      // 右栏本体
  const SLOT_ATTR = 'data-zh-nosb-slot';    // 栏外层槽位（外壳的 flex/grid 直接子项）
  const SHELL_ATTR = 'data-zh-nosb-shell';  // 三栏外壳
  const MAIN_ATTR = 'data-zh-nosb-main';    // 主内容列（复合容器与内层主列都标）
  const PIN_ATTR = 'data-zh-nosb-pin';      // 主列被拉伸时钉回原宽
  const STORE_KEY = 'zh-nosb.enabled.v1';

  const LEFT_SEL = [
    '.GlobalLeftSideBar',
    '[data-za-detail-view-path-module="LeftSideBar"]',
    'aside[class*="LeftSideBar"]',
    '[class*="GlobalLeftSideBar"]',
  ].join(',');
  const RIGHT_SEL = [
    '.GlobalSideBar',
    '.Topstory-sideColumn',
    '.Topstory-sideBar',
    '.Question-sideColumn',
    '.Question-sideColumnAdContainer',
    '.Search-sideColumn',
    '.SearchSideBar',
    '.Post-Row-Content-right',
    '[data-za-detail-view-path-module="RightSideBar"]',
    'aside[class*="RightSideBar"]',
    '[class*="GlobalSideBar"]',
  ].join(',');

  // 左栏导航特征。折叠成图标轨道后文字只剩 aria-label / title / href
  const NAV_LABELS = new Set(['首页', '专栏', '圈子', '直答', 'AI Works', '盐言故事', '付费咨询', '知学堂', '创作', '关于我们']);
  const NAV_HREFS = new Set(['/', '/follow', '/hot', '/column-square', '/circle', '/consult', '/academy', '/notifications', '/messages', '/collections/mine']);
  // 右栏卡片标题
  const RIGHT_TITLES = ['大家都在搜', '创作中心', '盐言作者平台', '推荐关注', '关于作者', '相关问题', '等你来答', '今日阅读', '知乎学堂', '知乎指南'];

  const CSS = `
/* —— 静态兜底：语义类名 / 埋点属性命中即隐，document-start 首帧生效，无闪现 —— */
html.${HTML_CLS} :is(
  .GlobalLeftSideBar,
  [data-za-detail-view-path-module="LeftSideBar"],
  aside[class*="LeftSideBar"],
  [class*="GlobalLeftSideBar"],
  .GlobalSideBar,
  .Topstory-sideColumn,
  .Topstory-sideBar,
  .Question-sideColumn,
  .Question-sideColumnAdContainer,
  .Search-sideColumn,
  .SearchSideBar,
  .Post-Row-Content-right,
  [data-za-detail-view-path-module="RightSideBar"],
  aside[class*="RightSideBar"],
  [class*="GlobalSideBar"]
) { display: none !important; }

/* —— 已知主列类名直接居中 —— */
html.${HTML_CLS} :is(
  .Topstory-mainColumn,
  .Question-mainColumn,
  .SearchMain,
  .Post-Row-Content-left
) { margin-inline: auto !important; }

/* —— JS 打标区：栏节点被 React 替换后由扫描器重新打标记 —— */
html.${HTML_CLS} [${RAIL_ATTR}],
html.${HTML_CLS} [${COL_ATTR}],
html.${HTML_CLS} [${SLOT_ATTR}] { display: none !important; }
html.${HTML_CLS} [${SHELL_ATTR}] { min-width: 0 !important; justify-content: center !important; }
html.${HTML_CLS} [${MAIN_ATTR}] { margin-inline: auto !important; }
/* 主列 flex-grow 抢空位被拉宽到接近整屏时，钉回路由默认原宽 */
html.${HTML_CLS} [${PIN_ATTR}] {
  width: var(--zh-nosb-w, 695px) !important;
  flex: 0 0 var(--zh-nosb-w, 695px) !important;
  max-width: var(--zh-nosb-w, 695px) !important;
}
`;

  // ---------- 状态与样式 ----------
  function readStore(def) {
    try { return typeof GM_getValue === 'function' ? GM_getValue(STORE_KEY, def) : def; }
    catch (_) { return def; }
  }
  let enabled = readStore('on') !== 'off';
  function writeStore() {
    try { if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, enabled ? 'on' : 'off'); } catch (_) {}
  }

  (function injectStyle() {
    const el = document.createElement('style');
    el.id = 'zh-nosb-style';
    el.textContent = CSS;
    (document.head || document.documentElement).appendChild(el);
    document.documentElement.classList.toggle(HTML_CLS, enabled);
  })();

  // ---------- 菜单开关 ----------
  let menuId = null;
  function refreshMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    if (menuId !== null && typeof GM_unregisterMenuCommand === 'function') {
      try { GM_unregisterMenuCommand(menuId); } catch (_) {}
    }
    const name = enabled ? '显示两侧栏（临时找回入口）' : '隐藏两侧栏';
    try { menuId = GM_registerMenuCommand(name, toggle); } catch (_) {}
  }
  function toggle() {
    enabled = !enabled;
    writeStore();
    document.documentElement.classList.toggle(HTML_CLS, enabled);
    refreshMenu();
    if (enabled) scan();
  }
  refreshMenu();

  // ---------- 扫描引擎 ----------
  function scan() {
    if (!enabled || !document.body) return;
    const railFound = hideGroup(LEFT_SEL, RAIL_ATTR);
    const colFound = hideGroup(RIGHT_SEL, COL_ATTR);
    // 语义选择器失配 → 内容兜底（知乎改版 / A/B 布局时仍能工作）
    if (!railFound) {
      const rail = findRailByLinks();
      if (rail) { rail.setAttribute(RAIL_ATTR, '1'); climbTagSlot(rail); }
    }
    if (!colFound) {
      const col = findColByCards();
      if (col) { col.setAttribute(COL_ATTR, '1'); climbTagSlot(col); }
    }
  }

  // 命中语义选择器的栏：打标 + 爬外壳。已打标的跳过（重扫幂等）
  function hideGroup(sel, attr) {
    let found = false;
    for (const el of document.querySelectorAll(sel)) {
      found = true;
      if (el.hasAttribute(attr)) continue;
      el.setAttribute(attr, '1');
      climbTagSlot(el);
    }
    return found;
  }

  // 从栏本体向上找三栏外壳。栏可能被若干层包装、槽位本身还可能是嵌套 flex，
  // 真正的外壳是「宽度足够、且路径上的直接子项是窄槽位」的第一个 flex/grid 祖先。
  // 找不到合格外壳就静默放弃布局调整（静态 CSS 仍隐藏了栏本体，页面不坏）。
  function climbTagSlot(el) {
    let cur = el, hops = 0;
    while (cur && cur.parentElement && hops++ < 16) {
      const p = cur.parentElement;
      const disp = getComputedStyle(p).display || '';
      const fg = disp === 'flex' || disp === 'inline-flex' || disp === 'grid' || disp === 'inline-grid';
      const curW = cur.getBoundingClientRect().width;
      const pW = p.getBoundingClientRect().width;
      const curNarrow = cur.hasAttribute(RAIL_ATTR) || cur.hasAttribute(COL_ATTR) || curW <= 560;
      if (fg && pW >= 420 && curNarrow && pW >= curW * 1.4) {
        cur.setAttribute(SLOT_ATTR, '1');
        p.setAttribute(SHELL_ATTR, '1');
        tagShellChildren(p);
        return;
      }
      cur = p;
    }
  }

  // 外壳的直接子项分类：槽位（含栏 / 空白撑轨道节点）→ 隐藏；其余 → 主区，居中。
  function tagShellChildren(shell) {
    for (const ch of Array.from(shell.children)) {
      if (ch.hasAttribute(SLOT_ATTR) || ch.hasAttribute(MAIN_ATTR)) continue;
      if (ch.hasAttribute(RAIL_ATTR) || ch.hasAttribute(COL_ATTR)) { ch.setAttribute(SLOT_ATTR, '1'); continue; }
      const tagged = ch.querySelector(`[${RAIL_ATTR}], [${COL_ATTR}]`);
      const w = ch.getBoundingClientRect().width;
      if (tagged && w <= 560) { ch.setAttribute(SLOT_ATTR, '1'); continue; }   // 包着一栏的槽位
      if (tagged || !isBlank(ch)) {                                           // 复合主区（内含右栏）或主列
        ch.setAttribute(MAIN_ATTR, '1');
        checkStretch(ch);
        continue;
      }
      ch.setAttribute(SLOT_ATTR, '1');                                        // 无内容撑轨道的空白节点
    }
  }

  function isBlank(el) {
    return !el.textContent.trim() && !el.querySelector('a,button,img,video,canvas,svg,input,textarea');
  }

  // 主列被拉宽到接近整屏（flex-grow 抢空位）才钉宽度，平时保持原样
  function checkStretch(main) {
    const r = main.getBoundingClientRect();
    const def = routeDefaultWidth();
    if (r.width > innerWidth * 0.72 && r.width > def) {
      main.style.setProperty('--zh-nosb-w', def + 'px');
      main.setAttribute(PIN_ATTR, '1');
    }
  }

  function routeDefaultWidth() {
    if (location.hostname.indexOf('zhuanlan') === 0) return 700;
    const p = location.pathname;
    if (/^\/question\/\d+/.test(p)) return 695;
    if (p === '/' || p === '/follow' || p === '/hot' || p === '/latest') return 620;
    return 695;
  }

  // ---------- 兜底 1：按导航链接聚类找左栏 ----------
  function matchesNav(a) {
    const texts = [a.textContent, a.getAttribute('aria-label'), a.getAttribute('title')];
    for (const t of texts) { const s = (t || '').trim(); if (s && NAV_LABELS.has(s)) return true; }
    return NAV_HREFS.has(a.getAttribute('href') || '');
  }

  function findRailByLinks() {
    const links = [];
    for (const a of document.querySelectorAll('a[href]')) if (matchesNav(a)) links.push(a);
    if (links.length < 3) return null;
    const set = new Set(links);
    let best = null, bestArea = Infinity;
    for (const a of links) {
      let n = a;
      for (let h = 0; n && h < 14; h++, n = n.parentElement) {
        let cnt = 0;
        for (const x of n.querySelectorAll('a[href]')) if (set.has(x)) cnt++;
        if (cnt < 3) continue;
        const r = n.getBoundingClientRect();
        if (r.width <= 0 || r.width > 460) continue;        // 排除 header / body 这类宽容器
        if (r.left >= innerWidth * 0.45) continue;          // 必须在左半边
        if (r.height < 200 || r.top >= innerHeight * 0.6) continue;  // 排除顶栏（矮）
        const area = r.width * r.height;
        if (area < bestArea) { best = n; bestArea = area; }
        break;                                              // 最内层合格祖先即可
      }
    }
    return best;
  }

  // ---------- 兜底 2：按卡片标题聚类找右栏 ----------
  function findColByCards() {
    const heads = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const s = (node.data || '').trim();
      if (!s || s.length > 16) continue;
      for (const t of RIGHT_TITLES) {
        if (s === t || (s.startsWith(t) && s.length <= t.length + 8)) { heads.push(node.parentElement); break; }
      }
    }
    if (heads.length < 2) return null;
    let best = null, bestArea = Infinity;
    for (const h of heads) {
      let n = h;
      for (let i = 0; n && i < 14; i++, n = n.parentElement) {
        let cnt = 0;
        for (const x of heads) if (n.contains(x)) cnt++;
        if (cnt < 2) continue;
        const r = n.getBoundingClientRect();
        if (r.width <= 0 || r.width > 620) continue;
        if (r.left < innerWidth * 0.5) continue;            // 必须在右半边
        if (r.height < 170 || r.top >= innerHeight * 0.76) continue;
        const area = r.width * r.height;
        if (area < bestArea) { best = n; bestArea = area; }
        break;
      }
    }
    return best;
  }

  // ---------- 时序：observer / 路由 / 定时补偿 ----------
  let scanTimer = 0;
  function scheduleScan(delay) { clearTimeout(scanTimer); scanTimer = setTimeout(scan, delay); }

  function startObserver() {
    try {
      // 只看 childList：本脚本只 setAttribute 打标，不会自己触发自己
      new MutationObserver(() => { if (enabled) scheduleScan(250); })
        .observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {}
  }

  let bootTries = 0;
  const boot = setInterval(() => {
    bootTries++;
    if (document.body) { clearInterval(boot); startObserver(); scan(); }
    else if (bootTries > 400) clearInterval(boot);         // 20s 兜底
  }, 50);

  let retries = 0;
  const retry = setInterval(() => {                         // 知乎水合阶段整棵换布局节点，前 ~18s 低频重扫
    if (++retries > 25) { clearInterval(retry); return; }
    if (enabled) scan();
  }, 700);

  window.addEventListener('popstate', () => { if (enabled) scheduleScan(120); });
  let rz = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => { if (enabled) scan(); }, 400);
  });
  try {
    // SPA 路由钩子（沙箱里改写失败就靠 observer 兜底）
    const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    for (const name of ['pushState', 'replaceState']) {
      const orig = w.history[name];
      if (typeof orig === 'function') {
        w.history[name] = function () { const r = orig.apply(this, arguments); scheduleScan(120); return r; };
      }
    }
  } catch (_) {}
})();
