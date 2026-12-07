# preprekikoeru

**把论坛帖子变成已解析、可限额购入、自动推送下载的采集队列——`prekikoeru` 的上游采集面板。**

![Version](https://img.shields.io/badge/version-0.11.7-blue)
![Userscript](https://img.shields.io/badge/userscript-Tampermonkey%20%7C%20Violentmonkey-00485B)
![Tests](https://img.shields.io/badge/tests-219%20passing-2c8a4b)
![Zero Build](https://img.shields.io/badge/build-single--file%20JS-4B5563)
![License](https://img.shields.io/badge/license-MIT-green)

面向南+（PHPWind 系镜像站）的浏览器用户脚本：在板块列表页悬停一键入队，后台串行抓取帖子完成 **RJ 号识别 → 售价解析 → 排除自购证明 →（可选）限额自动购买 → 网盘/提取码/解压码提取 → 链接筛选 → 常驻百度网盘工作页自动推送下载**，把下载产物交给 [`prekikoeru`](https://github.com/Sakyoriii/prekikoeru) 做本地解压、修乱码与 DLsite 元数据整理。

![preprekikoeru 列表页悬停入队与右侧悬浮清单面板](images/panel-list.png)

**适合这些场景：**

* 刷板块列表时想连续收藏/购入一批帖子，不想逐个新开标签页、点购买、复制链接和提取码；
* 帖子结构五花八门：售卖块在二楼、楼主格带 0 SP 占位块、混着 `999999999 SP` 自购证明、链接和提取码分行或只给裸 4 位码；
* 同一帖里同时贴了原档、特典和 MP3 省流版，只想推原档/特典，跳过纯 MP3/字幕链接；
* 想随时回看每个帖子的 RJ、售价、提取码、解压码、网盘内真实文件名与大小，并导出 JSON / CSV 对账。

> **默认只读、安全优先**：自动购买与自动下载开关**默认全部关闭**。自动购买真实消耗 SP 且不可逆，必须经二次确认并**刷新页面后才生效**；脚本**绝不绕过或破解验证码**，触发百度验证码时立即停止点击、保留当前页面并弹出提醒，交由人工完成验证后再一键恢复队列。

---

## 边界说明：它做什么，不做什么

| 它做 | 它不做 |
| --- | --- |
| 列表页悬停浮层入队（零侵入、不改表格布局） | 不修改论坛服务端数据，不自动发帖/自动回复 |
| 解析 RJ、售价、自购证明、百度网盘链接、提取码与解压码 | 不保证覆盖非百度网盘或非 PHPWind 结构的站点 |
| 按单帖/每日上限自动购买（需显式开启并刷新武装） | 不绕过登录态，不突破论坛防重或余额限制 |
| 通过常驻 `pan.baidu.com` 工作页唤起客户端或识别小文件浏览器直下 | 不接管客户端下载进度（仅确认已发送客户端/直下） |
| 命中百度验证码时立即熔断暂停，弹出跨页与桌面提醒 | 不破解、不识别、不自动操作任何验证码 |
| 记录清单、文件列表并导出 JSON / CSV | 不负责本地解压与改名（那是 [`prekikoeru`](https://github.com/Sakyoriii/prekikoeru) 的职责） |

另外两点如实说明：

* **本地明文存储**：清单、设置、购买记录与推送队列保存在脚本管理器的 GM 存储（`spc:*`）中，仅存本机浏览器，不上传任何外部服务器。
* **浏览器原生限制**：浏览器首次唤起 `baiduyun://` 协议时会弹出原生确认框（JS 无法点击），勾选「始终允许」后可静默唤起；长时间切到后台的标签页会受浏览器定时器节流影响，批量推送时建议让工作页保持独立窗口可见。

---

## 采集流水线

```mermaid
flowchart LR
    A["板块列表页悬停<br/>「＋」或「买」入队"] --> B["后台串行 GET 帖子<br/>解析 RJ / 售价 / 楼主块"]
    B --> C["排除自购证明<br/>价格与购买按钮同源校验"]
    C --> D["限额自动购买（可选）<br/>回读页面确认后记账"]
    D --> E["提取网盘 / 提取码 / 解压码<br/>保留优先筛选 + 多链补码"]
    E --> F["常驻 pan.baidu.com 工作页<br/>抓文件列表 / 唤起客户端 / 小文件直下"]
    F -.->|触发验证码| G["立即暂停保留现场<br/>跨页 + 桌面提醒人工验证"]
    G -.->|验证后一键继续| F
    F --> H["下载产物交给<br/>prekikoeru 解压整理"]
```

---

## 核心能力

### 1. 列表零侵入入队与 PHPWind 深度解析

* **零布局改动入队**：列表页只在行上写 `data-spc-*` 属性，悬停时通过 `position:fixed` 浮出 **`＋`**（入队并按配置自动下载）和 **`买`**（只买不推，适合多 RJ 帖子人工挑选），不往原表格塞节点；支持图片标题链接、纯文本标题与 `MutationObserver` 动态翻页行。
* **只认标题 RJ**：RJ 号默认只取帖子标题（标题没有才退回楼主首帖正文），不再被回复/引用楼里的几十个 RJ 污染；清单内 RJ 故意渲染为纯文本 `<span>`，与 [`rj-code-preview`](https://github.com/Sakyoriii/rj-code-preview) 悬停预览无缝共存，打开帖子走独立的「打开原帖」。
* **复杂售价块与自购证明隔离**：
  * 全文档按 `h6` 与楼主 `uid` 定位主售价块，优先取正价最低块（避开楼主格 0 SP 占位块、回复区他人售价块）；
  * **价格与按钮同源硬约束**：购买按钮只认主售价块本体、同片区或楼主同价唯一按钮，绝不拿 `999999999 SP` 自购证明块的 `verify` 下单，必要时自动抓「只看该作者」页复核；
  * 自购证明靠高价（`>= 1e8`）与关键词双重识别，落库前自动过滤，不混入清单与推送队列。
* **网盘链接与码的精细提取**：
  * 支持 `/s/<surl>`、`share/init?surl=` 统一补前导 `1` 归一去重、协议相对 `//`、无协议头、query 中间 `pwd`、`<a href>` 锚文本链接、跨楼层同楼主兜底（如 1F 公开链接 + B1F 单独卖解压码）与中文标点截断；
  * 明确区分 **网盘提取码**（`提取码 / pwd / code`，带英文词边界防误抓 URL 片段）与 **压缩包解压密码**（`密码 / 解压码 / 解压密码`，支持带空格 ASCII 密码续段如 `KSKBL ZDJD`），支持出售区整块单行 4–8 位裸数字码（如 `0721`）；
  * **多链接共享与自动组合尝试**：正文公开多条无码链接（如本体 + 特典）+ 购买块仅 1 个 4 位提取码时自动共享补齐 `?pwd=`；存在多个候选提取码时保留 `pwdCands`，由工作页在提取码输入框依次自动尝试。

![帖子页解析卡片：自动识别 RJ、售价、网盘与提取码/解压码，并排除自购证明块](images/panel-post.png)

### 2. 可控的自动购买与资金安全阀

* **多层防误扣**：自动购买默认关闭；开启时强制二次确认；开启后需**刷新页面才武装（`buyArmed`）**，关闭则立即停用；仅打开帖子页绝不自动买，只在队列后台抓取拿最新 `verify` 后才判断下单。
* **双限额 + 防重复 + 回读记账**：支持单次上限（默认 `5 SP`）与每日上限（默认 `0` = 不限，每日 `00:00` 归零）；已购 `tid` 写入 `spc:bought:v1` 防重复扣费；下单后回读帖子页确认购买按钮消失或正文出现，才计入当日花费。
* **「只买不推」模式**：列表页悬停 **`买`** 或帖子页卡片点 **「只买不推」**，照常完成解析与购买但不排入自动下载队列。

### 3. 推送筛选、百度网盘工作页与验证码熔断

* **保留优先的链接筛选**：按链接前的行标签匹配，默认排除 `MP3|轻量|lite|歌词|字幕|台词|测试|测活|试听|试看|预览`，但命中保留词（`原档|特典|無損|无损|WAV|FLAC`）或「包含/内含/包括/附带 + 词」（如 `下载（包含省流、包含MP3）`）时不排除——宁可多推，不漏原档；清单中仍保留被跳过的链接并标为虚线。
* **常驻工作页串行推送**：
  * 点击设置页「打开推送工作页」保持一个 `pan.baidu.com/#spc-worker` 标签页运行，通过 `spc:push:owner` 单工作页租约互斥、终态防护与当前页 `surl` 一致性校验杜绝多网盘标签页抢单或重复推送；每 4 秒轮询队列，连续推链间隔 4 秒以降低风控频率；
  * 在 `document-start` 通过 `unsafeWindow` Hook XHR/fetch，直接按 `/share/list` 与 `/api/sharedownload` 响应结构提取真实 `server_filename` 与字节大小（不靠扩展名猜，分卷/无后缀文件完整保留），并严格隔离非分享页（`/disk/main` 等用户自有网盘绝不抓取、绝不点击）；
  * **大文件客户端下载 + 小文件浏览器直下双适配**：大文件自动点「全选 → 下载 → 使用客户端下载」；小文件点击「下载」后若直接命中 `/api/sharedownload`（`errno: 0`）触发浏览器原生下载，立刻收尾记为「浏览器已下载」，绝不循环重复点下载。
* **验证码自动暂停与跨页提醒**：
  * 接口返回验证码错误码（`errno=-20 / -62 / 132` 或含 `vcode_str` / `show_vcode`）或页面出现验证码弹层时，工作页**立刻停止一切操作、保留验证码页面不跳转**，标题改为 `【需验证码】...`，顶部挂起控制条并发送 `GM_notification` 桌面通知；
  * 南+ 面板顶部同步弹出醒目橙红色提醒条（面板折叠时也可见），提供 **「去工作页验证」** 与 **「我已验证，继续」** 按钮，人工补完验证码后一键恢复队列。

![验证码熔断提醒：触发百度验证码时自动暂停队列并在面板顶部弹出人工处理入口](images/captcha-alert.png)

### 4. 清单管理、可配置规则与无正文诊断

* **悬浮清单面板**：支持折叠持久化、单击/双击选中卡片（有选中时「清空」变「清空选中」）、单条点击状态重推、卡片内展开网盘文件列表与文件大小、一键复制提取码/解压码、复制 JSON、导出带 BOM 的 CSV。
* **9 条实时校验正则**：设置页可分别开关和自定义 RJ / 售价 / 网盘 / 提取码 / 解压码 / 自购证明 / 排除链接 / 保留优先 / 包含词 9 条规则，写坏正则红框拦住不破坏解析，留空即恢复默认。
* **三类无正文脱敏诊断**：帖子结构诊断、购买诊断、推送诊断均只输出标签/class/计数/接口字段结构，**绝不附带帖子正文或作品标题**，方便直接贴出排查问题。

![设置页：9 条可配置正则规则、推送筛选示例与自动购买/推送控制](images/settings.png)

---

## 快速开始

### 环境要求

| 组件 | 要求 |
| --- | --- |
| 浏览器 | Chrome / Edge / Firefox（推荐 Edge / Chrome） |
| 脚本管理器 | [Tampermonkey](https://www.tampermonkey.net/)（推荐）或 Violentmonkey |
| 登录态 | 浏览器已登录南+ 账号（以及如需 P2 推送，已登录 `pan.baidu.com` 网页端与百度网盘客户端） |
| 推荐搭配 | [`rj-code-preview`](https://github.com/Sakyoriii/rj-code-preview) `v3.2.2+`（查本地库是否已收录）+ [`prekikoeru`](https://github.com/Sakyoriii/prekikoeru)（下载后本地解压改名） |
| 本地跑测试额外依赖 | Node.js 18+（仅开发/测试需要） |

### 方式一：一键安装（推荐）

[**▶ 点此安装 preprekikoeru.user.js**](https://raw.githubusercontent.com/Sakyoriii/preprekikoeru/main/preprekikoeru.user.js)

```text
https://raw.githubusercontent.com/Sakyoriii/preprekikoeru/main/preprekikoeru.user.js
```

> 需先安装 Tampermonkey 或 Violentmonkey；点击链接后脚本管理器会弹出安装确认界面。

### 方式二：手动安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)；
2. 新建脚本，将仓库根目录的 [`preprekikoeru.user.js`](preprekikoeru.user.js) 全文粘贴并保存；
3. 打开任意南+ 镜像站（`*.level-plus.net` / `*.south-plus.net` / `*.north-plus.net` / 任意 `*-plus.net|com|org`），右下角即出现 `preprekikoeru v0.11.7` 悬浮面板。

### 上手流程

1. **先只读试跑**：默认设置下在列表页悬停帖子点 **`＋`**（或在帖子页卡片点「加入清单」），确认 RJ、售价、已购网盘链接、提取码与解压码解析准确。
2. **按需配置规则与购买上限**：点面板右上角 **`⚙`** 打开设置页，调整推送筛选词；若需自动购买，设置单次/每日 SP 上限并开启「自动购买」，确认后**刷新页面**使其武装生效。
3. **开启自动推送（可选）**：设置页勾选「自动下载」并点 **「打开推送工作页」**，保持打开的 `pan.baidu.com` 标签页常驻。首次唤起客户端时在浏览器原生确认框勾选「始终允许」。
4. **处理异常与交给下游**：若弹出验证码提醒，切到工作页人工验证后点「我已处理，继续下一条」；下载完成后，把压缩包目录拖入 [`prekikoeru`](https://github.com/Sakyoriii/prekikoeru) 完成解压、修乱码与入库整理。

---

## 进阶参考

<details>
<summary><strong>推送筛选规则判定示例</strong></summary>

判定针对同一行中「网盘链接前面的那段标签文字」，同一条链接出现在多行时合并判定：

```text
MP3：https://pan.baidu.com/s/...              → 排除（推送跳过，清单里虚线）
测试链接：https://pan.baidu.com/s/...          → 排除（测试/测活/试听/预览默认跳过）
省流版：https://pan.baidu.com/s/...            → 排除
原档+MP3：https://pan.baidu.com/s/...          → 保留（命中保留词，保留优先）
下载（包含省流、包含MP3）：https://pan...       → 保留（剔除「包含X」短语后再判排除词）
同一链接多行、任一行带「原档 / 特典」           → 保留
```

排除（`excludePan`）、保留（`keepPan`）、包含词（`includeWord`）三条规则均可在设置页自由修改或单独关闭。

</details>

<details>
<summary><strong>本地存储键（GM_getValue / GM_setValue）</strong></summary>

| 键名 | 用途 |
| --- | --- |
| `spc:tasks:v1` | 清单任务数组（按 `tid` 去重，`addedAt` 旧→新排序） |
| `spc:ui:v1` | 面板状态（`{ collapsed, fetchPost }`） |
| `spc:conf:v1` | 设置项（9 条正则规则、选中模式、自动购买上限、自动下载开关） |
| `spc:spent:v1` | 当日 SP 花费记录（`{ date, total, log[] }`，跨天自动归零） |
| `spc:bought:v1` | 已成功购买的 `tid` 记录（最多留 500 条，防重复扣费） |
| `spc:lastbuy:v1` | 最近一次自动购买决策诊断 |
| `spc:push:v1` | 百度网盘推送队列（含 `pwdCands`、尝试记录、文件名与大小） |
| `spc:push:worker` / `owner` / `current` / `hb` / `captcha` | 工作页启用标志、单工作页租约锁、当前任务锁、心跳时间、验证码暂停提醒状态 |
| `spc:pan:lastfiles` / `reqlog` / `cap` | 分享页接口文件列表缓存（6h）与结构化请求诊断日志 |

> 脚本统一更名为 `preprekikoeru` 后，内部存储键仍保持 `spc:*` 不变，升级不会丢失旧清单和配置。

</details>

<details>
<summary><strong>与周边工具的配合</strong></summary>

* **[`rj-code-preview`](https://github.com/Sakyoriii/rj-code-preview)（`v3.2.2+`）**：推荐搭配使用，在列表页先看悬停弹窗确认本地 Kikoeru 是否已收录，未收录再点 `＋` 入队；`v3.2.2` 已跳过 `<script>` 内嵌 JSON 与 `#spc-*` 面板，避免破坏百度分享页数据或嵌套链接。
* **[`prekikoeru`](https://github.com/Sakyoriii/prekikoeru)**：负责下游本地处理。对于含解压密码的资源，可在 `preprekikoeru` 清单中一键复制解压码或导出 JSON / CSV，粘入 `prekikoeru` 的「临时密码」或密码库。

</details>

---

## 已知限制与常见问题

### 当前验证边界

* **依赖站点前端结构**：南+ 解析依赖 PHPWind 常见 DOM 结构（`h6` 售价块、`blockquote`、楼主 `uid`、`job.php?action=buytopic`），百度网盘推送依赖分享页文案与 `/share/list`、`/api/sharedownload`、`/share/verify` 接口结构；站点改版时可能需要同步适配。
* **多标签页并发**：百度网盘工作页已实现单工作页租约互斥（另开 `pan.baidu.com` 标签页不会抢单或重复推送）；南+ 侧清单写入未做跨标签页存储锁，仍建议只在单个南+ 标签页中批量点击入队，避免同时多页写入覆盖清单。
* **分享根目录为文件夹**：网盘页文件列表目前只统计非目录条目（`!isdir`），若分享根目录是一个文件夹，卡片里的文件列表可能显示为空，但不影响正常推送下载。

<details>
<summary><strong>常见问题排查（点击展开）</strong></summary>

* **改了脚本但面板表现没变**：看面板标题旁的版本号小字（如 `v0.11.7`），确认 Tampermonkey 里已保存最新版本并刷新了南+ 与网盘工作页。
* **开启自动购买后没有立刻买**：这是安全阀设计——刚勾上「自动购买」不会当场扣费，需要刷新页面才生效；可在设置页看「最近一次判断」或点「复制购买诊断」查看拦截原因（如 `over-post` / `over-day` / `no-button`）。
* **推送一直停在「待推送」**：打开设置页看工作页状态是否在线；若工作页之前被关闭导致锁卡住，点「重试失败项」会自动释放锁并重新排队。
* **提示「需验证码」**：不要连点重试，切到已打开的百度网盘工作页手动完成验证，再点横幅或南+ 面板上的「我已验证，继续」即可。
* **为什么 `@match` 是 `*://*/*`**：南+ 镜像域名较多且可能变动，脚本在入口最顶部即做域名白名单校验（仅南+ 镜像与 `pan.baidu.com` 继续执行），其他任意网站立即退出，不初始化解析核心，也不注入任何样式或节点。

</details>

---

## 开发者

<details>
<summary><strong>架构：单文件零构建 + 可独立 require 的纯解析核心</strong></summary>

```text
preprekikoeru.user.js
 ├── 入口站点早退（非南+ / pan.baidu.com / Node 立即退出）
 ├── CORE 纯解析与决策层（不依赖 GM/界面，Node/jsdom 可直接 require）
 │    └── 规则编译 / 帖子与列表解析 / 自购证明过滤 / 候选提取码 / 购买决策 / JSON & CSV 导出
 ├── P2 百度网盘工作页模块（pan.baidu.com）
 │    └── unsafeWindow XHR/fetch Hook / 分享页隔离 / 多候选试码 / 直下与客户端识别 / 验证码熔断
 └── 南+ 面板与调度模块（*-plus.*）
      └── 悬停入队 / 后台串行抓取 / 自动购买与回读 / 面板 UI / 设置页 / 脱敏诊断
```

</details>

<details>
<summary><strong>本地测试与预览</strong></summary>

```powershell
# 安装测试依赖（仅 jsdom）
npm install

# 运行全量测试（107 解析器测试 + 112 UI/工作页测试 = 219 项）
npm test

# 生成面板外观静态预览 HTML（输出到 tools/_preview/）
npm run preview
```

* 所有测试均基于脱敏后的结构化 fixtures 与合成 HTML，在纯 Node + jsdom 环境下运行，无需启动浏览器，测试输出不含敏感正文。

</details>

<details>
<summary><strong>项目结构</strong></summary>

| 路径 | 内容 |
| --- | --- |
| `preprekikoeru.user.js` | 用户脚本主体（单文件即装即用） |
| `tests/parser.test.js` | 解析核心、规则配置、筛选与导出单元测试（107 项） |
| `tests/ui.test.js` | 列表/帖子面板、自动购买、推送工作页与验证码流程冒烟测试（112 项） |
| `tests/fixtures/` | 脱敏页面结构样本（仅留 DOM 骨架与技术 token） |
| `tools/` | 样本脱敏脚本（`mask_samples.py`）、结构大纲（`outline.py`）与面板预览生成（`preview_panel.js`） |
| `images/` | README 界面预览截图（由 `tools/preview_panel.js` 合成页面生成） |

</details>

---

## 致谢与许可

作为 [`prekikoeru`](https://github.com/Sakyoriii/prekikoeru) 与 [`rj-code-preview`](https://github.com/Sakyoriii/rj-code-preview) 的配套上游工具开发，感谢 **Kikoeru** 生态及 **Tampermonkey**、**jsdom** 等开源项目。

本项目采用 [MIT License](LICENSE) 发布。仅供个人合法备份与本地媒体库整理使用，请遵守所在站点与网盘平台规则，与任何第三方平台无关联。
