/**
 * preprekikoeru UI 与工作页冒烟测试（jsdom）
 *
 *   node tests/ui.test.js
 *
 * 覆盖：面板注入、列表行标记、悬停「＋」、入队、帖子页解析卡片、后台抓取合并、折叠持久化。
 * 断言只看数量 / 字段，不打印正文。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JSDOM_PATH = process.env.JSDOM_PATH ||
  path.join(ROOT, 'node_modules', 'jsdom');
const { JSDOM } = require(JSDOM_PATH);

const CODE = fs.readFileSync(path.join(ROOT, 'preprekikoeru.user.js'), 'utf8');
const POST_AFTER = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'post-after.html'), 'utf8');

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name, error: e });
    console.log('  FAIL ' + name + '\n       ' + String(e && e.message || e).split('\n')[0]);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function ready(w) {
  return new Promise(res => {
    if (w.document.readyState === 'complete') return res();
    w.addEventListener('load', () => res(), { once: true });
  });
}

function makeWindow(html, url, opts) {
  opts = opts || {};
  const dom = new JSDOM(html, { url: url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__store = Object.assign({}, opts.store || {});
  w.GM_getValue = (k, d) => (k in w.__store ? w.__store[k] : d);
  w.GM_setValue = (k, v) => { w.__store[k] = v; };
  w.GM_addStyle = () => {};
  w.GM_xmlhttpRequest = opts.xhr || function (o) {
    setTimeout(() => o.onload({ status: 200, responseText: POST_AFTER }), 0);
  };
  w.eval(CODE);
  return w;
}

function hover(w, row) {
  row.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }));
  return w.document.getElementById('spc-hover');
}

const LIST_HTML = [
  '<!DOCTYPE html><html><head><title>版块 - 南+</title></head><body>',
  '<table class="table">',
  '  <tr><td class="subject"><a href="/read.php?tid-111.html">[自购][RJ01018458][3.2G][度盘] 甲</a></td></tr>',
  '  <tr><td class="subject"><a href="/read.php?tid-222.html">RJ01334414 [6.5G] 乙</a></td></tr>',
  '</table></body></html>'
].join('');

async function main() {
  console.log('\n[1] 列表页：行标记 + 悬停按钮');
  const w = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html');
  await ready(w);
  const doc = w.document;

  test('注入面板', () => assert.ok(doc.querySelector('#spc-root')));
  test('注入样式', () => assert.ok(doc.querySelector('#spc-style')));
  test('面板标题带版本号（与脚本头 @version 一致）', () => {
    const m = /@version\s+([\d.]+)/.exec(CODE);
    assert.ok(m, '@version 未找到');
    const ver = doc.querySelector('.spc-ver');
    assert.ok(ver, '.spc-ver 未渲染');
    assert.strictEqual(ver.textContent, 'v' + m[1]);
  });
  test('给两行打上 data-spc-tid', () => assert.strictEqual(doc.querySelectorAll('tr[data-spc-tid]').length, 2));
  test('未改动原布局（格子里没有新增节点）', () => {
    assert.strictEqual(doc.querySelectorAll('td.subject .spc-plus, td.subject button').length, 0);
    assert.strictEqual(doc.querySelectorAll('td.subject')[0].textContent.indexOf('＋'), -1);
  });
  test('初始计数 0', () => assert.strictEqual(doc.querySelector('.spc-count').textContent, '0'));
  test('悬停前「＋」隐藏', () => assert.strictEqual(doc.getElementById('spc-hover').style.display, 'none'));

  const row0 = doc.querySelectorAll('tr[data-spc-tid]')[0];
  const btn = hover(w, row0);
  test('悬停行后「＋」出现', () => assert.strictEqual(btn.style.display, 'block'));
  test('「＋」是 fixed 定位', () => assert.ok(btn.style.left !== '' && btn.style.top !== ''));

  btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  test('点击后清单 1 条', () => assert.strictEqual(doc.querySelector('.spc-count').textContent, '1'));
  test('本地存储写入 tid=111', () => {
    const tasks = w.__store['spc:tasks:v1'];
    assert.ok(Array.isArray(tasks) && tasks.length === 1);
    assert.strictEqual(tasks[0].tid, '111');
  });
  test('按钮变已入队态', () => assert.ok(btn.classList.contains('spc-in')));

  await sleep(1100); // 等后台抓取（setTimeout 0 + 700ms 间隔）
  const task = w.__store['spc:tasks:v1'][0];
  test('后台抓取合并售价', () => assert.strictEqual(task.price, 5));
  test('后台抓取合并网盘（排除自购证明）', () => assert.strictEqual(task.pan.length, 1));
  test('状态变 ready', () => assert.strictEqual(task.status, 'ready'));
  test('列表显示「有链接」', () => assert.ok(doc.querySelector('.spc-tag.ok')));
  test('列表显示添加时间（MM-DD HH:mm）', () => {
    const t = doc.querySelector('.spc-time');
    assert.ok(t, '应有 .spc-time');
    assert.ok(/^\d\d-\d\d \d\d:\d\d$/.test(t.textContent), '时间格式: ' + t.textContent);
  });
  test('自购证明块的链接不出现在清单里', () => {
    const links = doc.querySelectorAll('.spc-item .spc-l2 a.spc-tag.ok');
    assert.strictEqual(links.length, 1);
    assert.ok(links[0].getAttribute('href').indexOf('1NoSPWj') >= 0);
    assert.ok(links[0].getAttribute('href').indexOf('1XUuWJ') < 0);
  });
  test('每条都有「打开原帖」入口，指向帖子页', () => {
    const opens = doc.querySelectorAll('.spc-item .spc-open');
    assert.strictEqual(opens.length, 1);
    assert.ok(/tid-111/.test(opens[0].getAttribute('href')));
    assert.strictEqual(opens[0].getAttribute('target'), '_blank');
  });
  test('RJ 是纯文本不是链接（防 RJ 预览脚本嵌套 <a>）', () => {
    assert.strictEqual(doc.querySelectorAll('.spc-item a.spc-rj').length, 0);
    assert.ok(doc.querySelector('.spc-item .spc-rj'));
  });

  test('悬停有「买」按钮（只买不推）', () => {
    assert.ok(doc.getElementById('spc-hover-buy'));
  });
  test('点悬停「买」入队并带 noPush', () => {
    const row = doc.querySelectorAll('[data-spc-tid]')[0];
    const b = hover(w, row);
    const buyBtn = doc.getElementById('spc-hover-buy');
    assert.strictEqual(buyBtn.style.display, 'block');
    buyBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    const t = w.__store['spc:tasks:v1'][0];
    assert.strictEqual(t.noPush, true);
  });

  console.log('\n[1.5] 设置页');
  test('标题栏有齿轮按钮', () => assert.ok(doc.querySelector('#spc-root .spc-gear')));
  const gear = doc.querySelector('#spc-root .spc-gear');
  gear.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  test('点齿轮打开设置页', () => {
    const c = doc.getElementById('spc-conf');
    assert.ok(c && !c.hidden);
  });
  test('9 条规则都有输入框（含排除/保留/包含词）', () => assert.strictEqual(doc.querySelectorAll('#spc-conf .spc-rule').length, 9));
  test('规则输入框带出默认正则', () => {
    const re = doc.querySelector('#spc-conf .spc-rule[data-key="rj"] .spc-re');
    assert.strictEqual(re.value, 'RJ\\d{6,8}');
  });

  // 改坏正则：保存被拦下
  const rjInput = doc.querySelector('#spc-conf .spc-rule[data-key="rj"] .spc-re');
  rjInput.value = 'RJ(';
  doc.querySelector('#spc-conf [data-act="save"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  test('正则写错不保存、给红框', () => {
    assert.ok(rjInput.classList.contains('bad'));
    assert.strictEqual(w.__store['spc:conf:v1'], undefined);
  });

  // 改好再存
  rjInput.value = 'RJ\\d{6,7}';
  doc.querySelector('#spc-conf [data-act="save"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  test('保存后写入存储', () => {
    const c = w.__store['spc:conf:v1'];
    assert.ok(c && c.rules && c.rules.rj);
    assert.strictEqual(c.rules.rj.re, 'RJ\\d{6,7}');
  });
  test('保存后设置页关闭', () => {
    const c = doc.getElementById('spc-conf');
    assert.ok(!c || c.hidden);
  });
  test('解析器立刻用上新规则', () => {
    assert.deepStrictEqual(w.__store && w.__store['spc:conf:v1'].rules.rj.re, 'RJ\\d{6,7}');
  });

  // 恢复默认按钮
  gear.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  doc.querySelector('#spc-conf [data-act="defaults"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  test('恢复默认把输入框填回默认值', () => {
    const re = doc.querySelector('#spc-conf .spc-rule[data-key="rj"] .spc-re');
    assert.strictEqual(re.value, 'RJ\\d{6,8}');
  });
  doc.querySelector('#spc-conf [data-act="close"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

  console.log('\n[2] 帖子页');
  const w2 = makeWindow(
    fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'post-after.html'), 'utf8'),
    'https://www.level-plus.net/read.php?tid-3020444.html'
  );
  await ready(w2);
  const d2 = w2.document;
  test('帖子页有解析卡片', () => {
    const here = d2.querySelector('.spc-here');
    assert.ok(here && !here.hidden);
    assert.ok(here.textContent.indexOf('RJ01018458') >= 0);
    assert.ok(here.textContent.indexOf('5 SP') >= 0);
  });
  test('卡片里有「加入清单」按钮', () => assert.ok(d2.querySelector('.spc-here [data-act="add"]')));
  test('卡片 RJ 最多显示 3 个，其余折叠成 +N', () => {
    const rjs = d2.querySelector('.spc-rjs');
    assert.ok(rjs, '应有 .spc-rjs');
    assert.strictEqual((rjs.textContent.match(/RJ\d{6,8}/g) || []).length, 3);
    assert.ok(/\+/.test(rjs.textContent), '超出部分应有 +N: ' + rjs.textContent);
  });
  test('帖子页不标记列表行', () => assert.strictEqual(d2.querySelectorAll('[data-spc-tid]').length, 0));

  const addBtn = d2.querySelector('.spc-here [data-act="add"]');
  addBtn.dispatchEvent(new w2.MouseEvent('click', { bubbles: true }));
  test('加入后清单 1 条', () => assert.strictEqual(d2.querySelector('.spc-count').textContent, '1'));
  test('加入后带网盘链接（自购证明不算）', () => {
    const t = w2.__store['spc:tasks:v1'][0];
    assert.strictEqual(t.pan.length, 1);
    assert.ok(t.pan.every(p => p.source !== 'proof'));
  });

  console.log('\n[3] 折叠与持久化');
  const collapse = d2.querySelector('.spc-collapse');
  collapse.dispatchEvent(new w2.MouseEvent('click', { bubbles: true }));
  test('折叠态写入存储', () => assert.strictEqual(w2.__store['spc:ui:v1'].collapsed, true));

  console.log('\n[4] 图片标题链接（用户实测结构）');
  const IMG_LIST = [
    '<!DOCTYPE html><html><body><table class="table"><tbody>',
    '<tr class="tr3"><td class="subject">',
    '  <a title="打开新窗口" href="read.php?tid-3020101.html" target="_blank"><img src="images/colorImagination/thread/topichot.gif" border="0" align="absmiddle"></a>',
    '  <a href="read.php?tid-3020101.html" id="a_ajax_3020101">[自购][RJ01018458][3.2G][度盘] 甲</a>',
    '</td><td class="author">甲作者</td></tr>',
    '<tr class="tr3"><td class="subject">',
    '  <a title="打开新窗口" href="read.php?tid-3020102.html" target="_blank"><img src="images/colorImagination/thread/topichot.gif" alt="热帖"></a>',
    '</td><td class="author">乙作者</td></tr>',
    '<tr class="tr3"><td class="subject">',
    '  <a title="打开新窗口" href="read.php?tid-3020103.html" target="_blank"><img src="images/colorImagination/thread/topichot.gif"></a>',
    '  [自购][RJ01064803][6.5G] 纯文本标题',
    '</td><td class="author">丙作者</td></tr>',
    '</tbody></table></body></html>'
  ].join('');
  const w3 = makeWindow(IMG_LIST, 'https://www.level-plus.net/thread.php?fid-100.html');
  await ready(w3);
  const d3 = w3.document;

  test('图片链接行也打上标记', () => assert.strictEqual(d3.querySelectorAll('[data-spc-tid]').length, 3));
  test('标记只写属性，不动结构', () => {
    assert.strictEqual(d3.querySelectorAll('td.subject .spc-plus, td.subject button').length, 0);
  });

  const rows3 = d3.querySelectorAll('[data-spc-tid]');
  const b3 = hover(w3, rows3[0]);
  test('悬停图片行出现「＋」', () => assert.strictEqual(b3.style.display, 'block'));
  b3.dispatchEvent(new w3.MouseEvent('click', { bubbles: true }));
  test('点击入队 tid=3020101', () => {
    const ts = w3.__store['spc:tasks:v1'];
    assert.strictEqual(ts.length, 1);
    assert.strictEqual(ts[0].tid, '3020101');
  });
  test('标题取到同格的文字链接（含 RJ）', () => {
    const t = w3.__store['spc:tasks:v1'][0];
    assert.strictEqual(t.rj.join(' '), 'RJ01018458');
    assert.strictEqual(t.size, '3.2G');
  });

  const b3c = hover(w3, rows3[2]);
  b3c.dispatchEvent(new w3.MouseEvent('click', { bubbles: true }));
  test('纯文本标题（无文字链接）也能取到 RJ', () => {
    const ts = w3.__store['spc:tasks:v1'];
    const t = ts.filter(x => x.tid === '3020103')[0];
    assert.ok(t, '未入队');
    assert.strictEqual(t.rj.join(' '), 'RJ01064803');
    assert.strictEqual(t.size, '6.5G');
  });

  console.log('\n[1.55] 推送诊断');
  test('设置页有「复制推送诊断」按钮', () => {
    assert.ok(doc.querySelector('#spc-conf [data-act="push-diag"]'));
  });
  test('没启动工作页时状态行显示「未启动」', () => {
    const el = doc.querySelector('#spc-push-stats');
    assert.ok(el && /未启动/.test(el.textContent), el && el.textContent);
  });

  console.log('\n[1.6] 设置持久化（保存 → 重新加载还在）');
  const wSave = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', { store: {} });
  await sleep(30);
  wSave.confirm = () => true;
  const g2 = wSave.document.querySelector('#spc-root .spc-gear');
  g2.dispatchEvent(new wSave.MouseEvent('click', { bubbles: true }));
  wSave.document.querySelector('#spc-conf [data-buy]').checked = true;
  wSave.document.querySelector('#spc-conf [data-maxpost]').value = '7';
  wSave.document.querySelector('#spc-conf [data-act="save"]').dispatchEvent(
    new wSave.MouseEvent('click', { bubbles: true }));
  test('保存后写入 conf 且带 rev=2', () => {
    const c = wSave.__store['spc:conf:v1'];
    assert.ok(c, '没写 store');
    assert.strictEqual(c.rev, 2);
    assert.strictEqual(c.buy.on, true);
    assert.strictEqual(c.buy.maxPost, 7);
  });

  // 用同一份存储重新开一个「页面」，模拟刷新
  const wReload = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html',
    { store: wSave.__store });
  await sleep(30);
  wReload.document.querySelector('#spc-root .spc-gear').dispatchEvent(
    new wReload.MouseEvent('click', { bubbles: true }));
  test('刷新后开关仍然是开的', () => {
    assert.strictEqual(wReload.document.querySelector('#spc-conf [data-buy]').checked, true);
  });
  test('刷新后上限仍然是 7', () => {
    assert.strictEqual(wReload.document.querySelector('#spc-conf [data-maxpost]').value, '7');
  });

  console.log('\n[5] 自动购买（队列后台抓取时下单）');
  const BEFORE = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'post-before.html'), 'utf8');
  const POST_URL = 'https://www.level-plus.net/read.php?tid-3020444.html';
  const buyConf = (over) => ({
    'spc:conf:v1': { rev: 2, buy: Object.assign({ on: true, maxPost: 5, maxDay: 0 }, over || {}) }
  });

  async function runQueueBuy(conf, ms) {
    const calls = [];
    let postHits = 0;
    const wq = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
      store: conf,
      xhr: function (o) {
        calls.push(o.url);
        if (/buytopic/.test(o.url)) {
          setTimeout(() => o.onload({ status: 200, responseText: 'ok' }), 0);
          return;
        }
        postHits++;                      // 第一次是抓帖子页（购买前），回读是购买后
        const body = postHits === 1 ? BEFORE : POST_AFTER;
        setTimeout(() => o.onload({ status: 200, responseText: body }), 0);
      }
    });
    await sleep(40);
    const btn = hover(wq, wq.document.querySelectorAll('[data-spc-tid]')[0]);
    btn.dispatchEvent(new wq.MouseEvent('click', { bubbles: true }));
    await sleep(ms || 1200);
    return { w: wq, calls: calls, store: wq.__store };
  }

  const r1 = await runQueueBuy(buyConf());
  test('入队 → 后台抓取 → 命中上限就发 buytopic', () => {
    assert.ok(r1.calls.some(u => /buytopic/.test(u)), 'calls=' + r1.calls.join(','));
  });
  test('回读确认购买后记当日花费 5 SP', () => {
    const sp = r1.store['spc:spent:v1'];
    assert.ok(sp, '未记录花费');
    assert.strictEqual(sp.total, 5);
  });
  test('购买后任务带上网盘链接', () => {
    const ts = r1.store['spc:tasks:v1'];
    assert.ok(ts && ts[0] && ts[0].pan.length === 1);
  });

  test('成功购买后 lastbuy 记为 ok', () => {
    const last = r1.store['spc:lastbuy:v1'];
    assert.ok(last, '没有 lastbuy 记录');
    assert.strictEqual(last.why, 'ok');
  });

  const r2 = await runQueueBuy(buyConf({ maxPost: 3 }));
  test('超单次上限 → 不发购买请求', () => {
    assert.strictEqual(r2.calls.filter(u => /buytopic/.test(u)).length, 0);
  });
  test('超上限的 lastbuy 原因是 over-post', () => {
    const last = r2.store['spc:lastbuy:v1'];
    assert.ok(last && last.why === 'over-post', JSON.stringify(last));
    assert.strictEqual(last.maxPost, 3);
  });
  test('超上限不记花费', () => {
    assert.ok(!r2.store['spc:spent:v1'] || r2.store['spc:spent:v1'].total === 0);
  });

  const r3 = await runQueueBuy(buyConf({ maxPost: 0, maxDay: 0 }));
  test('单次上限 0 = 不限 → 照买', () => {
    assert.ok(r3.calls.some(u => /buytopic/.test(u)));
  });

  const rPush = await runQueueBuy({ 'spc:conf:v1': { rev: 2, buy: { on: true, maxPost: 5, maxDay: 0 }, dl: { on: true } } });
  test('开了自动下载：买到的链接进推送队列', () => {
    const q = rPush.store['spc:push:v1'];
    assert.ok(q && q.length === 1, JSON.stringify(q));
    assert.strictEqual(q[0].status, 'pending');
    assert.ok(q[0].url.indexOf('pan.baidu.com') >= 0);
  });
  test('推送项带提取码', () => {
    const q = rPush.store['spc:push:v1'];
    assert.ok(q[0].pwd && q[0].pwd.length >= 4, JSON.stringify(q[0]));
  });

  const r4 = await runQueueBuy({ 'spc:conf:v1': { rev: 2, buy: { on: false, maxPost: 50, maxDay: 0 } } });
  test('开关关着 → 不发购买请求', () => {
    assert.strictEqual(r4.calls.filter(u => /buytopic/.test(u)).length, 0);
  });

  const r5 = await runQueueBuy(buyConf({ maxPost: 50, maxDay: 4 }));
  test('每日上限不够 → 不发购买请求', () => {
    assert.strictEqual(r5.calls.filter(u => /buytopic/.test(u)).length, 0);
  });

  const failCalls = [];
  let failHits = 0;
  const wf = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: buyConf(),
    xhr: function (o) {
      failCalls.push(o.url);
      if (/buytopic/.test(o.url)) { setTimeout(() => o.onload({ status: 500, responseText: 'no' }), 0); return; }
      failHits++;
      setTimeout(() => o.onload({ status: 200, responseText: BEFORE }), 0);
    }
  });
  await sleep(40);
  hover(wf, wf.document.querySelectorAll('[data-spc-tid]')[0])
    .dispatchEvent(new wf.MouseEvent('click', { bubbles: true }));
  await sleep(700);
  test('购买接口 500 → 任务标「购买失败」，不记花费', () => {
    const ts = wf.__store['spc:tasks:v1'];
    assert.ok(ts && ts[0], '任务丢了');
    assert.strictEqual(ts[0].status, 'buy-failed');
    assert.ok(ts[0].error);
    assert.ok(!wf.__store['spc:spent:v1'] || wf.__store['spc:spent:v1'].total === 0);
  });

  const opened = [];
  makeWindow(BEFORE, POST_URL, {
    store: buyConf(),
    xhr: function (o) { opened.push(o.url); setTimeout(() => o.onload({ status: 200, responseText: POST_AFTER }), 0); }
  });
  await sleep(300);
  test('只是打开帖子页不会自动购买', () => {
    assert.strictEqual(opened.filter(u => /buytopic/.test(u)).length, 0);
  });

  console.log('\n[6] 0.5.2：清单顺序 + 帖子页加入清单也会买');
  const wOrd = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: { 'spc:conf:v1': { rev: 2, buy: { on: false } } },
    xhr: function (o) { setTimeout(() => o.onload({ status: 200, responseText: POST_AFTER }), 0); }
  });
  await sleep(40);
  const rowsOrd = wOrd.document.querySelectorAll('[data-spc-tid]');
  hover(wOrd, rowsOrd[0]).dispatchEvent(new wOrd.MouseEvent('click', { bubbles: true }));
  await sleep(30);
  hover(wOrd, rowsOrd[1]).dispatchEvent(new wOrd.MouseEvent('click', { bubbles: true }));
  await sleep(1200);
  test('先加入的排在上面（旧 → 新）', () => {
    const items = wOrd.document.querySelectorAll('.spc-item');
    assert.ok(items.length >= 2, '应有两行');
    assert.strictEqual(items[0].getAttribute('data-tid'), '111');
    assert.strictEqual(items[1].getAttribute('data-tid'), '222');
  });

  const addCalls = [];
  let addHits = 0;
  const wAdd = makeWindow(BEFORE, POST_URL, {
    store: buyConf(),
    xhr: function (o) {
      addCalls.push(o.url);
      if (/buytopic/.test(o.url)) {
        setTimeout(() => o.onload({ status: 200, responseText: 'ok' }), 0);
        return;
      }
      addHits++;                                   // 入队后重新抓 = 购买前；回读 = 购买后
      const body = addHits === 1 ? BEFORE : POST_AFTER;
      setTimeout(() => o.onload({ status: 200, responseText: body }), 0);
    }
  });
  await sleep(60);
  wAdd.document.querySelector('.spc-here [data-act="add"]').dispatchEvent(
    new wAdd.MouseEvent('click', { bubbles: true }));
  await sleep(1200);
  test('帖子页「加入清单」会走自动购买（发 buytopic）', () => {
    assert.ok(addCalls.some(u => /buytopic/.test(u)), 'calls=' + addCalls.join(','));
  });
  test('买完记 5 SP 且任务带网盘', () => {
    const sp = wAdd.__store['spc:spent:v1'];
    assert.ok(sp && sp.total === 5);
    const ts = wAdd.__store['spc:tasks:v1'];
    assert.ok(ts && ts[0] && ts[0].pan.length === 1);
  });

  console.log('\n[7] 0.6.0：卡片选中 / 计数 / 清空选中');
  const seedTasks = [
    { tid: '1', url: '/read.php?tid-1.html', title: 'a', rj: ['RJ01018458'], price: 3, pan: [], codes: [], status: 'ready', addedAt: 1000 },
    { tid: '2', url: '/read.php?tid-2.html', title: 'b', rj: ['RJ01334414'], price: 5, pan: [], codes: [], status: 'ready', addedAt: 2000 }
  ];
  function selWindow(conf) {
    return makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
      store: { 'spc:tasks:v1': JSON.parse(JSON.stringify(seedTasks)), 'spc:conf:v1': conf || {} },
      xhr: function (o) { setTimeout(() => o.onload({ status: 200, responseText: '<html></html>' }), 0); }
    });
  }
  const wSel = selWindow({});
  await sleep(40);
  const dSel = wSel.document;
  const items = () => dSel.querySelectorAll('.spc-item');
  test('默认单击选中：卡片变色 + 计数变 1/2', () => {
    items()[0].dispatchEvent(new wSel.MouseEvent('click', { bubbles: true }));
    assert.ok(items()[0].classList.contains('spc-sel'));
    assert.strictEqual(dSel.querySelector('.spc-count').textContent, '1/2');
  });
  test('再点一次取消选中，计数回到 2', () => {
    items()[0].dispatchEvent(new wSel.MouseEvent('click', { bubbles: true }));
    assert.ok(!items()[0].classList.contains('spc-sel'));
    assert.strictEqual(dSel.querySelector('.spc-count').textContent, '2');
  });
  test('点卡片里的链接不会切换选中', () => {
    items()[0].querySelector('a.spc-open').dispatchEvent(new wSel.MouseEvent('click', { bubbles: true }));
    assert.ok(!items()[0].classList.contains('spc-sel'));
  });
  test('有选中时「清空」只清选中的', () => {
    items()[1].dispatchEvent(new wSel.MouseEvent('click', { bubbles: true }));
    dSel.querySelector('.spc-foot [data-act="clear"]').dispatchEvent(new wSel.MouseEvent('click', { bubbles: true }));
    const ts = wSel.__store['spc:tasks:v1'];
    assert.strictEqual(ts.length, 1);
    assert.strictEqual(ts[0].tid, '1');
    assert.strictEqual(dSel.querySelector('.spc-count').textContent, '1');
  });

  const wDouble = selWindow({ pick: 'double' });
  await sleep(40);
  const dD = wDouble.document;
  const itemsD = () => dD.querySelectorAll('.spc-item');
  test('双击模式：单击不选中', () => {
    itemsD()[0].dispatchEvent(new wDouble.MouseEvent('click', { bubbles: true }));
    assert.ok(!itemsD()[0].classList.contains('spc-sel'));
  });
  test('双击模式：双击选中', () => {
    itemsD()[0].dispatchEvent(new wDouble.MouseEvent('dblclick', { bubbles: true }));
    assert.ok(itemsD()[0].classList.contains('spc-sel'));
    assert.strictEqual(dD.querySelector('.spc-count').textContent, '1/2');
  });

  console.log('\n[8] 0.7.0：推送工作页（pan.baidu.com）');
  const wPan = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/', {
    store: {
      'spc:push:worker': true,
      'spc:push:v1': [{ id: 'x', tid: '1', url: 'https://pan.baidu.com/s/1abc?pwd=zzzz', pwd: 'zzzz', status: 'pending' }]
    }
  });
  await sleep(1200);
  test('工作页启动会取 pending 项，标记 opening 并记住 current', () => {
    const q = wPan.__store['spc:push:v1'];
    assert.strictEqual(q[0].status, 'opening');
    assert.strictEqual(wPan.__store['spc:push:current'], 'x');
  });

  console.log('\n[13] 0.8.9：推送状态 + 单条重推');
  const taskSeed = [{
    tid: '9', url: '/read.php?tid-9.html', title: 'x', rj: ['RJ01018458'], price: 3,
    pan: [{ surl: '1a', pwd: 'abcd', url: 'https://pan.baidu.com/s/1a?pwd=abcd', source: 'content' }],
    codes: [], status: 'ready', addedAt: 1000
  }];
  const wDl = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': JSON.parse(JSON.stringify(taskSeed)),
      'spc:push:v1': [{ id: '9|https://pan.baidu.com/s/1a', tid: '9', url: 'https://pan.baidu.com/s/1a', status: 'failed', error: 'x' }],
      'spc:conf:v1': { rev: 2, dl: { on: true } }
    }
  });
  await sleep(80);
  wDl.confirm = () => true;
  const dDl = wDl.document;
  test('面板显示推送状态（推送失败）', () => {
    const tag = dDl.querySelector('.spc-item .spc-dl');
    assert.ok(tag, '没有状态标签');
    assert.strictEqual(tag.textContent, '推送失败');
  });
  test('点状态并确认后单条重推（回到 pending）', () => {
    dDl.querySelector('.spc-item .spc-dl').dispatchEvent(new wDl.MouseEvent('click', { bubbles: true }));
    const q = wDl.__store['spc:push:v1'];
    assert.strictEqual(q[0].status, 'pending');
    assert.strictEqual(q[0].error, '');
  });

  const wDl2 = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': JSON.parse(JSON.stringify(taskSeed)),
      'spc:conf:v1': { rev: 2, dl: { on: true } }
    }
  });
  await sleep(80);
  wDl2.confirm = () => true;
  test('有链接但没推送记录 → 显示「未推送」', () => {
    const tag = wDl2.document.querySelector('.spc-item .spc-dl');
    assert.ok(tag && tag.textContent === '未推送', tag && tag.textContent);
  });
  test('点「未推送」会补排一条推送', () => {
    wDl2.document.querySelector('.spc-item .spc-dl').dispatchEvent(
      new wDl2.MouseEvent('click', { bubbles: true }));
    const q = wDl2.__store['spc:push:v1'];
    assert.ok(q && q.length === 1 && q[0].status === 'pending', JSON.stringify(q));
  });

  console.log('\n[15] 0.9.3：清掉旧版乱扫的文件名');
  const wDirty = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{ tid: '5', url: '/read.php?tid-5.html', title: 'x', rj: [],
        pan: [{ surl: '1a', pwd: 'abcd', url: 'https://pan.baidu.com/s/1a', source: 'content' }],
        codes: [], status: 'ready', addedAt: 1000 }],
      'spc:push:v1': [{ id: '5|a', tid: '5', url: 'https://pan.baidu.com/s/1a',
        status: 'dispatch-sent', files: ['2026-12-04T16:20:54.955Z'] }]
    }
  });
  await sleep(60);
  test('没有 filesMeta 的旧文件名不再显示', () => {
    assert.strictEqual(wDirty.document.querySelectorAll('.spc-files-line').length, 0);
  });

  console.log('\n[14] 0.9.0：文件名只认结构化字段/内容扩展名');
  const wJson2 = makeWindow('<!DOCTYPE html><html><body>' +
    '<script id="locals-data" type="application/json">' +
    '{"assets":["app.js","main.css","logo.png","chunk-1.js"],' +
    '"list":[{"server_filename":"RJ01018458_原档.zip","size":123},{"server_filename":"RJ01018458_特典.rar","size":456},' +
    '{"server_filename":"子目录","isdir":1}]}</script></body></html>', 'https://pan.baidu.com/s/1abc', {
    store: { 'spc:push:worker': true }
  });
  await sleep(100);
  test('资源名（js/css/png）和目录不混进文件名', () => {
    const names = wJson2.__spcCollectFileNames();
    assert.strictEqual(names.length, 2, JSON.stringify(names));
    assert.ok(/\.zip$/.test(names[0]) && /\.rar$/.test(names[1]));
    assert.ok(!names.some(n => /\.(js|css|png)$/i.test(n)));
  });

  console.log('\n[18] 0.9.6：文件名缓存回填 / 接口直写');
  const now = Date.now();
  const wFill = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{ tid: '7', url: '/read.php?tid-7.html', title: 'x', rj: [], price: 1,
        pan: [], codes: [], status: 'ready', addedAt: 1000 }],
      'spc:push:v1': [{ id: '7|a', tid: '7', url: 'https://pan.baidu.com/s/1abc', status: 'dispatch-sent' }],
      'spc:pan:lastfiles': { '1abc': { at: now, files: [{ name: 'RJ01000001_原档.zip', size: 2048 }] } }
    }
  });
  await sleep(80);
  test('面板加载时从缓存补齐文件名+大小', () => {
    const q = wFill.__store['spc:push:v1'][0];
    assert.strictEqual(q.filesSrc, 'api-cache');
    assert.strictEqual(q.filesMeta[0].size, 2048);
  });

  const wCur = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/s/1zzz', {
    store: {
      'spc:push:worker': true,
      'spc:push:current': '9|u',
      'spc:push:v1': [{ id: '9|u', tid: '9', url: 'https://pan.baidu.com/s/1zzz', status: 'opening' }]
    }
  });
  await sleep(120);
  test('接口响应到达时直接写回当前推送项', () => {
    wCur.__spcPanNoteReq('https://pan.baidu.com/share/list?uk=1',
      JSON.stringify({ list: [{ server_filename: 'Big.7z', size: 999, isdir: 0 }] }));
    const q = wCur.__store['spc:push:v1'][0];
    assert.ok(q.filesMeta && q.filesMeta.length === 1, JSON.stringify(q));
    assert.strictEqual(q.filesMeta[0].size, 999);
    assert.strictEqual(q.filesSrc, 'api');
  });

  console.log('\n[19] 0.10.2：接口文件名不再强求扩展名');
  const wNoExt = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/s/1vol', {
    store: { 'spc:push:worker': true }
  });
  await sleep(100);
  test('分卷 / 无扩展名的接口文件名也能收', () => {
    wNoExt.__spcPanNoteReq('https://pan.baidu.com/share/list?uk=1',
      JSON.stringify({ list: [{ server_filename: 'RJ01764370.7z.001', size: 1024 }, { server_filename: 'RJ01764370', size: 2048 }] }));
    const cache = wNoExt.__store['spc:pan:lastfiles'];
    const hit = cache && cache['1vol'];
    assert.ok(hit, JSON.stringify(cache));
    assert.strictEqual(hit.files.length, 2);
    assert.strictEqual(hit.files[0].size, 1024);
  });

  console.log('\n[20] 0.11.0：按结构取文件名（不看后缀）');
  const wStruct = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/s/1st', {
    store: { 'spc:push:worker': true }
  });
  await sleep(100);
  test('无扩展名的 server_filename 也按结构收下（含大小）', () => {
    wStruct.__spcPanNoteReq('https://pan.baidu.com/share/list?uk=1',
      JSON.stringify({ errno: 0, list: [{ server_filename: 'RJ01764370ab', size: 4096, isdir: 0 }, { server_filename: 'folder', size: 0, isdir: 1 }] }));
    const cache = wStruct.__store['spc:pan:lastfiles'];
    const hit = cache && cache['1st'];
    assert.ok(hit, JSON.stringify(cache));
    assert.strictEqual(hit.files.length, 1, JSON.stringify(hit.files));
    assert.strictEqual(hit.files[0].name, 'RJ01764370ab');
    assert.strictEqual(hit.files[0].size, 4096);
  });

  console.log('\n[21] 0.11.1：状态文案');
  const wLbl = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{ tid: '8', url: '/read.php?tid-8.html', title: 'x', rj: [], price: 1,
        pan: [{ surl: '1a', pwd: 'abcd', url: 'https://pan.baidu.com/s/1a', source: 'content' }],
        codes: [], status: 'ready', addedAt: 1000 }],
      'spc:push:v1': [{ id: '8|a', tid: '8', url: 'https://pan.baidu.com/s/1a', status: 'dispatch-sent' }]
    }
  });
  await sleep(80);
  test('dispatch-sent 显示为「已发送客户端」', () => {
    const tag = wLbl.document.querySelector('.spc-item .spc-dl');
    assert.ok(tag, '没有状态标签');
    assert.strictEqual(tag.textContent, '已发送客户端');
  });

  console.log('\n[11] 0.8.4：清空推送队列');
  const wClear = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:push:v1': [
        { id: 'a', tid: '1', url: 'https://pan.baidu.com/s/1a', status: 'pending' },
        { id: 'b', tid: '2', url: 'https://pan.baidu.com/s/1b', status: 'opened' }
      ],
      'spc:push:current': 'a'
    }
  });
  await sleep(40);
  wClear.confirm = () => true;
  wClear.document.querySelector('#spc-root .spc-gear').dispatchEvent(
    new wClear.MouseEvent('click', { bubbles: true }));
  wClear.document.querySelector('#spc-conf [data-act="push-clear"]').dispatchEvent(
    new wClear.MouseEvent('click', { bubbles: true }));
  test('清空推送队列后 push 为空、current 清掉', () => {
    const q = wClear.__store['spc:push:v1'];
    assert.ok(Array.isArray(q) && q.length === 0, JSON.stringify(q));
    assert.strictEqual(wClear.__store['spc:push:current'], '');
  });

  console.log('\n[10] 0.8.0：文件列表');
  const wFiles = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [
        { tid: '9', url: '/read.php?tid-9.html', title: 'x', rj: ['RJ01018458'], price: 3, pan: [], codes: [], status: 'ready', addedAt: 1000 }
      ],
      'spc:push:v1': [
        { id: '9|a', tid: '9', url: 'https://pan.baidu.com/s/1a', status: 'opened', files: ['A.zip', 'B.rar'], filesMeta: [{ name: 'A.zip', size: 1536 }, { name: 'B.rar', size: 0 }] }
      ]
    },
    xhr: function (o) { setTimeout(() => o.onload({ status: 200, responseText: '<html></html>' }), 0); }
  });
  await sleep(80);
  const df = wFiles.document;
  test('推送文件名挂到任务卡片上', () => {
    const line = df.querySelector('.spc-files-line');
    assert.ok(line, '没有文件行');
    assert.ok(/文件 2/.test(line.textContent));
  });
  test('点「文件 N」展开文件名列表', () => {
    df.querySelector('.spc-files-line').dispatchEvent(new wFiles.MouseEvent('click', { bubbles: true }));
    const items = df.querySelectorAll('.spc-files li');
    assert.strictEqual(items.length, 2);
    assert.ok(/A\.zip/.test(items[0].textContent));
    assert.ok(/B\.rar/.test(items[1].textContent));
    assert.ok(/1\.5\s*KB/.test(items[0].textContent), items[0].textContent);
  });

  console.log('\n[12] 0.8.8：文件名从 locals-data JSON 兜底');
  const wJson = makeWindow('<!DOCTYPE html><html><body>' +
    '<script id="locals-data" type="application/json">' +
    '{"list":[{"server_filename":"RJ01018458_原档.zip"},{"server_filename":"RJ01018458_特典.rar"},{"name":"x","url":"https://pan.baidu.com/s/1a"}]}' +
    '</script></body></html>', 'https://pan.baidu.com/s/1abc', {
    store: { 'spc:push:worker': true }
  });
  await sleep(100);
  test('DOM 抓不到时从 #locals-data 里捞文件名', () => {
    const names = wJson.__spcCollectFileNames();
    assert.strictEqual(names.length, 2, JSON.stringify(names));
    assert.ok(names[0].indexOf('.zip') > 0);
    assert.ok(names[1].indexOf('.rar') > 0);
  });

  console.log('\n[16] 0.9.4：接口响应抓文件名');
  const wApi = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/s/1abc', {
    store: { 'spc:push:worker': true }
  });
  await sleep(100);
  test('接口 JSON 带 server_filename 时直接缓存（含大小）', () => {
    wApi.__spcPanNoteReq('https://pan.baidu.com/share/list?uk=1&shareid=2',
      JSON.stringify({ list: [{ server_filename: 'RJ01018458_原档.zip', size: 2048 }, { server_filename: '目录', isdir: 1 }] }));
    const names = wApi.__spcCollectFileNames();
    assert.strictEqual(names.length, 1, JSON.stringify(names));
    assert.ok(/\.zip$/.test(names[0]), String(names[0]));
    const cache = wApi.__store['spc:pan:lastfiles'];
    assert.ok(cache && cache['1abc'], JSON.stringify(cache));
    assert.strictEqual(cache['1abc'].files[0].size, 2048);
  });

  console.log('\n[17] 0.9.5：请求结构日志');
  test('请求日志只记字段名/条目数，不记值', () => {
    wApi.__spcPanNoteReq('https://pan.baidu.com/share/list?uk=1',
      JSON.stringify({ errno: 0, list: [{ server_filename: 'A.zip', size: 10, isdir: 0 }, { server_filename: 'd', isdir: 1 }] }));
    const log = wApi.__store['spc:pan:reqlog'] || [];
    const last = log[log.length - 1];
    assert.strictEqual(last.json, 1);
    assert.strictEqual(last.items, 2);
    assert.ok(Array.isArray(last.itemKeys) && last.itemKeys.indexOf('server_filename') >= 0);
  });

  console.log('\n[9] 0.7.1：只买不推 + 排除链接');
  const noPushCalls = [];
  let noPushHits = 0;
  const wNoPush = makeWindow(BEFORE, POST_URL, {
    store: { 'spc:conf:v1': { rev: 2, buy: { on: true, maxPost: 5, maxDay: 0 }, dl: { on: true } } },
    xhr: function (o) {
      noPushCalls.push(o.url);
      if (/buytopic/.test(o.url)) { setTimeout(() => o.onload({ status: 200, responseText: 'ok' }), 0); return; }
      noPushHits++;
      const body = noPushHits === 1 ? BEFORE : POST_AFTER;
      setTimeout(() => o.onload({ status: 200, responseText: body }), 0);
    }
  });
  await sleep(60);
  wNoPush.document.querySelector('.spc-here [data-act="add-nopush"]').dispatchEvent(
    new wNoPush.MouseEvent('click', { bubbles: true }));
  await sleep(1200);
  test('「只买不推」照样下单', () => {
    assert.ok(noPushCalls.some(u => /buytopic/.test(u)), 'calls=' + noPushCalls.join(','));
  });
  test('「只买不推」不排推送，任务带 noPush 标记', () => {
    const t = wNoPush.__store['spc:tasks:v1'][0];
    assert.strictEqual(t.noPush, true);
    const q = wNoPush.__store['spc:push:v1'];
    assert.ok(!q || q.length === 0, JSON.stringify(q));
  });

  console.log('\n[22] 0.11.2：回归修复（推送锁 / reqlog.first / 今日已花 / 非目标站早退）');
  const wRetry = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:push:v1': [
        { id: '1|a', tid: '1', url: 'https://pan.baidu.com/s/1a', status: 'opening', error: '' },
        { id: '2|b', tid: '2', url: 'https://pan.baidu.com/s/1b', status: 'failed', error: 'timeout' }
      ],
      'spc:push:current': '1|a'
    }
  });
  await sleep(40);
  wRetry.document.querySelector('#spc-root .spc-gear').dispatchEvent(
    new wRetry.MouseEvent('click', { bubbles: true }));
  wRetry.document.querySelector('#spc-conf [data-act="push-retry"]').dispatchEvent(
    new wRetry.MouseEvent('click', { bubbles: true }));
  test('重试失败项时同步清掉卡住的 spc:push:current', () => {
    const q = wRetry.__store['spc:push:v1'];
    assert.strictEqual(q[0].status, 'pending');
    assert.strictEqual(q[1].status, 'pending');
    assert.strictEqual(wRetry.__store['spc:push:current'], '');
  });

  test('panNoteReq 正常记录 rec.first 结构摘要（不抛 ReferenceError）', () => {
    const log = wApi.__store['spc:pan:reqlog'] || [];
    const last = log[log.length - 1];
    assert.ok(last && last.first, JSON.stringify(last));
    assert.strictEqual(last.first.len, 5);
    assert.strictEqual(last.first.slash, 0);
    assert.strictEqual(last.first.cleaned, 1);
    assert.strictEqual(last.first.isdir, 0);
  });

  const nowDate = new Date();
  const todayStr = nowDate.getFullYear() + '-' +
    String(nowDate.getMonth() + 1).padStart(2, '0') + '-' +
    String(nowDate.getDate()).padStart(2, '0');
  const wDayCap = makeWindow(BEFORE, POST_URL, {
    store: {
      'spc:conf:v1': { rev: 2, buy: { on: true, maxPost: 10, maxDay: 8 } },
      'spc:spent:v1': { date: todayStr, total: 5, log: [] }
    }
  });
  await sleep(60);
  test('帖子页自动购买提示计入今日已花（超每日上限）', () => {
    const hereText = wDayCap.document.querySelector('.spc-here').textContent;
    assert.ok(/超每日上限/.test(hereText), hereText);
  });

  const wOther = makeWindow('<!DOCTYPE html><html><body><p>hello</p></body></html>', 'https://example.com/');
  await sleep(40);
  test('非目标站点尽早退出，不注入面板与样式', () => {
    assert.strictEqual(wOther.document.querySelector('#spc-root'), null);
    assert.strictEqual(wOther.document.querySelector('#spc-style'), null);
  });

  console.log('\n[23] 0.11.3：多链接共享提取码 / 旧项重推补码 / 工作页多候选自动组合尝试');
  const wEnrich = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{
        tid: '3024068', url: '/read.php?tid-3024068.html', title: 'x', rj: ['RJ01018458'], price: 3,
        pan: [
          { surl: '1LinkA', pwd: '', url: 'https://pan.baidu.com/s/1LinkA', source: 'loose' },
          { surl: '1LinkB', pwd: '', url: 'https://pan.baidu.com/s/1LinkB', source: 'loose' }
        ],
        codes: [{ code: 'k9m2', kind: 'bare', source: 'content' }],
        status: 'ready', addedAt: 1000
      }],
      'spc:push:v1': [
        { id: '3024068|https://pan.baidu.com/s/1LinkA', tid: '3024068', url: 'https://pan.baidu.com/s/1LinkA', pwd: '', status: 'opening', error: '' },
        { id: '3024068|https://pan.baidu.com/s/1LinkB', tid: '3024068', url: 'https://pan.baidu.com/s/1LinkB', pwd: '', status: 'failed', error: '' }
      ],
      'spc:push:current': '3024068|https://pan.baidu.com/s/1LinkA'
    }
  });
  await sleep(40);
  wEnrich.document.querySelector('#spc-root .spc-gear').dispatchEvent(
    new wEnrich.MouseEvent('click', { bubbles: true }));
  wEnrich.document.querySelector('#spc-conf [data-act="push-retry"]').dispatchEvent(
    new wEnrich.MouseEvent('click', { bubbles: true }));
  test('重试失败/卡住项时，自动从 task.codes 给两条无码链接补齐共享提取码与 URL', () => {
    const q = wEnrich.__store['spc:push:v1'];
    assert.strictEqual(q[0].status, 'pending');
    assert.strictEqual(q[0].pwd, 'k9m2');
    assert.ok(/\?pwd=k9m2$/.test(q[0].url), q[0].url);
    assert.deepStrictEqual(Array.from(q[0].pwdCands), ['k9m2']);
    assert.strictEqual(q[1].pwd, 'k9m2');
    assert.ok(/\?pwd=k9m2$/.test(q[1].url), q[1].url);
    assert.strictEqual(wEnrich.__store['spc:push:current'], '');
  });

  // 模拟工作页提取码输入页：第 1 个候选码错误，第 2 个正确 → 自动组合尝试并进入下载
  const panTryHtml = '<!DOCTYPE html><html><body>' +
    '<input id="accessCode" placeholder="请输入提取码">' +
    '<button id="submitBtn">提取文件</button>' +
    '</body></html>';
  const wTry = makeWindow(panTryHtml, 'https://pan.baidu.com/share/init?surl=1ComboA', {
    store: {
      'spc:push:worker': true,
      'spc:push:current': '3024068|https://pan.baidu.com/s/1ComboA',
      'spc:push:v1': [{
        id: '3024068|https://pan.baidu.com/s/1ComboA', tid: '3024068',
        url: 'https://pan.baidu.com/s/1ComboA', pwd: '', pwdCands: ['bad1', 'ok22'], status: 'opening'
      }]
    }
  });
  await sleep(60);
  const triedInputs = [];
  const submitBtn = wTry.document.getElementById('submitBtn');
  submitBtn.getBoundingClientRect = () => ({ width: 80, height: 30, top: 10, left: 10 });
  submitBtn.addEventListener('click', () => {
    const v = wTry.document.getElementById('accessCode').value;
    triedInputs.push(v);
    if (v === 'ok22') {
      // 正确提取码：移除输入框，渲染下载与客户端入口
      wTry.document.body.innerHTML = '<button id="dlBtn">下载</button><a id="cliBtn" href="baiduyun://dl">使用客户端下载</a>';
      wTry.document.getElementById('dlBtn').getBoundingClientRect = () => ({ width: 60, height: 28, top: 10, left: 10 });
      wTry.document.getElementById('cliBtn').getBoundingClientRect = () => ({ width: 100, height: 28, top: 40, left: 10 });
    }
  });
  wTry.__spcRunShare('3024068|https://pan.baidu.com/s/1ComboA', {
    startDelay: 10, submitDelay: 10, retryDelay: 40, postTryDelay: 50, pollDelay: 20, dlDelay: 20, endGrace: 50
  });
  await sleep(350);
  test('工作页多候选提取码：第 1 个失败自动试第 2 个，成功后唤起客户端并回写命中码', () => {
    assert.deepStrictEqual(triedInputs, ['bad1', 'ok22']);
    const q = wTry.__store['spc:push:v1'][0];
    assert.strictEqual(q.pwd, 'ok22');
    assert.strictEqual(q.status, 'opened');
  });

  // 模拟完全无提取码但页面要求提取码：快速失败、释放 current、不干等 25 秒
  const wNoPwd = makeWindow(panTryHtml, 'https://pan.baidu.com/share/init?surl=1NoPwd', {
    store: {
      'spc:push:worker': true,
      'spc:push:current': '3024069|https://pan.baidu.com/s/1NoPwd',
      'spc:push:v1': [{
        id: '3024069|https://pan.baidu.com/s/1NoPwd', tid: '3024069',
        url: 'https://pan.baidu.com/s/1NoPwd', pwd: '', pwdCands: [], status: 'opening'
      }]
    }
  });
  await sleep(60);
  wNoPwd.__spcRunShare('3024069|https://pan.baidu.com/s/1NoPwd', {
    startDelay: 10, pollDelay: 20, emptyGrace: 60
  });
  await sleep(220);
  test('需要提取码但无任何候选码时：快速标失败并释放 current', () => {
    const q = wNoPwd.__store['spc:push:v1'][0];
    assert.strictEqual(q.status, 'failed');
    assert.ok(/需要提取码/.test(q.error), q.error);
    assert.strictEqual(wNoPwd.__store['spc:push:current'], '');
  });

  console.log('\n[24] 0.11.4：网盘页隔离 / 小文件浏览器直下 / 首次购买仅买提取码 / 多链状态优先级');
  // 1) 用户自己的 /disk/main 网盘页：绝不抓 DOM 文件，也不截 /api/list
  const wDisk = makeWindow(
    '<!DOCTYPE html><html><body><div class="file-name" title="我的隐私文件.zip">我的隐私文件.zip</div></body></html>',
    'https://pan.baidu.com/disk/main',
    {
      store: {
        'spc:push:worker': true,
        'spc:push:current': '3024068|https://pan.baidu.com/s/1ShareX',
        'spc:push:v1': [{ id: '3024068|https://pan.baidu.com/s/1ShareX', tid: '3024068', url: 'https://pan.baidu.com/s/1ShareX', status: 'opening' }]
      }
    }
  );
  await sleep(60);
  wDisk.__spcPanNoteReq('https://pan.baidu.com/api/list?dir=%2F',
    JSON.stringify({ errno: 0, list: [{ server_filename: '私人文件.rar', size: 1234, isdir: 0 }] }));
  test('用户自己网盘 /disk/main：不抓 DOM 文件，也不把 /api/list 写进分享队列', () => {
    assert.deepStrictEqual(Array.from(wDisk.__spcCollectFileNames()), []);
    const q = wDisk.__store['spc:push:v1'][0];
    assert.ok(!q.files || q.files.length === 0, JSON.stringify(q));
    assert.ok(!wDisk.__store['spc:pan:lastfiles'], JSON.stringify(wDisk.__store['spc:pan:lastfiles']));
  });

  // 2) 小文件点击「下载」后走 /api/sharedownload 触发浏览器直下：不重复点下载，标 browser-dl
  let dlClickCount = 0;
  const wDirect = makeWindow(
    '<!DOCTYPE html><html><body><button id="dlBtn">下载</button></body></html>',
    'https://pan.baidu.com/s/1SmallBonus',
    {
      store: {
        'spc:push:worker': true,
        'spc:push:current': '3024068|https://pan.baidu.com/s/1SmallBonus',
        'spc:push:v1': [{ id: '3024068|https://pan.baidu.com/s/1SmallBonus', tid: '3024068', url: 'https://pan.baidu.com/s/1SmallBonus?pwd=abcd', pwd: 'abcd', status: 'opening' }]
      }
    }
  );
  await sleep(60);
  const dlBtn2 = wDirect.document.getElementById('dlBtn');
  dlBtn2.getBoundingClientRect = () => ({ width: 80, height: 30, top: 10, left: 10 });
  dlBtn2.addEventListener('click', () => {
    dlClickCount++;
    setTimeout(() => {
      wDirect.__spcPanNoteReq('https://pan.baidu.com/api/sharedownload?sign=1',
        JSON.stringify({ errno: 0, list: [{ server_filename: '特典.txt', size: 512, isdir: 0 }] }));
    }, 10);
  });
  wDirect.__spcRunShare('3024068|https://pan.baidu.com/s/1SmallBonus', {
    startDelay: 10, dlDelay: 40, pollDelay: 20, dlRetryAfter: 200
  });
  await sleep(220);
  test('小文件浏览器直下（/api/sharedownload errno=0）：只点 1 次下载并记 browser-dl', () => {
    assert.strictEqual(dlClickCount, 1);
    const q = wDirect.__store['spc:push:v1'][0];
    assert.strictEqual(q.status, 'browser-dl');
    assert.strictEqual(wDirect.__store['spc:push:current'], '');
  });

  // 3) 端到端：购买前正文公开 2 条链接无提取码 → 自动购买 → 购买块仅释放 1 个裸提取码 → 2 条都带码进推送队列
  const PUB_BEFORE = '<!DOCTYPE html><html><head><title>[自购][RJ01999999] 测试</title></head><body>' +
    '<div id="read_tpc"><div class="tpc_content">' +
    '<p>本体：<a href="https://pan.baidu.com/s/1PubMain">度盘</a><br>' +
    '特典：<a href="https://pan.baidu.com/s/1PubBonus">度盘</a></p>' +
    '<h6 class="quote">此帖售价 3 SP币 ' +
    '<input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=111&pid=tpc&verify=xyz\'"></h6>' +
    '<blockquote>购买后可见</blockquote></div></div></body></html>';
  const PUB_AFTER = '<!DOCTYPE html><html><head><title>[自购][RJ01999999] 测试</title></head><body>' +
    '<div id="read_tpc"><div class="tpc_content">' +
    '<p>本体：<a href="https://pan.baidu.com/s/1PubMain">度盘</a><br>' +
    '特典：<a href="https://pan.baidu.com/s/1PubBonus">度盘</a></p>' +
    '<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>9x4k</blockquote></div></div></body></html>';
  let pubHits = 0;
  const wPubBuy = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: { 'spc:conf:v1': { rev: 2, buy: { on: true, maxPost: 5, maxDay: 0 }, dl: { on: true } } },
    xhr: function (o) {
      if (/buytopic/.test(o.url)) { setTimeout(() => o.onload({ status: 200, responseText: 'ok' }), 0); return; }
      pubHits++;
      setTimeout(() => o.onload({ status: 200, responseText: pubHits === 1 ? PUB_BEFORE : PUB_AFTER }), 0);
    }
  });
  await sleep(40);
  hover(wPubBuy, wPubBuy.document.querySelectorAll('[data-spc-tid]')[0])
    .dispatchEvent(new wPubBuy.MouseEvent('click', { bubbles: true }));
  await sleep(1200);
  test('首次自动购买（正文公开2链 + 购买块单提取码）：购买后两条链接均自动补码并入推送队列', () => {
    const q = wPubBuy.__store['spc:push:v1'];
    assert.ok(q && q.length === 2, JSON.stringify(q));
    assert.strictEqual(q[0].pwd, '9x4k');
    assert.strictEqual(q[1].pwd, '9x4k');
    assert.ok(/\?pwd=9x4k$/.test(q[0].url) && /\?pwd=9x4k$/.test(q[1].url), JSON.stringify(q));
    const t = wPubBuy.__store['spc:tasks:v1'][0];
    assert.strictEqual(t.pan.length, 2);
    assert.strictEqual(t.pan[0].pwd, '9x4k');
    assert.strictEqual(t.pan[1].pwd, '9x4k');
  });

  // 4) 同帖多链接状态优先级：1 条 failed + 1 条 browser-dl → 面板显示推送失败（不被后一条成功盖掉）
  const wPri = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{
        tid: '77', url: '/read.php?tid-77.html', title: 'x', rj: ['RJ01018458'], price: 3,
        pan: [
          { surl: '1a', pwd: 'abcd', url: 'https://pan.baidu.com/s/1a?pwd=abcd', source: 'loose' },
          { surl: '1b', pwd: 'abcd', url: 'https://pan.baidu.com/s/1b?pwd=abcd', source: 'loose' }
        ],
        codes: [], status: 'ready', addedAt: 1000
      }],
      'spc:push:v1': [
        { id: '77|a', tid: '77', url: 'https://pan.baidu.com/s/1a', status: 'failed', error: 'bad' },
        { id: '77|b', tid: '77', url: 'https://pan.baidu.com/s/1b', status: 'browser-dl', error: '' }
      ]
    }
  });
  await sleep(60);
  test('同帖多链接状态汇总：存在失败项时面板显示「推送失败」而非被后续成功覆盖', () => {
    const tag = wPri.document.querySelector('.spc-item .spc-dl');
    assert.ok(tag, '缺少状态按钮');
    assert.strictEqual(tag.textContent, '推送失败');
  });

  console.log('\n[25] 0.11.5：验证码自动暂停 + 工作页横幅 + 南+ 面板验证提醒');
  let capNotified = 0;
  let capDlClicks = 0;
  const wCapPan = makeWindow(
    '<!DOCTYPE html><html><head><title>百度网盘分享</title></head><body><button id="dlBtn">下载</button></body></html>',
    'https://pan.baidu.com/s/1CapBonus',
    {
      store: {
        'spc:push:worker': true,
        'spc:push:current': '3024068|https://pan.baidu.com/s/1CapBonus',
        'spc:push:v1': [{
          id: '3024068|https://pan.baidu.com/s/1CapBonus', tid: '3024068', rj: 'RJ01018458',
          url: 'https://pan.baidu.com/s/1CapBonus?pwd=abcd', pwd: 'abcd', status: 'opening'
        }]
      }
    }
  );
  wCapPan.GM_notification = () => { capNotified++; };
  await sleep(60);
  const capDlBtn = wCapPan.document.getElementById('dlBtn');
  capDlBtn.getBoundingClientRect = () => ({ width: 80, height: 30, top: 10, left: 10 });
  capDlBtn.addEventListener('click', () => {
    capDlClicks++;
    setTimeout(() => {
      wCapPan.__spcPanNoteReq('https://pan.baidu.com/api/sharedownload?sign=1',
        JSON.stringify({ errno: -20, vcode_str: 'abc', show_vcode: 1 }));
    }, 10);
  });
  wCapPan.__spcRunShare('3024068|https://pan.baidu.com/s/1CapBonus', {
    startDelay: 10, dlDelay: 40, pollDelay: 20, dlRetryAfter: 200
  });
  await sleep(220);
  test('工作页命中验证码：立即暂停并保留页面，挂横幅、改标题、发桌面提醒', () => {
    assert.strictEqual(capDlClicks, 1);
    const q = wCapPan.__store['spc:push:v1'][0];
    assert.strictEqual(q.status, 'captcha');
    const cap = wCapPan.__store['spc:push:captcha'];
    assert.ok(cap && cap.tid === '3024068', JSON.stringify(cap));
    assert.ok(wCapPan.document.getElementById('spc-pan-captcha'), '工作页应出现验证码提示横幅');
    assert.ok(/^【需验证码】/.test(wCapPan.document.title), wCapPan.document.title);
    assert.strictEqual(capNotified, 1);
  });

  // 南+ 面板同步弹出验证提醒条，支持用户确认后恢复队列
  const wCapPanel = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:tasks:v1': [{
        tid: '3024068', url: '/read.php?tid-3024068.html', title: 'x', rj: ['RJ01018458'], price: 3,
        pan: [{ surl: '1CapBonus', pwd: 'abcd', url: 'https://pan.baidu.com/s/1CapBonus?pwd=abcd', source: 'loose' }],
        codes: [], status: 'ready', addedAt: 1000
      }],
      'spc:push:v1': JSON.parse(JSON.stringify(wCapPan.__store['spc:push:v1'])),
      'spc:push:current': wCapPan.__store['spc:push:current'],
      'spc:push:captcha': wCapPan.__store['spc:push:captcha']
    }
  });
  await sleep(60);
  test('南+ 面板弹出醒目验证码提醒条，任务状态显示「需验证码」', () => {
    const alertEl = wCapPanel.document.getElementById('spc-captcha-alert');
    assert.ok(alertEl && !alertEl.hidden, '面板应显示验证码提醒条');
    assert.ok(/需要验证码/.test(alertEl.textContent), alertEl.textContent);
    const tag = wCapPanel.document.querySelector('.spc-item .spc-dl');
    assert.ok(tag && tag.textContent === '需验证码', tag && tag.textContent);
  });
  wCapPanel.document.querySelector('#spc-captcha-alert [data-act="cap-resume"]').dispatchEvent(
    new wCapPanel.MouseEvent('click', { bubbles: true }));
  test('点面板「我已验证，继续」：清掉验证码锁与提醒条，队列恢复', () => {
    assert.strictEqual(wCapPanel.__store['spc:push:captcha'], null);
    assert.strictEqual(wCapPanel.__store['spc:push:current'], '');
    assert.strictEqual(wCapPanel.document.getElementById('spc-captcha-alert').hidden, true);
    assert.strictEqual(wCapPanel.__store['spc:push:v1'][0].status, 'opened');
  });

  console.log('\n[26] 0.11.7：防重复推送（测试链接跳过 / 老配置升级 / 终态与 surl 校验 / 单工作页互斥）');
  // 1) 帖子含「测试链接」+ 购买块正式链接：自动购买后只排入正式链接（1 条），不推测试链接
  const TESTLINK_BEFORE = '<!DOCTYPE html><html><head><title>[自购][RJ01647434] 样本</title></head><body>' +
    '<div id="read_tpc"><div class="tpc_content">' +
    '<p>测试链接: <a href="https://pan.baidu.com/s/1TestOnlyLink">https://pan.baidu.com/s/1TestOnlyLink</a></p>' +
    '<h6 class="quote">此帖售价 2 SP币 ' +
    '<input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=111&pid=tpc&verify=v1\'"></h6>' +
    '<blockquote>购买后可见</blockquote></div></div></body></html>';
  const TESTLINK_AFTER = '<!DOCTYPE html><html><head><title>[自购][RJ01647434] 样本</title></head><body>' +
    '<div id="read_tpc"><div class="tpc_content">' +
    '<p>测试链接: <a href="https://pan.baidu.com/s/1TestOnlyLink">https://pan.baidu.com/s/1TestOnlyLink</a></p>' +
    '<h6 class="quote">此帖售价 2 SP币</h6>' +
    '<blockquote>链接: https://pan.baidu.com/s/1RealPaidLink?pwd=peko 提取码: peko<br>解压密码: RJ01647434</blockquote>' +
    '</div></div></body></html>';
  let tlHits = 0;
  const wTestLink = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:conf:v1': {
        rev: 2,
        buy: { on: true, maxPost: 5, maxDay: 0 },
        dl: { on: true },
        // 故意塞入旧版默认 excludePan，顺带验证老配置自动升级
        rules: { excludePan: { on: true, re: 'MP3|轻量|lite|歌词|字幕|台词' } }
      }
    },
    xhr: function (o) {
      if (/buytopic/.test(o.url)) { setTimeout(() => o.onload({ status: 200, responseText: 'ok' }), 0); return; }
      tlHits++;
      setTimeout(() => o.onload({ status: 200, responseText: tlHits === 1 ? TESTLINK_BEFORE : TESTLINK_AFTER }), 0);
    }
  });
  await sleep(40);
  hover(wTestLink, wTestLink.document.querySelectorAll('[data-spc-tid]')[0])
    .dispatchEvent(new wTestLink.MouseEvent('click', { bubbles: true }));
  await sleep(1200);
  test('含测试链接的帖子购买后仅推送正式链接，且老默认 excludePan 自动升级', () => {
    const q = wTestLink.__store['spc:push:v1'];
    assert.ok(q && q.length === 1, JSON.stringify(q));
    assert.ok(q[0].url.indexOf('1RealPaidLink') >= 0, JSON.stringify(q));
    assert.strictEqual(q[0].pwd, 'peko');
    const exclTags = wTestLink.document.querySelectorAll('.spc-item .spc-tag.spc-excl');
    assert.strictEqual(exclTags.length, 1);
  });

  // 2) 用户自定义 excludePan 不被覆盖
  const wCustomRule = makeWindow(LIST_HTML, 'https://www.level-plus.net/index.php?fid-100.html', {
    store: {
      'spc:conf:v1': {
        rev: 2,
        rules: { excludePan: { on: true, re: 'MP3|自定义保留' } }
      }
    }
  });
  await sleep(40);
  wCustomRule.document.querySelector('#spc-root .spc-gear').dispatchEvent(new wCustomRule.MouseEvent('click', { bubbles: true }));
  test('用户自定义 excludePan 正则加载时保持原样不被覆盖', () => {
    const inp = wCustomRule.document.querySelector('#spc-conf .spc-rule[data-key="excludePan"] .spc-re');
    assert.strictEqual(inp.value, 'MP3|自定义保留');
  });

  // 3) 终态推送项绝不重复点下载
  let doneDlClicks = 0;
  const wDoneGuard = makeWindow(
    '<!DOCTYPE html><html><body><button id="dlBtn">下载</button><a id="cliBtn" href="baiduyun://dl">使用客户端下载</a></body></html>',
    'https://pan.baidu.com/s/1AlreadyDone',
    {
      store: {
        'spc:push:worker': true,
        'spc:push:current': '3024070|https://pan.baidu.com/s/1AlreadyDone',
        'spc:push:v1': [{
          id: '3024070|https://pan.baidu.com/s/1AlreadyDone', tid: '3024070',
          url: 'https://pan.baidu.com/s/1AlreadyDone?pwd=peko', pwd: 'peko', status: 'dispatch-sent'
        }]
      }
    }
  );
  await sleep(40);
  const doneBtn = wDoneGuard.document.getElementById('dlBtn');
  doneBtn.getBoundingClientRect = () => ({ width: 80, height: 30, top: 10, left: 10 });
  doneBtn.addEventListener('click', () => { doneDlClicks++; });
  wDoneGuard.__spcRunShare('3024070|https://pan.baidu.com/s/1AlreadyDone', { startDelay: 10, pollDelay: 20 });
  await sleep(120);
  test('已完成的推送项（dispatch-sent）再次进入 panRunShare 绝不重复点击下载', () => {
    assert.strictEqual(doneDlClicks, 0);
    assert.strictEqual(wDoneGuard.__store['spc:push:current'], '');
  });

  // 4) 当前分享页 surl 与推送项不一致时绝不在错页点击下载
  let mismatchDlClicks = 0;
  const wMismatch = makeWindow(
    '<!DOCTYPE html><html><body><button id="dlBtn">下载</button></body></html>',
    'https://pan.baidu.com/s/1PageOldShare',
    {
      store: {
        'spc:push:worker': true,
        'spc:push:current': '3024071|https://pan.baidu.com/s/1PageNewShare',
        'spc:push:v1': [{
          id: '3024071|https://pan.baidu.com/s/1PageNewShare', tid: '3024071',
          url: 'https://pan.baidu.com/s/1PageNewShare?pwd=peko', pwd: 'peko', status: 'opening'
        }]
      }
    }
  );
  await sleep(40);
  const misBtn = wMismatch.document.getElementById('dlBtn');
  misBtn.getBoundingClientRect = () => ({ width: 80, height: 30, top: 10, left: 10 });
  misBtn.addEventListener('click', () => { mismatchDlClicks++; });
  wMismatch.__spcRunShare('3024071|https://pan.baidu.com/s/1PageNewShare', { startDelay: 10, pollDelay: 20 });
  await sleep(120);
  test('分享页 surl 与当前推送项不匹配时绝不误点下载', () => {
    assert.strictEqual(mismatchDlClicks, 0);
    assert.strictEqual(wMismatch.__store['spc:push:v1'][0].status, 'opening');
  });

  // 5) 多标签页单工作页互斥：已有活跃 owner 时，第二个普通 pan 标签页绝不抢单
  const sharedPanStore = {
    'spc:push:worker': true,
    'spc:push:owner': { id: 'tab_active_other', at: Date.now() },
    'spc:push:v1': [{ id: '99|https://pan.baidu.com/s/1Race', tid: '99', url: 'https://pan.baidu.com/s/1Race', status: 'pending' }]
  };
  const wSecondTab = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/', { store: sharedPanStore });
  await sleep(950);
  test('已有活跃工作页 owner 时，另开的普通 pan.baidu.com 标签页绝不抢单', () => {
    assert.strictEqual(wSecondTab.__store['spc:push:v1'][0].status, 'pending');
    assert.strictEqual(wSecondTab.__store['spc:push:owner'].id, 'tab_active_other');
  });
  // 显式通过 #spc-worker 打开的新工作页可以强制接管 owner
  const wForceWorker = makeWindow('<!DOCTYPE html><html><body></body></html>', 'https://pan.baidu.com/#spc-worker', { store: sharedPanStore });
  await sleep(950);
  test('带 #spc-worker 的新工作页可接管租约并正常取走 pending 任务', () => {
    assert.notStrictEqual(wForceWorker.__store['spc:push:owner'].id, 'tab_active_other');
    assert.strictEqual(wForceWorker.__store['spc:push:v1'][0].status, 'opening');
    assert.strictEqual(wForceWorker.__store['spc:push:current'], '99|https://pan.baidu.com/s/1Race');
  });

  console.log('\n结果：' + passed + ' 通过，' + failures.length + ' 失败');
  if (failures.length) {
    failures.forEach(f => {
      console.log('--- ' + f.name);
      console.log(String(f.error && f.error.stack || f.error).split('\n').slice(0, 5).join('\n'));
    });
    process.exit(1);
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
