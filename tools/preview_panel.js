/**
 * 面板外观预览：把用户脚本注入 jsdom，塞入干净的合成数据，导出可直接用无头浏览器截图的 HTML。
 *   node tools/preview_panel.js
 * 输出：tools/_preview/{list,post,conf,captcha}.html
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { JSDOM } = require(path.join(ROOT, 'node_modules', 'jsdom'));
const CODE = fs.readFileSync(path.join(ROOT, 'preprekikoeru.user.js'), 'utf8');
const OUT = path.join(__dirname, '_preview');
fs.mkdirSync(OUT, { recursive: true });

const FORUM_CSS = [
  '*{box-sizing:border-box}',
  'body{font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#eef1f5;color:#2c3240;margin:0;padding:20px 24px}',
  '.nav{display:flex;align-items:center;gap:14px;padding:10px 16px;background:#263248;color:#dbe4f3;border-radius:8px;margin-bottom:14px;max-width:560px}',
  '.nav b{color:#fff;font-size:14px}',
  '.nav span{font-size:12px;color:#9eb0cf}',
  '.board{width:560px;background:#fff;border:1px solid #d9dfe8;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(25,35,55,.06)}',
  '.board table{width:100%;border-collapse:collapse}',
  '.board th{background:#f5f7fa;text-align:left;padding:8px 12px;font-size:12px;color:#6c7689;border-bottom:1px solid #e4e8f0}',
  '.board td{padding:10px 12px;border-bottom:1px solid #eef1f6;vertical-align:middle}',
  '.board tr:last-child td{border-bottom:0}',
  '.board tr.hl td{background:#f0f6ff}',
  '.board a{color:#1d4e9e;text-decoration:none}',
  '.board a:hover{text-decoration:underline}',
  '.board .tag{display:inline-block;padding:0 5px;margin-right:5px;border-radius:4px;font-size:11px;background:#eaf2ff;color:#275cb8}',
  '.board .author{width:76px;font-size:11px;color:#7a8396;text-align:right;white-space:nowrap}',
  '.post-card{width:560px;background:#fff;border:1px solid #d9dfe8;border-radius:8px;padding:16px 18px;box-shadow:0 2px 8px rgba(25,35,55,.06)}',
  '.post-card h1{margin:0 0 12px;font-size:15px;color:#1f2738;line-height:1.5}',
  '.post-card h6.quote{margin:12px 0 6px;padding:7px 10px;background:#f4f7fb;border-left:3px solid #3b7fe0;font-size:12px;color:#33415c;font-weight:600}',
  '.post-card blockquote{margin:0 0 10px;padding:10px 12px;background:#fafbfd;border:1px dashed #cfd8e6;border-radius:6px;font-size:12px;color:#3a4457;line-height:1.8}',
  '.post-card .proof{opacity:.65;border-left-color:#9aa3b2}'
].join('');

const LIST = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>同人音声区 - 南+</title>',
  '<style>' + FORUM_CSS + '</style></head><body>',
  '<div class="nav"><b>南+ 论坛</b><span>同人音声 · 板块列表</span></div>',
  '<div class="board"><table>',
  '  <thead><tr><th>主题</th><th style="text-align:right">作者</th></tr></thead><tbody>',
  '  <tr class="hl"><td class="subject"><span class="tag">自购</span><a href="/read.php?tid-111.html">[自购][RJ01018458][3.2G][度盘] 夜の森 環境音コレクション</a></td><td class="author">示例作者A</td></tr>',
  '  <tr><td class="subject"><span class="tag">自购</span><a href="/read.php?tid-222.html">[自购][RJ01334414][6.5G][度盘] 雨音と焚き火 作業用BGM 完全版</a></td><td class="author">示例作者B</td></tr>',
  '  <tr><td class="subject"><span class="tag">分享</span><a href="/read.php?tid-333.html">[RJ01510083][4.1G] 静かな海辺 波音ロングVer.</a></td><td class="author">示例作者C</td></tr>',
  '  <tr><td class="subject"><span class="tag">自购</span><a href="/read.php?tid-444.html">[自购][RJ01620410][2.8G][度盘] 図書館の午後 環境音セット</a></td><td class="author">示例作者D</td></tr>',
  '  <tr><td class="subject"><span class="tag">合集</span><a href="/read.php?tid-555.html">[RJ01770840][RJ01770841][8.9G] 四季の自然音 全集 Vol.2</a></td><td class="author">示例作者E</td></tr>',
  '  </tbody></table></div>',
  '</body></html>'
].join('');

const POST_SYNTH = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>[自购][RJ01018458][RJ01064803][3.2G] 夜の森 環境音コレクション - 南+</title>',
  '<style>' + FORUM_CSS + '</style></head><body>',
  '<div class="nav"><b>南+ 论坛</b><span>帖子详情 · tid-111</span></div>',
  '<div class="post-card" id="td_tpc">',
  '  <a href="/read.php?tid-111-uid-10001.html" style="font-size:11px;color:#7a8396">只看该作者</a>',
  '  <h1 id="subject_tpc">[自购][RJ01018458][RJ01064803][3.2G][度盘] 夜の森 環境音コレクション</h1>',
  '  <div class="tpc_content" id="read_tpc">',
  '    <p style="margin:6px 0 10px;color:#4a5568">包含无损 WAV 原档与特典音轨，另附轻量 MP3 版本（推送时按规则自动跳过）。</p>',
  '    <h6 class="quote"><span class="s3">此帖售价 3 SP币，已有 128 人购买</span></h6>',
  '    <blockquote class="blockquote">',
  '      原档：https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=k3v9<br>',
  '      MP3：https://pan.baidu.com/s/1Mp3SkipOnly?pwd=m2p3<br>',
  '      解压密码：0721',
  '    </blockquote>',
  '    <div style="font-size:11px;color:#7a8396">自购证明</div>',
  '    <h6 class="quote proof"><span class="s3">此帖售价 999999999 SP币</span></h6>',
  '    <blockquote class="blockquote">https://pan.baidu.com/s/1ProofOnlyXX?pwd=kfve</blockquote>',
  '  </div>',
  '</div></body></html>'
].join('');

function task(o) {
  return Object.assign({
    tid: '111', url: '/read.php?tid-111.html', title: '夜の森 環境音コレクション',
    rj: ['RJ01018458'], size: '3.2G', price: 3, pan: [], codes: [],
    status: 'ready', addedAt: Date.now() - 3600 * 1000
  }, o);
}

const TASKS = [
  task({
    tid: '111', rj: ['RJ01018458'], price: 3,
    pan: [
      { surl: '1AbCdEfGhIjK', pwd: 'k3v9', url: 'https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=k3v9', source: 'content' },
      { surl: '1ProofOnlyXX', pwd: 'kfve', url: 'https://pan.baidu.com/s/1ProofOnlyXX?pwd=kfve', source: 'proof' }
    ],
    codes: [
      { code: 'k3v9', kind: 'pwd', source: 'content' },
      { code: '0721', unzip: true, source: 'content' }
    ],
    addedAt: Date.now() - 40 * 60 * 1000
  }),
  task({
    tid: '222', rj: ['RJ01334414'], price: 5,
    pan: [
      { surl: '1ZzYyXxWwVvU', pwd: 'a1b2', url: 'https://pan.baidu.com/s/1ZzYyXxWwVvU?pwd=a1b2', source: 'content', label: '原档：' },
      { surl: '1QqWwEeRrTtY', pwd: 'm2p3', url: 'https://pan.baidu.com/s/1QqWwEeRrTtY?pwd=m2p3', source: 'content', label: 'MP3：', excluded: true }
    ],
    codes: [{ code: 'a1b2', kind: 'pwd', source: 'content' }],
    addedAt: Date.now() - 20 * 60 * 1000
  }),
  task({
    tid: '333', rj: ['RJ01510083'], price: 5, noPush: true,
    pan: [], codes: [], status: 'priced',
    addedAt: Date.now() - 5 * 60 * 1000
  })
];

const PUSH_SEED = [
  {
    id: '111|https://pan.baidu.com/s/1AbCdEfGhIjK',
    tid: '111',
    url: 'https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=k3v9',
    status: 'opened',
    files: ['RJ01018458_原档_WAV.7z.001', 'RJ01018458_原档_WAV.7z.002', 'RJ01018458_特典音轨.zip'],
    filesMeta: [
      { name: 'RJ01018458_原档_WAV.7z.001', size: 1932735283 },
      { name: 'RJ01018458_原档_WAV.7z.002', size: 1288490188 },
      { name: 'RJ01018458_特典音轨.zip', size: 440926208 }
    ],
    filesSrc: 'api'
  },
  {
    id: '222|https://pan.baidu.com/s/1ZzYyXxWwVvU',
    tid: '222',
    url: 'https://pan.baidu.com/s/1ZzYyXxWwVvU?pwd=a1b2',
    status: 'browser-dl',
    files: ['RJ01334414_特典台本.pdf'],
    filesMeta: [{ name: 'RJ01334414_特典台本.pdf', size: 25165824 }],
    filesSrc: 'api'
  }
];

function boot(html, url, seedTasks, extraStore) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__store = Object.assign({
    'spc:conf:v1': { rev: 2, buy: { on: true, maxPost: 5, maxDay: 20 }, dl: { on: true } },
    'spc:push:worker': true,
    'spc:push:hb': Date.now()
  }, extraStore || {}, seedTasks ? { 'spc:tasks:v1': JSON.parse(JSON.stringify(seedTasks)) } : {});
  w.GM_getValue = (k, d) => (k in w.__store ? w.__store[k] : d);
  w.GM_setValue = (k, v) => { w.__store[k] = v; };
  w.GM_addStyle = () => {};
  w.GM_xmlhttpRequest = o => setTimeout(() => o.onload({ status: 200, responseText: '<html></html>' }), 0);
  w.eval(CODE);
  return w;
}

function dump(w, name) {
  const html = '<!DOCTYPE html>\n' + w.document.documentElement.outerHTML;
  fs.writeFileSync(path.join(OUT, name), html, 'utf8');
  console.log('wrote', path.join(OUT, name), html.length);
}

(async () => {
  // 1) 列表页 + 悬停「买 / ＋」+ 选中项 + 展开文件列表
  const w = boot(LIST, 'https://www.level-plus.net/thread.php?fid-100.html', TASKS, {
    'spc:push:v1': JSON.parse(JSON.stringify(PUSH_SEED))
  });
  await new Promise(r => setTimeout(r, 150));
  // 模拟第一行悬停出的「买 / ＋」按钮位置（jsdom 下 rect 为 0，手工摆到第一行右侧用于静态截图）
  const hBtn = w.document.getElementById('spc-hover');
  const hBuy = w.document.getElementById('spc-hover-buy');
  if (hBtn && hBuy) {
    hBtn.style.display = 'block'; hBtn.style.top = '121px'; hBtn.style.left = '548px'; hBtn.classList.add('spc-in');
    hBuy.style.display = 'block'; hBuy.style.top = '121px'; hBuy.style.left = '518px';
  }
  const filesToggle = w.document.querySelector('.spc-files-line');
  if (filesToggle) filesToggle.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const first = w.document.querySelector('.spc-item');
  if (first) first.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  dump(w, 'list.html');

  // 2) 帖子页解析卡片（含自购证明排除 + 提取码/解压码）
  const w2 = boot(POST_SYNTH, 'https://www.level-plus.net/read.php?tid-111.html', TASKS, {
    'spc:push:v1': JSON.parse(JSON.stringify(PUSH_SEED))
  });
  await new Promise(r => setTimeout(r, 150));
  dump(w2, 'post.html');

  // 3) 设置页弹窗（匹配规则 + 推送筛选示例 + 自动购买/自动下载状态）
  const w3 = boot(LIST, 'https://www.level-plus.net/thread.php?fid-100.html', TASKS, {
    'spc:push:v1': JSON.parse(JSON.stringify(PUSH_SEED)),
    'spc:spent:v1': { date: new Date().toISOString().slice(0, 10), total: 8, log: [] }
  });
  await new Promise(r => setTimeout(r, 150));
  w3.document.querySelector('#spc-root .spc-gear').dispatchEvent(new w3.MouseEvent('click', { bubbles: true }));
  dump(w3, 'conf.html');

  // 4) 验证码提醒条（跨页提醒 + 卡片「需验证码」状态）
  const capPush = JSON.parse(JSON.stringify(PUSH_SEED));
  capPush[1].status = 'captcha';
  const w4 = boot(LIST, 'https://www.level-plus.net/thread.php?fid-100.html', TASKS, {
    'spc:push:v1': capPush,
    'spc:push:current': capPush[1].id,
    'spc:push:captcha': {
      id: capPush[1].id, tid: '222', rj: 'RJ01334414',
      url: 'https://pan.baidu.com/s/1ZzYyXxWwVvU?pwd=a1b2',
      reason: '接口返回验证码(errno=-20)', at: Date.now()
    }
  });
  await new Promise(r => setTimeout(r, 150));
  dump(w4, 'captcha.html');
})();
