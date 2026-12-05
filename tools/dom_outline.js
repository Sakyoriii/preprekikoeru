/**
 * 真实样本 DOM 结构大纲：正文一律打码，只保留「结构性 token」。
 *   node tools/dom_outline.js <file.html> [maxDepth] [onlySel]
 *
 * 打码规则：把文本里的中文/日文全部替换成 ·，只保留 ASCII 技术串
 * （URL、RJ 号、纯 ASCII 码）以及归类后的关键词标签：
 *   提取码→⟨CODE⟩ 解压码→⟨PWD⟩ 密码→⟨PW⟩ 售价→⟨PRICE⟩ 购买→⟨BUY⟩
 *   自购证明→⟨PROOF⟩ 网盘→⟨PAN⟩ 链接→⟨LINK⟩
 * 这样可以看到「哪一层放了什么技术信息」，但不会把正文带进上下文。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { JSDOM } = require(path.join(ROOT, 'node_modules', 'jsdom'));

const file = process.argv[2];
const MAX_DEPTH = parseInt(process.argv[3] || '9', 10);
const ONLY = process.argv[4] || '';

const dom = new JSDOM(fs.readFileSync(file, 'utf8'), { url: 'https://www.level-plus.net/read.php?tid-3020444.html' });
const doc = dom.window.document;

const KEYWORDS = [
  ['自购证明', '⟨PROOF⟩'], ['提取码', '⟨CODE⟩'], ['解压码', '⟨PWD⟩'], ['解压密码', '⟨PWD⟩'],
  ['密码', '⟨PW⟩'], ['售价', '⟨PRICE⟩'], ['购买', '⟨BUY⟩'], ['网盘', '⟨PAN⟩'], ['链接', '⟨LINK⟩'],
  ['百度', '⟨BAIDU⟩'], ['秒传', '⟨MIAOCHUAN⟩'], ['字幕', '⟨SUB⟩']
];

function maskText(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  for (const [kw, tag] of KEYWORDS) s = s.split(kw).join(' ' + tag + ' ');
  s = s.replace(/\u00b7/g, ' ');
  // 保留 ASCII 技术串
  s = s.replace(/[^\x00-\x7f]+/g, '·');
  s = s.replace(/[ \t]+/g, ' ').trim();
  s = s.replace(/·+/g, '·');
  return s.slice(0, 160);
}

function label(el) {
  let s = el.tagName.toLowerCase();
  if (el.id) s += '#' + el.id;
  const cls = String(el.className || '').trim();
  if (cls) s += '.' + cls.split(/\s+/).join('.');
  return s;
}

function walk(el, depth, forced) {
  if (depth > MAX_DEPTH) return;
  const kids = Array.prototype.filter.call(el.children, c => !/^(script|style|noscript)$/i.test(c.tagName));
  const direct = Array.prototype.filter.call(el.childNodes, n => n.nodeType === 3)
    .map(n => n.textContent).join(' ');
  const selfText = maskText(direct);
  const allText = maskText(el.textContent);
  const isRoot = !!(ONLY && el.matches(ONLY));
  if (ONLY && !forced && !isRoot && !el.querySelector(ONLY)) return;

  let line = '  '.repeat(depth) + label(el);
  if (selfText) line += '  «' + selfText + '»';
  else if (kids.length === 0 && allText) line += '  «' + allText + '»';
  if (kids.length === 0 && el.textContent.trim()) {
    const t = maskText(el.textContent);
    if (t && !selfText) line += '  «' + t + '»';
  }
  console.log(line);
  for (const k of kids) walk(k, depth + 1, forced || isRoot);
}

console.log('=== ' + path.basename(file));
walk(doc.body, 0);
