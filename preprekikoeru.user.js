// ==UserScript==
// @name         preprekikoeru
// @namespace    https://github.com/Sakyoriii/preprekikoeru
// @version      0.11.7
// @description  南+ 列表悬停入队、帖子解析（RJ / 售价 / 自购证明 / 网盘 / 提取码 / 解压码）、限额自动购买与百度网盘工作页自动推送，作为 prekikoeru 的上游采集面板。
// @author       Sakyoriii
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        unsafeWindow
// @grant        GM_openInTab
// @grant        GM_notification
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  var IS_NODE_MOD = typeof module !== 'undefined' && !!module.exports;
  var HOST_RE = /(?:^|\.)(?:[a-z0-9-]+-plus|south-plus|north-plus|level-plus)\.(?:net|com|org)$/i;
  var IS_PAN_HOST = !IS_NODE_MOD && (typeof location !== 'undefined') && /(^|\.)pan\.baidu\.com$/i.test(location.hostname);
  var IS_SP_HOST = !IS_NODE_MOD && (typeof location !== 'undefined') && HOST_RE.test(String(location.hostname || ''));
  // 非目标站点尽早退出，避免全网每个页面都编译解析核心与正则
  if (!IS_NODE_MOD && !IS_PAN_HOST && !IS_SP_HOST) return;

  // 网盘页要尽早挂 XHR/fetch 钩子（文件列表是接口返回的，DOM 只是渲染结果）
  if (IS_PAN_HOST) {
    try { installPanHooks(); } catch (e) {}
  }

  /* ============================================================
   * 0. 纯解析核心（不碰 DOM 以外的东西，可被 node/jsdom 直接 require）
   * ============================================================ */

  var CORE = (IS_NODE_MOD || IS_SP_HOST) ? (function () {
    /* ---------- 可配置匹配规则（设置页可改；默认值 = 原先写死的正则） ---------- */
    var RULE_DEFS = [
      { key: 'rj', name: 'RJ 码', re: 'RJ\\d{6,8}', flags: 'gi' },
      { key: 'price', name: '售价', re: '售价\\s*[:：]?\\s*([\\d,]+)\\s*SP', flags: '' },
      { key: 'pan', name: '网盘链接', flags: 'gi',
        re: '(?:(?:https?:)?\\/\\/)?(?:pan|yun)\\.baidu\\.com\\/[^\\s"<>，。；、）】」』]{0,200}' },
      { key: 'pwd', name: '提取码', flags: 'gi',
        re: '(?:提取码|提取碼|\\b(?:pwd|pw|code))\\s*(?:[:：=]|是|为)?\\s*([A-Za-z0-9_\\-]{2,24})' },
      { key: 'unzip', name: '解压码', flags: 'gi',
        re: '(?:解压密码|解壓密碼|解压码|解压碼|密码|密碼)\\s*(?:[:：=]|是|为)?\\s*([A-Za-z0-9_\\-]{2,24})' },
      { key: 'proof', name: '自购证明关键词', re: '自购证明', flags: '' },
      { key: 'excludePan', name: '排除链接', flags: 'i',
        re: 'MP3|轻量|lite|歌词|字幕|台词|测试|测活|试听|试看|预览' },
      { key: 'keepPan', name: '保留优先', flags: 'i',
        re: '原档|特典|無損|无损|WAV|FLAC' },
      { key: 'includeWord', name: '包含词', flags: 'i',
        re: '包含|内含|包括|附带|含' }
    ];
    var DEFAULT_RULES = {};
    RULE_DEFS.forEach(function (d) { DEFAULT_RULES[d.key] = d.re; });

    var RE = {};
    /** 按设置编译正则；某条写坏了只回退这一条，其余照常。返回出错项数组。 */
    function applyRules(rules) {
      var errors = [];
      RULE_DEFS.forEach(function (d) {
        var r = (rules && rules[d.key]) || {};
        if (typeof r === 'string') r = { re: r };   // 允许直接传 {rj:'...'} 这种简写
        var enabled = r.on !== false;
        var src = (r.re == null || r.re === '') ? d.re : String(r.re);
        if (!enabled) { RE[d.key] = null; return; }
        try {
          RE[d.key] = new RegExp(src, d.flags);
        } catch (e) {
          RE[d.key] = new RegExp(d.re, d.flags);
          errors.push({ key: d.key, name: d.name, message: e.message });
        }
      });
      return errors;
    }
    applyRules(DEFAULT_RULES);

    var PAN_SURL_RE = /\/s\/([A-Za-z0-9_\-]{2,})/i;
    var PAN_INIT_RE = /\/share\/init\?([^#\s]*)/i;
    var PAN_SURL_PARAM_RE = /(?:^|[?&])surl=([A-Za-z0-9_\-]+)/i;
    var PAN_PWD_RE = /[?&#]pwd=([A-Za-z0-9]{4})(?![A-Za-z0-9])/i;
    var BUY_RE = /job\.php\?action=buytopic[^\s'"<>]*/i;
    var CODE_LABEL_RE = /^(?:解压密码|解壓密碼|提取码|提取碼|解压码|解压碼|密码|密碼|pwd|pw|code)\s*[:：=]/i;
    var PAN_PWD_ONLY_RE = /^[A-Za-z0-9]{4}$/;
    var BLOCK_TAGS = {
      div: 1, p: 1, tr: 1, li: 1, h6: 1, blockquote: 1, table: 1, ul: 1, ol: 1, dl: 1, dd: 1, dt: 1, section: 1, article: 1, header: 1, footer: 1, form: 1, center: 1
    };

    function textOf(node) {
      if (!node) return '';
      return String(node.textContent || '');
    }

    function normalize(s) {
      return String(s == null ? '' : s)
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t\r\f\v]+/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
    }

    function oneLine(s) {
      return normalize(s).replace(/\s+/g, ' ');
    }

    /** 取可见文本，<br> 与块级标签折成换行，用于逐行找「裸密码」 */
    function visibleText(node) {
      if (!node) return '';
      var out = [];
      (function walk(n) {
        if (!n) return;
        if (n.nodeType === 3) { out.push(n.nodeValue); return; }
        if (n.nodeType !== 1) return;
        var tag = String(n.tagName || '').toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'noscript') return;
        if (tag === 'br') { out.push('\n'); return; }
        var block = BLOCK_TAGS[tag] === 1;
        if (block) out.push('\n');
        for (var i = 0; i < n.childNodes.length; i++) walk(n.childNodes[i]);
        if (block) out.push('\n');
      })(node);
      return normalize(out.join(''));
    }

    function parseTid(url) {
      if (!url) return '';
      var s = String(url);
      var m = /[?&]tid-(\d+)/.exec(s) || /[?&]tid=(\d+)/.exec(s) || /\/thread-(\d+)-/.exec(s);
      return m ? m[1] : '';
    }

    function parsePrice(text) {
      var m = RE.price ? RE.price.exec(String(text || '')) : null;
      if (!m) return 0;
      var n = parseInt(m[1].replace(/,/g, ''), 10);
      return isNaN(n) ? 0 : n;
    }

    function matchAll(re, str) {
      var out = [], m;
      re.lastIndex = 0;
      while ((m = re.exec(str)) !== null) {
        out.push(m);
        if (m.index === re.lastIndex) re.lastIndex++;
      }
      return out;
    }

    function extractRJ(text) {
      var seen = {}, out = [];
      if (!RE.rj) return out;
      matchAll(RE.rj, String(text || '')).forEach(function (m) {
        var code = m[0].toUpperCase();
        if (!seen[code]) { seen[code] = 1; out.push(code); }
      });
      return out;
    }

    /** 从一段文本里抓百度网盘链接（含 ?pwd=），按 surl 去重，pwd 取到的更优先 */
    function extractPan(text) {
      var bySurl = {};
      if (!RE.pan) return [];
      matchAll(RE.pan, String(text || '')).forEach(function (m) {
        var token = m[0];
        var surl = '';
        var sm = PAN_SURL_RE.exec(token);
        if (sm) {
          surl = sm[1];
        } else {
          var im = PAN_INIT_RE.exec(token);
          if (im) {
            var qm = PAN_SURL_PARAM_RE.exec('?' + im[1].replace(/^\?/, ''));
            if (qm) surl = qm[1].charAt(0) === '1' ? qm[1] : ('1' + qm[1]);
          }
        }
        if (!surl) return;
        var pm = PAN_PWD_RE.exec(token);
        var pwd = pm ? pm[1] : '';
        var url = 'https://pan.baidu.com/s/' + surl + (pwd ? '?pwd=' + pwd : '');
        var cur = bySurl[surl];
        if (!cur) {
          bySurl[surl] = { surl: surl, pwd: pwd, url: url };
        } else if (!cur.pwd && pwd) {
          cur.pwd = pwd;
          cur.url = url;
        }
      });
      return Object.keys(bySurl).map(function (k) { return bySurl[k]; });
    }

    /**
     * 节点里的网盘链接：可见文本 + 所有 <a href>（顺带 data-url）。
     * 链接文字可能不是 URL（如「点我」），只靠 visibleText 会漏。
     */
    function panFromNode(node) {
      if (!node) return [];
      var parts = [visibleText(node)];
      var anchors = node.querySelectorAll ? node.querySelectorAll('a[href]') : [];
      for (var i = 0; i < anchors.length; i++) {
        var href = anchors[i].getAttribute('href');
        var dataUrl = anchors[i].getAttribute('data-url');
        if (href) parts.push(href);
        if (dataUrl) parts.push(dataUrl);
      }
      return extractPan(parts.join('\n'));
    }

    /** 按 surl 去重，保留先出现的；先出现者缺 pwd 时用后面的补上 */
    function dedupePan(list) {
      var bySurl = {}, out = [];
      (list || []).forEach(function (p) {
        if (!p || !p.surl) return;
        var cur = bySurl[p.surl];
        if (!cur) { bySurl[p.surl] = p; out.push(p); return; }
        if (!cur.pwd && p.pwd) { cur.pwd = p.pwd; cur.url = p.url; }
      });
      return out;
    }

    /**
     * 提取码 / 解压码。
     * 先按关键词抓；opts.bare !== false 时再按「整行只有一串短码」兜底
     * （购买块有时就是裸文本一行）。
     */
    function extractCodes(text, opts) {
      var bare = !opts || opts.bare !== false;
      var s = String(text || '');
      var seen = {}, out = [];
      function add(code, kind, unzip) {
        code = String(code || '').trim();
        if (!code || code.length < 2 || code.length > 32) return;
        if (/^https?:/i.test(code)) return;
        if (/^RJ$/i.test(code)) return;          // 「解压码 RJ」这类残片不是码
        var key = code.toLowerCase();
        if (seen[key]) return;
        seen[key] = 1;
        var rec = { code: code, kind: kind };
        if (unzip) rec.unzip = true;
        out.push(rec);
      }
      function take(re, unzip) {
        if (!re) return;
        matchAll(re, s).forEach(function (m) {
          // 第 1 个捕获组就是码；没有捕获组时退回整段
          var val = m[1] || m[0];
          // 解压码可能包含空格（如「解压码: KSKBL ZDJD」）：若同一行剩余部分是纯 ASCII 词段且不含其他关键词/URL，一并收入
          if (unzip && m[1]) {
            var end = m.index + m[0].length;
            var nl = s.indexOf('\n', end);
            var rest = s.slice(end, nl < 0 ? s.length : nl).replace(/[ \t]+$/, '');
            if (/^(?:[ \t]+[A-Za-z0-9._\-]{1,16})+$/.test(rest) &&
                !/\b(?:pwd|pw|code|https?)\b|pan\.baidu/i.test(rest) &&
                (val.length + rest.length) <= 32) {
              val = val + rest;
            }
          }
          add(val, 'keyword', unzip);
        });
      }
      // 「提取码 / pwd / code」→ 网盘提取码；「密码 / 解压*」→ 压缩包密码
      take(RE.pwd, false);
      take(RE.unzip, true);
      if (bare) {
        var lines = s.split(/\n+/).map(function (l) { return l.replace(/\s+/g, ' ').trim(); })
          .filter(function (l) { return !!l; });
        lines.forEach(function (t) {
          if (t.length > 24) return;
          if (/https?:\/\//i.test(t)) return;
          if (CODE_LABEL_RE.test(t)) return;
          if (!/^[A-Za-z0-9][A-Za-z0-9._\-]*$/.test(t)) return;
          // 纯数字裸码：只在「整块就这一行」且 4-8 位时认（0721 这种），
          // 避免把正文里的 506 / 2026 当码。
          if (/^\d+$/.test(t) && !(lines.length === 1 && /^\d{4,8}$/.test(t))) return;
          if (/\.(?:7z|zip|rar|txt|png|jpg|mp3|mp4|wav|flac)$/i.test(t)) return;
          add(t, 'bare');
        });
      }
      return out;
    }

    function extractBuyUrl(el) {
      if (!el) return '';
      var attrs = ['data-tech', 'onclick', 'onmouseover', 'href', 'value'];
      for (var i = 0; i < attrs.length; i++) {
        var v = el.getAttribute && el.getAttribute(attrs[i]);
        if (!v) continue;
        var m = BUY_RE.exec(v);
        if (m) return m[0].replace(/&amp;/g, '&');
      }
      return '';
    }

    /**
     * 同一行里「链接 … 提取码 xxxx」的写法：按行把 4 位提取码配给该行出现的 surl。
     * 只在同一行出现时才配，避免把「解压密码」或别的楼的码错配过来。
     */
    function pwdFromNearbyText(text, surl) {
      if (!surl) return '';
      var lines = String(text || '').split('\n');
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].indexOf(surl) < 0) continue;
        var m = /(?:^|[^压])(?:提取码|提取碼|密码|密碼|pwd)\s*(?:[:：=]|是|为)?\s*([A-Za-z0-9]{4})(?![A-Za-z0-9])/i.exec(lines[i]);
        if (m) return m[1];
      }
      return '';
    }

    /**
     * 帖子正文里的售价块：
     *   <font><h6 class="quote jumbotron"><span class="s3">此帖售价 N SP币…</span>
     *     <input type="button" value="购买" onclick="…buytopic…"></h6>
     *     <blockquote class="blockquote jumbotron">购买后可见</blockquote></font>
     * 第二个 h6 是「自购证明」，价格 999999999 SP，靠高价 + 关键词双重排除。
     */
    function collectBlocks(tpc) {
      var blocks = [];
      if (!tpc) return blocks;
      var h6s = Array.prototype.slice.call(tpc.querySelectorAll('h6.quote, h6'));
      var last = null;
      h6s.forEach(function (h6) {
        var input = h6.querySelector('input[value*="购买"], input[value*="\u8d2d\u4e70"]') ||
                    h6.querySelector('input.btn') || h6.querySelector('input');
        var block = {
          el: h6,
          price: parsePrice(textOf(h6)),
          buyUrl: extractBuyUrl(input) || extractBuyUrl(h6),
          buyInput: input,
          proof: false,
          bq: null,
          label: '',
          text: ''
        };
        var prev = h6.previousElementSibling;
        block.label = oneLine(textOf(prev));
        last = block;
        blocks.push(block);
      });
      // 每个 blockquote 归属到它前面最近的、且在同一条帖子（div#read_<pid>）里的 h6
      var bqs = Array.prototype.slice.call(tpc.querySelectorAll('blockquote'));
      bqs.forEach(function (bq) {
        var owner = null;
        var bqHost = bq.closest && bq.closest('[id^="read_"]');
        blocks.forEach(function (b) {
          if (!(b.el.compareDocumentPosition(bq) & 4)) return;
          if (bqHost) {
            var hHost = b.el.closest && b.el.closest('[id^="read_"]');
            if (hHost && hHost !== bqHost) return;   // 别跨楼认领（回复里的引用块）
          }
          owner = b;
        });
        if (!owner) return;
        if (!owner.bq) { owner.bq = bq; return; }
        owner.extraBq = owner.extraBq || [];
        owner.extraBq.push(bq);
      });
      blocks.forEach(function (b) {
        b.proof = b.price >= 100000000 || (RE.proof ? RE.proof.test(b.label) : /自购证明/.test(b.label));
        // 同一个 h6 名下可能有多个 blockquote（第一个之外的存 extraBq），文本/链接/码全部并入
        var bqs = [];
        if (b.bq) bqs.push(b.bq);
        if (b.extraBq) Array.prototype.push.apply(bqs, b.extraBq);
        b.text = bqs.map(function (bq) { return visibleText(bq); }).join('\n');
        b.pan = [];
        bqs.forEach(function (bq) { b.pan = b.pan.concat(panFromNode(bq)); });
        b.codes = extractCodes(b.text);
        if (!b.pan.length) {
          // 链接可能落在块外：顺着 blockquote 往后看同层节点，直到下一个 h6
          var n = b.bq ? b.bq.nextElementSibling : null;
          while (n && !(n.tagName && n.tagName.toLowerCase() === 'h6')
                 && !(n.querySelector && n.querySelector('h6.quote'))) {
            b.pan = b.pan.concat(panFromNode(n));
            n = n.nextElementSibling;
          }
        }
        b.pan = dedupePan(b.pan);
        // 这个 h6 管事的那一片：h6 本身 + 它的 blockquote + 后面同层的兄弟，直到下一个 h6。
        // 只用来判断「某个链接是不是只出现在自购证明这片里」，不参与取值。
        var region = [textOf(b.el)];
        var nb = (b.bq || b.el).nextElementSibling;
        while (nb && !(nb.tagName && nb.tagName.toLowerCase() === 'h6')
               && !(nb.querySelector && nb.querySelector('h6.quote'))) {
          region.push(visibleText(nb));
          nb = nb.nextElementSibling;
        }
        b.regionText = region.join('\n');
        // 链接与提取码分行写：块内缺 pwd 的链接遇到唯一 1 个非「解压码」的 4 位码时，
        // 自动共享补成网盘提取码（例如本体 + 特典共用同一个提取码；解压码不参与）。
        if (b.pan.length >= 1) {
          var pwdCands = (b.codes || []).filter(function (c) {
            return !c.unzip && PAN_PWD_ONLY_RE.test(String(c.code));
          });
          if (pwdCands.length === 1) {
            var filled = false;
            b.pan.forEach(function (p) {
              if (!p.pwd) {
                p.pwd = pwdCands[0].code;
                p.url = 'https://pan.baidu.com/s/' + p.surl + '?pwd=' + pwdCands[0].code;
                filled = true;
              }
            });
            if (filled) pwdCands[0].kind = 'pwd';
          }
        }
      });
      return blocks;
    }

    function parsePostDocument(doc, url) {
      if (!doc) return null;
      var tpc = doc.querySelector('.tpc_content');   // 多数皮肤有；没有也不能直接判死
      var pageUrl = url || (doc.location && doc.location.href) || '';
      var tid = parseTid(pageUrl) || parseTid(doc.documentElement ? doc.documentElement.innerHTML.slice(0, 4000) : '');

      var titleEl = doc.querySelector('#subject_tpc') || doc.querySelector('h1') || doc.querySelector('title');
      var title = oneLine(textOf(titleEl)).replace(/\s*-\s*南\+.*$/i, '');

      // RJ 只认标题：正文/回复/引用里会混进别人的 RJ（实测 62 楼的帖子能从 tpc 里捞出 14 个）
      var rj = extractRJ(title);
      if (!rj.length) {
        var opScope = (tpc && tpc.closest && tpc.closest('[id^="read_"]')) ||
          doc.querySelector('div[id^="read_"]') || tpc;
        if (opScope) {
          rj = extractRJ(visibleText(opScope));
          Array.prototype.slice.call(opScope.querySelectorAll('a[href*="product_id/RJ"], a[href*="dlsite"]')).forEach(function (a) {
            var m = /RJ\d{6,8}/i.exec(a.getAttribute('href') || '');
            if (m && rj.indexOf(m[0].toUpperCase()) < 0) rj.push(m[0].toUpperCase());
          });
        }
      }

      // 售价块按 h6 找，不依赖 .tpc_content 的层级（有些皮肤售卖块挂在帖子容器外）
      var blocks = collectBlocks(doc);
      if (!blocks.length && tpc) blocks = collectBlocks(tpc);

      // 楼主 uid：楼主格里「只看该作者」链接 read.php?tid-…-uid-<uid>.html 直接带着
      var opUid = '';
      var tpcCell = doc.querySelector('#td_tpc, th#td_tpc');
      if (tpcCell) {
        var ul = tpcCell.querySelector('a[href*="uid-"]');
        var um = ul && /uid-(\d+)/.exec(ul.getAttribute('href') || '');
        if (um) opUid = um[1];
      }
      // 每个块标一下是不是楼主本人发的：所在楼层里挂着同 uid 的作者链接；
      // 楼层里完全没有作者链接时，当楼主处理（老皮肤/离线页面）。
      blocks.forEach(function (b) {
        if (!opUid) { b.op = true; return; }
        var tr = b.el.closest && b.el.closest('tr');
        if (!tr) { b.op = true; return; }
        if (tr.querySelector('a[href*="uid-' + opUid + '"]')) { b.op = true; return; }
        b.op = !tr.querySelector('a[href*="uid-"]');
      });

      // 主售价块：**先只看楼主自己的块**（非自购证明、正价里取最低）；
      // 楼主块里没有正价块，才放开到全页。
      var main = null;
      blocks.forEach(function (b) {
        if (!b.op || b.proof || !(b.price > 0)) return;
        if (!main || b.price < main.price) main = b;
      });
      if (!main) {
        blocks.forEach(function (b) {
          if (b.proof || !(b.price > 0)) return;
          if (!main || b.price < main.price) main = b;
        });
      }
      if (!main) {
        blocks.forEach(function (b) { if (!b.proof && (!main || b.price < main.price)) main = b; });
      }

      // 正文范围：
      //  a) 实页上楼主帖可能被拆成多个 div#read_*（read_tpc + 购买后内容 div），
      //     它们同属一个 td#td_tpc / th#td_tpc；以整个楼主格为范围，购买内容才进得来。
      //  b) 没有楼主格时退回主售价块所在的 div#read_<pid>，再退回 .tpc_content。
      var scope = null;
      var scopeKind = '';
      var anchor = main ? (main.bq || main.el) : null;
      var opCell = (main && main.el && main.el.closest) ? main.el.closest('#td_tpc, [id="td_tpc"]') : null;
      if (opCell) { scope = opCell; scopeKind = 'td_tpc'; }
      if (!scope && anchor && anchor.closest) { scope = anchor.closest('[id^="read_"]'); scopeKind = 'read_'; }
      if (!scope && tpc) { scope = (tpc.closest && tpc.closest('[id^="read_"]')) || tpc; scopeKind = 'tpc'; }
      if (!scope) return null;
      var body = visibleText(scope);
      var scopeText = body;
      function inScopeBlock(b) {
        return b === main ||
          (b.bq && scope.contains && scope.contains(b.bq)) ||
          (b.el && scope.contains && scope.contains(b.el));
      }
      var proofBlocks = blocks.filter(function (b) { return b.proof && inScopeBlock(b); });

      var pan = [], codes = [];
      blocks.forEach(function (b) {
        // 只收主售价块那段里的块；回复里引用的「自购证明」不算（这就是之前「解析成自购证明」的来源）
        if (!inScopeBlock(b)) return;
        b.pan.forEach(function (p) {
          p.source = b.proof ? 'proof' : 'content';
          pan.push(p);
        });
        b.codes.forEach(function (c) {
          c.source = b.proof ? 'proof' : 'content';
          codes.push(c);
        });
      });
      // 正文其他位置（块外）的链接：文本 + 所有 a[href] / data-url
      // 兜底：整段正文扫出来的链接/码，如果只出现在「自购证明」块里，也标成 proof
      // （块归属失败时链接会掉进 loose，不这样标就会当成正文链接混进清单）
      var proofText = blocks.filter(function (b) { return b.proof; })
        .map(function (b) { return String(b.regionText || b.text || ''); }).join('\n');
      var contentText = blocks.filter(function (b) { return !b.proof; })
        .map(function (b) { return String(b.regionText || b.text || ''); }).join('\n');
      var loose = panFromNode(scope);
      loose.forEach(function (p) {
        var dup = pan.some(function (q) { return q.surl === p.surl; });
        if (dup) return;
        p.source = (proofText && proofText.indexOf(p.surl) >= 0) ? 'proof' : 'loose';
        pan.push(p);
      });
      // 跨楼层兜底（常见写法：楼主在 1F 公开网盘链接，把付费解压码/提取码放在 B1F 自己的回帖里；或反之）：
      // 仅当主售价块所在楼层一条非自购证明网盘链接都没扫到时，补扫楼主首帖（#td_tpc）及楼主本人的其他楼层。
      if (!pan.some(function (p) { return p && p.source !== 'proof'; })) {
        var extraNodes = [];
        var opFirst = tpcCell || doc.querySelector('#read_tpc') || tpc;
        if (opFirst && opFirst !== scope && !(scope.contains && scope.contains(opFirst))) {
          extraNodes.push(opFirst);
        }
        if (opUid && doc.querySelectorAll) {
          Array.prototype.slice.call(doc.querySelectorAll('tr')).forEach(function (tr) {
            if (!tr.querySelector('a[href*="uid-' + opUid + '"]')) return;
            var floor = tr.querySelector('[id^="read_"], .tpc_content');
            if (!floor || floor === scope) return;
            if (scope.contains && scope.contains(floor)) return;
            if (extraNodes.some(function (n) { return n === floor || (n.contains && n.contains(floor)); })) return;
            extraNodes.push(floor);
          });
        }
        extraNodes.forEach(function (node) {
          var found = panFromNode(node);
          if (!found.length) return;
          found.forEach(function (p) {
            if (pan.some(function (q) { return q.surl === p.surl; })) return;
            p.source = (proofText && proofText.indexOf(p.surl) >= 0) ? 'proof' : 'loose';
            pan.push(p);
          });
          scopeText = scopeText + '\n' + visibleText(node);
        });
      }
      pan = dedupePan(pan);
      // 同一行的「链接 … 提取码 xxxx」按行配对（多链接多码时也能各自对上）
      pan.forEach(function (p) {
        if (p.pwd) return;
        var near = pwdFromNearbyText(scopeText, p.surl);
        if (near) {
          p.pwd = near;
          p.url = 'https://pan.baidu.com/s/' + p.surl + '?pwd=' + near;
        }
      });
      pan.forEach(function (p) { if (p.pwd) codes.push({ code: p.pwd, kind: 'pwd', source: p.source }); });
      // 给每条链接记一下「链接前面的标签」（同一行里链接之前那段文字），
      // 设置里的「排除网盘链接」正则命中就标 excluded，推送时跳过。
      pan.forEach(function (p) {
        var labels = [], idx = -1;
        while ((idx = scopeText.indexOf(p.surl, idx + 1)) >= 0) {
          var lineStart = scopeText.lastIndexOf('\n', idx);
          var lineEnd = scopeText.indexOf('\n', idx);
          var line = scopeText.slice(lineStart + 1, lineEnd < 0 ? scopeText.length : lineEnd);
          labels.push(oneLine(line.split(p.surl)[0]).slice(-80));
        }
        p.label = labels.join(' | ');
        p.excluded = false;
        if (labels.length && RE.excludePan) {
          // 「包含省流 / 包含MP3」是在说这份分享里还带了什么，不是「这条链接是 MP3」，
          // 先把这类短语从判定文本里剔掉，再看排除词；保留词仍按原文判。
          var cleanLabel = p.label;
          if (RE.includeWord) {
            var incRe = new RegExp('(?:' + RE.includeWord.source + ')[^，。；;、|/+]{0,16}', 'gi');
            cleanLabel = p.label.replace(incRe, ' ');
          }
          var hasExclude = RE.excludePan.test(cleanLabel);
          var hasKeep = RE.keepPan ? RE.keepPan.test(p.label) : false;
          RE.excludePan.lastIndex = 0;
          if (RE.keepPan) RE.keepPan.lastIndex = 0;
          // 「原档+MP3」这种混合标签按保留处理：宁可多推，不可漏掉原档
          p.excluded = hasExclude && !hasKeep;
        }
      });
      // 正文其他位置的关键词提取码（不跑裸行兜底，避免把普通单词当码）
      extractCodes(scopeText, { bare: false }).forEach(function (c) {
        var dup = codes.some(function (q) { return String(q.code).toLowerCase() === String(c.code).toLowerCase(); });
        if (dup) return;
        c.source = (proofText.indexOf(c.code) >= 0 && contentText.indexOf(c.code) < 0) ? 'proof' : 'loose';
        codes.push(c);
      });
      codes = dedupeCodes(codes);

      // 给缺 pwd 的非自购证明网盘链接补提取码或挂候选列表：
      //  - 若全帖（非 proof、非 unzip）只有 1 个未配对的 4 位码（典型场景：正文公开 2 条链接 + 购买块 1 个提取码），
      //    直接共享补到每条缺 pwd 的链接；原始 bare 记录仍保留（避免歧义丢失）。
      //  - 若有多个 4 位提取码候选，不硬改显示 URL，挂 p.pwdCands 交由推送工作页依次组合尝试。
      var contentPan = pan.filter(function (p) { return p && p.source !== 'proof'; });
      var missingPan = contentPan.filter(function (p) { return !p.pwd; });
      if (missingPan.length) {
        var usedPwds = {};
        contentPan.forEach(function (p) {
          if (p.pwd) usedPwds[String(p.pwd).toLowerCase()] = 1;
        });
        var rawCands = codes.filter(function (c) {
          return c && c.source !== 'proof' && !c.unzip && PAN_PWD_ONLY_RE.test(String(c.code || ''));
        });
        var unassigned = rawCands.filter(function (c) { return !usedPwds[String(c.code).toLowerCase()]; });
        if (unassigned.length === 1) {
          var singleCode = unassigned[0].code;
          missingPan.forEach(function (p) {
            p.pwd = singleCode;
            p.url = 'https://pan.baidu.com/s/' + p.surl + '?pwd=' + singleCode;
          });
        } else if (rawCands.length >= 1) {
          missingPan.forEach(function (p) {
            var cands = pwdCandidatesFor(p, codes, contentPan, false);
            if (cands.length) p.pwdCands = cands;
          });
        }
      }

      // 购买按钮可能不止一个（自购证明块也挂「购买」，pid 还是占位的 tpc）。
      // 硬约束：**买哪个 pid，必须能对上这个价格**：
      //   1) 主块自己的按钮；
      //   2) 主块所在片区（h6 → 下一个 h6 之间）里的按钮；
      //   3) 楼主块里「价格完全相同」的唯一一个按钮；
      // 都不满足就不买（no-button），不拿不相干的块凑数。
      var buyUrl = (main && !main.proof && main.buyUrl) || '';
      if (!buyUrl && main) {
        var sib = main.el.nextElementSibling;
        while (sib && !(sib.tagName && sib.tagName.toLowerCase() === 'h6')) {
          var inSib = sib.querySelector && sib.querySelector('input[value*="购买"], input.btn, input');
          var su = extractBuyUrl(inSib) || extractBuyUrl(sib);
          if (su) { buyUrl = su; break; }
          sib = sib.nextElementSibling;
        }
      }
      if (!buyUrl && main) {
        var same = blocks.filter(function (b) {
          return b.op && !b.proof && b.buyUrl && b.price === main.price;
        });
        if (same.length === 1) buyUrl = same[0].buyUrl;
      }
      // 价格：主售价块优先；块没解析出价（或压根没有 h6）时，退一步在正文范围里找「售价 N SP」，
      // 但排除自购证明那种 1e8 级价格
      var price = main ? main.price : 0;
      if (!price) {
        var fp = parsePrice(scopeText);
        if (fp > 0 && fp < 100000000) price = fp;
      }

      return {
        tid: tid,
        url: pageUrl,
        title: title,
        rj: rj,
        price: price,
        proofPrice: proofBlocks.length ? proofBlocks[0].price : 0,
        buyUrl: buyUrl,
        opUid: opUid,
        filteredUrl: (opUid && tid) ? (function () {
          try { return new URL('/read.php?tid-' + tid + '-uid-' + opUid + '.html', pageUrl).href; }
          catch (e) { return ''; }
        })() : '',
        hasBuyButton: !!buyUrl,
        blockCount: blocks.length,
        proofBlocks: proofBlocks.length,
        pan: pan,
        codes: codes,
        purchased: pan.some(function (p) { return p.source === 'content'; }),
        dbgScope: scopeKind + ':' + ((scope.id || '') || String(scope.className || '').split(' ')[0] || ''),
        dbgMainPrice: main ? main.price : 0,
        dbgPrices: blocks.map(function (b) { return b.price; }),
        size: (function () {
          var m = /\[(\d+(?:\.\d+)?\s*[GMK]B?)\]/i.exec(title) || /\[(\d+(?:\.\d+)?\s*[GMK]B?)\]/i.exec(body);
          return m ? m[1] : '';
        })()
      };
    }

    /**
     * 为单条网盘链接生成有序去重的 4 位提取码候选（最多 6 个）：
     *   1) 链接本身已有的 pwd / pwdCands；
     *   2) codes 中非 proof、非 unzip 的 4 位码（未配对优先、购买块 content 优先于 loose）；
     *   3) allowUnzipFallback 为真且前面全空时，兜底购买块 content 里的 4 位 unzip 码（防作者把提取码写成「密码」）。
     */
    function pwdCandidatesFor(panItem, codes, allPans, allowUnzipFallback) {
      var out = [], seen = {};
      function add(code) {
        code = String(code || '').trim();
        if (!PAN_PWD_ONLY_RE.test(code)) return;
        var low = code.toLowerCase();
        if (seen[low] || out.length >= 6) return;
        seen[low] = 1;
        out.push(code);
      }
      if (panItem && panItem.pwd) add(panItem.pwd);
      if (panItem && Array.isArray(panItem.pwdCands)) panItem.pwdCands.forEach(add);

      var usedByOthers = {};
      (allPans || []).forEach(function (q) {
        if (!q || q === panItem || (panItem && q.surl && q.surl === panItem.surl)) return;
        if (q.pwd) usedByOthers[String(q.pwd).toLowerCase()] = 1;
      });
      var validCodes = (codes || []).filter(function (c) {
        return c && c.source !== 'proof' && PAN_PWD_ONLY_RE.test(String(c.code || ''));
      });
      var nonUnzip = validCodes.filter(function (c) { return !c.unzip; });
      [
        nonUnzip.filter(function (c) { return c.source === 'content' && !usedByOthers[String(c.code).toLowerCase()]; }),
        nonUnzip.filter(function (c) { return c.source !== 'content' && !usedByOthers[String(c.code).toLowerCase()]; }),
        nonUnzip.filter(function (c) { return c.source === 'content' && usedByOthers[String(c.code).toLowerCase()]; }),
        nonUnzip.filter(function (c) { return c.source !== 'content' && usedByOthers[String(c.code).toLowerCase()]; })
      ].forEach(function (group) {
        group.forEach(function (c) { add(c.code); });
      });

      if (!out.length && allowUnzipFallback !== false) {
        validCodes.filter(function (c) { return c.unzip && c.source === 'content'; })
          .forEach(function (c) { add(c.code); });
      }
      return out;
    }

    function dedupeCodes(list) {
      var seen = {}, out = [];
      list.forEach(function (c) {
        var k = String(c.code).toLowerCase();
        if (!seen[k]) { seen[k] = 1; out.push(c); }
      });
      return out;
    }

    function parseListDocument(doc) {
      if (!doc) return [];
      var items = [];
      var seen = {};
      Array.prototype.slice.call(doc.querySelectorAll('a[href]')).forEach(function (a) {
        var href = a.getAttribute('href') || '';
        if (href.indexOf('read.php?tid-') < 0 && href.indexOf('read.php?tid=') < 0) return;
        // 帖子正文 / 引用块里的链接不是列表项
        var p = a.parentNode, bad = false;
        while (p && p.nodeType === 1) {
          var cls = String(p.className || '');
          if (p.id === 'read_tpc' || cls.indexOf('tpc_content') >= 0 || cls.indexOf('quote') >= 0) { bad = true; break; }
          p = p.parentNode;
        }
        if (bad) return;
        var tid = parseTid(href);
        if (!tid || seen[tid]) return;
        var textTitle = oneLine(textOf(a));
        var attrTitle = oneLine(a.getAttribute('title') || '');
        var title = attrTitle.length > textTitle.length ? attrTitle : textTitle;
        title = title || textTitle;
        if (!title) return;
        seen[tid] = 1;
        items.push({
          tid: tid,
          url: a.href || href,
          title: title,
          rj: extractRJ(title),
          size: (function () {
            var m = /\[(\d+(?:\.\d+)?\s*[GMK]B?)\]/i.exec(title);
            return m ? m[1] : '';
          })(),
          panHint: /度盘|百度/.test(title)
        });
      });
      return items;
    }

    /* ---------- 清单数据 ---------- */

    function emptyTask(tid) {
      return {
        tid: tid, url: '', title: '', rj: [], price: 0, size: '',
        pan: [], codes: [], status: 'queued', note: '',
        addedAt: Date.now(), updatedAt: Date.now()
      };
    }

    /**
     * 只留「正文/购买内容」里的链接和码；自购证明块（price>=1e8 或标签命中）整块不要。
     * 解析结果 parsed.pan 里仍保留 proof 项，供帖子页卡片显示「另有自购证明 N 条」，
     * 但落进任务记录的必须是过滤后的。
     */
    function keepContent(list) {
      return (list || []).filter(function (x) { return x && x.source !== 'proof'; });
    }

    function sanitizeTask(t) {
      if (!t) return t;
      t.pan = keepContent(t.pan);
      t.codes = keepContent(t.codes);
      return t;
    }

    function buildTask(parsed, base) {
      var t = base ? JSON.parse(JSON.stringify(base)) : emptyTask(parsed.tid);
      t.tid = parsed.tid || t.tid;
      t.url = parsed.url || t.url;
      if (parsed.title) t.title = parsed.title;
      t.rj = parsed.rj && parsed.rj.length ? parsed.rj : t.rj;
      t.price = parsed.price || t.price || 0;
      t.size = parsed.size || t.size || '';
      // 页面没解析出东西时保留旧值，别把上次拿到的链接冲掉
      var pan = keepContent(parsed.pan);
      if (pan.length) t.pan = pan; else t.pan = keepContent(t.pan);
      var codes = keepContent(parsed.codes);
      if (codes.length) t.codes = codes; else t.codes = keepContent(t.codes);
      t.proofBlocks = parsed.proofBlocks || 0;
      t.status = t.pan.length ? 'ready' : (t.price ? 'priced' : 'parsed');
      t.error = '';
      t.updatedAt = Date.now();
      return t;
    }

    function mergeTask(list, task) {
      var i = -1;
      for (var k = 0; k < list.length; k++) if (list[k].tid === task.tid) { i = k; break; }
      var out = list.slice();
      if (i >= 0) out[i] = task; else out.push(task);
      return out;
    }

    /* ---------- 导出 ---------- */

    function csvCell(v) {
      var s = v == null ? '' : String(v);
      if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    }

    function toCsv(tasks) {
      var head = ['tid', 'title', 'rj', 'price', 'size', 'pan_url', 'pwd', 'codes', 'status', 'url', 'added_at', 'updated_at'];
      var rows = [head.join(',')];
      (tasks || []).forEach(function (t) {
        var pan = (t.pan || [])[0] || {};
        var pwd = pan.pwd || ((t.codes || []).filter(function (c) { return c.kind === 'pwd'; })[0] || {}).code || '';
        rows.push([
          t.tid, t.title, (t.rj || []).join(' '), t.price || '', t.size || '',
          pan.url || '', pwd,
          (t.codes || []).map(function (c) { return c.code; }).join(' '),
          t.status || '', t.url || '',
          t.addedAt ? new Date(t.addedAt).toISOString() : '',
          t.updatedAt ? new Date(t.updatedAt).toISOString() : ''
        ].map(csvCell).join(','));
      });
      return '\ufeff' + rows.join('\r\n') + '\r\n';
    }

    function toJson(tasks) {
      return JSON.stringify({ exportedAt: new Date().toISOString(), tasks: tasks || [] }, null, 2);
    }

    /**
     * 自动购买的门槛判断。本轮只判断、不发请求（真扣 SP 不可逆）。
     * why: off / no-button / bought / no-price / over-post / over-day / ok
     */
    function buyDecision(parsed, cfg, spentToday) {
      cfg = cfg || {};
      if (!cfg.on) return { ok: false, why: 'off' };
      if (!parsed || !parsed.hasBuyButton) return { ok: false, why: 'no-button' };
      if (parsed.purchased) return { ok: false, why: 'bought' };
      if (!(parsed.price > 0)) return { ok: false, why: 'no-price' };
      var maxPost = Number(cfg.maxPost) || 0;
      var maxDay = Number(cfg.maxDay) || 0;
      if (maxPost > 0 && parsed.price > maxPost) return { ok: false, why: 'over-post' };
      var spent = Number(spentToday) || 0;
      if (maxDay > 0 && spent + parsed.price > maxDay) return { ok: false, why: 'over-day' };
      return { ok: true, why: 'ok' };
    }

    return {
      version: '0.11.7',
      textOf: textOf,
      normalize: normalize,
      oneLine: oneLine,
      visibleText: visibleText,
      parseTid: parseTid,
      parsePrice: parsePrice,
      extractRJ: extractRJ,
      extractPan: extractPan,
      extractCodes: extractCodes,
      pwdCandidatesFor: pwdCandidatesFor,
      extractBuyUrl: extractBuyUrl,
      collectBlocks: collectBlocks,
      parsePostDocument: parsePostDocument,
      parseListDocument: parseListDocument,
      emptyTask: emptyTask,
      buildTask: buildTask,
      sanitizeTask: sanitizeTask,
      keepContent: keepContent,
      mergeTask: mergeTask,
      buyDecision: buyDecision,
      applyRules: applyRules,
      ruleDefs: RULE_DEFS,
      defaultRules: DEFAULT_RULES,
      toCsv: toCsv,
      toJson: toJson
    };
  })() : null;

  /* ---------- node / jsdom 测试入口 ---------- */
  if (IS_NODE_MOD) {
    module.exports = CORE;
    return;
  }

  var WIN = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  /* ============================================================
   * 1. 站点判定
   * ============================================================ */
  function isSouthPlusHost(host) {
    return HOST_RE.test(String(host || location.hostname || ''));
  }

  var hasGM = typeof GM_getValue === 'function';
  var KEY_TASKS = 'spc:tasks:v1';
  var KEY_UI = 'spc:ui:v1';

  function gmGet(key, dflt) {
    try {
      if (hasGM) return GM_getValue(key, dflt);
      var raw = localStorage.getItem(key);
      return raw == null ? dflt : JSON.parse(raw);
    } catch (e) { return dflt; }
  }
  function gmSet(key, val) {
    try {
      if (hasGM) GM_setValue(key, val);
      else localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { /* 存储失败不影响页面 */ }
  }

  var KEY_PUSH = 'spc:push:v1';
  var KEY_PUSH_WORKER = 'spc:push:worker';
  var KEY_PUSH_CURRENT = 'spc:push:current';
  var KEY_PUSH_HB = 'spc:push:hb';
  var KEY_PUSH_CAPTCHA = 'spc:push:captcha';
  var KEY_PUSH_OWNER = 'spc:push:owner';
  var PAN_OWNER_TTL = 15000;
  var panNavigating = false;

  function panTabId() {
    if (window.__spcTabId) return window.__spcTabId;
    var id = '';
    try {
      id = sessionStorage.getItem('spc:tab:id') || '';
      if (!id) {
        id = 't' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
        sessionStorage.setItem('spc:tab:id', id);
      }
    } catch (e) {
      id = 't' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }
    window.__spcTabId = id;
    return id;
  }
  function panIsOwnerAlive(owner) {
    return !!(owner && owner.id && owner.at && (Date.now() - Number(owner.at) < PAN_OWNER_TTL));
  }
  function panHasWorkerHash() {
    return /#spc-worker\b/i.test(String(location.hash || ''));
  }
  function panHasWorkerFlag() {
    if (panHasWorkerHash()) return true;
    try { return sessionStorage.getItem('spc:tab:worker') === '1'; } catch (e) { return false; }
  }
  function panMarkWorkerTab() {
    try { sessionStorage.setItem('spc:tab:worker', '1'); } catch (e) {}
  }
  function panClaimOwner(force) {
    var myId = panTabId();
    var curOwner = gmGet(KEY_PUSH_OWNER, null);
    if (!force && panIsOwnerAlive(curOwner) && curOwner.id !== myId) return false;
    gmSet(KEY_PUSH_OWNER, { id: myId, at: Date.now() });
    panMarkWorkerTab();
    return true;
  }
  function panOwnsWorker() {
    var myId = panTabId();
    var curOwner = gmGet(KEY_PUSH_OWNER, null);
    if (curOwner && curOwner.id === myId) return true;
    if (!panIsOwnerAlive(curOwner) && panHasWorkerFlag()) return panClaimOwner(false);
    return false;
  }
  function panIsActivePushStatus(st) {
    return st === 'opening' || st === 'pending';
  }
  function panSurlFromUrl(u) {
    var s = String(u || '');
    var m = s.match(/\/s\/([A-Za-z0-9_-]+)/);
    if (m) return m[1];
    var q = s.match(/(?:^|[?&])surl=([A-Za-z0-9_-]+)/i);
    if (q) return q[1].charAt(0) === '1' ? q[1] : ('1' + q[1]);
    return '';
  }

  /* ============================================================
   * P2 推送工作页（pan.baidu.com）
   *   常驻这个标签页：从 spc:push:v1 取一条 pending → 打开分享页
   *   → 填提取码/提取文件 → 点「下载」→ 点「使用客户端下载」
   *   全程只靠文本匹配找按钮（百度 class 常变），失败写回状态。
   * ============================================================ */
  function panPushList() {
    var v = gmGet(KEY_PUSH, []);
    return Array.isArray(v) ? v : [];
  }
  function panUpdatePush(id, patch) {
    var list = panPushList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) list[i][k] = patch[k];
        break;
      }
    }
    savePush(list);
  }
  function panCurrent() { return String(gmGet(KEY_PUSH_CURRENT, '') || ''); }

  /** 按可见文本点元素（百度按钮文案相对稳定，class 不稳） */
  function panClickText(words, maxLen) {
    var all = document.querySelectorAll('a,button,span,div,li,p,[role="button"],[aria-label]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.children && el.children.length > 3) continue;
      var t = String(el.textContent || '').replace(/\s+/g, '').trim();
      var alt = String(el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, '');
      if (alt && (!t || t.length < 1)) t = alt;
      if (!t || t.length > (maxLen || 14)) continue;
      var hit = false;
      for (var j = 0; j < words.length; j++) {
        if (t === words[j] || t.indexOf(words[j]) >= 0) { hit = true; break; }
      }
      if (!hit) continue;
      var r = el.getBoundingClientRect();
      if (!r || r.width < 2 || r.height < 2) continue;
      try { el.click(); } catch (e) { continue; }
      return el;
    }
    return null;
  }

  /** 文本匹配不到时，用 class/aria-label 兜底点 */
  function panClickSel(sels) {
    for (var i = 0; i < sels.length; i++) {
      var list = document.querySelectorAll(sels[i]);
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        var r = el.getBoundingClientRect();
        if (!r || r.width < 2 || r.height < 2) continue;
        try { el.click(); } catch (e) { continue; }
        return el;
      }
    }
    return null;
  }

  function panDialogRoot() {
    var sels = ['[role="dialog"]', '[class*="dialog" i]', '[class*="modal" i]', '[class*="popup" i]', '[class*="layer" i]'];
    for (var i = 0; i < sels.length; i++) {
      var list = document.querySelectorAll(sels[i]);
      for (var j = list.length - 1; j >= 0; j--) {
        var el = list[j];
        var r = el.getBoundingClientRect();
        if (!r || r.width < 40 || r.height < 20) continue;
        return el;
      }
    }
    return null;
  }

  function panFindClientTarget() {
    var dlg = panDialogRoot();
    var exact = ['使用客户端下载', '使用客户端'];
    var loose = ['客户端下载', '打开客户端'];
    function scan(scope, words, allowLoose) {
      var all = scope.querySelectorAll('a,button,span,div,li,p,[role="button"]');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.children && el.children.length > 3) continue;
        var t = String(el.textContent || '').replace(/\s+/g, '').trim();
        if (!t || t.length > 12) continue;
        var hit = false;
        for (var k = 0; k < words.length; k++) {
          if (t === words[k]) { hit = true; break; }
          if (allowLoose && t.indexOf(words[k]) >= 0) { hit = true; break; }
        }
        if (!hit) continue;
        var r = el.getBoundingClientRect();
        if (!r || r.width < 2 || r.height < 2) continue;
        return el;
      }
      return null;
    }
    // 先弹层，再全页（全页只认精确文案）
    var el = dlg && scan(dlg, exact, false);
    if (el) return { el: el, where: 'dialog' };
    el = dlg && scan(dlg, loose, true);
    if (el) return { el: el, where: 'dialog' };
    el = scan(document, exact, false);
    if (el) return { el: el, where: 'page' };
    // 全页的「客户端下载」多半是顶部下载客户端安装包，不认
    return null;
  }

  function panFillPwd(pwd) {
    if (!pwd) return false;
    var inp = document.querySelector('input#accessCode, input[name="accessCode"], input[placeholder*="提取码"]');
    if (!inp) return false;
    inp.focus();
    // 兼容 Vue / React 受控输入框：优先走原生 value setter 再派发 input/change
    try {
      var desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(inp, pwd);
      else inp.value = pwd;
    } catch (e) {
      inp.value = pwd;
    }
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /** 名字只做安全清洗：去首尾空白、限长、去控制字符；不按扩展名/关键词筛。 */
  function panCleanName(t) {
    t = String(t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 160) return '';
    return t;
  }

  /**
   * 按**网页结构**取文件：接口/内联 JSON 里凡是带 `server_filename` 且不是目录的对象，
   * 就是文件；大小取 `size`（字节）。不猜后缀、不按关键词过滤。
   */
  function panFilesFromJson(json) {
    var out = [], seen = {};
    (function walk(v, depth) {
      if (!v || depth > 12 || out.length >= 200) return;
      if (Object.prototype.toString.call(v) === '[object Array]') {
        for (var i = 0; i < v.length; i++) walk(v[i], depth + 1);
        return;
      }
      if (typeof v !== 'object') return;
      var isDir = v.isdir === 1 || v.isdir === true || v.isdir === '1' ||
        v.is_dir === 1 || v.is_dir === true || v.is_dir === '1';
      if (typeof v.server_filename === 'string' && !isDir) {
        var name = panCleanName(v.server_filename);
        if (name && !seen[name]) {
          seen[name] = 1;
          out.push({ name: name, size: Number(v.size || v.file_size || 0) || 0 });
        }
      }
      for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) walk(v[k], depth + 1);
    })(json, 0);
    return out;
  }

  function panIsSharePage() {
    var p = String(location.pathname || '');
    return /^\/s\//.test(p) || /^\/share\//.test(p);
  }

  function panIsInitPage() {
    return /^\/share\/init\b/i.test(String(location.pathname || ''));
  }

  /** 从分享页文件列表抓 {name,size}：仅在分享页（非提取码页、非用户自己网盘）执行，按结构取。 */
  function panCollectFiles() {
    var out = [], seen = {};
    if (!panIsSharePage() || panIsInitPage()) return out;
    function add(name, size, src) {
      name = panCleanName(name);
      if (!name || seen[name]) return;
      seen[name] = 1;
      if (out.length < 200) out.push({ name: name, size: Number(size) || 0 });
      if (src) out.src = src;
    }
    // 1) 接口缓存（最准：server_filename + size，只认当前分享的 surl，绝不串用别的分享/自己网盘）
    var cache = panLoadCache();
    var surl = panCurrentSurl();
    var hit = cache && surl && cache[surl];
    if (hit && hit.files && hit.files.length && Date.now() - hit.at < 6 * 3600 * 1000) {
      hit.files.forEach(function (f) { add(f.name, f.size, 'api'); });
      if (out.length) { out.src = 'api'; return out; }
    }
    // 2) DOM：只看文件列表容器里的名字节点
    var domSel = ['[class*="file-name"]', '[class*="filename"]', '.file-name', '.list-name',
      '[class*="file-item"] [title]', '[class*="file-list"] [title]', '[class*="file-item"] a[title]'];
    for (var si = 0; si < domSel.length; si++) {
      var list = document.querySelectorAll(domSel[si]);
      for (var i = 0; i < list.length; i++) {
        add(list[i].getAttribute('title') || list[i].textContent, 0);
      }
    }
    if (out.length) { out.src = 'dom'; return out; }
    // 3) 内联 JSON（同样按 server_filename 结构取）
    var data = document.querySelector('#locals-data, script#locals-data, script[type="application/json"]');
    if (data) {
      try {
        var rawJson = String(data.textContent || '{}').replace(/<[^>]*>/g, '');
        panFilesFromJson(JSON.parse(rawJson)).forEach(function (x) { add(x.name, x.size); });
        if (out.length) out.src = 'json';
      } catch (e) {}
    }
    return out;
  }

  function panCollectFileNames() {
    return panCollectFiles().map(function (x) { return x.name; });
  }

  function panFinish(id, status, error) {
    if (id) panUpdatePush(id, { status: status, error: error || '' });
    gmSet(KEY_PUSH_CURRENT, '');
    try { console.debug('[spc/push]', id, status, error || ''); } catch (e) {}
    var isJsdom = /jsdom/i.test(navigator.userAgent || '');
    // 拉大连续推链间隔（4s），降低频繁操作触发百度验证码的概率
    setTimeout(panNext, isJsdom ? 1200 : 4000);
  }

  /** 只读检测页面或接口是否触发百度验证码（绝不自动操作或绕过验证码，仅用于暂停并提醒用户人工处理） */
  function panDetectCaptcha(sinceAt) {
    var hit = window.__spcCaptchaHit;
    if (hit && (!sinceAt || hit.at >= sinceAt)) return hit.reason || '接口返回验证码';
    var isJsdom = /jsdom/i.test(navigator.userAgent || '');
    var sels = ['input[placeholder*="验证码"]', 'input[name*="vcode" i]', 'input[id*="vcode" i]',
      '[class*="vcode-input" i]', '[class*="captcha" i]', '.vcode-dialog', '.verify-dialog'];
    for (var i = 0; i < sels.length; i++) {
      var el = document.querySelector(sels[i]);
      if (!el) continue;
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      var vis = isJsdom ? (el.style.display !== 'none' && !el.hidden) : !!(r && r.width > 0 && r.height > 0);
      if (vis) return '页面出现验证码输入框';
    }
    var dlg = panDialogRoot();
    if (dlg) {
      var dt = String(dlg.textContent || '');
      if (/请输入验证码|安全验证|滑动验证|旋转验证|完成验证/.test(dt)) return '弹层提示需要验证';
    }
    return '';
  }

  /** 在网盘工作页顶部挂载醒目提示条，保留当前验证码页面不跳转，等用户人工验证后一键继续 */
  function panShowCaptchaBanner(id, info) {
    try {
      if (!window.__spcOrigTitle) window.__spcOrigTitle = document.title;
      if (document.title.indexOf('【需验证码】') !== 0) {
        document.title = '【需验证码】' + window.__spcOrigTitle;
      }
    } catch (e) {}
    var old = document.getElementById('spc-pan-captcha');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    if (!document.body) return;
    var bar = document.createElement('div');
    bar.id = 'spc-pan-captcha';
    bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483600;' +
      'background:#2b1f14;color:#ffe6c2;border:1px solid #d9822b;border-radius:8px;padding:10px 14px;' +
      'box-shadow:0 8px 28px rgba(0,0,0,.45);font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;' +
      'display:flex;align-items:center;gap:10px;max-width:92vw;';
    var label = (info && info.rj) ? info.rj : ('tid ' + (info && info.tid || ''));
    bar.innerHTML = '<span>⚠ <b>preprekikoeru 已暂停</b>：' + label + ' 触发百度验证码，请在此页完成验证/下载。</span>' +
      '<button type="button" data-act="done" style="background:#2c8a4b;color:#fff;border:0;border-radius:5px;padding:5px 10px;cursor:pointer;font-size:12px;white-space:nowrap">我已处理，继续下一条</button>' +
      '<button type="button" data-act="retry" style="background:#3a3d46;color:#e8e8ea;border:0;border-radius:5px;padding:5px 10px;cursor:pointer;font-size:12px;white-space:nowrap">稍后重试这条</button>';
    function clearBanner(nextStatus, errMsg) {
      if (bar.parentNode) bar.parentNode.removeChild(bar);
      try { if (window.__spcOrigTitle) document.title = window.__spcOrigTitle; } catch (e) {}
      gmSet(KEY_PUSH_CAPTCHA, null);
      gmSet(KEY_PUSH_CURRENT, '');
      window.__spcCaptchaHit = null;
      if (id) panUpdatePush(id, { status: nextStatus, error: errMsg || '' });
      setTimeout(panNext, 800);
    }
    bar.querySelector('[data-act="done"]').addEventListener('click', function () {
      var curRec = panPushList().filter(function (x) { return x.id === id; })[0];
      var st = (curRec && (curRec.status === 'browser-dl' || curRec.status === 'opened')) ? curRec.status : 'opened';
      clearBanner(st, '已人工验证完成');
    });
    bar.querySelector('[data-act="retry"]').addEventListener('click', function () {
      clearBanner('pending', '');
    });
    document.body.appendChild(bar);
  }

  function panEnterCaptcha(id, item, reason) {
    var info = {
      id: id,
      tid: String((item && item.tid) || ''),
      rj: (item && item.rj) || '',
      url: String(location.href || (item && item.url) || ''),
      reason: String(reason || '需要人工验证码'),
      at: Date.now()
    };
    panUpdatePush(id, { status: 'captcha', error: '触发百度验证码，请在网盘工作页人工处理（' + info.reason + '）' });
    gmSet(KEY_PUSH_CAPTCHA, info);
    panShowCaptchaBanner(id, info);
    try {
      if (typeof GM_notification === 'function') {
        GM_notification({
          title: 'preprekikoeru · 百度网盘需要验证码',
          text: (info.rj || ('tid ' + info.tid)) + ' 触发验证码，请切到网盘工作页补充验证码。',
          timeout: 10000,
          onclick: function () { try { window.focus(); } catch (e) {} }
        });
      }
    } catch (e) {}
    try { console.debug('[spc/push] captcha pause', info); } catch (e) {}
  }

  /** 失败时带一点页面结构，方便判断是「提取码页」还是「改版了」 */
  /** 只采集「UI 词」元素的快照，不碰文件名/正文，可直接贴到对话里 */
  function panUiSnapshot() {
    var WORDS = ['下载', '提取文件', '提取', '保存到网盘', '保存', '使用客户端下载', '客户端下载',
      '普通下载', '极速下载', '打开客户端', '全选', '播放', '分享'];
    var out = [];
    var all = document.querySelectorAll('a,button,span,div[role="button"],[class*="button" i]');
    for (var i = 0; i < all.length && out.length < 30; i++) {
      var el = all[i];
      if (el.children && el.children.length > 3) continue;
      var t = String(el.textContent || '').replace(/\s+/g, '').trim();
      if (!t || t.length > 12) continue;
      var hit = false;
      for (var k = 0; k < WORDS.length; k++) if (t === WORDS[k]) { hit = true; break; }
      if (!hit) continue;
      var r = el.getBoundingClientRect();
      if (!r || r.width < 2 || r.height < 2) continue;
      out.push({
        text: t, tag: el.tagName, cls: String(el.className || '').slice(0, 50),
        href: String(el.getAttribute('href') || '').slice(0, 30),
        w: Math.round(r.width), h: Math.round(r.height),
        y: Math.round(r.top)
      });
    }
    return out;
  }

  function panDebugInfo() {
    var hasPwd = !!document.querySelector('input#accessCode, input[name="accessCode"], input[placeholder*="提取码"]');
    var txt = String(document.body ? document.body.textContent : '');
    var app = document.querySelector('#app');
    return JSON.stringify({
      path: location.pathname,
      appChildren: app ? app.childElementCount : -1,
      bodyTextLen: txt.length,
      pwdInput: hasPwd,
      hasDownloadText: txt.indexOf('下载') >= 0,
      hasClientText: txt.indexOf('客户端') >= 0,
      iframes: document.querySelectorAll('iframe').length,
      files: panCollectFileNames().length
    });
  }

  function panRunShare(id, testOpts) {
    if (!panIsSharePage()) return;
    if (window.__spcPushRan === id) return;
    var item = panPushList().filter(function (x) { return x.id === id; })[0];
    if (!item) return panFinish(id, 'failed', '队列里没这条');
    // 已完成的推送项绝不重复执行（防多标签页/页面重载二次推送）
    if (!panIsActivePushStatus(item.status)) {
      if (panCurrent() === id) gmSet(KEY_PUSH_CURRENT, '');
      return;
    }
    var pageSurl = panCurrentSurl();
    var itemSurl = panSurlFromUrl(item.url);
    if (pageSurl && itemSurl && pageSurl !== itemSurl) {
      if (!/jsdom/i.test(navigator.userAgent || '') && panOwnsWorker() && item.url && !panNavigating) {
        panNavigating = true;
        location.href = item.url;
      }
      return;
    }
    window.__spcPushRan = id;

    var opt = testOpts || {};
    var isJsdom = /jsdom/i.test(navigator.userAgent || '');
    var startDelay = opt.startDelay != null ? opt.startDelay : 800;
    var pollDelay = opt.pollDelay != null ? opt.pollDelay : 500;
    var submitDelay = opt.submitDelay != null ? opt.submitDelay : 300;
    var retryDelay = opt.retryDelay != null ? opt.retryDelay : 3000;
    var postTryDelay = opt.postTryDelay != null ? opt.postTryDelay : 1800;
    var emptyGrace = opt.emptyGrace != null ? opt.emptyGrace : 3500;
    var endGrace = opt.endGrace != null ? opt.endGrace : 5000;
    var dlDelay = opt.dlDelay != null ? opt.dlDelay : 1200;
    var dlRetryAfter = opt.dlRetryAfter != null ? opt.dlRetryAfter : 3500;
    var maxWait = opt.maxWait != null ? opt.maxWait : 25000;

    // 候选提取码列表：主 pwd 在前，其余候选码按优先级依次自动尝试
    var cands = [];
    function pushCand(v) {
      v = String(v || '').trim();
      if (!v) return;
      var low = v.toLowerCase();
      if (cands.some(function (x) { return x.toLowerCase() === low; })) return;
      cands.push(v);
    }
    pushCand(item.pwd);
    if (Array.isArray(item.pwdCands)) item.pwdCands.forEach(pushCand);

    var started = Date.now();
    var candIdx = 0, pwdSeenAt = 0, lastTryAt = 0, lastTried = '', reclickedTry = false;
    var lastVerifyErr = null;
    var didDownload = false, dlClickedAt = 0, dlRetried = false, didSelect = false;

    function fail(msg) {
      panUpdatePush(id, { ui: panUiSnapshot() });
      panFinish(id, 'failed', msg + ' | ' + panDebugInfo());
    }

    function submitPwd(code) {
      panFillPwd(code);
      setTimeout(function () {
        panClickText(['提取文件', '提取'], 6) ||
          panClickSel(['#submitBtn', 'a[title="提取文件"]', 'button[type="submit"]']);
      }, submitDelay);
    }

    // 轮询：先处理提取码（支持多候选依次组合尝试）→ 找「下载」→ 识别小文件直下或客户端弹层
    function step() {
      var capReason = panDetectCaptcha(started);
      if (capReason) return panEnterCaptcha(id, item, capReason);
      if (Date.now() - started > maxWait) {
        return fail(didDownload ? '超时：没找到「使用客户端下载」' : '超时：没找到「下载」');
      }
      var inp = document.querySelector('input#accessCode, input[name="accessCode"], input[placeholder*="提取码"]');
      var inpVisible = false;
      if (inp) {
        var ir = inp.getBoundingClientRect ? inp.getBoundingClientRect() : null;
        inpVisible = isJsdom ? (inp.style.display !== 'none' && !inp.hidden) : !!(ir && ir.width > 0 && ir.height > 0);
      }
      if (inp && inpVisible) {
        if (!pwdSeenAt) pwdSeenAt = Date.now();
        var vres = window.__spcVerifyRes;
        var verifiedAfterTry = !!(vres && lastTryAt && vres.at >= lastTryAt);
        if (verifiedAfterTry && vres.errno === 0) {
          // /share/verify 已返回成功，等页面跳转，不误判失败
          if (Date.now() - lastTryAt < 10000) {
            setTimeout(step, pollDelay);
            return;
          }
        }
        if (verifiedAfterTry && vres.errno !== 0) lastVerifyErr = vres.errno;

        var canNext = !lastTryAt ||
          (verifiedAfterTry && vres.errno !== 0) ||
          (Date.now() - lastTryAt >= retryDelay);

        // 若首次提交发生在 /share/init 尚未绑定完事件时，2s 内无 verify 响应则补点一次
        if (!isJsdom && lastTryAt && !verifiedAfterTry && !reclickedTry &&
            Date.now() - lastTryAt >= 2000 && lastTried) {
          reclickedTry = true;
          submitPwd(lastTried);
          setTimeout(step, postTryDelay);
          return;
        }

        if (candIdx < cands.length) {
          if (canNext) {
            var code = cands[candIdx++];
            lastTried = code;
            lastTryAt = Date.now();
            reclickedTry = false;
            panUpdatePush(id, { triedPwds: cands.slice(0, candIdx) });
            submitPwd(code);
            setTimeout(step, postTryDelay);
            return;
          }
          setTimeout(step, pollDelay);
          return;
        }
        var waitEnd = lastTryAt
          ? ((verifiedAfterTry && vres.errno !== 0) || (Date.now() - lastTryAt >= endGrace))
          : (Date.now() - pwdSeenAt >= emptyGrace);
        if (waitEnd) {
          return fail(cands.length
            ? ('提取码无效（已尝试 ' + cands.length + ' 个' + (lastVerifyErr != null ? '，errno=' + lastVerifyErr : '') + '）')
            : '需要提取码，但帖子未解析到提取码');
        }
        setTimeout(step, pollDelay);
        return;
      }
      if (lastTried && item.pwd !== lastTried) {
        item.pwd = lastTried;
        panUpdatePush(id, { pwd: lastTried });
      }
      // 文件列表出来了就先记名字（对账用）
      try {
        var metas = panCollectFiles();
        if (metas.length && JSON.stringify(metas) !== JSON.stringify(item.filesMeta || [])) {
          panUpdatePush(id, {
            files: metas.map(function (x) { return x.name; }),
            filesMeta: metas,
            filesSrc: metas.src || 'dom',
            filesAt: Date.now()
          });
          item.files = metas.map(function (x) { return x.name; });
          item.filesMeta = metas;
        }
      } catch (e) {}

      if (!didDownload) {
        var latestDl = panPushList().filter(function (x) { return x.id === id; })[0];
        if (!latestDl || !panIsActivePushStatus(latestDl.status)) {
          if (panCurrent() === id) gmSet(KEY_PUSH_CURRENT, '');
          return;
        }
        if (!didSelect) {
          var sel = panClickText(['全选'], 4);
          if (sel) { didSelect = true; setTimeout(step, 600); return; }
        }
        var d = panClickText(['下载'], 4) ||
          panClickSel(['[class*="download" i]', '[aria-label*="下载"]', '[title*="下载"]', 'button[class*="dl" i]']);
        if (d) {
          didDownload = true;
          dlClickedAt = Date.now();
          setTimeout(function () { lookClient(); }, dlDelay);
          return;
        }
      } else {
        return lookClient();
      }
      setTimeout(step, pollDelay);
    }

    function lookClient() {
      var capReason = panDetectCaptcha(started);
      if (capReason) return panEnterCaptcha(id, item, capReason);
      // 小文件点击「下载」后百度不弹客户端框，而是直接走 /api/sharedownload 触发浏览器原生下载：
      // 命中后立即收尾，绝不再重复点「下载」导致重复下几十份！
      if (window.__spcDirectDlAt && dlClickedAt && window.__spcDirectDlAt >= dlClickedAt) {
        panUpdatePush(id, { clicked: { text: '下载(浏览器直下)', where: 'direct' } });
        return panFinish(id, 'browser-dl', '小文件已由浏览器直接下载');
      }
      if (Date.now() - started > maxWait + 5000) {
        return fail('没找到「使用客户端下载」' + (panDialogRoot() ? '（弹层在，但没有客户端入口）' : '（没有弹层）'));
      }
      var hit = panFindClientTarget();
      if (hit) {
        var latestCli = panPushList().filter(function (x) { return x.id === id; })[0];
        if (!latestCli || !panIsActivePushStatus(latestCli.status)) {
          if (panCurrent() === id) gmSet(KEY_PUSH_CURRENT, '');
          return;
        }
        var desc = {
          tag: hit.el.tagName, cls: String(hit.el.className || '').slice(0, 60),
          text: String(hit.el.textContent || '').replace(/\s+/g, '').slice(0, 20),
          where: hit.where,
          href: String(hit.el.getAttribute('href') || '').slice(0, 40)
        };
        try { console.debug('[spc/push] click client', desc); } catch (e) {}
        panUpdatePush(id, { clicked: desc, ui: panUiSnapshot() });
        try { hit.el.click(); } catch (e) {}
        // 点的是 baiduyun:// 链接才算真唤起；JS 触发的只能记「已触发」
        var opened = /^baiduyun:\/\//i.test(desc.href || '');
        return panFinish(id, opened ? 'opened' : 'dispatch-sent', opened ? '' : '已发送到客户端，等浏览器确认');
      }
      // 有些皮肤首次点「下载」没弹层，但最多只允许补点 1 次，避免把浏览器直下小文件点成循环轰炸
      if (!dlRetried && dlClickedAt && Date.now() - dlClickedAt >= dlRetryAfter && !panDialogRoot()) {
        dlRetried = true;
        panClickText(['下载'], 4);
      }
      setTimeout(lookClient, pollDelay);
    }

    setTimeout(step, startDelay);
  }

  function panNext() {
    if (gmGet(KEY_PUSH_WORKER, false) !== true) return;
    if (gmGet(KEY_PUSH_CAPTCHA, null)) return;
    if (panNavigating || !panOwnsWorker()) return;
    if (panCurrent()) return;
    var next = panPushList().filter(function (x) { return x.status === 'pending'; })[0];
    if (!next) return;
    panNavigating = true;
    gmSet(KEY_PUSH_CURRENT, next.id);
    panUpdatePush(next.id, { status: 'opening', error: '' });
    location.href = next.url;
  }

  var PAN_CACHE_KEY = 'spc:pan:lastfiles';

  function panSaveCache(cache) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(PAN_CACHE_KEY, cache);
      else localStorage.setItem(PAN_CACHE_KEY, JSON.stringify(cache));
    } catch (e) {}
  }

  function panLoadCache() {
    try {
      if (typeof GM_getValue === 'function') return GM_getValue(PAN_CACHE_KEY, null);
      var raw = localStorage.getItem(PAN_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function panCurrentSurl() {
    return panSurlFromUrl(String(location.pathname || '') + String(location.search || ''));
  }

  /** 从分享页接口响应里截文件列表（只认分享页上的 /share/list 或 /api/sharedownload，绝不抓用户自己网盘 /api/list） */
  function panCapture(httpUrl, text) {
    if (!panIsSharePage()) return;
    if (!text || text.length > 3000000) return;
    if (text.indexOf('server_filename') < 0) return;
    if (!/\/share\/list|\/api\/sharedownload/i.test(String(httpUrl || ''))) return;
    var j;
    try { j = JSON.parse(text); } catch (e) { return; }
    var files = panFilesFromJson(j);
    if (!files.length) return;
    var key = panCurrentSurl();
    if (!key) return;
    var cache = panLoadCache() || {};
    try {
      var caps = gmGet('spc:pan:cap', []) || [];
      caps.push({ key: key, n: files.length, at: Date.now() });
      gmSet('spc:pan:cap', caps.slice(-20));
    } catch (e) {}
    cache[key] = { at: Date.now(), files: files };
    // 只留最近 10 个分享
    var keys = Object.keys(cache);
    if (keys.length > 10) keys.slice(0, keys.length - 10).forEach(function (k) { delete cache[k]; });
    panSaveCache(cache);
    // 正在处理的这条与当前分享页 surl 匹配时立刻写回（避免串写到别的分享项）
    try {
      var curId = String(gmGet(KEY_PUSH_CURRENT, '') || '');
      if (curId) {
        var curItem = panPushList().filter(function (x) { return x.id === curId; })[0];
        var curUrl = String((curItem && curItem.url) || curId);
        if (curUrl.indexOf(key) >= 0 || curUrl.indexOf(key.replace(/^1/, '')) >= 0) {
          var cur = (panLoadCache() || {})[key];
          if (cur && cur.files && cur.files.length) {
            panUpdatePush(curId, {
              files: cur.files.map(function (x) { return x.name; }),
              filesMeta: cur.files,
              filesSrc: 'api',
              filesAt: Date.now()
            });
          }
        }
      }
    } catch (e) {}
    try { console.debug('[spc/pan] cached files', files.length); } catch (e) {}
  }

  function installPanHooks() {
    // Tampermonkey 里 window 是沙箱，页面请求走的是 unsafeWindow 那份构造函数
    var W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    try { W.__spcHookAt = Date.now(); } catch (e) {}
    try {
      if (typeof GM_setValue === 'function') GM_setValue('spc:pan:hooked', Date.now());
      else localStorage.setItem('spc:pan:hooked', String(Date.now()));
    } catch (e) {}
    try {
      var X = W.XMLHttpRequest;
      if (X && X.prototype && !X.prototype.__spcPatched) {
        var XO = X.prototype.open, XS = X.prototype.send;
        X.prototype.open = function (m, u) {
          try { this.__spcUrl = String(u || ''); } catch (e) {}
          return XO.apply(this, arguments);
        };
        X.prototype.send = function () {
          var xhr = this;
          try {
            xhr.addEventListener('load', function () {
              try { panNoteReq(xhr.__spcUrl, xhr.responseText); } catch (e) {}
            });
          } catch (e) {}
          return XS.apply(this, arguments);
        };
        X.prototype.__spcPatched = true;
      }
    } catch (e) {}
    try {
      var of = W.fetch;
      if (of && !of.__spcPatched) {
        var wrapped = function (input) {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          var p = of.apply(this, arguments);
          try {
            p.then(function (res) {
              try { res.clone().text().then(function (t) { panNoteReq(url, t); }); } catch (e) {}
              return res;
            });
          } catch (e) {}
          return p;
        };
        wrapped.__spcPatched = true;
        W.fetch = wrapped;
      }
    } catch (e) {}
  }

  /** 记一条请求日志（只看有没有文件字段，不存正文），并在命中时喂给 panCapture */
  function panNoteReq(url, text) {
    try {
      var u = String(url || '');
      var str = text ? String(text) : '';
      var rec = { u: u.split('?')[0].slice(0, 80), len: str.length, name: str.indexOf('server_filename') >= 0 ? 1 : 0, at: Date.now() };
      // 只记录结构：顶层字段名 + 列表首条的字段名/条目数/目录数，不记录任何值
      var j = null;
      try { j = JSON.parse(str); } catch (e) {}
      if (j && typeof j === 'object') {
        rec.json = 1;
        rec.keys = Object.keys(j).slice(0, 15);
        var scan = function (v, depth) {
          if (!v || depth > 6 || rec.itemKeys) return;
          if (Object.prototype.toString.call(v) === '[object Array]' && v.length && typeof v[0] === 'object' && v[0]) {
            rec.items = v.length;
            rec.itemKeys = Object.keys(v[0]).slice(0, 20);
            if ('isdir' in v[0]) rec.dirs = v.filter(function (x) { return x && (x.isdir === 1 || x.isdir === true); }).length;
            if ('server_filename' in v[0]) rec.names = v.length - (rec.dirs || 0);
            return;
          }
          if (typeof v === 'object') for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) scan(v[k], depth + 1);
        };
        scan(j, 0);
        // 首条文件名的过滤判定（只记长度/布尔，不记名字）
        try {
          var first = null;
          (function find(v, depth) {
            if (!v || depth > 8 || first) return;
            if (Object.prototype.toString.call(v) === '[object Array]') {
              for (var i = 0; i < v.length && !first; i++) {
                if (v[i] && typeof v[i] === 'object' && v[i].server_filename) first = v[i];
                else find(v[i], depth + 1);
              }
              return;
            }
            if (typeof v === 'object') for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) find(v[k], depth + 1);
          })(j, 0);
          if (first) {
            var nm = String(first.server_filename || '');
            rec.first = {
              len: nm.length,
              slash: nm.indexOf('/') >= 0 ? 1 : 0,
              cleaned: panCleanName(nm) ? 1 : 0,
              isdir: first.isdir
            };
          }
        } catch (e) {}
      } else {
        rec.json = 0;
        rec.head = str.slice(0, 1);
      }
      var log = gmGet('spc:pan:reqlog', []) || [];
      log.push(rec);
      gmSet('spc:pan:reqlog', log.slice(-40));
      if (j && typeof j === 'object') {
        if (/\/share\/verify/i.test(u)) {
          try { window.__spcVerifyRes = { errno: j.errno, at: Date.now() }; } catch (e) {}
        }
        if (/\/api\/sharedownload|\/share\/verify|\/share\/list/i.test(u) && panIsSharePage()) {
          if (j.errno === -20 || j.errno === -62 || j.errno === 132 || j.vcode_str || j.show_vcode) {
            try { window.__spcCaptchaHit = { reason: '接口返回验证码(errno=' + j.errno + ')', at: Date.now() }; } catch (e) {}
          }
        }
        if (/\/api\/sharedownload/i.test(u) && j.errno === 0 && panIsSharePage()) {
          try { window.__spcDirectDlAt = Date.now(); } catch (e) {}
        }
      }
      if (rec.name) panCapture(u, text);
    } catch (e) {}
  }

  function panWorkerBoot() {
    if (gmGet(KEY_PUSH_WORKER, false) !== true) return;
    // 测试钩子：只读地暴露文件名采集/请求记录/分享页驱动，便于 jsdom 验证
    try {
      window.__spcCollectFileNames = panCollectFileNames;
      window.__spcPanNoteReq = panNoteReq;
      if (/jsdom/i.test(navigator.userAgent || '')) window.__spcRunShare = panRunShare;
    } catch (e) {}
    var isJsdom = /jsdom/i.test(navigator.userAgent || '');
    // 单工作页租约互斥：只允许唯一活跃工作页驱动队列，防止用户另开网盘标签页抢单或重复推送
    var forceClaim = panHasWorkerHash();
    var canClaim = forceClaim || panHasWorkerFlag() || !panIsSharePage();
    if (!canClaim) {
      var curCheck = panCurrent();
      if (curCheck) {
        var curRec0 = panPushList().filter(function (x) { return x.id === curCheck; })[0];
        var pSurl0 = panCurrentSurl(), iSurl0 = curRec0 ? panSurlFromUrl(curRec0.url) : '';
        if (curRec0 && panIsActivePushStatus(curRec0.status) && pSurl0 && iSurl0 && pSurl0 === iSurl0) {
          canClaim = true;
        }
      }
    }
    if (!canClaim || !panClaimOwner(forceClaim)) return;

    function beat() {
      if (!panOwnsWorker()) return;
      var now = Date.now();
      gmSet(KEY_PUSH_HB, now);
      gmSet(KEY_PUSH_OWNER, { id: panTabId(), at: now });
    }
    beat();
    if (!isJsdom) {
      setInterval(beat, 5000);
      // 空闲时每 4s 看一眼队列：工作页先开着、帖子后入队/重试的情况也能捡到
      setInterval(function () { if (panOwnsWorker() && !panCurrent()) panNext(); }, 4000);
    }
    var cap = gmGet(KEY_PUSH_CAPTCHA, null);
    if (cap && panIsSharePage()) {
      panShowCaptchaBanner(cap.id, cap);
      return;
    }
    var cur = panCurrent();
    if (cur) {
      if (isJsdom) return; // jsdom 测试里不启动 25s 分享页轮询，避免进程退出悬挂
      var curItem = panPushList().filter(function (x) { return x.id === cur; })[0];
      if (!curItem || !panIsActivePushStatus(curItem.status)) {
        gmSet(KEY_PUSH_CURRENT, '');
        setTimeout(panNext, 800);
        return;
      }
      if (panIsSharePage()) {
        var pageSurl = panCurrentSurl();
        var itemSurl = panSurlFromUrl(curItem.url);
        if (pageSurl && itemSurl && pageSurl !== itemSurl) {
          if (curItem.url && !panNavigating) {
            panNavigating = true;
            location.href = curItem.url;
          }
          return;
        }
        setTimeout(function () { panRunShare(cur); }, 600);
      } else if (/login/i.test(location.pathname + location.search)) {
        panFinish(cur, 'failed', '需要登录百度网盘');
      } else {
        // 不在分享页（例如用户自己的 /disk/main 网盘主页）：绝不在这里抓文件或点按钮！
        // 若 current 对应一条有效待处理项则跳转过去，否则释放无效锁继续下一条。
        if (curItem.url && !panNavigating) {
          panNavigating = true;
          location.href = curItem.url;
        } else {
          gmSet(KEY_PUSH_CURRENT, '');
          setTimeout(panNext, 800);
        }
      }
      return;
    }
    setTimeout(panNext, 800);
  }

  if (IS_PAN_HOST) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', panWorkerBoot, { once: true });
    } else {
      panWorkerBoot();
    }
    return;
  }

  if (!isSouthPlusHost(location.hostname)) return;

  /* ============================================================
   * 2. GM 兼容层 + 存储
   * ============================================================ */

  var state = {
    // 旧版本把「自购证明」块里的链接也写进了任务，加载时先清一遍
    tasks: (gmGet(KEY_TASKS, []) || []).map(CORE.sanitizeTask)
      .sort(function (a, b) { return (a.addedAt || 0) - (b.addedAt || 0); }),
    ui: gmGet(KEY_UI, { collapsed: false, fetchPost: true }) || { collapsed: false, fetchPost: true },
    fetching: 0,
    queue: [],
    injected: 0,
    selected: {},         // 清单里被选中的 tid（内存态，不落存储）
    openFiles: {}         // 展开「文件 N」的 tid（内存态）
  };

  /* ---------- 设置：正则规则 + 自动购买 / 自动下载开关 ---------- */
  var KEY_CONF = 'spc:conf:v1';

  function defaultConf() {
    var rules = {};
    (CORE.ruleDefs || []).forEach(function (d) { rules[d.key] = { on: true, re: d.re }; });
    return {
      rev: 2,
      rules: rules,
      // 购买逻辑本轮未接入：开关和上限只保存，不发请求
      buy: { on: false, maxPost: 5, maxDay: 0 },
      pick: 'single',        // 清单卡片选中方式：single | double
      dl: { on: false }
    };
  }

  function loadConf() {
    var d = defaultConf();
    var raw = gmGet(KEY_CONF, null);
    if (!raw || typeof raw !== 'object') return d;
    // 老版本的购买设置只是占位（从没真下单过），升级到 rev2 时一次性回到新默认值：单次 5、每日 0
    if (raw.rev !== 2) { raw.buy = null; raw.dl = null; raw.rev = 2; }
    var OLD_EXCLUDE_PAN_RE = 'MP3|轻量|lite|歌词|字幕|台词';
    Object.keys(d.rules).forEach(function (k) {
      var r = raw.rules && raw.rules[k];
      if (!r || typeof r !== 'object') return;
      d.rules[k].on = r.on !== false;
      if (typeof r.re === 'string' && r.re) {
        // 若老配置保存的是原封不动的旧默认排除正则，平滑升级到新默认值；用户自定义正则保持不变
        if (k === 'excludePan' && r.re === OLD_EXCLUDE_PAN_RE) return;
        d.rules[k].re = r.re;
      }
    });
    if (raw.buy && typeof raw.buy === 'object') {
      d.buy.on = !!raw.buy.on;
      d.buy.maxPost = Math.max(0, parseInt(raw.buy.maxPost, 10) || 0);
      d.buy.maxDay = Math.max(0, parseInt(raw.buy.maxDay, 10) || 0);
    }
    if (raw.dl && typeof raw.dl === 'object') d.dl.on = !!raw.dl.on;
    d.pick = raw.pick === 'double' ? 'double' : 'single';
    return d;
  }

  var conf = loadConf();
  // 自动购买只在页面加载时就已开启的情况下生效：在设置页刚勾上不会立刻扣钱，刷新后才生效。
  // 关闭则立即生效。
  var buyArmed = conf.buy.on;
  // 启动时就把规则套到解析器上（写坏了的那条内部自动回退默认）
  CORE.applyRules(conf.rules);

  /* ---------- 自动购买：真扣 SP，不可逆 ---------- */
  var KEY_SPENT = 'spc:spent:v1';
  var KEY_BOUGHT = 'spc:bought:v1';   // 已成功买过的 tid（跨天也记，防重复扣费）
  var KEY_LASTBUY = 'spc:lastbuy:v1'; // 最近一次自动购买判断（诊断用，只存技术字段）

  function boughtList() {
    var v = gmGet(KEY_BOUGHT, []);
    return Array.isArray(v) ? v : [];
  }
  function markBought(tid, price) {
    var list = boughtList();
    if (list.some(function (x) { return x.tid === tid; })) return;
    list.push({ tid: tid, price: Number(price) || 0, at: Date.now() });
    gmSet(KEY_BOUGHT, list.slice(-500));
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function loadSpent() {
    var raw = gmGet(KEY_SPENT, null);
    if (!raw || typeof raw !== 'object' || raw.date !== todayKey()) {
      raw = { date: todayKey(), total: 0, log: [] };
    }
    raw.total = Number(raw.total) || 0;
    raw.log = raw.log || [];
    return raw;
  }
  function addSpent(tid, price) {
    var sp = loadSpent();
    sp.total += Number(price) || 0;
    sp.log.push({ tid: tid, price: Number(price) || 0, at: Date.now() });
    if (sp.log.length > 200) sp.log = sp.log.slice(-200);
    gmSet(KEY_SPENT, sp);
    return sp;
  }

  /** 记一条「这次为什么买/没买」到本地，设置页和诊断按钮都读它 */
  function recordBuy(tid, price, why, detail) {
    var sp = loadSpent();
    var rec = {
      tid: String(tid || ''), price: Number(price) || 0, why: why,
      at: Date.now(), maxPost: conf.buy.maxPost, maxDay: conf.buy.maxDay, spent: sp.total
    };
    if (detail) rec.detail = String(detail);
    gmSet(KEY_LASTBUY, rec);
    try { console.debug('[spc/buy]', rec); } catch (e) {}
    return rec;
  }

  function absUrl(u, base) {
    try { return new URL(u, base || location.href).href; } catch (e) { return u; }
  }

  /** 发购买请求。回调 err/ok；ok=true 只代表服务器 2xx/3xx，是否真买到靠回读页面确认 */
  function requestBuy(url, cb, base) {
    var full = absUrl(url, base);
    if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'GET',
        url: full,
        timeout: 20000,
        onload: function (res) {
          cb(null, res.status >= 200 && res.status < 400, res);
        },
        onerror: function () { cb(new Error('network')); },
        ontimeout: function () { cb(new Error('timeout')); }
      });
    } else {
      fetch(full, { credentials: 'same-origin' })
        .then(function (r) { cb(null, r.ok || r.type === 'opaqueredirect', r); })
        .catch(function (e) { cb(e); });
    }
  }

  /** 买完回读帖子页，确认「购买按钮没了 / 正文出现」；cb(购买后的解析 | null) */
  function verifyBuyForTask(parsed, tries, cb) {
    var url = parsed.url || location.href;
    fetchPost(url, function (err, p2) {
      if (!err && p2 && (p2.purchased || !p2.hasBuyButton)) return cb(p2);
      if (tries > 0) {
        setTimeout(function () { verifyBuyForTask(parsed, tries - 1, cb); }, 1500);
        return;
      }
      cb(null);
    });
  }

  /**
   * 队列里的自动购买：对「后台抓回来的这唯一一份解析结果」判断，
   * 满足条件就下单；成功后再回读拿到购买后的内容。done(finalParsed, why) 一定被调用。
   */
  function buyForTask(task, parsed, done) {
    if (!buyArmed || !conf.buy.on) return done(parsed, 'off');
    if (!parsed || !parsed.tid) return done(parsed, 'no-parsed');
    if (boughtList().some(function (x) { return x.tid === parsed.tid; })) return done(parsed, 'already');
    var dec = CORE.buyDecision(parsed, conf.buy, loadSpent().total);
    if (!dec.ok) {
      recordBuy(parsed.tid, parsed.price, dec.why);
      return done(parsed, dec.why);
    }
    recordBuy(parsed.tid, parsed.price, 'buying');
    task.status = 'buying';
    task.error = '';
    saveTasks();
    toast('自动购买 ' + parsed.price + ' SP');
    try {
      console.debug('[spc/buy] decide', {
        tid: parsed.tid, price: parsed.price, hasBuy: parsed.hasBuyButton,
        purchased: parsed.purchased, buyUrl: parsed.buyUrl ? 'yes' : 'no',
        caps: conf.buy
      });
    } catch (e) {}
    requestBuy(parsed.buyUrl, function (err, ok, res) {
      if (err || !ok) {
        task.status = 'buy-failed';
        task.error = err ? String((err && err.message) || err) : '购买请求被拒（登录态/校验码？）';
        recordBuy(parsed.tid, parsed.price, 'failed', 'HTTP ' + (res && res.status));
        saveTasks();
        toast('购买失败：' + task.error);
        return done(parsed, 'failed');
      }
      verifyBuyForTask(parsed, 2, function (p2) {
        if (!p2) {
          task.status = 'buy-unconfirmed';
          task.error = '请求已发出但页面没变化（verify 过期/购买被拒？）';
          recordBuy(parsed.tid, parsed.price, 'unconfirmed', 'HTTP ' + (res && res.status));
          saveTasks();
          toast('购买请求已发出，但没确认到结果，刷新核对');
          return done(parsed, 'unconfirmed');
        }
        addSpent(parsed.tid, parsed.price);
        markBought(parsed.tid, parsed.price);
        recordBuy(parsed.tid, parsed.price, 'ok');
        var pushed = enqueuePush(p2, task);
        if (pushed) toast('已购买 ' + parsed.price + ' SP，已排队推送 ' + pushed + ' 条链接');
        else toast('已购买 ' + parsed.price + ' SP');
        done(p2, 'ok');
      });
    }, parsed.url || location.href);
  }

  /* ---------- 推送队列（P2 自动下载）---------- */
  function pushList() {
    var v = gmGet(KEY_PUSH, []);
    if (!Array.isArray(v)) return [];
    // 0.8.x 的 files 是「任何带扩展名的字符串」乱扫出来的（连 ISO 时间戳都进过），
    // 没有 filesMeta 的一律清掉，等下次抓到真文件名再写。
    v.forEach(function (p) {
      if (p && p.files && !p.filesMeta) { p.files = []; }
    });
    return v;
  }
  function savePush(list) { gmSet(KEY_PUSH, (list || []).slice(-300)); }

  function pushId(tid, url) { return String(tid) + '|' + String(url || '').split('?')[0]; }

  /** 给单条推送项补齐提取码与候选列表（兼容旧任务重推） */
  function enrichPushItem(item, panObj, codes, allPans) {
    var nonUnzipCands = CORE.pwdCandidatesFor(panObj, codes, allPans, false);
    var allCands = CORE.pwdCandidatesFor(panObj, codes, allPans, true);
    var pwd = (panObj && panObj.pwd) || item.pwd || (nonUnzipCands.length === 1 ? nonUnzipCands[0] : '');
    var url = item.url || (panObj && panObj.url) || '';
    if (pwd && url && url.indexOf('pwd=') < 0) {
      url = url.split('?')[0] + '?pwd=' + pwd;
    }
    item.url = url;
    item.pwd = pwd;
    item.pwdCands = allCands;
    return item;
  }

  /** 购买成功后把这条任务的正文网盘链接排进推送队列（按 tid+链接 去重）
   *  task.noPush = 只入队购买：买了也不推（多 RJ 的帖子人工判断下载）
   *  p.excluded = 链接前面的标签命中设置里的「排除网盘链接」 */
  function enqueuePush(parsed, task) {
    if (!conf.dl.on) return 0;
    if (task && task.noPush) return 0;
    var pans = (parsed && parsed.pan ? parsed.pan : []).filter(function (p) {
      return p && p.url && p.source !== 'proof' && !p.excluded;
    });
    if (!pans.length) return 0;
    var codes = (parsed && parsed.codes) || (task && task.codes) || [];
    var list = pushList(), added = 0;
    pans.forEach(function (p) {
      var id = pushId(parsed.tid, p.url);
      if (list.some(function (x) { return x.id === id; })) return;
      var rec = enrichPushItem({
        id: id, tid: String(parsed.tid), url: p.url, pwd: p.pwd || '',
        pwdCands: [], rj: (parsed.rj || [])[0] || '', status: 'pending', error: '', at: Date.now()
      }, p, codes, pans);
      list.push(rec);
      added++;
    });
    if (added) savePush(list);
    return added;
  }

  /** 工作页进度写回任务（面板上能看到「已唤起客户端」） */
  function refreshPushStatus() {
    var byTid = {}, filesByTid = {}, metaByTid = {};
    // 从网盘页缓存回填（按推送 URL 里的 surl 查）
    try {
      var cache = gmGet(PAN_CACHE_KEY, null) || {};
      var list0 = pushList(), dirty = false;
      list0.forEach(function (p) {
        if (p.filesMeta && p.filesMeta.length) return;
        var m = String(p.url || '').match(/\/s\/([A-Za-z0-9_-]+)/);
        var hit = m && cache[m[1]];
        if (hit && hit.files && hit.files.length) {
          p.files = hit.files.map(function (x) { return x.name; });
          p.filesMeta = hit.files;
          p.filesSrc = 'api-cache';
          p.filesAt = hit.at || Date.now();
          dirty = true;
        }
      });
      if (dirty) savePush(list0);
    } catch (e) {}
    var rank = { captcha: 5, failed: 4, opening: 3, pending: 2, 'browser-dl': 1, 'dispatch-sent': 1, opened: 1 };
    pushList().forEach(function (p) {
      if (!byTid[p.tid] || (rank[p.status] || 0) >= (rank[byTid[p.tid]] || 0)) {
        byTid[p.tid] = p.status;
      }
      var metas = p.filesMeta || (p.files || []).map(function (f) { return { name: f, size: 0 }; });
      if (metas.length) {
        filesByTid[p.tid] = filesByTid[p.tid] || [];
        metaByTid[p.tid] = metaByTid[p.tid] || [];
        metas.forEach(function (m) {
          if (filesByTid[p.tid].indexOf(m.name) < 0) {
            filesByTid[p.tid].push(m.name);
            metaByTid[p.tid].push({ name: m.name, size: m.size || 0 });
          }
        });
      }
    });
    var changed = false;
    state.tasks.forEach(function (t) {
      var st = byTid[t.tid];
      var next = st ? (st === 'opened' ? '已唤起客户端'
        : st === 'dispatch-sent' ? '已发送客户端'
        : st === 'browser-dl' ? '浏览器已下载'
        : st === 'captcha' ? '需验证码'
        : st === 'failed' ? '推送失败' : '待推送') : '';
      if (t.dl !== next) { t.dl = next; changed = true; }
      var fs = filesByTid[t.tid] || [];
      if (JSON.stringify(t.dlFiles || []) !== JSON.stringify(fs)) { t.dlFiles = fs; changed = true; }
      var fm = metaByTid[t.tid] || [];
      if (JSON.stringify(t.dlFilesMeta || []) !== JSON.stringify(fm)) { t.dlFilesMeta = fm; changed = true; }
    });
    if (changed) { gmSet(KEY_TASKS, state.tasks); renderList(); }
    renderCaptchaAlert();
  }

  var lastCaptchaAlertAt = 0;

  /** 南+ 面板顶部验证码提醒条：工作页触发验证码时醒目提示，用户可一键去工作页补充验证码或恢复队列 */
  function renderCaptchaAlert() {
    if (!dom.captcha) return;
    var cap = gmGet(KEY_PUSH_CAPTCHA, null);
    if (!cap || !cap.id) {
      dom.captcha.hidden = true;
      dom.captcha.innerHTML = '';
      return;
    }
    var label = cap.rj || ('tid ' + (cap.tid || '?'));
    dom.captcha.hidden = false;
    dom.captcha.innerHTML = [
      '<div class="spc-cap-msg">⚠ <b>百度网盘需要验证码</b>（' + escapeHtml(label) + '）<br>',
      '<span>已暂停自动推送，请切到网盘工作页补充验证码。</span></div>',
      '<div class="spc-cap-acts">',
      '  <button type="button" class="spc-cap-go" data-act="cap-go">去工作页验证</button>',
      '  <button type="button" class="spc-cap-ok" data-act="cap-resume">我已验证，继续</button>',
      '</div>'
    ].join('');
    if (cap.at && cap.at !== lastCaptchaAlertAt) {
      lastCaptchaAlertAt = cap.at;
      toast('⚠ 百度网盘触发验证码（' + label + '），请到网盘工作页处理', 3600);
    }
  }

  function resolveCaptchaFromPanel() {
    var cap = gmGet(KEY_PUSH_CAPTCHA, null);
    if (cap && cap.id) {
      var list = pushList();
      list.forEach(function (p) {
        if (p.id === cap.id && p.status === 'captcha') {
          p.status = 'opened';
          p.error = '已人工验证完成';
        }
      });
      savePush(list);
    }
    gmSet(KEY_PUSH_CAPTCHA, null);
    gmSet(KEY_PUSH_CURRENT, '');
    refreshPushStatus();
    toast('已解除验证码暂停，工作页将继续推送');
  }

  function clearPushQueue() {
    var q = pushList();
    if (!q.length) { toast('推送队列已经是空的'); return; }
    var opened = q.filter(function (x) { return x.status === 'opened'; }).length;
    if (!confirm('清空推送队列？共 ' + q.length + ' 条（已唤起 ' + opened + ' 条）。\n只清推送记录，不影响清单和已下载的文件。')) return;
    savePush([]);
    gmSet(KEY_PUSH_CURRENT, '');
    gmSet(KEY_PUSH_CAPTCHA, null);
    refreshPushStatus();
    toast('推送队列已清空');
  }

  /** 单条重推：优先复用已有推送项（并按任务最新 codes 补齐候选码）；没有就按任务里的链接补排队 */
  function retryOnePush(tid) {
    var t = state.tasks.filter(function (x) { return x.tid === tid; })[0];
    if (!t) return;
    var label = (t.rj && t.rj[0]) || ('tid ' + tid);
    if (!confirm('重新推送 ' + label + '？\n会重新打开分享页并唤起客户端。')) return;
    var list = pushList(), n = 0;
    list.forEach(function (p) {
      if (p.tid === tid) {
        var panObj = (t.pan || []).filter(function (x) { return x && pushId(tid, x.url) === p.id; })[0];
        if (panObj && panObj.excluded) return;
        p.status = 'pending';
        p.error = '';
        p.clicked = null;
        p.triedPwds = [];
        p.files = [];
        p.filesMeta = [];
        p.filesSrc = '';
        p.filesAt = 0;
        enrichPushItem(p, panObj, t.codes || [], t.pan || []);
        n++;
      }
    });
    if (n) {
      savePush(list);                    // 已有推送项：重置状态
    } else {
      n = enqueuePush({ tid: tid, pan: t.pan || [], codes: t.codes || [], rj: t.rj || [] }, { noPush: false });
      if (!n) { toast('这条没有可推送的链接'); return; }
    }
    var cur = gmGet(KEY_PUSH_CURRENT, '');
    if (cur && String(cur).indexOf(tid + '|') === 0) gmSet(KEY_PUSH_CURRENT, '');
    var cap = gmGet(KEY_PUSH_CAPTCHA, null);
    if (cap && cap.tid === String(tid)) gmSet(KEY_PUSH_CAPTCHA, null);
    refreshPushStatus();
    toast('已重新排队（' + n + ' 条）');
  }

  function retryFailedPush() {
    var list = pushList(), n = 0;
    var cur = String(gmGet(KEY_PUSH_CURRENT, '') || '');
    var resetCur = false;
    var taskByTid = {};
    state.tasks.forEach(function (t) { taskByTid[t.tid] = t; });
    list.forEach(function (p) {
      if (p.status === 'failed' || p.status === 'opening' || p.status === 'captcha') {
        if (cur && p.id === cur) resetCur = true;
        p.status = 'pending';
        p.error = '';
        p.clicked = null;
        p.triedPwds = [];
        p.files = [];
        p.filesMeta = [];
        p.filesSrc = '';
        p.filesAt = 0;
        var t = taskByTid[p.tid];
        if (t) {
          var panObj = (t.pan || []).filter(function (x) { return x && pushId(t.tid, x.url) === p.id; })[0];
          enrichPushItem(p, panObj, t.codes || [], t.pan || []);
        }
        n++;
      }
    });
    if (cur && (resetCur || !list.some(function (p) { return p.id === cur && p.status === 'opening'; }))) {
      gmSet(KEY_PUSH_CURRENT, '');
    }
    if (gmGet(KEY_PUSH_CAPTCHA, null)) gmSet(KEY_PUSH_CAPTCHA, null);
    if (n) {
      savePush(list);
      refreshPushStatus();
      toast('已把 ' + n + ' 条失败项放回队列');
    } else if (cur && !gmGet(KEY_PUSH_CURRENT, '')) {
      toast('已释放卡住的推送锁');
    } else {
      toast('没有失败项');
    }
  }

  function enqueueAllTasks() {
    var n = 0;
    state.tasks.forEach(function (t) {
      if (!t.pan || !t.pan.length) return;
      n += enqueuePush({ tid: t.tid, pan: t.pan, codes: t.codes || [], rj: t.rj }, t);
    });
    toast(n ? ('已排队 ' + n + ' 条链接') : '清单里没有可排队的网盘链接');
  }

  function pushStats() {
    var q = pushList();
    var by = { pending: 0, opening: 0, opened: 0, 'dispatch-sent': 0, 'browser-dl': 0, captcha: 0, failed: 0 };
    q.forEach(function (p) { by[p.status] = (by[p.status] || 0) + 1; });
    var hb = Number(gmGet(KEY_PUSH_HB, 0)) || 0;
    var age = hb ? Math.max(0, Math.round((Date.now() - hb) / 1000)) : -1;
    return {
      total: q.length, by: by, worker: gmGet(KEY_PUSH_WORKER, false) === true,
      hb: hb, age: age, current: gmGet(KEY_PUSH_CURRENT, ''), captcha: gmGet(KEY_PUSH_CAPTCHA, null)
    };
  }

  function pushStatsText() {
    var st = pushStats();
    if (!st.worker) return '工作页：未启动（点「打开推送工作页」，保持标签页开着）';
    var online = st.age >= 0 && st.age <= 15;
    var doneN = (st.by.opened || 0) + (st.by['dispatch-sent'] || 0) + (st.by['browser-dl'] || 0);
    return (st.captcha ? '⚠ 等待人工验证码（已暂停）　' : '') +
      '队列：待推送 ' + (st.by.pending || 0) + ' / 已完成 ' + doneN +
      ' / 失败 ' + (st.by.failed || 0) + '　工作页：' + (online ? '在线（' + st.age + 's 前）' : '离线') +
      (st.current ? '，正在处理 ' + st.current : '');
  }

  function copyPushDiag() {
    var st = pushStats();
    var payload = {
      version: CORE.version,
      dl: conf.dl,
      worker: st.worker,
      panHookedAt: gmGet('spc:pan:hooked', 0),
      panRequests: gmGet('spc:pan:reqlog', []) || [],
      panCaptures: gmGet('spc:pan:cap', []) || [],
      panCacheKeys: Object.keys(gmGet(PAN_CACHE_KEY, null) || {}),
      heartbeatAgeSec: st.age,
      current: st.current,
      queue: pushList().slice(-20).map(function (p) {
        return {
          id: p.id, tid: p.tid, status: p.status, error: p.error || '',
          pwdLen: (p.pwd || '').length,
          cands: (p.pwdCands || []).length,
          tried: (p.triedPwds || []).length,
          files: (p.files || []).length,
          filesSrc: p.filesSrc || '',
          filesAt: p.filesAt || 0,
          clicked: p.clicked || null,
          ui: p.ui || []
        };
      }),
      tasks: state.tasks.slice(-10).map(function (t) {
        return { tid: t.tid, dl: t.dl || '', files: (t.dlFiles || []).length, noPush: !!t.noPush };
      })
    };
    copyText(JSON.stringify(payload, null, 2));
    toast('推送诊断已复制');
  }

  function openPushWorker() {
    gmSet(KEY_PUSH_WORKER, true);
    var url = 'https://pan.baidu.com/#spc-worker';
    try {
      if (typeof GM_openInTab === 'function') GM_openInTab(url, { active: true });
      else window.open(url, '_blank');
    } catch (e) { window.open(url, '_blank'); }
    toast('已打开推送工作页（保持它开着即可）');
  }

  // 帖子页自动回写用的签名缓存（纯内存，不进存储/导出）
  var hereSig = {};

  function saveTasks() {
    // 先加入的排上面（旧 → 新）
    state.tasks.sort(function (a, b) { return (a.addedAt || 0) - (b.addedAt || 0); });
    gmSet(KEY_TASKS, state.tasks);
    renderList();
  }

  /* ============================================================
   * 3. 样式 + 面板
   * ============================================================ */
  var CSS = [
    '#spc-root{position:fixed;right:16px;bottom:16px;width:364px;max-height:72vh;z-index:2147483000;',
    'font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8e8ea;',
    'background:#1b1c20;border:1px solid #33343a;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.45);',
    'display:flex;flex-direction:column;overflow:hidden}',
    '#spc-root.spc-collapsed{width:auto;max-height:none}',
    '#spc-root.spc-collapsed .spc-body{display:none}',
    '#spc-root .spc-head{display:flex;align-items:center;gap:8px;padding:8px 10px;background:#22232a;cursor:default}',
    '#spc-root .spc-title{font-weight:600;font-size:13px;flex:1}',
    '#spc-root .spc-ver{font-size:10px;color:#6b7180;font-weight:400;margin-left:4px}',
    '#spc-root .spc-count{background:#2f6fd0;color:#fff;border-radius:9px;padding:0 7px;font-size:11px;line-height:18px;',
    'font-variant-numeric:tabular-nums;white-space:nowrap}',
    '#spc-root .spc-icon{background:none;border:0;color:#9aa0ad;cursor:pointer;font-size:15px;padding:0 4px;line-height:1}',
    '#spc-root .spc-icon:hover{color:#fff}',
    '#spc-root .spc-body{display:flex;flex-direction:column;min-height:0}',
    '#spc-root .spc-here{padding:10px 12px;border-bottom:1px solid #2b2c33;background:#1f2026;font-size:12px}',
    '#spc-root .spc-here b{color:#7fb0ff;font-weight:600}',
    '#spc-root .spc-hd{display:flex;align-items:baseline;gap:10px}',
    '#spc-root .spc-hd .spc-rjs{flex:1;min-width:0;color:#c9cee0;line-height:1.7;overflow-wrap:anywhere}',
    '#spc-root .spc-hd .spc-price{margin-left:auto;color:#8fd18f;font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums}',
    '#spc-root .spc-meta{margin-top:4px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;color:#98a0ae;font-size:11px}',
    '#spc-root .spc-meta > *{flex:0 0 auto;white-space:nowrap}',
    '#spc-root .spc-meta .spc-mute{color:#6b7180}',
    '#spc-root .spc-actions{display:flex;align-items:center;gap:6px;margin-top:9px}',
    '#spc-root .spc-list{list-style:none;margin:0;padding:6px;overflow:auto;min-height:40px;max-height:46vh;',
    'scrollbar-width:thin;scrollbar-color:#3a3d46 transparent}',
    '#spc-root .spc-list::-webkit-scrollbar{width:8px}',
    '#spc-root .spc-list::-webkit-scrollbar-thumb{background:#3a3d46;border-radius:4px}',
    '#spc-root .spc-list::-webkit-scrollbar-track{background:transparent}',
    '#spc-root .spc-item{padding:8px 10px;border-radius:7px;margin:2px 0;background:#23242b}',
    '#spc-root .spc-item:hover{background:#292b33}',
    '#spc-root .spc-item.spc-sel{background:#2b3550;box-shadow:inset 2px 0 0 #4d8dff}',
    '#spc-root .spc-files-line{margin-top:4px;font-size:11px;color:#7fb0ff;cursor:pointer;user-select:none}',
    '#spc-root .spc-files-toggle:hover{text-decoration:underline}',
    '#spc-root .spc-files{list-style:none;margin:4px 0 0;padding:6px 8px;background:#1d1e24;border-radius:6px;',
    'max-height:120px;overflow:auto;font-size:11px;color:#b9bfcc}',
    '#spc-root .spc-files li{display:flex;align-items:baseline;gap:8px;line-height:1.7;',
    'font-family:ui-monospace,Consolas,monospace}',
    '#spc-root .spc-fname{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#spc-root .spc-fsize{flex:0 0 auto;color:#6b7180;font-size:10px}',
    '#spc-root .spc-item.spc-sel:hover{background:#31405f}',
    '#spc-root .spc-l1{display:flex;align-items:baseline;gap:8px}',
    '#spc-root .spc-rj{color:#ffd479;font-weight:600;font-size:12px;letter-spacing:.2px;',
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;text-decoration:none;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#spc-root .spc-open{flex:0 0 auto;color:#7fb0ff;font-size:11px;text-decoration:none;white-space:nowrap}',
    '#spc-root .spc-open:hover{text-decoration:underline}',
    '#spc-root .spc-rj.spc-noop{color:#8a8f9c;font-family:inherit;letter-spacing:0}',
    '#spc-root .spc-price{margin-left:auto;color:#8fd18f;font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}',
    '#spc-root .spc-l2{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:4px;font-size:11px;color:#98a0ae}',
    '#spc-root .spc-l2 > *{flex:0 0 auto;white-space:nowrap}',
    '#spc-root .spc-l2 a{color:#7fb0ff;text-decoration:none}',
    '#spc-root .spc-l2 a:hover{text-decoration:underline}',
    '#spc-root .spc-tag{padding:0 6px;border-radius:999px;background:#33353d;line-height:17px}',
    '#spc-root .spc-tag.spc-excl{opacity:.5;border:1px dashed #6b7180;background:transparent}',
    '#spc-root .spc-tag.ok{background:#1c3f27;color:#8fd18f}',
    '#spc-root .spc-tag.spc-dl{background:none;border:1px solid #3a3d46;color:#b9bfcc;cursor:pointer;',
    'padding:0 6px;font:inherit;font-size:11px;line-height:17px;border-radius:999px;height:auto}',
    '#spc-root .spc-tag.spc-dl:hover{border-color:#4d8dff;color:#7fb0ff}',
    '#spc-root .spc-tag.spc-dl.ok{border-color:#2c6a45;color:#8fd18f}',
    '#spc-root .spc-tag.spc-dl.warn{border-color:#d9822b;color:#ffd479;background:#4a3118}',
    '#spc-root .spc-tag.spc-dl.bad{border-color:#7a3a3a;color:#ff9a9a}',
    '#spc-root .spc-captcha{padding:9px 11px;background:#3a2312;border-bottom:1px solid #b5651d;color:#ffe6c2;font-size:12px}',
    '#spc-root .spc-captcha[hidden]{display:none}',
    '#spc-root .spc-cap-msg span{color:#f0c68c;font-size:11px}',
    '#spc-root .spc-cap-acts{display:flex;gap:6px;margin-top:7px}',
    '#spc-root .spc-cap-go{flex:1;background:#d97706;color:#fff;border:0;border-radius:5px;padding:4px 8px;font-size:11px;cursor:pointer;font-weight:600}',
    '#spc-root .spc-cap-go:hover{background:#ea8c15}',
    '#spc-root .spc-cap-ok{flex:1;background:#2c6a45;color:#e6ffef;border:0;border-radius:5px;padding:4px 8px;font-size:11px;cursor:pointer}',
    '#spc-root .spc-cap-ok:hover{background:#348053}',
    '#spc-root .spc-tag.warn{background:#4a3a1f;color:#ffd479}',
    '#spc-root .spc-tag.bad{background:#4a1f1f;color:#ff9a9a}',
    '#spc-root .spc-code{background:#2b2d35;border-radius:5px;padding:0 6px;line-height:17px;color:#8a90a0}',
    '#spc-root .spc-code b{color:#e8e8ea;font-weight:600;margin-left:4px;cursor:pointer}',
    '#spc-root .spc-code b:hover{color:#fff}',
    '#spc-root .spc-time{margin-left:auto;color:#666c7a;font-size:10px;font-variant-numeric:tabular-nums}',
    '#spc-root .spc-retry{cursor:pointer}',
    '#spc-root .spc-del{background:none;border:0;color:#6b7180;cursor:pointer;font-size:14px;padding:0;line-height:1;',
    'opacity:0;transition:opacity .1s ease}',
    '#spc-root .spc-item:hover .spc-del{opacity:1}',
    '#spc-root .spc-del:hover{color:#ff7b7b}',
    '#spc-root .spc-empty{padding:14px 10px;color:#6b7180;text-align:center;font-size:12px}',
    '#spc-root .spc-foot{display:flex;gap:6px;padding:8px 10px;border-top:1px solid #2b2c33;background:#22232a}',
    '#spc-root .spc-btn{flex:1;background:#2c2e36;color:#dfe3ea;border:1px solid #3a3d46;border-radius:6px;',
    'padding:5px 0;font-size:12px;cursor:pointer}',
    '#spc-root .spc-btn:hover{background:#363945;border-color:#4a4e5a}',
    '#spc-root .spc-btn[disabled]{opacity:.45;cursor:not-allowed}',
    '#spc-root .spc-add{flex:1;background:#2f6fd0;border:1px solid #3b7fe0;color:#fff;',
    'border-radius:6px;padding:5px 0;font-size:12px;cursor:pointer}',
    '#spc-root .spc-add:hover{background:#3b7fe0}',
    '#spc-root .spc-diag{background:#2c2e36;border:1px solid #3a3d46;color:#b9bfcc;border-radius:6px;',
    'font-size:11px;cursor:pointer;padding:5px 9px;white-space:nowrap}',
    '#spc-root .spc-diag:hover{background:#363945;color:#e8e8ea}',
    '.spc-plus{margin-left:4px;display:inline-block;width:17px;height:17px;line-height:15px;text-align:center;',
    'font-size:13px;font-weight:700;border-radius:4px;border:1px solid #4a6ea8;background:#eef4ff;color:#2159a8;',
    'cursor:pointer;text-decoration:none;vertical-align:middle;padding:0;font-family:inherit}',
    '.spc-plus:hover{background:#2159a8;color:#fff;border-color:#2159a8}',
    '#spc-hover{position:fixed;z-index:2147483002;width:22px;height:22px;padding:0;line-height:20px;',
    'box-shadow:0 2px 10px rgba(0,0,0,.35);transition:opacity .12s ease}',
    '#spc-hover-buy{position:fixed;z-index:2147483002;width:26px;height:22px;padding:0;line-height:20px;',
    'font-size:12px;font-weight:700;border-radius:4px;border:1px solid #a8642f;background:#fff4e8;color:#a8642f;',
    'cursor:pointer;font-family:inherit;box-shadow:0 2px 10px rgba(0,0,0,.35);}',
    '#spc-hover-buy:hover{background:#a8642f;color:#fff;border-color:#a8642f}',
    '.spc-plus.spc-in{border-color:#2c8a4b;background:#e6f7ec;color:#2c8a4b}',
    '.spc-plus.spc-in:hover{background:#2c8a4b;color:#fff}',
    '#spc-conf{position:fixed;inset:0;z-index:2147483006;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;',
    'font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}',
    '#spc-conf[hidden]{display:none}',
    '#spc-conf .spc-win{width:620px;max-width:calc(100vw - 32px);max-height:84vh;display:flex;flex-direction:column;',
    'background:#1b1c20;color:#e8e8ea;border:1px solid #33343a;border-radius:10px;box-shadow:0 14px 44px rgba(0,0,0,.55);overflow:hidden}',
    '#spc-conf .spc-chead{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #2b2c33;background:#22232a}',
    '#spc-conf .spc-ctitle{font-weight:600;flex:1}',
    '#spc-conf .spc-icon{background:none;border:0;color:#9aa0ad;cursor:pointer;font-size:16px;padding:0 4px;line-height:1}',
    '#spc-conf .spc-icon:hover{color:#fff}',
    '#spc-conf .spc-cbody{padding:12px 14px;overflow:auto;scrollbar-width:thin;scrollbar-color:#3a3d46 transparent}',
    '#spc-conf .spc-cbody::-webkit-scrollbar{width:8px}',
    '#spc-conf .spc-cbody::-webkit-scrollbar-track{background:transparent}',
    '#spc-conf .spc-cbody::-webkit-scrollbar-thumb{background:#3a3d46;border-radius:4px}',
    '#spc-conf .spc-cbody::-webkit-scrollbar-thumb:hover{background:#4a4e5a}',
    '#spc-conf .spc-eg::-webkit-scrollbar{width:8px}',
    '#spc-conf .spc-eg::-webkit-scrollbar-thumb{background:#3a3d46;border-radius:4px}',
    '#spc-conf h4{margin:16px 0 8px;font-size:12px;color:#98a0ae;font-weight:600;letter-spacing:.3px}',
    '#spc-conf h4:first-child{margin-top:0}',
    '#spc-conf .spc-rule{display:grid;grid-template-columns:104px 1fr 24px;gap:8px;align-items:center;margin:6px 0}',
    '#spc-conf .spc-rule label{display:flex;align-items:center;gap:6px;color:#c9cee0;white-space:nowrap;',
    'overflow:hidden;text-overflow:ellipsis}',
    '#spc-conf .spc-re{width:100%;box-sizing:border-box;background:#141519;border:1px solid #3a3d46;border-radius:5px;',
    'color:#dfe3ea;padding:4px 7px;font:12px ui-monospace,Consolas,monospace}',
    '#spc-conf .spc-re.bad{border-color:#c05050;background:#2a1a1a}',
    '#spc-conf .spc-reset{background:none;border:0;color:#7c8496;cursor:pointer;font-size:14px;padding:0}',
    '#spc-conf .spc-reset:hover{color:#e8e8ea}',
    '#spc-conf .spc-err{grid-column:2 / 4;color:#ff9a9a;font-size:11px;margin:-2px 0 6px}',
    '#spc-conf .spc-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0}',
    '#spc-conf .spc-num{width:84px;background:#141519;border:1px solid #3a3d46;border-radius:5px;color:#dfe3ea;',
    'padding:4px 7px;font-size:12px;font-variant-numeric:tabular-nums}',
    '#spc-conf .spc-hint{color:#6b7180;font-size:11px;margin:6px 0 0}',
    '#spc-conf .spc-eg{margin:8px 0 0;padding:8px 10px;background:#141519;border:1px solid #2b2c33;border-radius:6px;',
    'color:#9aa0ad;font:11px/1.7 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow:auto;max-height:180px}',
    '#spc-conf .spc-badge{font-size:10px;color:#ffd479;background:#4a3a1f;border-radius:999px;padding:0 6px;margin-left:6px}',
    '#spc-conf .spc-cfoot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid #2b2c33;background:#22232a}',
    '#spc-conf .spc-grow{flex:1}',
    '#spc-conf .spc-cbtn{background:#2c2e36;border:1px solid #3a3d46;color:#dfe3ea;border-radius:6px;padding:5px 12px;',
    'font-size:12px;cursor:pointer}',
    '#spc-conf .spc-cbtn:hover{background:#363945}',
    '#spc-conf .spc-cbtn.primary{background:#2f6fd0;border-color:#3b7fe0;color:#fff}',
    '#spc-conf .spc-cbtn.primary:hover{background:#3b7fe0}',
    '#spc-toast{position:fixed;right:18px;bottom:calc(16px + 4px);z-index:2147483001;background:#2f6fd0;color:#fff;',
    'padding:7px 12px;border-radius:7px;font-size:12px;opacity:0;transform:translateY(6px);',
    'transition:all .18s ease;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.4)}',
    '#spc-toast.show{opacity:1;transform:translateY(0)}'
  ].join('');

  function injectCss() {
    var el = document.createElement('style');
    el.id = 'spc-style';
    el.textContent = CSS;
    document.head.appendChild(el);
  }

  var dom = {};

  function buildPanel() {
    var root = document.createElement('div');
    root.id = 'spc-root';
    if (state.ui.collapsed) root.className = 'spc-collapsed';
    root.innerHTML = [
      '<div class="spc-head">',
      '  <span class="spc-title">preprekikoeru<span class="spc-ver">v' + CORE.version + '</span></span>',
      '  <span class="spc-count">0</span>',
      '  <button class="spc-icon spc-gear" title="设置">⚙</button>',
      '  <button class="spc-icon spc-collapse" title="折叠/展开">—</button>',
      '</div>',
      '<div class="spc-captcha" id="spc-captcha-alert" hidden></div>',
      '<div class="spc-body">',
      '  <div class="spc-here" hidden></div>',
      '  <ul class="spc-list"></ul>',
      '  <div class="spc-foot">',
      '    <button class="spc-btn" data-act="json">复制 JSON</button>',
      '    <button class="spc-btn" data-act="csv">导出 CSV</button>',
      '    <button class="spc-btn" data-act="clear">清空</button>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(root);

    dom.root = root;
    dom.count = root.querySelector('.spc-count');
    dom.list = root.querySelector('.spc-list');
    dom.here = root.querySelector('.spc-here');
    dom.captcha = root.querySelector('#spc-captcha-alert');
    dom.captcha.addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'cap-go') {
        var cap = gmGet(KEY_PUSH_CAPTCHA, null);
        var url = (cap && cap.url) || 'https://pan.baidu.com/';
        try {
          if (typeof GM_openInTab === 'function') GM_openInTab(url, { active: true });
          else window.open(url, '_blank');
        } catch (err) { window.open(url, '_blank'); }
        toast('已打开验证页（也可直接切到已打开的百度网盘工作页）');
      } else if (act === 'cap-resume') {
        resolveCaptchaFromPanel();
      }
    });
    bindListSelection();
    bindFilesToggle();

    root.querySelector('.spc-collapse').addEventListener('click', function () {
      var collapsed = !root.classList.contains('spc-collapsed');
      root.classList.toggle('spc-collapsed', collapsed);
      state.ui.collapsed = collapsed;
      gmSet(KEY_UI, state.ui);
    });

    root.querySelector('.spc-foot').addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (!act) return;
      if (act === 'json') {
        copyText(CORE.toJson(state.tasks));
        toast('JSON 已复制到剪贴板');
      }
      else if (act === 'csv') download('preprekikoeru-tasks.csv', CORE.toCsv(state.tasks), 'text/csv');
      else if (act === 'clear') {
        var selN = selectedCount();
        if (selN) {
          // 有选中：只清选中的这几条，不弹确认
          state.tasks = state.tasks.filter(function (t) { return !state.selected[t.tid]; });
          state.selected = {};
          saveTasks();
          toast('已清空选中 ' + selN + ' 条');
          return;
        }
        if (!state.tasks.length) return;
        if (!confirm('清空 ' + state.tasks.length + ' 条采集记录？（只删本地记录，不影响论坛）')) return;
        state.tasks = [];
        state.selected = {};
        saveTasks();
        toast('清单已清空');
      }
    });

    dom.list.addEventListener('click', function (e) {
      var del = e.target.closest && e.target.closest('.spc-del');
      if (del) {
        var li = del.closest('.spc-item');
        var tid = li && li.getAttribute('data-tid');
        state.tasks = state.tasks.filter(function (t) { return t.tid !== tid; });
        delete state.selected[tid];
        saveTasks();
        return;
      }
      var copy = e.target.closest && e.target.closest('[data-copy]');
      if (copy) {
        var text = copy.getAttribute('data-copy');
        copyText(text);
        toast('已复制 ' + text);
        return;
      }
      var retry = e.target.closest && e.target.closest('[data-act="refetch"]');
      if (retry) {
        var rtid = retry.getAttribute('data-tid');
        var rtask = state.tasks.filter(function (t) { return t.tid === rtid; })[0];
        if (rtask && state.ui.fetchPost !== false) {
          rtask.status = 'queued';
          rtask.error = '';
          saveTasks();
          queueFetch(rtask);
          toast('重新解析：' + (rtask.rj[0] || rtid));
        }
      }
    });

    renderList();
  }

  function toast(msg, ms) {
    var el = document.getElementById('spc-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'spc-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, ms || 1600);
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return;
      }
    } catch (e) { /* 落到下面 */ }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e2) { /* ignore */ }
    document.body.removeChild(ta);
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime + ';charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
    toast('已导出 ' + name);
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n <= 0) return '';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (n >= 100 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
  }

  function fmtTime(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function statusTag(t) {
    if (t.status === 'buying') return '<span class="spc-tag warn">购买中…</span>';
    if (t.status === 'buy-failed') {
      return '<span class="spc-tag bad spc-retry" data-act="refetch" data-tid="' + escapeHtml(t.tid) +
        '" title="自动购买失败：' + escapeHtml(t.error || '') + '；点这里重试">购买失败 ↻</span>';
    }
    if (t.status === 'buy-unconfirmed') {
      return '<span class="spc-tag warn" title="' + escapeHtml(t.error || '') + '">待确认</span>';
    }
    if (t.pan && t.pan.length) return '<span class="spc-tag ok">有链接</span>';
    if (t.status === 'fetching') return '<span class="spc-tag">解析中…</span>';
    if (t.status === 'fetch-error') {
      return '<span class="spc-tag bad spc-retry" data-act="refetch" data-tid="' + escapeHtml(t.tid) +
        '" title="解析失败：' + escapeHtml(t.error || '请求失败') + '；点这里重试">解析失败 ↻</span>';
    }
    if (t.price) return '<span class="spc-tag warn">已标价</span>';
    if (t.status === 'parsed') {
      return '<span class="spc-tag spc-retry" data-act="refetch" data-tid="' + escapeHtml(t.tid) +
        '" title="页面拿到了，但没解析出售价/网盘；点这里重试">解析空 ↻</span>';
    }
    return '<span class="spc-tag spc-retry" data-act="refetch" data-tid="' + escapeHtml(t.tid) +
      '" title="还没解析过；点这里重试">待解析 ↻</span>';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function selectedCount() {
    return state.tasks.filter(function (t) { return state.selected[t.tid]; }).length;
  }

  function renderList() {
    if (!dom.list) return;
    // 有选中时显示「选中/合计」，没选中就只显示合计
    var selN = selectedCount();
    dom.count.textContent = selN ? (selN + '/' + state.tasks.length) : String(state.tasks.length);
    var clearBtn = dom.root && dom.root.querySelector('[data-act="clear"]');
    if (clearBtn) clearBtn.textContent = selN ? '清空选中' : '清空';
    if (!state.tasks.length) {
      var hint = state.injected
        ? '鼠标移到帖子行，右侧出现「＋」<br>帖子页会自动解析售价与网盘链接'
        : '本页没识别到帖子行<br>请在板块列表页使用；若是列表页，刷新一次试试';
      dom.list.innerHTML = '<li class="spc-empty">' + hint + '</li>';
      return;
    }
    var html = state.tasks.map(function (t) {
      var rj = (t.rj || []).slice(0, 3).join(' ') || ('tid ' + t.tid);
      var price = t.price ? t.price + ' SP' : '—';
      var pans = (t.pan || []).filter(function (p) { return p && p.url; });
      var pwd = (pans.filter(function (p) { return p.pwd; })[0] || {}).pwd ||
        ((t.codes || []).filter(function (c) { return c && c.source !== 'proof' && !c.unzip && /^[A-Za-z0-9]{4}$/.test(String(c.code || '')); })[0] || {}).code;
      var unz = (t.codes || []).filter(function (c) { return c.unzip; });
      // 每条网盘都列出来：同一帖可能有多份（原档 / 分卷 / 不同目录），只显示第一条会漏
      var links = pans.length
        ? pans.slice(0, 4).map(function (p, i) {
          var skip = p.excluded ? ' spc-excl' : '';
          var tip = p.excluded ? '按「排除网盘链接」规则跳过推送：' + (p.label || '') : p.url;
          return '<a class="spc-tag ok' + skip + '" href="' + escapeHtml(p.url) + '" target="_blank" rel="noreferrer"' +
            ' title="' + escapeHtml(tip) + '">网盘' + (pans.length > 1 ? (i + 1) : '') + '</a>';
        }).join('')
        : '';
      var code = pwd
        ? '<span class="spc-code">提取码<b data-copy="' + escapeHtml(pwd) + '">' + escapeHtml(pwd) + '</b></span>'
        : '';
      var unzip = unz.length
        ? '<span class="spc-code" title="压缩包密码">解压<b data-copy="' + escapeHtml(unz[0].code) +
          '">' + escapeHtml(unz[0].code) + '</b></span>'
        : '';
      var postUrl = t.url || ('/read.php?tid-' + t.tid + '.html');
      // 推送状态：有记录就显示状态，没记录但有可推链接就显示「未推送」；点一下重推
      var hasPushable = !t.noPush && (t.pan || []).some(function (p) { return p && p.url && !p.excluded; });
      var dlState = t.dl || (hasPushable && conf.dl.on ? '未推送' : '');
      var dlCls = dlState === '推送失败' ? ' bad'
        : dlState === '需验证码' ? ' warn'
        : (dlState === '已唤起客户端' || dlState === '已发送客户端' || dlState === '浏览器已下载') ? ' ok' : '';
      var dlTag = dlState
        ? '<button class="spc-tag spc-dl' + dlCls + '" data-act="push-one" data-tid="' + escapeHtml(t.tid) +
          '" title="' + escapeHtml(dlState === '已发送客户端'
            ? '已把下载任务交给客户端（点的是客户端下载入口）；浏览器可能弹确认，是否真的开始下载脚本看不到。点这里可重推。'
            : '点这里重新推送（会先确认）') + '">' + escapeHtml(dlState) + '</button>'
        : '';
      var noPushTag = t.noPush ? '<span class="spc-tag" title="只入队购买，不自动推送下载">只买</span>' : '';
      var files = t.dlFiles || [];
      var filesOpen = !!state.openFiles[t.tid];
      var filesLine = files.length
        ? '<div class="spc-files-line" data-act="files" data-tid="' + escapeHtml(t.tid) + '">' +
          '<span class="spc-files-toggle">文件 ' + files.length + (filesOpen ? ' ▾' : ' ▸') + '</span></div>'
        : '';
      var filesMeta = t.dlFilesMeta || [];
      var sizeOf = {};
      filesMeta.forEach(function (m) { sizeOf[m.name] = m.size; });
      var filesBox = (files.length && filesOpen)
        ? '<ul class="spc-files">' + files.map(function (f) {
          var sz = fmtSize(sizeOf[f]);
          return '<li title="' + escapeHtml(f) + '"><span class="spc-fname">' + escapeHtml(f) + '</span>' +
            (sz ? '<span class="spc-fsize">' + sz + '</span>' : '') + '</li>';
        }).join('') + '</ul>'
        : '';
      return [
        '<li class="spc-item' + (state.selected[t.tid] ? ' spc-sel' : '') + '" data-tid="' + escapeHtml(t.tid) + '">',
        '  <div class="spc-l1">',
        // RJ 故意用 <span> 不包 <a>：DLSite RJ 预览脚本会把页面上的 RJ 文本包成
        // <a class="rj-code">，我们再套一层就成了嵌套 <a>（点 RJ 会跳 DLsite，还可能把
        // 外层链接撑坏）。这里留纯文本，让预览脚本自己接管悬停预览；打开帖子走「打开原帖」。
        '    <span class="spc-rj" title="' + escapeHtml(t.title || '') + '">' + escapeHtml(rj) + '</span>',
        '    <a class="spc-open" href="' + escapeHtml(postUrl) + '" target="_blank" rel="noreferrer"' +
          ' title="在新标签页打开帖子">打开原帖</a>',
        '    <span class="spc-price">' + escapeHtml(price) + '</span>',
        '  </div>',
        '  <div class="spc-l2">',
        links || statusTag(t),
        code, unzip, dlTag, noPushTag,
        '    <span class="spc-time">' + fmtTime(t.addedAt) + '</span>',
        '    <button class="spc-del" title="删除">×</button>',
        '  </div>',
        filesLine,
        filesBox,
        '</li>'
      ].join('');
    });
    dom.list.innerHTML = html.join('');
  }

  function toggleSelect(tid) {
    if (!tid) return;
    if (state.selected[tid]) delete state.selected[tid];
    else state.selected[tid] = true;
    renderList();
  }

  function isInteractive(el) {
    return !!(el && el.closest && el.closest('a, button, input, textarea, [data-copy], [data-act="files"]'));
  }

  function bindFilesToggle() {
    dom.list.addEventListener('click', function (e) {
      var retry = e.target.closest && e.target.closest('[data-act="push-one"]');
      if (retry) {
        e.stopPropagation();
        e.preventDefault();
        retryOnePush(retry.getAttribute('data-tid'));
        return;
      }
      var line = e.target.closest && e.target.closest('[data-act="files"]');
      if (!line) return;
      e.stopPropagation();
      var tid = line.getAttribute('data-tid');
      if (!tid) return;
      if (state.openFiles[tid]) delete state.openFiles[tid];
      else state.openFiles[tid] = true;
      renderList();
    });
  }

  function bindListSelection() {
    // 单击模式：点卡片任意空白处切换；双击模式：只有 dblclick 才切换
    dom.list.addEventListener('click', function (e) {
      if (conf.pick === 'double') return;
      if (isInteractive(e.target)) return;
      var it = e.target.closest && e.target.closest('.spc-item');
      if (it) toggleSelect(it.getAttribute('data-tid'));
    });
    dom.list.addEventListener('dblclick', function (e) {
      if (conf.pick !== 'double') return;
      if (isInteractive(e.target)) return;
      var it = e.target.closest && e.target.closest('.spc-item');
      if (it) toggleSelect(it.getAttribute('data-tid'));
    });
  }

  /* ============================================================
   * 4. 队列操作
   * ============================================================ */
  function enqueue(item, noPush) {
    var exists = state.tasks.filter(function (t) { return t.tid === item.tid; })[0];
    if (exists) {
      if (noPush) exists.noPush = true;
      // 已入队的再点「＋」= 重新解析（旧数据可能还是 0.1.6 时代的空结果）
      if (state.ui.fetchPost !== false && exists.status !== 'fetching') {
        toast('已在清单，重新解析…');
        queueFetch(exists);
      } else {
        toast('已在清单：' + (exists.rj[0] || exists.tid));
      }
      return exists;
    }
    var task = CORE.emptyTask(item.tid);
    task.noPush = !!noPush;
    task.url = item.url;
    task.title = item.title;
    task.rj = item.rj || [];
    task.size = item.size || '';
    task.addedAt = Date.now();
    state.tasks.push(task);
    saveTasks();
    toast('已加入：' + (task.rj[0] || task.tid));
    if (state.ui.fetchPost !== false) queueFetch(task);
    return task;
  }

  function queueFetch(task) {
    state.queue.push(task.tid);
    pumpFetch();
  }

  function pumpFetch() {
    if (state.fetching >= 1 || !state.queue.length) return;
    var tid = state.queue.shift();
    var task = state.tasks.filter(function (t) { return t.tid === tid; })[0];
    if (!task) { pumpFetch(); return; }
    state.fetching++;
    task.status = 'fetching';
    task.error = '';
    saveTasks();
    var url = task.url || (location.origin + '/read.php?tid-' + tid + '.html');
    fetchPost(url, function (err, parsed) {
      if (err || !parsed) {
        state.fetching--;
        task.status = 'fetch-error';
        task.error = String((err && err.message) || err || '请求失败');
        saveTasks();
        setTimeout(pumpFetch, 700);
        return;
      }
      // 抓回来就地判断要不要自动买；买到了拿回购买后的解析结果再入库
      function thenBuy(p0) {
        buyForTask(task, p0, function (finalParsed) {
          state.fetching--;
          var buyState = (task.status === 'buy-failed' || task.status === 'buy-unconfirmed') ? task.status : '';
          var merged = CORE.buildTask(finalParsed || p0, task);
          // buildTask 会按「有没有链接/价格」重算状态，购买失败要保留下来，否则界面上看不出
          if (buyState) { merged.status = buyState; merged.error = task.error || ''; }
          state.tasks = CORE.mergeTask(state.tasks, merged);
          saveTasks();
          setTimeout(pumpFetch, 700);
        });
      }
      // 主块有价却没按钮：用「只看该作者」页再抓一次（那里只有楼主的楼层，按钮不会混）
      if (buyArmed && conf.buy.on && !parsed.purchased && parsed.price > 0 &&
          !parsed.hasBuyButton && parsed.filteredUrl) {
        fetchPost(parsed.filteredUrl, function (e2, p2) {
          thenBuy((!e2 && p2 && p2.hasBuyButton && !p2.purchased) ? p2 : parsed);
        });
        return;
      }
      thenBuy(parsed);
    });
  }

  function fetchPost(url, cb) {
    if (typeof GM_xmlhttpRequest !== 'function' && typeof fetch !== 'function') {
      cb(new Error('no transport'));
      return;
    }
    if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'GET',
        url: url,
        timeout: 15000,
        onload: function (res) {
          if (res.status < 200 || res.status >= 300) return cb(new Error('HTTP ' + res.status));
          try {
            var doc = new DOMParser().parseFromString(res.responseText, 'text/html');
            cb(null, CORE.parsePostDocument(doc, url));
          } catch (e) { cb(e); }
        },
        onerror: function () { cb(new Error('network')); },
        ontimeout: function () { cb(new Error('timeout')); }
      });
    } else {
      fetch(url, { credentials: 'same-origin' })
        .then(function (r) { return r.text(); })
        .then(function (html) {
          var doc = new DOMParser().parseFromString(html, 'text/html');
          cb(null, CORE.parsePostDocument(doc, url));
        })
        .catch(function (e) { cb(e); });
    }
  }

  /* ============================================================
   * 5. 列表页：只给行打标记，不往 <a> / <td> 里塞节点（不动布局）
   * ============================================================ */
  function insidePostBody(el) {
    var p = el;
    while (p && p.nodeType === 1) {
      var cls = String(p.className || '');
      if (p.id === 'read_tpc' || cls.indexOf('tpc_content') >= 0 || cls.indexOf('quote') >= 0) return true;
      p = p.parentNode;
    }
    return false;
  }

  /* 列表行：phpwind 是 <tr>，有的模板是 <li> */
  function rowOf(a) {
    if (a.closest) {
      var r = a.closest('tr');
      if (r) return r;
      r = a.closest('li');
      if (r) return r;
    }
    return a.parentElement || a;
  }

  function cellOf(a) {
    if (a.closest) {
      var c = a.closest('td') || a.closest('th') || a.closest('li') || a.closest('dl');
      if (c) return c;
    }
    return a.parentElement || a;
  }

  /**
   * 列表页标题链接有两种：
   *   1) 文字链接（标题就在 <a> 文本里）；
   *   2) 图片链接，例如
   *      <a title="打开新窗口" href="read.php?tid-3020101.html" target="_blank">
   *        <img src="images/colorImagination/thread/topichot.gif"></a>
   * 图片链接自己没文字，所以标题要在同格里找：先找同 tid 的文字链接，
   * 再退到整格文本（去掉图片 / 按钮），最后才用 img 的 alt。
   */
  function titleOfCell(cell, tid) {
    var best = '';
    var links = cell.querySelectorAll('a[href]');
    Array.prototype.forEach.call(links, function (a) {
      if (CORE.parseTid(a.getAttribute('href') || '') !== tid) return;
      var t = CORE.oneLine(CORE.textOf(a));
      if (t.length > best.length) best = t;
    });
    if (best) return best;

    var clone = cell.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('img, button, script, style'), function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });
    var raw = CORE.oneLine(CORE.textOf(clone));
    raw = raw.replace(/\s*(?:作者|时间|回复|查看|最后发表|最后回复)[\s\S]*$/, '').trim();
    if (raw) return raw;

    var alt = '';
    Array.prototype.forEach.call(cell.querySelectorAll('a[href] img'), function (img) {
      var a = img.closest ? img.closest('a') : img.parentNode;
      if (!a || CORE.parseTid(a.getAttribute('href') || '') !== tid) return;
      var t = CORE.oneLine((img.getAttribute('alt') || '') + ' ' + (img.getAttribute('title') || ''));
      if (t.length > alt.length) alt = t;
    });
    return alt;
  }

  function tagRows() {
    // 帖子页由解析卡片处理
    if (document.querySelector('#read_tpc, .tpc_content')) return;

    var anchors = document.querySelectorAll('a[href*="read.php?tid-"], a[href*="read.php?tid="]');
    var doneTid = {};
    var count = 0;

    Array.prototype.forEach.call(anchors, function (a) {
      var href = a.getAttribute('href') || '';
      var tid = CORE.parseTid(href);
      if (!tid || doneTid[tid]) return;
      if (insidePostBody(a)) return;

      var row = rowOf(a);
      if (!row || row.getAttribute('data-spc-tid')) return;
      var cell = cellOf(a) || row;

      var title = titleOfCell(cell, tid);
      var mSize = /\[(\d+(?:\.\d+)?\s*[GMK]B?)\]/i.exec(title);

      doneTid[tid] = 1;
      count++;
      // 只写 data-* 属性：不进布局、不改 DOM 结构
      row.setAttribute('data-spc-tid', tid);
      row.setAttribute('data-spc-url', a.href || href);
      row.setAttribute('data-spc-title', title);
      row.setAttribute('data-spc-size', mSize ? mSize[1] : '');
    });

    if (count !== state.injected) {
      state.injected = count;
      if (dom.list) renderList();
    }
  }

  /* ---------- 悬停「＋」：fixed 定位，完全不参与列表布局 ---------- */
  var hover = { btn: null, buy: null, tid: '', timer: null };

  function hoverItem(row) {
    return {
      tid: row.getAttribute('data-spc-tid') || '',
      url: row.getAttribute('data-spc-url') || '',
      title: row.getAttribute('data-spc-title') || '',
      rj: CORE.extractRJ(row.getAttribute('data-spc-title') || ''),
      size: row.getAttribute('data-spc-size') || ''
    };
  }

  function ensureHoverButton() {
    if (hover.btn) return hover.btn;
    var btn = document.createElement('button');
    btn.id = 'spc-hover';
    btn.type = 'button';
    btn.className = 'spc-plus';
    btn.textContent = '＋';
    btn.title = '加入 preprekikoeru 清单（含自动下载）';
    btn.style.display = 'none';
    btn.addEventListener('mouseenter', function () { clearTimeout(hover.timer); });
    btn.addEventListener('mouseleave', hideHoverSoon);
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var tid = hover.tid;
      if (!tid) return;
      var row = document.querySelector('[data-spc-tid="' + tid + '"]');
      if (!row) return;
      enqueue(hoverItem(row), false);
      btn.classList.add('spc-in');
    });
    document.body.appendChild(btn);
    hover.btn = btn;

    // 第二个按钮：只买不推（多 RJ 帖子人工判断下载）
    var buy = document.createElement('button');
    buy.id = 'spc-hover-buy';
    buy.type = 'button';
    buy.className = 'spc-plus spc-buyonly';
    buy.textContent = '买';
    buy.title = '只入队购买，不自动推送下载';
    buy.style.display = 'none';
    buy.addEventListener('mouseenter', function () { clearTimeout(hover.timer); });
    buy.addEventListener('mouseleave', hideHoverSoon);
    buy.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var tid = hover.tid;
      if (!tid) return;
      var row = document.querySelector('[data-spc-tid="' + tid + '"]');
      if (!row) return;
      enqueue(hoverItem(row), true);
      toast('已加入（只买不推）');
      hover.btn.classList.add('spc-in');
    });
    document.body.appendChild(buy);
    hover.buy = buy;
    return btn;
  }

  function showHover(row) {
    var btn = ensureHoverButton();
    var r = row.getBoundingClientRect();
    clearTimeout(hover.timer);
    hover.tid = row.getAttribute('data-spc-tid') || '';
    if (!hover.tid) return;
    var left = Math.round(Math.min(window.innerWidth - 34, Math.max(4, r.right - 30)));
    btn.style.top = Math.round(r.top + r.height / 2 - 11) + 'px';
    btn.style.left = left + 'px';
    btn.style.display = 'block';
    if (hover.buy) {
      hover.buy.style.top = btn.style.top;
      hover.buy.style.left = Math.max(4, left - 26) + 'px';
      hover.buy.style.display = 'block';
    }
    var inList = state.tasks.some(function (t) { return t.tid === hover.tid; });
    btn.classList.toggle('spc-in', inList);
  }

  function hideHover() {
    if (hover.btn) hover.btn.style.display = 'none';
    if (hover.buy) hover.buy.style.display = 'none';
    hover.tid = '';
  }

  function hideHoverSoon() {
    clearTimeout(hover.timer);
    hover.timer = setTimeout(hideHover, 140);
  }

  function onMouseOver(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#spc-root, #spc-hover, #spc-hover-buy, #spc-toast')) return;
    var row = t.closest('[data-spc-tid]');
    if (row) showHover(row);
    else hideHoverSoon();
  }

  /* ============================================================
   * 6. 帖子页：本页解析卡片
   * ============================================================ */
  /**
   * 结构诊断：只输出标签名 / id / class / 文本长度 / 计数，不含任何正文。
   * 用来在「面板显示不识别」时把页面结构带回来，而不必截图。
   */
  function elSig(el, maxCls) {
    if (!el || el.nodeType !== 1) return '?';
    var s = String(el.tagName || '').toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = typeof el.className === 'string' ? el.className : '';
    cls = cls.trim().split(/\s+/).filter(Boolean).slice(0, maxCls || 3).join('.');
    if (cls) s = s + '.' + cls;
    return s;
  }

  function nodeHasPan(el) {
    if (!el) return false;
    return /pan\.baidu\.com/i.test(String(el.textContent || '')) ||
      !!(el.querySelector && el.querySelector('a[href*="pan.baidu.com"]'));
  }

  /** 祖先链（最多 n 层），用来判断「这个块到底挂在哪个楼层/单元格下」 */
  function ancSig(el, n) {
    var out = [], p = el && el.parentElement, i = 0;
    while (p && i < n) { out.push(elSig(p, 1)); p = p.parentElement; i++; }
    return out.join(' < ');
  }

  function buildDiag(parsed) {
    var out = ['[SPC-DIAG v' + CORE.version + ']'];
    var pth = '';
    try { pth = location.pathname; } catch (e) { pth = '?'; }
    out.push('page: ' + pth + ' tid=' + (parsed.tid || '') + ' titleLen=' + String(parsed.title || '').length);
    var tpcs = document.querySelectorAll('.tpc_content');
    out.push('tpc: n=' + tpcs.length);
    if (tpcs.length) {
      var t0 = tpcs[0];
      out.push('tpc0: ' + elSig(t0, 4) + ' textLen=' + String(t0.textContent || '').length);
      var anc = [], p = t0.parentElement, n = 0;
      while (p && n < 6) { anc.push(elSig(p, 2)); p = p.parentElement; n++; }
      out.push('ancestors: ' + anc.join(' < '));
      var inH6 = t0.querySelectorAll('h6');
      var inBq = t0.querySelectorAll('blockquote');
      out.push('in-tpc: h6=' + inH6.length + ' bq=' + inBq.length +
        ' a=' + t0.querySelectorAll('a[href]').length +
        ' aPan=' + t0.querySelectorAll('a[href*="pan.baidu.com"]').length +
        ' panText=' + (nodeHasPan(t0) ? 1 : 0) +
        ' kw=' + (/提取码|解压码|密码|pwd/i.test(String(t0.textContent || '')) ? 1 : 0));
      for (var i = 0; i < Math.min(inBq.length, 4); i++) {
        var bq = inBq[i];
        out.push('bq[' + i + ']: ' + elSig(bq, 3) + ' textLen=' + String(bq.textContent || '').length +
          ' a=' + bq.querySelectorAll('a[href]').length + ' panText=' + (nodeHasPan(bq) ? 1 : 0));
      }
      for (var j = 0; j < Math.min(inH6.length, 3); j++) {
        out.push('h6[' + j + ']: ' + elSig(inH6[j], 2) + ' textLen=' + String(inH6[j].textContent || '').length +
          ' priceMatch=' + (/售价\s*[:：]?\s*[\d,]+\s*SP/i.test(String(inH6[j].textContent || '')) ? 1 : 0));
      }
    }
    var allBq = document.querySelectorAll('blockquote');
    var allH6 = document.querySelectorAll('h6');
    out.push('doc: h6=' + allH6.length + ' bq=' + allBq.length +
      ' aPan=' + document.querySelectorAll('a[href*="pan.baidu.com"]').length);
    for (var h = 0; h < Math.min(allH6.length, 4); h++) {
      var h6 = allH6[h];
      var rh = h6.closest && h6.closest('[id^="read_"]');
      out.push('doc-h6[' + h + ']: ' + elSig(h6, 2) + ' host=' + (rh ? rh.id : '-') +
        ' textLen=' + String(h6.textContent || '').length +
        ' priceMatch=' + (/售价\s*[:：]?\s*[\d,]+\s*SP/i.test(String(h6.textContent || '')) ? 1 : 0) +
        ' p=' + CORE.parsePrice(h6.textContent) +
        ' nextIsBq=' + (h6.nextElementSibling && /blockquote/i.test(h6.nextElementSibling.tagName) ? 1 : 0) +
        ' chain=' + ancSig(h6, 3));
    }
    for (var k = 0; k < Math.min(allBq.length, 3); k++) {
      var b2 = allBq[k];
      out.push('doc-bq[' + k + ']: inTpc=' + (b2.closest && b2.closest('.tpc_content') ? 1 : 0) +
        ' parent=' + elSig(b2.parentElement, 2) + ' textLen=' + String(b2.textContent || '').length +
        ' panText=' + (nodeHasPan(b2) ? 1 : 0) +
        ' chain=' + ancSig(b2, 4));
    }
    out.push('parse: price=' + parsed.price + ' pan=' + parsed.pan.length +
      ' codes=' + parsed.codes.length + ' rj=' + parsed.rj.length +
      ' blocks=' + parsed.blockCount + ' proof=' + parsed.proofBlocks +
      ' scope=' + (parsed.dbgScope || '-') + ' mainPrice=' + (parsed.dbgMainPrice || 0) +
      ' prices=' + ((parsed.dbgPrices || []).join(',')));
    return out.join('\n');
  }

  function renderHere() {
    if (!document.querySelector('.tpc_content')) return;
    var parsed = CORE.parsePostDocument(document, location.href);
    if (!parsed) return;
    dom.here.hidden = false;
    // 本页 tid 已在清单里：顺手把新解析结果写回去，省得用户还要点「更新到清单」。
    // 用签名挡住重复写入（MutationObserver 会反复触发本函数）。
    var already = state.tasks.some(function (t) { return t.tid === parsed.tid; });
    // 只在真解析出东西时自动回写，避免页面还没加载完就用空结果把已有数据冲掉
    if (already && (parsed.price || parsed.pan.length)) {
      var sig = [parsed.price, parsed.pan.length, parsed.codes.length,
        parsed.pan.map(function (x) { return x.surl + '/' + (x.pwd || ''); }).join(',')].join('|');
      if (hereSig[parsed.tid] !== sig) {
        hereSig[parsed.tid] = sig;
        var cur = state.tasks.filter(function (t) { return t.tid === parsed.tid; })[0];
        state.tasks = CORE.mergeTask(state.tasks, CORE.buildTask(parsed, cur));
        saveTasks();
      }
    }
    // 面板只数正文里的链接；自购证明里的单独标出来，避免「解析到的是自购证明」
    var panOk = parsed.pan.filter(function (p) { return p.source !== 'proof'; });
    var panProof = parsed.pan.filter(function (p) { return p.source === 'proof'; });
    var herePwd = panOk.filter(function (p) { return p.pwd; })[0];
    var hereCodes = (parsed.codes || []).filter(function (c) { return c.source !== 'proof'; });
    var metaBits = [];
    metaBits.push('<span' + (panOk.length ? '' : ' class="spc-mute"') + '>网盘 ' +
      (panOk.length ? panOk.length + ' 条' : '购买后可见') + '</span>');
    if (herePwd) {
      metaBits.push('<span class="spc-code">提取码<b data-copy="' + escapeHtml(herePwd.pwd) + '">' +
        escapeHtml(herePwd.pwd) + '</b></span>');
    }
    var hereUnzip = hereCodes.filter(function (c) { return c.unzip; })[0];
    if (hereUnzip) {
      metaBits.push('<span class="spc-code" title="压缩包密码">解压<b data-copy="' +
        escapeHtml(hereUnzip.code) + '">' + escapeHtml(hereUnzip.code) + '</b></span>');
    }
    if (parsed.proofBlocks) {
      metaBits.push('<span class="spc-mute">自购证明 ' + parsed.proofBlocks + ' 块已排除</span>');
    }
    // 自动购买只在「入队后后台抓取」时发生，这里只标一下状态
    if (conf.buy.on && parsed.hasBuyButton && !parsed.purchased) {
      var dec = CORE.buyDecision(parsed, conf.buy, loadSpent().total);
      var decText = {
        ok: '自动购买：入队后会自动买',
        'over-post': '自动购买：超单次上限，入队也不会买',
        'over-day': '自动购买：超每日上限，入队也不会买',
        'no-price': '自动购买：没解析到售价，入队也不会买'
      }[dec.why] || '';
      if (decText) metaBits.push('<span class="spc-mute">' + decText + '</span>');
    }
    dom.here.innerHTML = [
      '<div class="spc-hd">',
      '  <div class="spc-rjs">RJ：<b>' + escapeHtml((parsed.rj || []).slice(0, 3).join(' ') || '—') + '</b>' +
      ((parsed.rj || []).length > 3 ? ' <span class="spc-mute">+' + ((parsed.rj || []).length - 3) + '</span>' : '') +
      '</div>',
      '  <span class="spc-price">' + (parsed.price ? parsed.price + ' SP' : '—') + '</span>',
      '</div>',
      '<div class="spc-meta">' + metaBits.join('') + '</div>',
      '<div class="spc-actions">',
      '  <button class="spc-add" data-act="add">' + (already ? '更新到清单' : '加入清单') + '</button>',
      '  <button class="spc-diag" data-act="add-nopush" title="只入队并购买，不自动推送下载（多 RJ 帖子人工判断）">只买不推</button>',
      '  <button class="spc-diag" data-act="diag" title="复制结构诊断（只有标签/class/计数，不含正文）">诊断</button>',
      '</div>'
    ].join('');
    function addFromHere(noPush) {
      // 页面内容可能在加载后才出现（购买后插入 / AJAX），点按钮时重新解析一次
      var fresh = CORE.parsePostDocument(document, location.href) || parsed;
      var base = state.tasks.filter(function (t) { return t.tid === fresh.tid; })[0];
      var task = base ? CORE.buildTask(fresh, base) : CORE.buildTask(fresh, CORE.emptyTask(fresh.tid));
      task.noPush = !!noPush;
      state.tasks = CORE.mergeTask(state.tasks, task);
      saveTasks();
      toast(noPush ? '已加入（只买不推）' : (already ? '已更新' : '已加入清单'));
      // 和列表页「＋」完全同一条链路：入队 → pumpFetch 重新 GET 帖子页（拿新的 verify）→ 判断上限 → 下单 → 回读
      // 不直接用当前页面里的 verify，旧页面 token 可能已经过期
      if (conf.buy.on && buyArmed && fresh.hasBuyButton && !fresh.purchased) {
        queueFetch(task);
      }
      renderHere();
    }
    dom.here.querySelector('[data-act="add"]').addEventListener('click', function () { addFromHere(false); });
    dom.here.querySelector('[data-act="add-nopush"]').addEventListener('click', function () { addFromHere(true); });
    dom.here.querySelector('[data-act="diag"]').addEventListener('click', function () {
      var fresh = CORE.parsePostDocument(document, location.href) || parsed;
      copyText(buildDiag(fresh));
      toast('诊断已复制，直接粘贴到对话');
    });
  }

  /* ============================================================
   * 6.5 设置页
   * ============================================================ */
  var confEl = null;
  var confStatsTimer = null;

  function confHtml() {
    var PAN_KEYS = { excludePan: 1, keepPan: 1, includeWord: 1 };
    function ruleRow(d) {
      var r = conf.rules[d.key] || { on: true, re: d.re };
      return [
        '<div class="spc-rule" data-key="' + escapeHtml(d.key) + '">',
        '  <label><input type="checkbox" data-on' + (r.on !== false ? ' checked' : '') + '> ' + escapeHtml(d.name) + '</label>',
        '  <input class="spc-re" spellcheck="false" value="' + escapeHtml(r.re) + '">',
        '  <button class="spc-reset" data-act="reset" title="恢复默认">↺</button>',
        '  <div class="spc-err" hidden></div>',
        '</div>'
      ].join('');
    }
    var rows = (CORE.ruleDefs || []).filter(function (d) { return !PAN_KEYS[d.key]; }).map(ruleRow).join('');
    var panRows = (CORE.ruleDefs || []).filter(function (d) { return PAN_KEYS[d.key]; }).map(ruleRow).join('');
    return [
      '<div class="spc-win">',
      '  <div class="spc-chead"><span class="spc-ctitle">设置</span>',
      '    <button class="spc-icon" data-act="close" title="关闭">×</button></div>',
      '  <div class="spc-cbody">',
      '    <h4>匹配规则（正则，留空=默认）</h4>',
      rows,
      '    <h4>推送筛选（只影响自动下载，不影响解析/清单）</h4>',
      panRows,
      '    <pre class="spc-eg">' +
      '判定看链接前面的标签（同一行、链接之前那段）：\n\n' +
      '  MP3：https://pan...            → 排除（推送跳过，清单里虚线）\n' +
      '  测试链接：https://pan...        → 排除（测试/测活/试听/预览默认跳过）\n' +
      '  原档+MP3：https://pan...       → 保留（命中保留词，保留优先）\n' +
      '  下载（包含省流、包含MP3）：...  → 保留（「包含X」是在说里面带了什么）\n' +
      '  省流版：https://pan...         → 排除\n' +
      '  同一链接多行、任一行有「原档」  → 保留\n\n' +
      '排除 / 保留 / 包含 三行都可改成自己的正则。</pre>',
      '    <h4>清单交互</h4>',
      '    <div class="spc-row">',
      '      <label><input type="radio" name="spc-pick" value="single"' + (conf.pick !== 'double' ? ' checked' : '') + '> 单击卡片选中</label>',
      '      <label><input type="radio" name="spc-pick" value="double"' + (conf.pick === 'double' ? ' checked' : '') + '> 双击卡片选中</label>',
      '    </div>',
      '    <p class="spc-hint">选中的卡片会变色；点「清空」时先清选中的，没选中才按原逻辑清全部。</p>',
      '    <h4>自动购买<span class="spc-badge">真扣 SP</span></h4>',
      '    <div class="spc-row"><label><input type="checkbox" data-buy' + (conf.buy.on ? ' checked' : '') + '> 启用</label>',
      '      <span>单次上限</span><input class="spc-num" type="number" min="0" step="1" data-maxpost value="' + conf.buy.maxPost + '"><span>SP</span>',
      '      <span>每日上限</span><input class="spc-num" type="number" min="0" step="1" data-maxday value="' + conf.buy.maxDay + '"><span>SP</span></div>',
      '    <div class="spc-row"><button class="spc-cbtn" data-act="buy-diag">复制购买诊断</button></div>',
      '    <p class="spc-hint">最近一次判断：' + lastBuyText() + '</p>',
      '    <p class="spc-hint">开启后，列表页入队的帖子会在后台抓取时判断，命中「未购买 + 有购买按钮 + 价格在上限内」就直接下单，<b>真扣 SP、不可逆</b>。' +
      '上限填 0 = 不限；开关改完要刷新页面才生效。今日已花 ' + loadSpent().total + ' SP（每天 00:00 重算）。</p>',
      '    <h4>自动下载<span class="spc-badge">唤起客户端</span></h4>',
      '    <div class="spc-row"><label><input type="checkbox" data-dl' + (conf.dl.on ? ' checked' : '') + '> 启用</label>',
      '      <button class="spc-cbtn" data-act="push-worker">打开推送工作页</button>',
      '      <button class="spc-cbtn" data-act="push-all">清单链接排队</button>',
      '      <button class="spc-cbtn" data-act="push-diag">复制推送诊断</button>',
      '      <button class="spc-cbtn" data-act="push-retry">重试失败项</button>',
      '      <button class="spc-cbtn" data-act="push-clear">清空推送队列</button></div>',
      '    <p class="spc-hint" id="spc-push-stats">' + pushStatsText() + '</p>',
      '    <p class="spc-hint">购买成功后把网盘链接排进推送队列；常驻的 pan.baidu.com 工作页会依次打开分享页 → 提取 → 下载 → 使用客户端下载。' +
      '浏览器第一次会问「是否打开百度网盘」，勾「始终允许」后就是静默的。</p>',
      '  </div>',
      '  <div class="spc-cfoot">',
      '    <button class="spc-cbtn" data-act="defaults">恢复默认</button>',
      '    <span class="spc-grow"></span>',
      '    <button class="spc-cbtn" data-act="close">取消</button>',
      '    <button class="spc-cbtn primary" data-act="save">保存</button>',
      '  </div>',
      '</div>'
    ].join('');
  }

  function lastBuyText() {
    var r = gmGet(KEY_LASTBUY, null);
    if (!r || !r.why) return '还没跑过自动购买判断（入队一个帖子试试）';
    var why = {
      off: '开关没开（或改完没刷新）', 'no-parsed': '没解析到页面',
      already: '这个 tid 之前已经买过', ok: '已买到', buying: '正在下单',
      failed: '购买请求失败', 'no-button': '没有购买按钮', bought: '页面显示已购买',
      'no-price': '没解析到售价', 'over-post': '超过单次上限', 'over-day': '超过每日上限'
    }[r.why] || r.why;
    var t = new Date(r.at);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return 'tid=' + (r.tid || '?') + ' · ' + (r.price || 0) + ' SP · ' + why +
      ' · 上限 ' + (r.maxPost || '不限') + '/' + (r.maxDay || '不限') +
      ' · 今日已花 ' + (r.spent || 0) + ' SP · ' + p(t.getMonth() + 1) + '-' + p(t.getDate()) +
      ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
  }

  function copyBuyDiag() {
    var r = gmGet(KEY_LASTBUY, null) || {};
    var payload = {
      version: CORE.version,
      conf: { buy: conf.buy, armed: buyArmed },
      last: r,
      spent: loadSpent(),
      bought: boughtList().slice(-10),
      // 最近几条任务的购买状态（只技术字段，不含正文）
      tasks: state.tasks.slice(-8).map(function (t) {
        return { tid: t.tid, status: t.status, price: t.price, error: t.error || '', pan: (t.pan || []).length };
      })
    };
    copyText(JSON.stringify(payload, null, 2));
    toast('购买诊断已复制');
  }

  function openConf() {
    if (!confEl) {
      confEl = document.createElement('div');
      confEl.id = 'spc-conf';
      confEl.hidden = true;
      document.body.appendChild(confEl);
      confEl.addEventListener('input', function (e) {
        var el = e.target;
        if (!el || !el.classList || !el.classList.contains('spc-re')) return;
        var row = el.closest('.spc-rule');
        var err = row && row.querySelector('.spc-err');
        var v = el.value.trim();
        if (!v) { el.classList.remove('bad'); if (err) err.hidden = true; return; }
        try {
          new RegExp(v);
          el.classList.remove('bad');
          if (err) err.hidden = true;
        } catch (e2) {
          el.classList.add('bad');
          if (err) { err.textContent = '正则不合法：' + e2.message; err.hidden = false; }
        }
      });
      confEl.addEventListener('click', function (e) {
        if (e.target === confEl) { closeConf(); return; }   // 点遮罩关闭
        var act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
        if (!act) return;
        if (act === 'close') { closeConf(); return; }
        if (act === 'save') { saveConf(); return; }
        if (act === 'buy-diag') { copyBuyDiag(); return; }
        if (act === 'push-worker') { openPushWorker(); return; }
        if (act === 'push-all') { enqueueAllTasks(); return; }
        if (act === 'push-diag') { copyPushDiag(); return; }
        if (act === 'push-retry') { retryFailedPush(); return; }
        if (act === 'push-clear') { clearPushQueue(); return; }
        if (act === 'defaults') {
          conf.rules = defaultConf().rules;
          confEl.innerHTML = confHtml();
          return;
        }
        if (act === 'reset') {
          var row = e.target.closest('.spc-rule');
          var key = row && row.getAttribute('data-key');
          if (!key) return;
          row.querySelector('.spc-re').value = CORE.defaultRules[key] || '';
          row.querySelector('[data-on]').checked = true;
          row.querySelector('.spc-err').hidden = true;
          row.querySelector('.spc-re').classList.remove('bad');
        }
      });
    }
    confEl.innerHTML = confHtml();
    confEl.hidden = false;
    // 心跳/队列会变，打开设置页期间每 3s 刷新状态行
    if (confStatsTimer) clearInterval(confStatsTimer);
    if (!/jsdom/i.test(navigator.userAgent || '')) {
      confStatsTimer = setInterval(function () {
        var el = confEl && confEl.querySelector('#spc-push-stats');
        if (el) el.textContent = pushStatsText();
      }, 3000);
    }
  }

  function closeConf() {
    if (confEl) confEl.hidden = true;
    if (confStatsTimer) { clearInterval(confStatsTimer); confStatsTimer = null; }
  }

  function collectConf() {
    var next = { rev: 2, rules: {}, buy: { on: false, maxPost: 0, maxDay: 0 }, dl: { on: false } };
    var errors = [];
    Array.prototype.slice.call(confEl.querySelectorAll('.spc-rule')).forEach(function (row) {
      var key = row.getAttribute('data-key');
      var on = row.querySelector('[data-on]').checked;
      var re = row.querySelector('.spc-re').value.trim();
      var err = row.querySelector('.spc-err');
      err.hidden = true;
      row.querySelector('.spc-re').classList.remove('bad');
      if (re) {
        try { new RegExp(re); } catch (e2) {
          err.textContent = '正则不合法：' + e2.message;
          err.hidden = false;
          row.querySelector('.spc-re').classList.add('bad');
          errors.push(key);
          return;
        }
      }
      next.rules[key] = { on: on, re: re };
    });
    var pickEl = confEl.querySelector('[name="spc-pick"]:checked');
    next.pick = pickEl ? pickEl.value : 'single';
    next.buy.on = confEl.querySelector('[data-buy]').checked;
    next.buy.maxPost = Math.max(0, parseInt(confEl.querySelector('[data-maxpost]').value, 10) || 0);
    next.buy.maxDay = Math.max(0, parseInt(confEl.querySelector('[data-maxday]').value, 10) || 0);
    next.dl.on = confEl.querySelector('[data-dl]').checked;
    return { conf: next, errors: errors };
  }

  function saveConf() {
    var got = collectConf();
    if (got.errors.length) {
      toast('正则写错了，先改红框那几行');
      return;
    }
    if (got.conf.buy.on && !conf.buy.on) {
      if (!confirm('开启后会在入队后台抓取时自动扣 SP 购买，单次上限 ' +
        (got.conf.buy.maxPost || '不限') + ' SP、每日上限 ' + (got.conf.buy.maxDay || '不限') + ' SP。确定开启？')) {
        got.conf.buy.on = false;
      }
    }
    var wasArmed = buyArmed;
    conf = got.conf;
    conf.rev = 2;                     // 没有 rev 会被 loadConf 当成旧配置整段重置
    // 关掉立即生效；刚打开的先不武装，等刷新页面再开始自动买
    buyArmed = wasArmed && conf.buy.on;
    gmSet(KEY_CONF, conf);
    CORE.applyRules(conf.rules);
    closeConf();
    toast('设置已保存');
    if (document.querySelector('.tpc_content')) renderHere();
  }

  /* ============================================================
   * 7. 启动
   * ============================================================ */
  function boot() {
    injectCss();
    buildPanel();
    refreshPushStatus();
    // jsdom 里别开定时器，否则测试进程退不出去
    if (!/jsdom/i.test(navigator.userAgent || '')) {
      setInterval(refreshPushStatus, 5000);
    }
    var gear = document.querySelector('#spc-root .spc-gear');
    if (gear) gear.addEventListener('click', openConf);
    ensureHoverButton();
    tagRows();
    renderHere();
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('scroll', hideHover, true);

    var mo = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var t = records[i].target;
        var el = t && t.nodeType === 1 ? t : (t && t.parentElement);
        if (el && el.closest && el.closest('#spc-root, #spc-toast, #spc-conf')) continue; // 面板自己的变化不触发重扫
        scheduleInject();
        return;
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    var timer = null;
    function scheduleInject() {
      if (timer) return;
      timer = setTimeout(function () {
        timer = null;
        tagRows();
        if (document.querySelector('.tpc_content')) renderHere();
      }, 300);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
