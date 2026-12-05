/**
 * 列出样本里所有网盘链接，以及链接前后 ±160 字符的「打码上下文」。
 * 只保留 ASCII 技术串 + 关键词标签，正文全部变 ·，避免把 R18 正文带进上下文。
 *   node tools/pan_context.js <file.html> [...]
 */
'use strict';
const fs = require('fs');
const path = require('path');

const KEYWORDS = [
  ['自购证明', '⟨PROOF⟩'], ['提取码', '⟨CODE⟩'], ['解压码', '⟨PWD⟩'], ['解压密码', '⟨PWD⟩'],
  ['密码', '⟨PW⟩'], ['售价', '⟨PRICE⟩'], ['购买', '⟨BUY⟩'], ['网盘', '⟨PAN⟩'], ['链接', '⟨LINK⟩'],
  ['秒传', '⟨MIAO⟩'], ['字幕', '⟨SUB⟩'], ['访问码', '⟨ACCESS⟩'], ['解压', '⟨UNZIP⟩']
];
const PAN_RE = /(?:https?:\/\/)?(?:pan\.baidu\.com|www\.aliyundrive\.com|aliyundrive\.com|115\.com|115cdn\.com|pan\.quark\.cn|www\.lanzou[a-z]?\.com|lanzou[a-z]?\.com|www\.123pan\.com|123pan\.com|cloud\.189\.cn)\/[^\s"'<>]+/gi;

function maskText(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  for (const [kw, tag] of KEYWORDS) s = s.split(kw).join(' ' + tag + ' ');
  s = s.replace(/[^\x00-\x7f]+/g, '·');
  s = s.replace(/[ \t]+/g, ' ').trim();
  return s;
}

for (const file of process.argv.slice(2)) {
  const raw = fs.readFileSync(file, 'utf8');
  console.log('\n=== ' + path.basename(file) + '  (' + raw.length + ' bytes)');
  const seen = new Set();
  let i = 0;
  for (const m of raw.matchAll(PAN_RE)) {
    const url = m[0];
    const key = (url.match(/\/s\/([\w-]+)/) || url.match(/\/([\w-]+)\/?$/) || [, url])[1];
    if (seen.has(key)) continue;
    seen.add(key);
    i++;
    const lo = Math.max(0, m.index - 120), hi = Math.min(raw.length, m.index + url.length + 160);
    // 去掉标签，只留文本 + 属性里的技术串
    let ctx = raw.slice(lo, hi)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ');
    console.log('[' + i + '] ' + url);
    console.log('    ctx: «' + maskText(ctx) + '»');
  }
  if (!i) console.log('  (no pan link)');
}
