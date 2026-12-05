# -*- coding: utf-8 -*-
"""把南+样本 HTML 降级为「只有结构」的 fixture。

设计原则：
- 保留全部标签 / class / id / href / 表单字段（这才是要测的东西）；
- 文本节点只保留「技术残留」：RJ 码、URL、价格、提取码/解压码、扩展名文件名、
  以及少量交互关键词（购买 / 已购买 / 售价 / SP币 / 自购证明）；其余一律丢弃；
- 属性只保留结构化白名单，value/placeholder 也做同样的残留化；
- <head> 里的 title/meta 全部丢弃（标题往往就是正文）；
- 幂等，可重复运行。

用法:  python tools/mask_samples.py
"""
import argparse
import os
import re
import sys

from lxml import html as LH

MASK = "[TEXT]"

# 逐段抽取的技术残留
RESIDUE = [
    re.compile(r"RJ\d{6,8}"),
    re.compile(r"https?://[^\s<>\"]+"),
    re.compile(r"-{0,2}\s*BEGIN\s+PGP.*", re.I),
    re.compile(r"\d+\s*\*\s*\d{2,6}"),                      # 6.5G / 31.2G 这类体积
    re.compile(r"\d+(?:\.\d+)?\s*(?:G|GB|MB|KB)\b", re.I),
    re.compile(r"(?:提取码|解压码|解压密码|密码|pw)\s*[:：]?\s*[A-Za-z0-9]{2,16}", re.I),
    re.compile(r"(?:售价|价格)\s*[:：]?\s*\d+\s*SP币?", re.I),
    re.compile(r"\d+\s*SP币?"),
    re.compile(r"[A-Za-z][A-Za-z0-9_\-]*\.[A-Za-z0-9]{2,4}\b"),  # 文件名
    re.compile(r"(?:已购买|购买|售价|自购证明|SP币|提取码|解压码|解压密码|客户端|下载)"),
]
# 整节点若只由这些字符构成，视为空
EMPTYISH = re.compile(r"^[\s\[\]()（）,，、:：;；.·\-—]*$")

SAFE_ATTR = {
    "class", "id", "href", "src", "action", "method", "name", "type",
    "checked", "disabled", "target", "rel", "colspan", "rowspan", "width",
    "height", "border", "cellpadding", "cellspacing", "align", "maxlength",
    "size", "tabindex", "role", "for", "lang", "dir", "style", "label",
    "value", "placeholder", "data-tech",
}
DROP_TAGS = {"script", "noscript", "style", "title", "meta", "link"}


def residue(text):
    """把一段任意文本压缩成只含技术 token 的串。"""
    if text is None:
        return text
    out, seen = [], set()
    for pat in RESIDUE:
        for m in pat.finditer(text):
            tok = re.sub(r"\s+", " ", m.group(0)).strip()
            if tok and tok not in seen:
                seen.add(tok)
                out.append(tok)
    return " ".join(out)


def mask_text(s):
    if s is None:
        return s
    if not s.strip():
        return s
    r = residue(s)
    return (" " + (r if r else MASK) + " ")


TECH_ATTR = re.compile(
    r"(?:https?://|\.\./|/)?[\w./?=&%#\-]*(?:job\.php|buytopic|pan\.baidu\.com|read\.php)[^\s'\"<>()]*",
    re.I,
)


def scrub_attrs(el):
    # onclick / onmouseover 里的技术 URL 抽成 data-tech，再丢掉原属性（避免正文泄漏）
    for attr in ("onclick", "onmouseover", "onmouseout", "onsubmit"):
        val = el.attrib.get(attr)
        if val:
            hits = [m.group(0) for m in TECH_ATTR.finditer(val)]
            if hits:
                el.attrib["data-tech"] = " ".join(dict.fromkeys(hits))
            del el.attrib[attr]
    for attr in list(el.attrib):
        val = el.attrib[attr]
        if attr == "data-tech":
            continue
        if attr in ("value", "placeholder", "label"):
            r = residue(val)
            if r:
                el.attrib[attr] = r
            else:
                del el.attrib[attr]
            continue
        if attr not in SAFE_ATTR:
            del el.attrib[attr]
            continue
        # href/src 里的正文性参数（如 ?pwd=xxxx）保留；其他 url 原样保留
        if attr in ("href", "src") and len(val) > 400:
            del el.attrib[attr]


def scrub(el):
    if el.tag in DROP_TAGS:
        el.getparent().remove(el)
        return
    el.text = mask_text(el.text)
    scrub_attrs(el)
    for ch in list(el):
        scrub(ch)
        if ch.tail:
            ch.tail = mask_text(ch.tail)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default="samples")
    ap.add_argument("--out", default=os.path.join("tests", "fixtures"))
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    names = sorted(f for f in os.listdir(args.src) if f.lower().endswith(".html"))
    if not names:
        sys.exit("no html in %s" % args.src)

    plan = []
    for f in names:
        if "购买后" in f:
            slug = "post-after"
        elif "购买前" in f:
            slug = "post-before"
        else:
            slug = "post-other"
        plan.append((slug, f))
    seen, final = {}, []
    for slug, f in plan:
        seen[slug] = seen.get(slug, 0) + 1
        final.append((slug if seen[slug] == 1 else "%s-%d" % (slug, seen[slug]), f))

    report = []
    for slug, f in final:
        raw = open(os.path.join(args.src, f), "rb").read().decode("utf-8", "replace")
        doc = LH.fromstring(raw, base_url="https://level-plus.net/")
        scrub(doc)
        out = LH.tostring(doc, encoding="unicode", pretty_print=True,
                          doctype="<!DOCTYPE html>")
        out = re.sub(r"\n\s*\n+", "\n", out)
        dst = os.path.join(args.out, slug + ".html")
        with open(dst, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(out)
        report.append("%-12s %8d bytes" % (slug, len(out.encode("utf-8"))))

    with open(os.path.join(args.out, "MASK-REPORT.txt"), "w", encoding="utf-8") as fh:
        fh.write("masked by tools/mask_samples.py\n")
        fh.write("prose dropped; only technical tokens survive\n\n")
        fh.write("\n".join(report) + "\n")
    print("\n".join(report))


if __name__ == "__main__":
    main()
