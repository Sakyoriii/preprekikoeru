# -*- coding: utf-8 -*-
"""把脱敏 fixture 压成「只有结构」的大纲，供人/模型阅读。

只输出：
- 标签名 / class / id
- 结构化属性：href(截断) / src / action / method / type / name / value / data-tech
- 文本节点里命中白名单的技术 token（RJ、URL、SP币、购买、提取码…）；其余显示为 ·
这样即使 fixture 里还有零星中文，也不会把正文带进上下文。

用法:
  python tools/outline.py tests/fixtures/post-before.html
  python tools/outline.py tests/fixtures/post-before.html --from tpc_content --depth 12
  python tools/outline.py tests/fixtures/post-before.html --stats
"""
import argparse
import re
import sys

from lxml import html as LH

TOKEN = re.compile(
    r"RJ\d{6,8}"
    r"|https?://\S+"
    r"|pan\.baidu\.com/\S+"
    r"|pwd=\w+"
    r"|(?:提取码|解压码|解压密码|密码|售价|价格|购买|已购买|自购证明|SP币|客户端|下载)"
    r"|\d+\s*(?:G|MB|KB)\b",
    re.I,
)
ATTRS = ("href", "src", "action", "method", "type", "name", "value",
         "data-tech", "class", "id", "style")


def short(v, n=90):
    v = re.sub(r"\s+", " ", v).strip()
    return v if len(v) <= n else v[:n] + "…"


def tokens(text):
    if not text or not text.strip():
        return ""
    return " ".join(dict.fromkeys(tokens_ for t in TOKEN.finditer(text) for tokens_ in [t.group(0)[:80]]))


def label(el):
    tag = el.tag if isinstance(el.tag, str) else "?"
    s = tag
    if el.get("class"):
        s += "." + ".".join(el.get("class").split())
    if el.get("id"):
        s += "#" + el.get("id")
    extra = []
    for a in ATTRS:
        if a in ("class", "id"):
            continue
        v = el.get(a)
        if v:
            extra.append("%s=%s" % (a, short(v, 70)))
    if extra:
        s += "[" + " ".join(extra) + "]"
    return s


def walk(el, depth, maxdepth, out):
    if not isinstance(el.tag, str):
        return
    if depth > maxdepth:
        return
    tk = tokens(el.text)
    line = "  " * depth + label(el)
    if tk:
        line += "  «" + tk + "»"
    out.append(line)
    for ch in el:
        walk(ch, depth + 1, maxdepth, out)
        t = tokens(ch.tail)
        if t:
            out.append("  " * (depth + 1) + "«" + t + "»")


def find(doc, needle):
    hits = []
    for el in doc.iter():
        if not isinstance(el.tag, str):
            continue
        cls = el.get("class") or ""
        if needle in cls or needle == el.get("id") or needle == el.tag:
            hits.append(el)
    return hits


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--from", dest="frm", default=None, help="从某个 class/id 节点开始")
    ap.add_argument("--depth", type=int, default=99)
    ap.add_argument("--limit", type=int, default=0, help="起点节点最多取几个")
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()

    with open(a.path, "rb") as fh:
        doc = LH.fromstring(fh.read().decode("utf-8", "replace"),
                            base_url="https://level-plus.net/")
    if a.stats:
        lines = []
        for name in ("tpc_content", "quote", "blockquote", "jumbotron", "buytopic"):
            lines.append("%-12s %d" % (name, len(find(doc, name))))
        buy = [el for el in doc.iter("input") if "购买" in (el.get("value") or "")]
        lines.append("input[value*=购买] %d" % len(buy))
        for el in buy[:5]:
            lines.append("  " + label(el))
        print("\n".join(lines))
        return

    roots = find(doc, a.frm) if a.frm else [doc]
    if a.limit:
        roots = roots[: a.limit]
    out = []
    for i, r in enumerate(roots):
        if len(roots) > 1:
            out.append("### root %d" % i)
        walk(r, 0, a.depth, out)
    text = "\n".join(out)
    if a.out:
        with open(a.out, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text + "\n")
        print("wrote %s (%d lines)" % (a.out, len(out)))
    else:
        print(text)


if __name__ == "__main__":
    main()
