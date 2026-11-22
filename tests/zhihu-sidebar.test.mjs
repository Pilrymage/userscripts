// 知乎隐藏两侧栏：mock 知乎新版三栏布局，验证
// 静态隐藏 / 槽位归零后主列原宽居中 / 菜单开关与持久化 / 栏节点整棵替换后自愈 / 纯哈希类名下的兜底路径。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = readFileSync(join(HERE, '..', 'zhihu-hide-sidebars.user.js'), 'utf8');
const PAGE = 'file:///' + join(HERE, 'zhihu-mock.html').replace(/\\/g, '/');
const VW = 1440, VH = 900, CENTER = VW / 2;   // 主列 604px 原宽；壳 1242px 居中，隐藏前主列中心在 593

let fails = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + detail}`);
  if (!ok) fails++;
}

const page = await launch();
const wait = (ms) => page.eval(`await new Promise(r => setTimeout(r, ${ms})); return 1;`);

async function inject() {
  await page.eval(`
    window.__gm = {};
    window.GM_getValue = (k, d) => Object.prototype.hasOwnProperty.call(window.__gm, k) ? window.__gm[k] : d;
    window.GM_setValue = (k, v) => { window.__gm[k] = v; };
    window.GM_registerMenuCommand = (name, cb) => { window.__menuName = name; window.__menuCb = cb; return 1; };
    window.GM_unregisterMenuCommand = () => {};
    return 1;
  `);
  await page.eval(`${RAW}; return 1;`);
  await wait(900);
}

try {
  await page.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: false });

  // ---------- 语义类名模式（常态路径） ----------
  await page.goto(PAGE + '?mode=semantic');
  await inject();
  const s = await page.eval(`
    const rail = document.querySelector('.GlobalLeftSideBar');
    const col = document.querySelector('.Topstory-sideColumn');
    const main = document.querySelector('.Topstory-mainColumn');
    const spacer = document.querySelector('.css-spacer');
    const feedBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('赞同'));
    const mr = main.getBoundingClientRect();
    return {
      railHidden: rail.getBoundingClientRect().width === 0,
      colHidden: col.getBoundingClientRect().width === 0,
      spacerHidden: spacer.getBoundingClientRect().width === 0,
      mainW: mr.width,
      mainCenter: mr.left + mr.width / 2,
      feedVisible: !!feedBtn && feedBtn.getBoundingClientRect().height > 0,
      floatVisible: document.getElementById('zhihu-float-btn').getBoundingClientRect().width > 0,
      tagged: !!document.querySelector('[data-zh-nosb-slot]') &&
             !!document.querySelector('[data-zh-nosb-shell]') &&
             !!document.querySelector('[data-zh-nosb-main]'),
      pinned: !!document.querySelector('[data-zh-nosb-pin]'),
    };
  `);
  check('左栏隐藏', s.railHidden);
  check('右栏隐藏', s.colHidden);
  check('空白撑轨道节点一并归零', s.spacerHidden);
  check('主列保持原宽（604±2）', Math.abs(s.mainW - 604) <= 2, `w=${s.mainW}`);
  check('主列水平居中（±2px）', Math.abs(s.mainCenter - CENTER) <= 2, `center=${s.mainCenter}`);
  check('信息流可见', s.feedVisible);
  check('右下角悬浮按钮不受影响', s.floatVisible);
  check('slot / shell / main 已打标', s.tagged);
  check('原宽场景不误钉宽度', !s.pinned);

  // ---------- 菜单开关 ----------
  await page.eval('window.__menuCb(); return 1;');
  await wait(400);
  const t = await page.eval(`
    const rail = document.querySelector('.GlobalLeftSideBar');
    const mr = document.querySelector('.Topstory-mainColumn').getBoundingClientRect();
    return {
      railVisible: rail.getBoundingClientRect().width > 100,
      mainCenter: mr.left + mr.width / 2,
      store: window.__gm['zh-nosb.enabled.v1'],
      menuName: window.__menuName,
    };
  `);
  check('菜单开关：侧栏恢复显示', t.railVisible);
  check('菜单开关：布局回到原位（center=593±4）', Math.abs(t.mainCenter - 593) <= 4, `center=${t.mainCenter}`);
  check('菜单开关：状态持久化为 off', t.store === 'off');
  check('菜单开关：命令名切换为隐藏', (t.menuName || '').includes('隐藏'));

  await page.eval('window.__menuCb(); return 1;');
  await wait(600);
  const t2 = await page.eval(`
    const rail = document.querySelector('.GlobalLeftSideBar');
    const mr = document.querySelector('.Topstory-mainColumn').getBoundingClientRect();
    return {
      railHidden: rail.getBoundingClientRect().width === 0,
      mainCenter: mr.left + mr.width / 2,
      menuName: window.__menuName,
      store: window.__gm['zh-nosb.enabled.v1'],
    };
  `);
  check('再次开关：重新隐藏并居中', t2.railHidden && Math.abs(t2.mainCenter - CENTER) <= 2, `center=${t2.mainCenter}`);
  check('再次开关：命令名切换为显示、状态 on', (t2.menuName || '').includes('显示') && t2.store === 'on');

  // ---------- 栏节点被整棵替换（模拟知乎滚动 / 水合时的节点替换） ----------
  await page.eval(`
    const old = document.querySelector('.LeftSlot');
    const fresh = old.cloneNode(true);
    fresh.querySelectorAll('[data-zh-nosb-rail],[data-zh-nosb-slot],[data-zh-nosb-col]').forEach(e => {
      e.removeAttribute('data-zh-nosb-rail');
      e.removeAttribute('data-zh-nosb-slot');
      e.removeAttribute('data-zh-nosb-col');
    });
    fresh.removeAttribute('data-zh-nosb-slot');
    fresh.className = 'css-leftslot';        // 摘掉语义类，静态 CSS 帮不上，只能靠链接兜底
    const aside = fresh.querySelector('aside');
    aside.className = 'css-rail';
    aside.removeAttribute('data-za-detail-view-path-module');
    old.replaceWith(fresh);
    return 1;
  `);
  await wait(1600);
  const rep = await page.eval(`
    const rail = document.querySelector('.css-rail:not(.GlobalLeftSideBar)');
    const mr = document.querySelector('.Topstory-mainColumn').getBoundingClientRect();
    return {
      hidden: rail.getBoundingClientRect().width === 0,
      tagged: rail.hasAttribute('data-zh-nosb-rail'),
      centered: Math.abs(mr.left + mr.width / 2 - ${CENTER}) <= 2,
    };
  `);
  check('DOM 替换后自愈：新栏重新隐藏（无静态类可依赖）', rep.hidden && rep.tagged);
  check('DOM 替换后自愈：主列重新居中', rep.centered);

  // ---------- 哈希类名模式：语义选择器全部失配，走链接 / 卡片文本兜底 ----------
  await page.goto(PAGE + '?mode=hash');
  await inject();
  const h = await page.eval(`
    const rail = document.querySelector('.css-rail');
    const col = document.querySelector('.css-sidecol');
    const mr = document.querySelector('.css-main').getBoundingClientRect();
    const feedBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('赞同'));
    return {
      railHidden: rail.getBoundingClientRect().width === 0,
      colHidden: col.getBoundingClientRect().width === 0,
      mainW: mr.width,
      mainCenter: mr.left + mr.width / 2,
      feedVisible: !!feedBtn && feedBtn.getBoundingClientRect().height > 0,
    };
  `);
  check('哈希模式：左栏靠导航链接兜底隐藏', h.railHidden);
  check('哈希模式：右栏靠卡片标题兜底隐藏', h.colHidden);
  check('哈希模式：主列原宽居中', Math.abs(h.mainW - 604) <= 2 && Math.abs(h.mainCenter - CENTER) <= 2, `w=${h.mainW} center=${h.mainCenter}`);
  check('哈希模式：信息流可见', h.feedVisible);
} finally {
  await page.close();
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exit(fails ? 1 : 0);
