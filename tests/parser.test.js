/**
 * preprekikoeru 解析器测试（node + jsdom）
 *
 *   node tests/parser.test.js
 *
 * 只断言结构与技术字段（RJ / 售价 / 网盘 / 提取码），不打印任何正文，
 * 保证测试输出可以安全地贴进对话。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JSDOM_PATH = process.env.JSDOM_PATH ||
  path.join(ROOT, 'node_modules', 'jsdom');
const { JSDOM } = require(JSDOM_PATH);
const CORE = require(path.join(ROOT, 'preprekikoeru.user.js'));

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

function load(rel, url) {
  const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  return new JSDOM(html, { url: url || 'https://www.level-plus.net/read.php?tid-3020444.html' }).window.document;
}

function post(rel) {
  const url = 'https://www.level-plus.net/read.php?tid-3020444.html';
  return CORE.parsePostDocument(load(rel, url), url);
}

console.log('\n[1] 基础工具');
test('parseTid: ?tid-123.html', () => assert.strictEqual(CORE.parseTid('/read.php?tid-123.html'), '123'));
test('parseTid: ?tid-123&x=1', () => assert.strictEqual(CORE.parseTid('/read.php?tid-123&page=2'), '123'));
test('parseTid: ?tid=456', () => assert.strictEqual(CORE.parseTid('/read.php?tid=456'), '456'));
test('parseTid: 无 tid 返回空', () => assert.strictEqual(CORE.parseTid('/read.php?fid-1.html'), ''));
test('parsePrice: 此帖售价 50 SP币', () => assert.strictEqual(CORE.parsePrice('此帖售价 50 SP币，已有 3 人购买'), 50));
test('parsePrice: 千分位', () => assert.strictEqual(CORE.parsePrice('售价 1,234 SP'), 1234));
test('parsePrice: 无价格', () => assert.strictEqual(CORE.parsePrice('免费'), 0));
test('extractRJ 去重且大写', () => {
  const rj = CORE.extractRJ('rj01018458 RJ01018458 RJ01064803');
  assert.deepStrictEqual(rj.sort(), ['RJ01018458', 'RJ01064803']);
});

console.log('\n[2] 网盘 / 提取码');
test('extractPan: ?pwd= 4 位', () => {
  const p = CORE.extractPan('链接 https://pan.baidu.com/s/1AbCdEf?pwd=ts6e 提取码: ts6e');
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].surl, '1AbCdEf');
  assert.strictEqual(p[0].pwd, 'ts6e');
  assert.strictEqual(p[0].url, 'https://pan.baidu.com/s/1AbCdEf?pwd=ts6e');
});
test('extractPan: 同 surl 去重、pwd 优先', () => {
  const p = CORE.extractPan('pan.baidu.com/s/1XyZ 又见 https://pan.baidu.com/s/1XyZ?pwd=ab12');
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].pwd, 'ab12');
});
test('extractCodes: 关键词写法', () => {
  const c = CORE.extractCodes('提取码: ab12').map(x => x.code);
  assert.deepStrictEqual(c, ['ab12']);
});
test('extractCodes: 解压码无冒号', () => {
  const c = CORE.extractCodes('解压码northplus').map(x => x.code);
  assert.ok(c.indexOf('northplus') >= 0);
});
test('extractCodes: 裸行兜底', () => {
  const c = CORE.extractCodes('第一行是说明\n7x9q\n第三行').map(x => x.code);
  assert.deepStrictEqual(c, ['7x9q']);
});
test('extractCodes: 裸行不吃 URL / 纯数字', () => {
  const c = CORE.extractCodes('https://pan.baidu.com/s/1abc\n12345').map(x => x.code);
  assert.deepStrictEqual(c, []);
});

console.log('\n[3] 帖子页：购买前');
const before = post('tests/fixtures/post-before.html');
test('能定位首帖', () => assert.ok(before, 'tpc_content 未找到'));
test('售价 = 5', () => assert.strictEqual(before.price, 5));
test('RJ 5 个', () => assert.strictEqual(before.rj.length, 5));
test('购买接口带 tid=3020444', () => {
  assert.ok(before.buyUrl.indexOf('tid=3020444') >= 0, before.buyUrl);
  assert.ok(before.buyUrl.indexOf('buytopic') >= 0);
});
test('购买按钮存在', () => assert.strictEqual(before.hasBuyButton, true));
test('自购证明块被排除（999999999）', () => {
  assert.strictEqual(before.proofBlocks, 1);
  assert.strictEqual(before.proofPrice, 999999999);
});
test('购买前无网盘链接', () => assert.strictEqual(before.pan.length, 0));
test('购买前 purchased=false', () => assert.strictEqual(before.purchased, false));

console.log('\n[4] 帖子页：购买后');
const after = post('tests/fixtures/post-after.html');
test('售价仍为 5', () => assert.strictEqual(after.price, 5));
test('网盘链接 2 条', () => assert.strictEqual(after.pan.length, 2));
test('pwd 分别是 ts6e / kfve', () => {
  const pwds = after.pan.map(p => p.pwd).sort();
  assert.deepStrictEqual(pwds, ['kfve', 'ts6e']);
});
test('正文块链接标记为 content', () => {
  const content = after.pan.filter(p => p.source === 'content');
  assert.strictEqual(content.length, 1);
});
test('自购证明块链接不算正文', () => {
  const proof = after.pan.filter(p => p.source === 'proof');
  assert.strictEqual(proof.length, 1);
});
test('主售价块没有购买按钮时，不许拿别的块的按钮凑数', () => {
  const p = parseHtml('<div id="read_1">' +
    '<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>购买后可见</blockquote>' +
    '<h6 class="quote">此帖售价 5 SP币 ' +
      '<input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=otherfloor&verify=ccc\'"></h6>' +
    '</div>');
  assert.strictEqual(p.price, 3);
  assert.strictEqual(p.buyUrl, '');
  assert.strictEqual(p.hasBuyButton, false);
  assert.strictEqual(CORE.buyDecision(p, { on: true, maxPost: 99, maxDay: 0 }, 0).why, 'no-button');
});

function opPage(floors, tpcUid) {
  return '<!DOCTYPE html><html><body><table><tr>' +
    '<th id="td_tpc"><a href="/read.php?tid-1-uid-' + tpcUid + '.html">只看该作者</a>' +
    '<div id="read_tpc" class="f14"><div class="tpc_content">' + (floors[0] || '') + '</div></div></th>' +
    '</tr>' + floors.slice(1).map(function (f) {
      return '<tr><td class="author"><a href="/u.php?action-show-uid-' + f.uid + '.html">a</a></td>' +
        '<th id="td_' + f.pid + '"><div id="read_' + f.pid + '" class="f14"><div class="tpc_content">' +
        f.html + '</div></div></th></tr>';
    }).join('') + '</table></body></html>';
}

test('只看楼主：别人的低价块不参与选主块', () => {
  const html = opPage([
    '<h6 class="quote">此帖售价 5 SP币 <input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=opblock&verify=a\'"></h6>'
  ], 100).replace('</table>',
    '<tr><td class="author"><a href="/u.php?action-show-uid-200.html">b</a></td>' +
    '<th id="td_9"><div id="read_9" class="f14"><div class="tpc_content">' +
    '<h6 class="quote">此帖售价 2 SP币 <input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=otherguy&verify=b\'"></h6>' +
    '</div></div></th></tr></table>');
  const p = CORE.parsePostDocument(new JSDOM(html, { url: 'https://level-plus.net/read.php?tid-1.html' }).window.document,
    'https://level-plus.net/read.php?tid-1.html');
  assert.strictEqual(p.price, 5);
  assert.ok(/pid=opblock/.test(p.buyUrl), 'buyUrl=' + p.buyUrl);
  assert.strictEqual(p.opUid, '100');
});

test('主块没按钮：用主块片区的按钮（同价上下文）', () => {
  const html = opPage([
    '<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<div class="buybox"><input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=region&verify=c\'"></div>' +
    '<h6 class="quote">此帖售价 9 SP币</h6>'
  ], 100);
  const p = CORE.parsePostDocument(new JSDOM(html, { url: 'https://level-plus.net/read.php?tid-1.html' }).window.document,
    'https://level-plus.net/read.php?tid-1.html');
  assert.strictEqual(p.price, 3);
  assert.ok(/pid=region/.test(p.buyUrl), 'buyUrl=' + p.buyUrl);
});

test('主块没按钮：同价楼主块里的唯一按钮可用', () => {
  const html = opPage([
    '<h6 class="quote">此帖售价 3 SP币</h6>'
  ], 100).replace('</table>',
    '<tr><td class="author"><a href="/u.php?action-show-uid-100.html">a</a></td>' +
    '<th id="td_8"><div id="read_8" class="f14"><div class="tpc_content">' +
    '<h6 class="quote">此帖售价 3 SP币 <input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=sameprice&verify=d\'"></h6>' +
    '</div></div></th></tr></table>');
  const p = CORE.parsePostDocument(new JSDOM(html, { url: 'https://level-plus.net/read.php?tid-1.html' }).window.document,
    'https://level-plus.net/read.php?tid-1.html');
  assert.ok(/pid=sameprice/.test(p.buyUrl), 'buyUrl=' + p.buyUrl);
});

test('实页样本：自购证明块在前、真售价块在后，只取后者', () => {
  const url = 'https://level-plus.net/read.php?tid-3020796.html';
  const doc = load('tests/fixtures/post-twobuy.html', url);
  const p = CORE.parsePostDocument(doc, url);
  assert.strictEqual(p.price, 3);
  assert.strictEqual(p.hasBuyButton, true);
  assert.ok(/pid=37826282/.test(p.buyUrl), 'buyUrl=' + p.buyUrl);
  assert.ok(!/pid=tpc/.test(p.buyUrl), '不能拿自购证明块的购买按钮');
  const proof = CORE.collectBlocks(doc).filter(b => b.proof)[0];
  assert.ok(proof, '应能识别出自购证明块');
  assert.ok(/pid=tpc/.test(proof.buyUrl), '自购证明块的按钮是 pid=tpc');
});

test('两个购买按钮时只认主售价块那个（不能拿自购证明的下单）', () => {
  const p = parseHtml('<div id="read_1">' +
    '<h6 class="quote">此帖售价 999999999 SP币 ' +
      '<input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=prooffloor&verify=aaa\'"></h6>' +
    '<blockquote>https://pan.baidu.com/s/1ProofOne</blockquote>' +
    '<h6 class="quote">此帖售价 3 SP币 ' +
      '<input type="button" value="购买" onclick="location.href=\'job.php?action=buytopic&tid=1&pid=realfoor&verify=bbb\'"></h6>' +
    '<blockquote>https://pan.baidu.com/s/1RealOne</blockquote>' +
    '</div>');
  assert.strictEqual(p.price, 3);
  assert.ok(/pid=realfoor/.test(p.buyUrl), 'buyUrl=' + p.buyUrl);
  assert.ok(!/pid=prooffloor/.test(p.buyUrl), '不能拿自购证明的购买按钮');
  assert.strictEqual(p.hasBuyButton, true);
});

test('自购证明块没挂 blockquote 时，loose 扫到的链接也判成 proof', () => {
  // 实页上「自购证明」那片经常只是 h6 + 一段纯文本，没有 blockquote；
  // 这种链接会掉进全文 loose 扫描，必须靠 regionText 兜底认出来
  const p = parseHtml('<div id="read_1">' +
    '<h6 class="quote">此帖售价 5 SP币</h6>' +
    '<blockquote>链接：<a href="https://pan.baidu.com/s/1GoodGood">点我</a> 提取码：ab12</blockquote>' +
    '<h6 class="quote">此帖售价 999999999 SP币</h6>' +
    '<span>自购证明：https://pan.baidu.com/s/1ProofOnly</span>' +
    '</div>');
  const t = CORE.buildTask(p, CORE.emptyTask('1'));
  assert.strictEqual(p.pan.filter(x => x.source === 'proof').length, 1);
  assert.strictEqual(t.pan.length, 1);
  assert.strictEqual(t.pan[0].surl, '1GoodGood');
});
test('提取码包含 ts6e', () => {
  assert.ok(after.codes.some(c => c.code === 'ts6e'));
});
test('购买后 purchased=true', () => assert.strictEqual(after.purchased, true));
test('购买后无购买按钮', () => assert.strictEqual(after.hasBuyButton, false));

console.log('\n[5] 列表页解析');
const listHtml = [
  '<!DOCTYPE html><html><body><table class="table">',
  '<tr><td class="subject"><a href="/read.php?tid-111.html">[自购][RJ01018458][3.2G][度盘] 标题甲</a></td></tr>',
  '<tr><td class="subject"><a href="/read.php?tid-222.html">RJ01334414 [6.5G] 标题乙</a></td></tr>',
  '<tr><td class="subject"><a href="/read.php?tid-111.html">重复的 tid</a></td></tr>',
  '</table></body></html>'
].join('');
const listDoc = new JSDOM(listHtml, { url: 'https://www.level-plus.net/index.php?fid-100.html' }).window.document;
const items = CORE.parseListDocument(listDoc);
test('列表项 2 条（tid 去重）', () => assert.strictEqual(items.length, 2));
test('列表项提取 RJ', () => {
  assert.deepStrictEqual(items.map(i => i.rj[0]).sort(), ['RJ01018458', 'RJ01334414']);
});
test('列表项提取体积', () => {
  assert.deepStrictEqual(items.map(i => i.size).sort(), ['3.2G', '6.5G']);
});

console.log('\n[6] 清单与导出');
test('buildTask 状态流转', () => {
  const t = CORE.buildTask(before, CORE.emptyTask('3020444'));
  assert.strictEqual(t.tid, '3020444');
  assert.strictEqual(t.price, 5);
  assert.strictEqual(t.status, 'priced');
  const t2 = CORE.buildTask(after, t);
  assert.strictEqual(t2.status, 'ready');
  // 只有购买内容里的那 1 条；自购证明块的链接不能落进任务
  assert.strictEqual(t2.pan.length, 1);
  assert.strictEqual(t2.pan.filter(p => p.source === 'proof').length, 0);
  assert.strictEqual(t2.codes.filter(c => c.source === 'proof').length, 0);
  assert.strictEqual(t2.proofBlocks, 1);
});
test('buildTask：页面拿到了但没售价/网盘 → parsed（不是 queued）', () => {
  const t = CORE.buildTask(
    { tid: '9', url: 'u', title: '', rj: [], price: 0, size: '', pan: [], codes: [] },
    CORE.emptyTask('9'));
  assert.strictEqual(t.status, 'parsed');
  assert.strictEqual(CORE.emptyTask('9').status, 'queued');
});
test('mergeTask 按 tid 覆盖而非追加', () => {  const a = CORE.buildTask(before, CORE.emptyTask('1'));
  const list = CORE.mergeTask([], a);
  const b = CORE.buildTask(after, a);
  const list2 = CORE.mergeTask(list, b);
  assert.strictEqual(list2.length, 1);
  assert.strictEqual(list2[0].pan.length, 1);
});
test('toCsv 带 BOM、转义引号与逗号', () => {
  const csv = CORE.toCsv([{
    tid: '1', title: 'a,b"c', rj: ['RJ01018458'], price: 5, size: '3G',
    pan: [{ url: 'https://pan.baidu.com/s/x?pwd=ab12', pwd: 'ab12' }],
    codes: [{ code: 'ab12', kind: 'pwd' }], status: 'ready', url: 'u',
    addedAt: 1700000000000, updatedAt: 1700000000000
  }]);
  assert.strictEqual(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.indexOf('"a,b""c"') > 0);
  assert.ok(csv.indexOf('ab12') > 0);
});
test('toJson 结构完整', () => {
  const j = JSON.parse(CORE.toJson([{ tid: '1' }]));
  assert.strictEqual(j.tasks.length, 1);
  assert.ok(j.exportedAt);
});

console.log('\n[7] 链接 / 提取码边界');

function parseHtml(inner, url) {
  const u = url || 'https://www.level-plus.net/read.php?tid-999.html';
  const html = '<!DOCTYPE html><html><body><div class="tpc_content">' + inner + '</div></body></html>';
  return CORE.parsePostDocument(new JSDOM(html, { url: u }).window.document, u);
}

test('blockquote 内 <a href> 链接文字非 URL 也能解析出 pan+pwd', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 5 SP币</h6>' +
    '<blockquote class="blockquote">链接：<a href="https://pan.baidu.com/s/1HrefOnly?pwd=zz99">点我</a></blockquote>');
  assert.strictEqual(p.pan.length, 1);
  assert.strictEqual(p.pan[0].surl, '1HrefOnly');
  assert.strictEqual(p.pan[0].pwd, 'zz99');
});

test('同一 h6 的两个 blockquote（extraBq）链接都出', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6>' +
    '<blockquote>一 <a href="https://pan.baidu.com/s/1BqOne?pwd=aa11">点我</a></blockquote>' +
    '<blockquote>二 <a href="https://pan.baidu.com/s/1BqTwo?pwd=bb22">下载</a></blockquote>');
  assert.deepStrictEqual(p.pan.map(x => x.surl).sort(), ['1BqOne', '1BqTwo']);
  assert.deepStrictEqual(p.pan.map(x => x.pwd).sort(), ['aa11', 'bb22']);
});

test('blockquote 外、tpc 内的 <a href> 标为 loose', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6>' +
    '<p>说明 <a href="https://pan.baidu.com/s/1Loose">下载</a></p>');
  const loose = p.pan.filter(x => x.source === 'loose');
  assert.strictEqual(loose.length, 1);
  assert.strictEqual(loose[0].surl, '1Loose');
});

test('提取码跨行（换行）→ keyword', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6><blockquote>提取码：<br>zz99</blockquote>');
  const c = p.codes.filter(x => x.code.toLowerCase() === 'zz99');
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].kind, 'keyword');
});

test('解压码带连字符：解压码 ab-12 → keyword', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6><blockquote>解压码 ab-12</blockquote>');
  const c = p.codes.filter(x => x.code === 'ab-12');
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].kind, 'keyword');
});

test('回归：网盘 URL 不会被当成裸码', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6><blockquote>https://pan.baidu.com/s/1abc</blockquote>');
  assert.deepStrictEqual(p.codes.map(x => x.code), []);
  assert.deepStrictEqual(CORE.extractCodes('https://pan.baidu.com/s/1abc').map(x => x.code), []);
});

test('出售区裸 4 位数字码（0721）：识别成码并补成网盘 pwd', () => {
  // 实页形态：网盘链接在楼主正文里（h6 之前），0721 在 h6 后面的 blockquote 里
  const p = parseHtml('<p><a href="https://pan.baidu.com/s/1RvlgMhnocX38blnjnAMPRA">网盘</a></p>' +
    '<h6>此帖售价 1 SP币</h6>' +
    '<blockquote class="blockquote jumbotron">0721</blockquote>');
  const c = p.codes.filter(x => x.code === '0721')[0];
  assert.ok(c, '0721 应进 codes');
  assert.ok(!c.unzip);
  assert.strictEqual(p.pan.length, 1);
  assert.strictEqual(p.pan[0].pwd, '0721');
});

test('「密码」按压缩包密码记录（unzip），「提取码」按网盘码记录', () => {
  const unz = CORE.extractCodes('密码RJ01766549');
  assert.strictEqual(unz.length, 1);
  assert.strictEqual(unz[0].code, 'RJ01766549');
  assert.strictEqual(unz[0].unzip, true);
  const pwd = CORE.extractCodes('提取码: zz99');
  assert.strictEqual(pwd[0].code, 'zz99');
  assert.ok(!pwd[0].unzip);
});

test('正文里的普通数字（506）不会被当码', () => {
  assert.deepStrictEqual(CORE.extractCodes('此帖售价 1 SP币,已有 506 人购买').map(c => c.code), []);
});

test('extractCodes bare:false 只跑关键词，不做裸行兜底', () => {
  assert.deepStrictEqual(CORE.extractCodes('说明\n7x9q', { bare: false }), []);
  assert.deepStrictEqual(CORE.extractCodes('说明\n7x9q').map(x => x.code), ['7x9q']);
});

console.log('\n[8] 网盘 / 提取码写法覆盖（2026-12-03 补）');

test('share/init?surl= 形式能还原成 /s/<surl>', () => {
  const p = CORE.extractPan('https://pan.baidu.com/share/init?surl=1InitAbc&pwd=xy12');
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].surl, '1InitAbc');
  assert.strictEqual(p[0].pwd, 'xy12');
  assert.strictEqual(p[0].url, 'https://pan.baidu.com/s/1InitAbc?pwd=xy12');
});

test('pwd 不在第一个 query 参数也能抓', () => {
  const p = CORE.extractPan('https://pan.baidu.com/s/1MidQuery?from=share&pwd=cd34&x=1');
  assert.strictEqual(p[0].pwd, 'cd34');
});

test('#list/path 尾巴不污染 surl', () => {
  const p = CORE.extractPan('https://pan.baidu.com/s/1HashTail#list/path=%2F');
  assert.strictEqual(p[0].surl, '1HashTail');
  assert.strictEqual(p[0].pwd, '');
});

test('无协议头 / 协议相对都能抓', () => {
  const a = CORE.extractPan('pan.baidu.com/s/1NoProto');
  const b = CORE.extractPan('//pan.baidu.com/s/1ProtoRel?pwd=ef56');
  assert.strictEqual(a[0].surl, '1NoProto');
  assert.strictEqual(b[0].surl, '1ProtoRel');
  assert.strictEqual(b[0].pwd, 'ef56');
});

test('中文标点紧跟链接时 surl 仍干净', () => {
  const p = CORE.extractPan('看这个 pan.baidu.com/s/1CnEnd，提取码：gh78');
  assert.strictEqual(p[0].surl, '1CnEnd');
  assert.strictEqual(p[0].pwd, '');
});

test('全角冒号 + 连字符提取码', () => {
  assert.deepStrictEqual(CORE.extractCodes('提取码：ab-12').map(x => x.code), ['ab-12']);
});

test('「提取码是 xxxx」也能抓', () => {
  assert.deepStrictEqual(CORE.extractCodes('提取码是 ab12').map(x => x.code), ['ab12']);
  assert.deepStrictEqual(CORE.extractCodes('解压密码是abcd').map(x => x.code), ['abcd']);
});

test('链接与提取码分行：唯一候选补进 pan.pwd', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6>' +
    '<blockquote>链接：<a href="https://pan.baidu.com/s/1Attach">点我</a><br>提取码：mn45</blockquote>');
  assert.strictEqual(p.pan.length, 1);
  assert.strictEqual(p.pan[0].pwd, 'mn45');
});

test('解压码不会被当成网盘提取码', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6>' +
    '<blockquote>链接：<a href="https://pan.baidu.com/s/1UnzipOnly">点我</a><br>解压码：pq67</blockquote>');
  assert.strictEqual(p.pan[0].pwd, '');
});

test('多条链接 + 唯一提取码：自动共享补进每条链接的 pwd', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6>' +
    '<blockquote><a href="https://pan.baidu.com/s/1ManyA">A</a> ' +
    '<a href="https://pan.baidu.com/s/1ManyB">B</a><br>提取码：rs89</blockquote>');
  assert.strictEqual(p.pan.length, 2);
  assert.ok(p.pan.every(x => x.pwd === 'rs89'), JSON.stringify(p.pan));
  assert.ok(p.pan.every(x => /\?pwd=rs89$/.test(x.url)), JSON.stringify(p.pan));
});

test('正文公开两条链接（本体+特典）+ 购买块内唯一提取码：两条都自动补 pwd', () => {
  const p = parseHtml('<p>本体：<a href="https://pan.baidu.com/s/1MainOne">度盘</a><br>' +
    '特典：<a href="https://pan.baidu.com/s/1BonusTwo">度盘</a></p>' +
    '<h6>此帖售价 3 SP币</h6>' +
    '<blockquote>0721</blockquote>');
  assert.strictEqual(p.pan.length, 2);
  assert.ok(p.pan.every(x => x.pwd === '0721'), JSON.stringify(p.pan));
  assert.ok(p.pan.every(x => /\?pwd=0721$/.test(x.url)), JSON.stringify(p.pan));
});

test('正文公开两条链接 + 购买块多个提取码：不硬改 URL，挂 pwdCands 供自动组合尝试', () => {
  const p = parseHtml('<p>本体：https://pan.baidu.com/s/1ComboA<br>' +
    '特典：https://pan.baidu.com/s/1ComboB</p>' +
    '<h6>此帖售价 3 SP币</h6>' +
    '<blockquote>提取码：aa11<br>提取码：bb22</blockquote>');
  assert.strictEqual(p.pan.length, 2);
  assert.ok(p.pan.every(x => !x.pwd), JSON.stringify(p.pan));
  assert.deepStrictEqual(p.pan[0].pwdCands, ['aa11', 'bb22']);
  assert.deepStrictEqual(p.pan[1].pwdCands, ['aa11', 'bb22']);
});

test('自购证明块的提取码不会混入正文链接的 pwd 或 pwdCands', () => {
  const p = parseHtml('<p>本体：https://pan.baidu.com/s/1NoCodeLink</p>' +
    '<h6>此帖售价 3 SP币</h6><blockquote>无码说明</blockquote>' +
    '<h6>此帖售价 999999999 SP币</h6><blockquote>自购证明 提取码：zz88</blockquote>');
  const main = p.pan.filter(x => x.surl === '1NoCodeLink')[0];
  assert.strictEqual(main.pwd, '');
  assert.ok(!main.pwdCands || main.pwdCands.length === 0, JSON.stringify(main));
});

test('pwdCandidatesFor：无非解压码时可兜底购买块 4 位密码', () => {
  const cands = CORE.pwdCandidatesFor(
    { surl: '1X', pwd: '' },
    [{ code: 'ab12', unzip: true, source: 'content' }, { code: 'longunzippass', unzip: true, source: 'content' }],
    [{ surl: '1X', pwd: '' }],
    true
  );
  assert.deepStrictEqual(cands, ['ab12']);
});

test('没有 h6 时用正文「售价 N SP」兜底', () => {
  const p = parseHtml('<p>此帖售价 5 SP币，已有 438 人购买</p>');
  assert.strictEqual(p.price, 5);
});

test('售卖块落在 .tpc_content 外、同一 #postmessage_ 内也能解析', () => {
  const html = '<!DOCTYPE html><html><body><div id="postmessage_42">' +
    '<div class="tpc_content">原帖 <a href="https://www.dlsite.com/maniax/work/=/product_id/RJ01722626.html">link</a></div>' +
    '<h6 class="quote">此帖售价 5 SP币，已有 438 人购买</h6>' +
    '<blockquote class="blockquote">链接: <a href="https://pan.baidu.com/s/1z6qq0X1wWH6OysEt_LhsMg?pwd=ha4n">点我</a></blockquote>' +
    '</div></body></html>';
  const u = 'https://www.level-plus.net/read.php?tid-42.html';
  const doc = new JSDOM(html, { url: u }).window.document;
  const p = CORE.parsePostDocument(doc, u);
  assert.strictEqual(p.pan.length, 1);
  assert.strictEqual(p.pan[0].pwd, 'ha4n');
  assert.strictEqual(p.price, 5);
});

test('同一行「链接 … 提取码」按行配对（多链接多码）', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6><blockquote>' +
    '链接: https://pan.baidu.com/s/1LineA 提取码: ab12<br>' +
    '链接: https://pan.baidu.com/s/1LineB 提取码: cd34</blockquote>');
  const map = {};
  p.pan.forEach(x => { map[x.surl] = x.pwd; });
  assert.deepStrictEqual(map, { '1LineA': 'ab12', '1LineB': 'cd34' });
});

test('「解压密码」不会被按行配成网盘提取码', () => {
  const p = parseHtml('<h6>此帖售价 5 SP币</h6><blockquote>' +
    '链接: https://pan.baidu.com/s/1UnzA 解压密码: zz99</blockquote>');
  assert.strictEqual(p.pan[0].pwd, '');
});

function fullDoc(inner, title, tid) {
  const html = '<!DOCTYPE html><html><head><title>' + (title || '') + '</title></head><body>' + inner + '</body></html>';
  const u = 'https://www.level-plus.net/read.php?tid-' + (tid || 7000) + '.html';
  return CORE.parsePostDocument(new JSDOM(html, { url: u }).window.document, u);
}

test('RJ 只取标题：正文/回复里的 RJ 不采', () => {
  const p = fullDoc(
    '<div id="read_1"><div class="tpc_content">RJ01111111 RJ02222222 正文</div></div>',
    '[自购][RJ01766549] 标题', 7001);
  assert.deepStrictEqual(p.rj, ['RJ01766549']);
});

test('标题没有 RJ 时才退回楼主首帖正文', () => {
  const p = fullDoc(
    '<div id="read_1"><div class="tpc_content">RJ03333333</div></div>' +
    '<div id="read_2"><div class="tpc_content">回复 RJ04444444</div></div>',
    '没有编号的标题', 7002);
  assert.deepStrictEqual(p.rj, ['RJ03333333']);
});

test('62 楼场景：tpc0 无 h6/bq，售卖块在后面的 div#read_ 里也能解析', () => {
  const p = fullDoc(
    '<div class="tpc_content">某楼回复文字</div>' +
    '<div id="read_9"><h6 class="quote">此帖售价 5 SP币，已有 660 人购买</h6>' +
    '<blockquote>链接: https://pan.baidu.com/s/1RealBlock?pwd=bcwm 提取码: bcwm<br>' +
    '<blockquote>链接: https://pan.baidu.com/s/1Second?pwd=6nr7</blockquote></blockquote></div>',
    '[自购][RJ01770840] 标题', 7003);
  assert.strictEqual(p.price, 5);
  assert.deepStrictEqual(p.rj, ['RJ01770840']);
  const surls = p.pan.map(x => x.surl).sort();
  assert.deepStrictEqual(surls, ['1RealBlock', '1Second']);
});

test('别的楼里的「自购证明」块不认领、不进 pan', () => {
  const p = fullDoc(
    '<div id="read_1"><h6 class="quote">此帖售价 5 SP币</h6>' +
    '<blockquote>链接: https://pan.baidu.com/s/1OpReal 提取码: aa11</blockquote></div>' +
    '<div id="read_2"><h6 class="quote">此帖售价 999999999 SP币</h6>' +
    '<blockquote>自购证明 https://pan.baidu.com/s/1ProofX</blockquote></div>',
    '[自购][RJ01000001] 标题', 7004);
  assert.strictEqual(p.price, 5);
  assert.deepStrictEqual(p.pan.map(x => x.surl), ['1OpReal']);
  assert.strictEqual(p.pan[0].pwd, 'aa11');
  assert.strictEqual(p.proofBlocks, 0);
});

test('blockquote 不跨楼认领到前面楼的 h6', () => {
  const p = fullDoc(
    '<div id="read_1"><h6 class="quote">此帖售价 5 SP币</h6></div>' +
    '<div id="read_2"><blockquote>链接: https://pan.baidu.com/s/1FromReply</blockquote></div>',
    '[自购][RJ01000002] 标题', 7005);
  assert.strictEqual(p.price, 5);
  assert.deepStrictEqual(p.pan, []);
});

test('楼主帖被拆成 read_tpc + 购买内容 div（同在 td_tpc）：售价与网盘都要出', () => {
  const url = 'https://www.level-plus.net/read.php?tid-3020356.html';
  const html = `<!DOCTYPE html><html><body>
<table class="js-post"><tbody>
<tr class="tr1"><th id="td_tpc" class="r_one">
  <div class="tpc_content"><div id="read_tpc" class="f14">
    <a href="https://pan.baidu.com/s/1OpTop">https://pan.baidu.com/s/1OpTop</a><br>30天有效
    <h6 class="quote jumbotron"><span class="s3">此帖售价 3 SP币,已有 506 人购买</span><input type="button" value="购买"></h6>
    <blockquote class="blockquote">购买后可见</blockquote>
  </div></div>
  <div id="read_37822509" class="f14">
    <h6 class="quote jumbotron"><span class="s3">此帖售价 3 SP币</span></h6>
    <blockquote class="blockquote">通过网盘分享的文件： RJ01766549_2
      链接: https://pan.baidu.com/s/1MD_UIArTdzGPCRgwtrRy1Q?pwd=zwn9
      密码RJ01766549</blockquote>
  </div>
</th></tr>
<tr class="tr1"><td class="r_one"><div class="tpc_content"><div id="read_999" class="f14">
  <blockquote class="blockquote">引用 链接: https://pan.baidu.com/s/1ReplyNo?pwd=aaaa</blockquote>
</div></div></td></tr>
</tbody></table></body></html>`;
  const p = CORE.parsePostDocument(new JSDOM(html, { url }).window.document, url);
  assert.strictEqual(p.price, 3);
  assert.strictEqual(p.purchased, true);
  const main = p.pan.filter(x => x.surl === '1MD_UIArTdzGPCRgwtrRy1Q')[0];
  assert.ok(main, '购买内容里的网盘链接应解析出来');
  assert.strictEqual(main.pwd, 'zwn9');
  assert.deepStrictEqual(p.pan.filter(x => x.surl === '1ReplyNo'), []);
});

test('实页结构：价格 0 的 h6 在楼主格，付费块在下一个楼层的独立 th#td_<pid>', () => {
  // 复刻 tid=3020356 的骨架：每个楼层是独立 div.t5.t2 > table.js-post > th#td_<pid>，
  // 楼主格里的售价 h6 是 0 SP 的占位块（购买按钮挂在它上面），
  // 真正的 3 SP 付费块和网盘 blockquote 在同作者的下一个楼层，不在 #td_tpc 里。
  const url = 'https://www.level-plus.net/read.php?tid-900000.html';
  const html = `<!DOCTYPE html><html><head><title>[自购][RJ01000000] 标题</title></head><body>
<form>
<div class="t5 t2"><table class="js-post"><tbody>
  <tr class="tr1">
    <th class="r_two"><div class="user-pic"><br></div></th>
    <th id="td_tpc" class="r_one">
      <div class="tiptop"><span class="fl"><a class="s3">楼主</a></span></div>
      <div class="c"></div>
      <div class="h1 fl"><h1 id="subject_tpc" class="fl"><a class="rj-code">RJ01000000</a></h1></div>
      <div class="c"></div>
      <div class="tpc_content">
        <div id="p_tpc" class="c"></div>
        <div id="read_tpc" class="f14">
          <a href="https://pan.baidu.com/s/1Freeview">https://pan.baidu.com/s/1Freeview</a><br><br>
          <h6 class="quote jumbotron"><span class="s3">此帖售价 0 SP币,已有 1 人购买</span>
            <input type="button" value="购买" data-tech="job.php?action=buytopic&amp;tid=900000&amp;pid=tpc&amp;verify=abc"></h6>
          <blockquote class="blockquote">购买后可见</blockquote>
        </div>
      </div>
    </th>
  </tr>
  <tr class="tr1 r_one"><th><div class="tpc_content"><div id="mark_tpc" class="tips tal"></div></div></th></tr>
</tbody></table></div>
<div class="t5 t2"><table class="js-post"><tbody>
  <tr class="tr1">
    <th class="r_two"><div class="user-pic"><br></div></th>
    <th id="td_900002" class="r_one">
      <div class="tiptop"><span class="fl"><a class="s3">楼主</a></span></div>
      <div class="c"></div>
      <span id="subject_900002"></span>
      <div class="c"></div>
      <div class="tpc_content">
        <div id="p_900002" class="c"></div>
        <div id="read_900002" class="f14">
          <a href="https://pan.baidu.com/s/1Dummy?pwd=zz99">https://pan.baidu.com/s/1Dummy?pwd=zz99</a><br><br>
          <h6 class="quote jumbotron"><span class="s3">此帖售价 3 SP币,已有 506 人购买</span></h6>
          <blockquote class="blockquote jumbotron">链接: https://pan.baidu.com/s/1Dummy?pwd=zz99 提取码: zz99<br>密码RJ01000000</blockquote>
        </div>
      </div>
    </th>
  </tr>
  <tr class="tr1 r_one"><th><div class="tpc_content"><div id="w_900002" class="c"></div></div></th></tr>
</tbody></table></div>
</form></body></html>`;
  const p = CORE.parsePostDocument(new JSDOM(html, { url }).window.document, url);
  assert.strictEqual(p.price, 3);
  assert.strictEqual(p.dbgMainPrice, 3);
  assert.strictEqual(p.proofBlocks, 0);
  assert.strictEqual(p.purchased, true);
  assert.deepStrictEqual(p.pan.map(x => x.surl), ['1Dummy']);
  assert.strictEqual(p.pan[0].pwd, 'zz99');
  assert.deepStrictEqual(p.rj, ['RJ01000000']);
  assert.ok(p.codes.some(c => c.code === 'zz99'));
});


console.log('\n[9] 可配置正则规则');
test('默认规则 = 原行为', () => {
  assert.deepStrictEqual(CORE.extractRJ('RJ01018458 rj01018459'), ['RJ01018458', 'RJ01018459']);
  assert.strictEqual(CORE.parsePrice('此帖售价 1,200 SP币'), 1200);
});

test('改 RJ 规则后按新规则抓', () => {
  const errs = CORE.applyRules({ rj: { on: true, re: 'DL\\d{5}' } });
  assert.deepStrictEqual(errs, []);
  assert.deepStrictEqual(CORE.extractRJ('RJ01018458 DL12345'), ['DL12345']);
});

test('关掉售价规则后解析不出价', () => {
  CORE.applyRules({ price: { on: false } });
  assert.strictEqual(CORE.parsePrice('此帖售价 5 SP币'), 0);
});

test('网盘规则可换', () => {
  CORE.applyRules({ pan: { on: true, re: 'pan\\.baidu\\.com\\/s\\/[A-Za-z0-9]+' } });
  assert.strictEqual(CORE.extractPan('https://pan.baidu.com/s/1AbC').length, 1);
});

test('提取码 / 解压码规则可分开改', () => {
  CORE.applyRules({ pwd: { on: true, re: '口令\\s*([A-Za-z0-9]{4})' }, unzip: { on: false } });
  const codes = CORE.extractCodes('口令 ab12 解压码 zz99', { bare: false });
  assert.deepStrictEqual(codes.map(c => c.code), ['ab12']);
  assert.ok(!codes.some(c => c.unzip));
});

test('自购证明关键词可改', () => {
  CORE.applyRules({ proof: { on: true, re: '购买凭证' } });
  const p = CORE.parsePostDocument(new JSDOM(
    '<div id="read_1"><h6 class="quote">此帖售价 5 SP币</h6>' +
    '<blockquote><a href="https://pan.baidu.com/s/1GoodOne">x</a></blockquote>' +
    '<div>购买凭证</div>' +
    '<h6 class="quote">此帖售价 0 SP币</h6>' +
    '<span>https://pan.baidu.com/s/1ProofTwo</span></div>',
    { url: 'https://www.level-plus.net/read.php?tid-1.html' }).window.document,
    'https://www.level-plus.net/read.php?tid-1.html');
  const t = CORE.buildTask(p, CORE.emptyTask('1'));
  assert.strictEqual(t.pan.length, 1);
  assert.strictEqual(t.pan[0].surl, '1GoodOne');
});

test('写坏的正则：只回退这一条，不炸', () => {
  const errs = CORE.applyRules({ rj: { on: true, re: 'RJ(' } });
  assert.strictEqual(errs.length, 1);
  assert.strictEqual(errs[0].key, 'rj');
  assert.deepStrictEqual(CORE.extractRJ('RJ01018458'), ['RJ01018458']);
});

// 后面的用例回到默认规则
CORE.applyRules(CORE.defaultRules);

console.log('\n[10] 自动购买门槛（只判断不发请求）');
const buyParsed = { hasBuyButton: true, purchased: false, price: 30 };
test('开关关着 → off', () => assert.strictEqual(CORE.buyDecision(buyParsed, { on: false }, 0).why, 'off'));
test('没有购买按钮 → no-button', () => {
  assert.strictEqual(CORE.buyDecision({ hasBuyButton: false, price: 5 }, { on: true }, 0).why, 'no-button');
});
test('已买到 → bought', () => {
  assert.strictEqual(CORE.buyDecision({ hasBuyButton: true, purchased: true, price: 5 }, { on: true }, 0).why, 'bought');
});
test('超单帖上限 → over-post', () => {
  assert.strictEqual(CORE.buyDecision(buyParsed, { on: true, maxPost: 10, maxDay: 0 }, 0).why, 'over-post');
});
test('超每日上限 → over-day', () => {
  assert.strictEqual(CORE.buyDecision(buyParsed, { on: true, maxPost: 100, maxDay: 40 }, 20).why, 'over-day');
});
test('都在上限内 → ok', () => {
  assert.strictEqual(CORE.buyDecision(buyParsed, { on: true, maxPost: 100, maxDay: 100 }, 20).why, 'ok');
});
test('上限 0 视为不限制', () => {
  assert.strictEqual(CORE.buyDecision(buyParsed, { on: true, maxPost: 0, maxDay: 0 }, 9999).why, 'ok');
});

console.log('\n[11] 排除网盘链接：按链接前面的标签判定');
test('MP3 标签的链接标 excluded，原档不标', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>MP3：https://pan.baidu.com/s/1Mp3One<br>' +
    '原档：https://pan.baidu.com/s/1OrigOne</blockquote>');
  const bySurl = {};
  p.pan.forEach(x => { bySurl[x.surl] = x; });
  assert.strictEqual(bySurl['1Mp3One'].excluded, true);
  assert.strictEqual(bySurl['1OrigOne'].excluded, false);
});

test('「原档+MP3」这种混合标签按保留处理（宁可多推）', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>原档+MP3：https://pan.baidu.com/s/1MixedOne</blockquote>');
  assert.strictEqual(p.pan[0].excluded, false);
  assert.ok(/原档/.test(p.pan[0].label));
});

test('同一链接出现多行时，任一行带保留词就不排除', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>MP3：https://pan.baidu.com/s/1MultiLine<br>' +
    '原档：https://pan.baidu.com/s/1MultiLine</blockquote>');
  assert.strictEqual(p.pan[0].excluded, false);
});

test('「包含省流、包含MP3」不算排除（是在说里面带了什么）', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>下载（包含省流、包含MP3）：https://pan.baidu.com/s/1Bundle</blockquote>');
  assert.strictEqual(p.pan[0].excluded, false);
});

test('光写「MP3：」没有包含词 → 仍然排除', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>MP3：https://pan.baidu.com/s/1OnlyMp3</blockquote>');
  assert.strictEqual(p.pan[0].excluded, true);
});

test('排除规则可改：关掉后 MP3 不再 excluded', () => {
  CORE.applyRules({ excludePan: { on: false } });
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>MP3：https://pan.baidu.com/s/1Mp3Two</blockquote>');
  assert.strictEqual(p.pan[0].excluded, false);
  CORE.applyRules(CORE.defaultRules);
});

test('关掉保留优先（keepPan）时，排除规则（excludePan）仍独立生效', () => {
  CORE.applyRules({ keepPan: { on: false } });
  const p = parseHtml('<h6 class="quote">此帖售价 3 SP币</h6>' +
    '<blockquote>MP3：https://pan.baidu.com/s/1Mp3NoKeep<br>' +
    '原档+MP3：https://pan.baidu.com/s/1MixNoKeep</blockquote>');
  const bySurl = {};
  p.pan.forEach(x => { bySurl[x.surl] = x; });
  assert.strictEqual(bySurl['1Mp3NoKeep'].excluded, true);
  assert.strictEqual(bySurl['1MixNoKeep'].excluded, true);
  CORE.applyRules(CORE.defaultRules);
});

console.log('\n[12] 0.11.6：跨楼层网盘兜底 + 带空格解压码');
test('1F 公开网盘链接 + B1F 楼主放付费解压码：同时捞出 1F 网盘与 B1F 售价/解压码', () => {
  const html = opPage([
    '<p>自购证明：</p><p>通过网盘分享的文件：261206<br>' +
    '链接：https://pan.baidu.com/s/1zIzpMYmBKUannXXVm6wskw?pwd=9ves 提取码: 9ves<br>' +
    '分卷压缩 改后缀为RJxxx.zip.001</p>',
    {
      uid: 100, pid: 9901,
      html: '<h6 class="quote">此帖售价 3 SP币,已有 382 人购买</h6>' +
        '<blockquote class="blockquote">解压码: KSKBL ZDJD</blockquote>'
    }
  ], 100);
  const url = 'https://level-plus.net/read.php?tid-3029999.html';
  const p = CORE.parsePostDocument(new JSDOM(html, { url }).window.document, url);
  assert.strictEqual(p.price, 3);
  assert.strictEqual(p.pan.length, 1, JSON.stringify(p.pan));
  assert.strictEqual(p.pan[0].surl, '1zIzpMYmBKUannXXVm6wskw');
  assert.strictEqual(p.pan[0].pwd, '9ves');
  const unz = p.codes.filter(c => c.unzip);
  assert.strictEqual(unz.length, 1, JSON.stringify(p.codes));
  assert.strictEqual(unz[0].code, 'KSKBL ZDJD');
});

test('1F 放付费解压码 + B1F 同楼主回帖放网盘链接：补扫楼主其他楼层捞出链接', () => {
  const html = opPage([
    '<h6 class="quote">此帖售价 3 SP币</h6><blockquote>解压码: pass1234</blockquote>',
    {
      uid: 100, pid: 9902,
      html: '<p>补链：https://pan.baidu.com/s/1FloorTwoPan 提取码: ab12</p>'
    },
    {
      uid: 200, pid: 9903,
      html: '<p>路人回复：https://pan.baidu.com/s/1StrangerPan</p>'
    }
  ], 100);
  const url = 'https://level-plus.net/read.php?tid-3029998.html';
  const p = CORE.parsePostDocument(new JSDOM(html, { url }).window.document, url);
  assert.strictEqual(p.price, 3);
  assert.deepStrictEqual(p.pan.map(x => x.surl), ['1FloorTwoPan']);
  assert.strictEqual(p.pan[0].pwd, 'ab12');
});

test('带空格解压码完整提取，且不被后续中文说明或提取码污染', () => {
  const a = CORE.extractCodes('解压码: KSKBL ZDJD', { bare: false });
  assert.strictEqual(a[0].code, 'KSKBL ZDJD');
  assert.strictEqual(a[0].unzip, true);
  const b = CORE.extractCodes('解压码: ab12 提取码: cd34', { bare: false });
  assert.strictEqual(b.filter(x => x.unzip)[0].code, 'ab12');
  assert.strictEqual(b.filter(x => !x.unzip)[0].code, 'cd34');
});

console.log('\n[13] 0.11.7：测试链接默认排除 + share/init surl 归一去重');
test('购买块外「测试链接」标 excluded，购买块内正式链接保留', () => {
  const p = parseHtml(
    '<p>测试链接: <a href="https://pan.baidu.com/s/1F8NF-vkl2ypt_sLIIViQAg">https://pan.baidu.com/s/1F8NF-vkl2ypt_sLIIViQAg</a></p>' +
    '<h6 class="quote">此帖售价 2 SP币,已有 126 人购买</h6>' +
    '<blockquote>链接: https://pan.baidu.com/s/15NDJ798EjYT186MKYY9ERg?pwd=peko 提取码: peko<br>解压密码: RJ01647434</blockquote>'
  );
  const bySurl = {};
  p.pan.forEach(x => { bySurl[x.surl] = x; });
  assert.strictEqual(p.pan.length, 2);
  assert.strictEqual(bySurl['15NDJ798EjYT186MKYY9ERg'].excluded, false);
  assert.strictEqual(bySurl['1F8NF-vkl2ypt_sLIIViQAg'].excluded, true);
});

test('试听/试看/测活/预览默认排除；保留优先与包含词不误杀', () => {
  const p = parseHtml('<h6 class="quote">此帖售价 2 SP币</h6><blockquote>' +
    '测活：https://pan.baidu.com/s/1ProbeLink<br>' +
    '试听：https://pan.baidu.com/s/1SampleLink<br>' +
    '原档+试听：https://pan.baidu.com/s/1KeepSample<br>' +
    '下载（内含预览图）：https://pan.baidu.com/s/1IncPreview' +
    '</blockquote>');
  const bySurl = {};
  p.pan.forEach(x => { bySurl[x.surl] = x; });
  assert.strictEqual(bySurl['1ProbeLink'].excluded, true);
  assert.strictEqual(bySurl['1SampleLink'].excluded, true);
  assert.strictEqual(bySurl['1KeepSample'].excluded, false);
  assert.strictEqual(bySurl['1IncPreview'].excluded, false);
});

test('/s/1AbCd 与 /share/init?surl=AbCd 归一为同 1 条链接（不重复入队）', () => {
  const list = CORE.extractPan(
    'https://pan.baidu.com/s/1SameShareLink\n' +
    'https://pan.baidu.com/share/init?surl=SameShareLink&pwd=peko'
  );
  assert.strictEqual(list.length, 1, JSON.stringify(list));
  assert.strictEqual(list[0].surl, '1SameShareLink');
  assert.strictEqual(list[0].pwd, 'peko');
  assert.strictEqual(list[0].url, 'https://pan.baidu.com/s/1SameShareLink?pwd=peko');
});

console.log('\n结果：' + passed + ' 通过，' + failures.length + ' 失败');
if (failures.length) {
  failures.forEach(f => {
    console.log('--- ' + f.name);
    console.log(String(f.error && f.error.stack || f.error).split('\n').slice(0, 4).join('\n'));
  });
  process.exit(1);
}
