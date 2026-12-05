// 验证：旧任务里残留的自购证明链接，加载时会被清掉
const fs=require('fs'),path=require('path');
const {JSDOM}=require(path.join(__dirname,'..','node_modules','jsdom'));
const CODE=fs.readFileSync(path.join(__dirname,'..','preprekikoeru.user.js'),'utf8');
const html='<!DOCTYPE html><html><body><table><tr><td class="subject"><a href="/read.php?tid-1.html">x</a></td></tr></table></body></html>';
const dom=new JSDOM(html,{url:'https://www.level-plus.net/index.php?fid-1.html',runScripts:'outside-only'});
const w=dom.window;
w.__store={'spc:tasks:v1':[{tid:'1',url:'u',title:'t',rj:['RJ01018458'],price:5,
  pan:[{surl:'1NoSPWj',url:'https://pan.baidu.com/s/1NoSPWj',source:'content'},
       {surl:'1XUuWJ',url:'https://pan.baidu.com/s/1XUuWJ',source:'proof'}],
  codes:[{code:'ts6e',kind:'pwd',source:'content'},{code:'kfve',kind:'pwd',source:'proof'}],status:'ready',addedAt:1}]};
w.GM_getValue=(k,d)=>k in w.__store?w.__store[k]:d;
w.GM_setValue=(k,v)=>{w.__store[k]=v};w.GM_addStyle=()=>{};w.GM_xmlhttpRequest=()=>{};
w.eval(CODE);
setTimeout(()=>{
  const row=w.document.querySelector('.spc-item');
  const links=[...row.querySelectorAll('a.spc-tag.ok')].map(a=>a.getAttribute('href'));
  console.log('links',links);
  console.log('hasProof',links.some(u=>u.indexOf('1XUuWJ')>=0));
},50);
