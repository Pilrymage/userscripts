// YouTube Gemini 面板全屏：mock DOM 行为测试。
// 跑法：node tests\ytgemini-fullscreen.test.mjs
// 用本机 Chromium / chrome-headless-shell 的 CDP，不需要 playwright。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function pickChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const base = join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (existsSync(base)) {
    for (const dir of readdirSync(base).sort()) {
      if (!dir.startsWith('chromium')) continue;
      const candidates = [
        join(base, dir, 'chrome-win64', 'chrome.exe'),
        join(base, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
      ];
      for (const exe of candidates) if (existsSync(exe)) return exe;
    }
  }
  return 'C:/Program Files/Google/Chrome/Application/chrome.exe';
}

process.env.CHROME_PATH = pickChrome();
const { launch } = await import('./cdp.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 5000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(80);
  }
  throw new Error('等待超时：' + label + ' 最后状态=' + JSON.stringify(last));
}

const mockUrl = new URL('./ytgemini-mock.html', import.meta.url).href;
const script = readFileSync(new URL('../youtube-gemini-fullscreen.user.js', import.meta.url), 'utf8');

const s = await launch();
const results = [];
const ok = (name) => { results.push(name); console.log('  ✓ ' + name); };

try {
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
  });
  await s.goto(mockUrl);
  await waitFor(
    () => s.eval(`return !!document.querySelector('[target-id="PAyouchat"]')`),
    'mock 面板挂载'
  );

  await s.eval(script + '\n; return 1;');
  await waitFor(
    () => s.eval(`return !!document.querySelector('[target-id="PAyouchat"] [data-ytgf-btn]')`),
    '按钮注入（延迟挂载的面板）'
  );
  ok('延迟挂载的 Gemini 面板会注入按钮');

  const commentHasBtn = await s.eval(`
    return !![...document.querySelectorAll('[target-id="engagement-panel-comments-section"]')]
      .find(p => p.querySelector('[data-ytgf-btn]'));
  `);
  const transcriptHasBtn = await s.eval(`
    return !![...document.querySelectorAll('[target-id="engagement-panel-searchable-transcript"]')]
      .find(p => p.querySelector('[data-ytgf-btn]'));
  `);
  assert.equal(commentHasBtn, false, '评论区面板不应该被注入按钮');
  assert.equal(transcriptHasBtn, false, '文字稿面板不应该被注入按钮');
  ok('评论区 / 文字稿面板不注入按钮');

  // 祖先带 transform（YouTube 切迷你播放器时会出现）也要能正确定位
  await s.eval(`document.getElementById('secondary').style.transform = 'translateX(5px)'; return 1;`);
  await s.eval(`document.querySelector('[target-id="PAyouchat"] [data-ytgf-btn]').click(); return 1;`);

  const state = await waitFor(async () => {
    const st = await s.eval(`
      const p = document.querySelector('[target-id="PAyouchat"]');
      const r = p.getBoundingClientRect();
      const btn = p.querySelector('[data-ytgf-btn]');
      const content = p.querySelector('#content');
      return {
        htmlOn: document.documentElement.classList.contains('ytgf-on'),
        position: getComputedStyle(p).position,
        rect: [Math.round(r.width), Math.round(r.height)],
        left: Math.round(r.left),
        top: Math.round(r.top),
        vw: innerWidth,
        vh: innerHeight,
        contentH: content ? Math.round(content.getBoundingClientRect().height) : 0,
        overflow: getComputedStyle(document.documentElement).overflow,
        pressed: btn ? btn.getAttribute('aria-pressed') : null,
        title: btn ? btn.title : '',
        active: document.activeElement ? document.activeElement.tagName : '',
        btnCount: p.querySelectorAll('[data-ytgf-btn]').length,
        ancTransform: getComputedStyle(document.getElementById('secondary')).transform,
      };
    `);
    // 聚焦发生在 enterFullscreen 的 rAF 里，和 htmlOn 之间差一帧，等一等
    return st.htmlOn && st.active === 'TEXTAREA' ? st : null;
  }, '进入全屏并聚焦输入框');

  assert.equal(state.position, 'fixed', '面板应改为 fixed');
  assert.ok(Math.abs(state.rect[0] - state.vw) <= 2, `宽度应等于视口：${state.rect[0]} vs ${state.vw}`);
  assert.ok(Math.abs(state.rect[1] - state.vh) <= 2, `高度应等于视口：${state.rect[1]} vs ${state.vh}`);
  assert.equal(state.left, 0, '应贴住左边缘');
  assert.equal(state.top, 0, '应贴住顶边缘');
  assert.ok(state.contentH > state.vh * 0.6, `正文区应撑满：${state.contentH} / ${state.vh}`);
  assert.equal(state.overflow, 'hidden', '应锁住页面滚动');
  assert.equal(state.pressed, 'true');
  assert.match(state.title, /Esc/);
  assert.equal(state.ancTransform, 'none', '祖先的 transform 应被压掉，否则 fixed 会失效');
  assert.equal(state.active, 'TEXTAREA', '进入全屏后应聚焦聊天输入框');
  assert.equal(state.btnCount, 1, '按钮不应重复注入');
  ok('一键全屏：fixed 铺满视口、正文撑满、锁滚动、聚焦输入框、压掉祖先 transform');

  // Esc 退出
  await s.key('Escape', { code: 'Escape', vk: 27 });
  const restored = await waitFor(async () => {
    const st = await s.eval(`
      const p = document.querySelector('[target-id="PAyouchat"]');
      const r = p.getBoundingClientRect();
      const btn = p.querySelector('[data-ytgf-btn]');
      return {
        htmlOn: document.documentElement.classList.contains('ytgf-on'),
        position: getComputedStyle(p).position,
        width: Math.round(r.width),
        pressed: btn ? btn.getAttribute('aria-pressed') : null,
      };
    `);
    return st.htmlOn ? null : st;
  }, 'Esc 退出全屏');
  assert.equal(restored.position, 'static');
  // mock 里面板是 402px 内容宽 + 左右 1px 边框
  assert.ok(restored.width >= 402 && restored.width <= 406, `退出后应恢复原栏宽，实际 ${restored.width}`);
  assert.equal(restored.pressed, 'false');
  ok('Esc 还原（面板宽度恢复原样）');

  // SPA 换视频：yt-navigate-finish 应触发自动退出
  await s.eval(`document.querySelector('[target-id="PAyouchat"] [data-ytgf-btn]').click(); return 1;`);
  await waitFor(() => s.eval(`return document.documentElement.classList.contains('ytgf-on')`), '再次进入全屏');
  await s.eval(`document.dispatchEvent(new CustomEvent('yt-navigate-finish')); return 1;`);
  await waitFor(
    () => s.eval(`return !document.documentElement.classList.contains('ytgf-on')`),
    'SPA 跳转后自动退出'
  );
  ok('SPA 换视频（yt-navigate-finish）自动退出');

  // 全屏中面板被移除（换视频 / 关闭面板）→ 自动退出
  await s.eval(`
    document.getElementById('secondary').style.transform = '';
    document.querySelector('[target-id="PAyouchat"] [data-ytgf-btn]').click();
    return 1;
  `);
  await waitFor(() => s.eval(`return document.documentElement.classList.contains('ytgf-on')`), '再次进入全屏');
  await s.eval(`document.querySelector('[target-id="PAyouchat"]').remove(); return 1;`);
  await waitFor(
    () => s.eval(`return !document.documentElement.classList.contains('ytgf-on')`),
    '面板移除后自动退出'
  );
  ok('全屏中面板被移除时自动退出，不会盖住下一页');

  // 面板被整棵替换后按钮重新注入
  await s.eval(`window.__mock.makeAiPanel(); return 1;`);
  await waitFor(
    () => s.eval(`return !!document.querySelector('[target-id="PAyouchat"] [data-ytgf-btn]')`),
    '面板重建后重新注入按钮'
  );
  ok('面板被重建后按钮自动补回');

  // target-id 缺失时按标题兜底识别
  await s.eval(`window.__mock.makePanel({ targetId: '', title: 'Ask about this video' }); return 1;`);
  await waitFor(
    () => s.eval(`
      return !![...document.querySelectorAll('ytd-engagement-panel-section-list-renderer[target-id=""]')]
        .find(p => p.querySelector('[data-ytgf-btn]'));
    `),
    '无 target-id 时按标题识别'
  );
  ok('target-id 为空时靠标题文案兜底');

  // 真实结构：头部是 ytd-engagement-panel-title-header-renderer，关闭按钮在里面一层
  await s.eval(`
    window.__mock.makeAiPanel({ targetId: 'PAyouchat_2', headerTag: 'ytd-engagement-panel-title-header-renderer' });
    return 1;
  `);
  await waitFor(
    () => s.eval(`
      const p = document.querySelector('[target-id="PAyouchat_2"]');
      return !!(p && p.querySelector('ytd-engagement-panel-title-header-renderer > [data-ytgf-btn]'));
    `),
    '真实头部结构注入按钮'
  );
  ok('真实头部结构里按钮贴到关闭按钮左侧');

  // 有聊天结构但明确是评论面板 → 仍然排除
  await s.eval(`window.__mock.makePanel({ targetId: 'engagement-panel-comments-section', title: 'Comments', chat: true }); return 1;`);
  await sleep(300);
  const guard = await s.eval(`
    const panels = [...document.querySelectorAll('[target-id="engagement-panel-comments-section"]')];
    return { total: panels.length, withBtn: panels.filter(p => p.querySelector('[data-ytgf-btn]')).length };
  `);
  assert.equal(guard.withBtn, 0, '即使有聊天结构，评论区也不应被当成 Gemini');
  ok('明确非 Gemini 的面板（评论）即使有聊天结构也排除');

  console.log('\n全部通过：' + results.length + ' 项');
} finally {
  await s.close();
}
