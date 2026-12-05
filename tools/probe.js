/**
 * 用真实样本 HTML 跑解析器，只输出技术字段（标题 / 正文全部打码）。
 *   node tools/south-plus/probe.js <file.html> [...]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { JSDOM } = require(path.join(ROOT, 'node_modules', 'jsdom'));
const CORE = require(path.join(ROOT, 'preprekikoeru.user.js'));

function mask(s) { return s ? '[' + String(s).length + ' chars]' : ''; }

for (const f of process.argv.slice(2)) {
  const html = fs.readFileSync(f, 'utf8');
  const dom = new JSDOM(html, { url: 'https://www.level-plus.net/read.php?tid-3020444.html' });
  const r = CORE.parsePostDocument(dom.window.document, 'https://www.level-plus.net/read.php?tid-3020444.html');
  console.log('\n=== ' + path.basename(f));
  if (!r) { console.log('  parse -> null'); continue; }
  const out = {
    tid: r.tid, title: mask(r.title), price: r.price, proofPrice: r.proofPrice,
    size: r.size, hasBuyButton: r.hasBuyButton, blockCount: r.blockCount,
    proofBlocks: r.proofBlocks, purchased: r.purchased,
    rj: r.rj,
    pan: r.pan.map(p => ({ surl: p.surl, pwd: p.pwd, source: p.source })),
    codes: r.codes.map(c => ({ code: c.code, kind: c.kind, source: c.source }))
  };
  console.log(JSON.stringify(out, null, 2));
}
