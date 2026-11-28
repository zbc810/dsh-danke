# dsh-danke

[![CI](https://github.com/ZBC810/dsh-danke/actions/workflows/ci.yml/badge.svg)](https://github.com/ZBC810/dsh-danke/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
![node](https://img.shields.io/badge/node-%E2%89%A520-informational)

> **给课程名，出一张按老师排的口碑表。**
> 面向复旦选课季的「旦克（DanKe）」课评查询工具 —— 提供 **DSH 插件**（5 个 AI 工具）与**零依赖 CLI**。

选课季想看「这门课哪个老师好」，传统做法是打开网页、搜索课程、在几十个班次里翻找并逐条阅读上百条长评。`dsh-danke` 将这个过程压缩成一条指令：自动聚合历年打分、过滤小样本噪声、剥离内嵌图片，直接按教师输出口碑排行与评价原文。

> **English Summary:** `dsh-danke` is a zero-dependency Node.js (≥20) tool and DeepSeek Harness (DSH) plugin for querying Fudan University's course review platform (**DanKe** / `danke.fduhole.com`) and **FDUHole** forum. Given a course name, it aggregates multi-year student ratings by instructor using Bayesian shrinkage, strips embedded base64 images to save LLM context, and outputs a ranked summary table.

### 快速导航

- **复旦同学（直接装上用）** → [三步上手](#三步上手) · [凭据与安全](#凭据与安全) · [完整查询流示例](#完整查询流示例)
- **项目审阅（架构与工程质量）** → [功能一览](#功能一览) · [设计与实现取舍](#设计与实现取舍) · [工程结构与测试](#工程结构与测试)
- **开发者（接口与避坑指南）** → [接口摸索与踩坑记录](#接口摸索与踩坑记录) · [已知限制与免责](#已知限制与免责)

---

## 三步上手

环境要求：**Node.js ≥ 20**（仅使用原生全局 `fetch` 与 `AbortSignal.timeout`，**零第三方依赖**）。

### 方式一：作为命令行（CLI）使用（不装 DSH 也能用）

```sh
# 1. 克隆仓库
git clone https://github.com/ZBC810/dsh-danke.git && cd dsh-danke
```

```sh
# 2a. 配置账号（macOS / Linux，填学号即可，会自动补全为 学号@m.fudan.edu.cn）
export DANKE_EMAIL="2630xxxx"
export DANKE_PASSWORD="你的 UIS 密码"
```

```powershell
# 2b. 配置账号（Windows PowerShell，仅对当前窗口有效）
$env:DANKE_EMAIL = "2630xxxx"
$env:DANKE_PASSWORD = "你的 UIS 密码"
```

```sh
# 3. 验证连通性并查询
node bin/danke.mjs whoami
node bin/danke.mjs rank 马克思主义基本原理
```

如需全局直接调用 `danke`，可在项目根目录执行 `npm link`。

### 方式二：作为 DeepSeek Harness（DSH）插件使用

```sh
git clone https://github.com/ZBC810/dsh-danke.git
dsh plugin --profile <你的 profile> add ./dsh-danke
```

> **提示：** 若使用 DSH 桌面版（Electron），`profile` 由应用托管，CLI 会拒绝直接写入。请在应用的「设置 → 插件」中导入本地目录，或手动合并 `package.json` 中的 `dsh` 字段与 `cordis.patch.yml`。

---

## 凭据与安全

**仓库内不包含任何账号或密码。** 程序仅做只读查询，不会写回登录态或落盘缓存。运行时按以下优先级查找凭据，命中即用：

| 优先级 | 来源 | 配置方式 |
| --- | --- | --- |
| **1** | 环境变量 | 设置 `DANKE_EMAIL` 与 `DANKE_PASSWORD` |
| **2** | 本地配置文件 | `~/.dsh/danke.json`（已在 `.gitignore` 中排除），格式：`{"email":"2630xxxx","password":"…"}` |
| **3** | Windows 凭据管理器（可选） | 在本地配置中开启 `useWindowsCredential: true`，读取目标名为 `DanTaMCP_UIS` 的凭据 |

---

## 完整查询流示例

以查询课程口碑为例，从定位课程到查看具体班次评价的完整链路如下：

```sh
# 第一步：直接按课程名生成教师口碑榜（默认 exact 精确同名，聚合前 3 个课程组）
$ danke rank 马克思主义基本原理
「马克思主义基本原理」→ 2 个课程组 / 185 个班次 / 96 条评价
老师          评价  口碑分  overall  内容   工作量   考核
林青          4     4.5     5        2.5    1.25     4.5
韩欲立        15    4.41    4.53     2.13   1.8      4.2
刘学礼        5     4.29    4.6      2.8    2.4      3.6

# 第二步：若想看特定课程组的班次明细，先搜 groupId，再列班次
$ danke search 高级英语
$ danke course 414

# 第三步：读取指定班次的评价原文（自动剥离 base64 图片）
$ danke reviews 414 4422 --limit 5

# 第四步：联动检索树洞里的相关选课讨论
$ danke forum 高级英语
```

**何时切到 `--match family`？** 查单门课用默认 `exact`；选课季想一次扫完整族课程（例如所有含「高级英语」字样的不同课程组）时可切为 `family`（`danke rank 高级英语 --match family --groups 6`），它会多拉取几个组、耗时略长：

```text
exact  → 2 个课程组 / 275 个班次
family → 3 个课程组 / 279 个班次
```

---

## 功能一览

DSH 插件与 CLI 共用同一套底层查询与聚合内核，提供 5 个 AI 工具及 6 个 CLI 子命令：

| DSH 工具名 | CLI 子命令 | 功能说明 |
| --- | --- | --- |
| `danke_search` | `danke search <关键词>` | 搜索课程组（课程级），返回 `groupId`、课程号、学分、院系及评价总数 |
| `danke_course` | `danke course <groupId>` | 列出指定课程组下的全部班次（学期、任课教师、课程号后缀、各班次评价数） |
| `danke_rank` | `danke rank <课程名>` | **核心功能**：按教师聚合多学期评价，输出四项均分、贝叶斯口碑分与评价片段 |
| `danke_reviews` | `danke reviews <groupId> <courseId>` | 拉取单个班次的评价原文（自动剥离内嵌图片并截断过长文本） |
| `danke_forum` | `danke forum <关键词>` | 搜索复旦树洞，辅助查找选课攻略或避雷帖 |
| — | `danke whoami` | 仅验证当前配置的凭据能否成功登录 |

**通用参数：** `--json`、`--limit N`、`--groups N`、`--snippets N`、`--size N`；`rank` 子命令额外支持 `--min-reviews N`（过滤小样本）、`--sort overall|reviews`（切换排序依据）与 `--match exact|family`（默认 `exact`，只认同名；`family` 把名字含关键词的组都算上，适合扫课程族）。

---

## 设计与实现取舍

### 1. 贝叶斯收缩口碑分（避免「1 条 5 分」霸榜）

直接按原始均分（`overall`）排序时，仅有 1 条 5 分评价的教师会排在有 20 条 4.8 分评价的教师前面。项目采用贝叶斯收缩公式计算口碑分：

```text
score = (overall × n + 3.5 × 2) / (n + 2)
```

- 样本量 `n` 越大，口碑分越接近原始均分；当 `n = 1` 时，分数会被向先验均值 `3.5` 拉回。
- 若需查看原始均分排序，可传 `--sort overall`；若需过滤低样本教师，可传 `--min-reviews 5`。

### 2. 纯只读与零依赖

- **纯只读架构**：无本地数据库、无缓存落盘、不提交任何评分或评论，降低账号与数据风险。
- **零第三方依赖**：仅依赖 Node 20+ 原生 API，避免依赖树膨胀与供应链维护成本。

### 3. 错误信息要能自己说清原因

Node 原生 `fetch` 失败时只抛出笼统的 `fetch failed`，无法分辨是网络环境还是代理问题。因此程序将网络异常（`code: "NETWORK"`）拆分为「域名解析失败 / TLS 握手失败 / 连接被拒或超时」三类，并在报错信息中直接附上排障顺序（给 `fduhole.com` 加直连规则 → 确认校园网连接 → 等待上游恢复），无需翻阅源码即可定位问题。

---

## 接口摸索与踩坑记录

旦克社区接口无公开文档，开发过程中实测确认了以下接口特性与处理策略（供同类工具开发者参考）：

1. **认证体系独立**：登录走 `POST https://auth.fduhole.com/api/login`（请求体 `{email, password}`，返回 `{access: JWT}`），而非教务系统。后续请求携带 `Authorization: Bearer <access>`，代码内通过解析 JWT 的 `exp` 字段实现过期前主动续期，省去一次 `401` 往返。
2. **评价嵌套在课程组详情中**：直觉上的 `GET /api/courses/{id}/reviews` 端点实测返回 **404**。完整评价实际嵌套在 `GET https://danke.fduhole.com/api/v3/course_groups/{group_id}` 响应的 `course_list[].review_list` 字段内。搜索课程组端点为 `GET https://danke.fduhole.com/api/v3/course_groups/search?query=&page=&page_size=`；树洞搜索端点为 `GET https://forum.fduhole.com/api/floors/search?search=&size=`。
3. **`teachers` 字段多态**：接口返回的 `teachers` 字段类型不固定，可能是单人字符串（`"甲"`）、逗号分隔字符串（`"甲,乙"`）或字符串数组。聚合前必须先做归一化拆分，否则同一位教师的评价会被拆散。
4. **内嵌 Base64 图片撑爆上下文**：部分长评会在 Markdown 正文中直接嵌入 Base64 图片（单条可达数万字符）。`stripMedia()` 函数会将 `![](data:image/...)` 替换为 `[图]` 后再做长度截断，防止撑爆大模型上下文窗口。
5. **大课限流与请求礼貌**：公共课单个课程组下往往有上百个班次（实测「马克思主义基本原理」包含 185 个班次）。工具限制了单次拉取的课程组上限（`exact` 默认 3 组，`family` 默认 10 组，硬上限 20 组），并在连续请求间加入 `200ms` 间隔，避免对社区服务器造成压力。

---

## 工程结构与测试

### 目录结构与文件职责

`lib/danke.js` 完全不依赖 DSH，使内核与入口解耦——同一套逻辑可同时驱动插件与 CLI，也让纯函数单测无需联网即可运行：

```text
dsh-danke/
├── index.js                DSH 插件入口：export name / VERSION / apply(ctx, config)，
│                           向 ctx.tools 注册 5 个工具；只做参数校验与结果整形
├── lib/
│   ├── danke.js            内核：DanKeClient（登录、JWT 续期、节流、401 重试）
│   │                       与纯函数 aggregateReviews / confidenceScore /
│   │                       normalizeTeachers / stripMedia / jwtExpiry /
│   │                       pickGroups / pickMatchMode / describeNetworkError
│   └── credentials.js      凭据解析：env → ~/.dsh/danke.json → Windows 凭据管理器
├── bin/
│   └── danke.mjs           CLI：6 个子命令，参数解析与终端表格输出
├── cordis.patch.yml         bundle patch：把插件挂进 DSH 配置树，并传入 config
├── test/
│   ├── aggregate.test.mjs  13 个 node:test 纯函数单测（不联网）
│   └── smoke.mjs           用假 ctx 挂载插件，校验 5 个工具注册；--offline 跳过联网
├── .github/workflows/ci.yml  Node 20/22/24 跑单测 + 离线冒烟
├── package.json            name / bin / exports / dsh.bundle.patch 声明
├── README.md
└── LICENSE
```

### 自动化测试

项目在 GitHub Actions（`.github/workflows/ci.yml`）中针对 **Node 20 / 22 / 24** 三个版本持续运行自动化检查：

- **单元测试**（`npm test` → `test/aggregate.test.mjs`）：覆盖教师字段归一化、贝叶斯口碑分计算、Base64 图片剥离、课程组筛选（`exact` / `family`）与网络错误归因等 13 项纯函数测试。
- **离线冒烟测试**（`node test/smoke.mjs --offline`）：验证 DSH 插件挂载与 5 个工具注册的完整性。

---

## 已知限制与免责

- **代理与网络直连**：代理软件（如 Clash / Mihomo）的 `fake-ip` 模式会把 `fduhole.com` 解析为 `198.18.x.x` 假 IP，导致 TLS 握手失败；本工具接口需校内直连，走 WebVPN 会超时。使用前请为 `fduhole.com` 配置直连规则或临时关闭代理。
- **非官方接口稳定性**：依赖旦克与树洞的社区非官方 API，若上游字段变更，程序会抛出带 `code` 与原始响应片段的明确错误，而非静默猜测。
- **高赞片段退化**：绝大多数课程评价的 `vote`（点赞数）恒为 `0`，因此排序后的「高赞片段」在实际效果上等同于「较长评价片段」。
- **同名课程组截断**：部分课程存在多个同名课程组或跨学期拆分，`danke_rank` 在默认 `exact` 模式下仅聚合前 3 个匹配组（扫课程族可切 `--match family`，或用 `--groups N` 调整上限）；树洞搜索仅返回命中关键词的楼层，不保证按时间倒序。
- **免责声明**：本工具仅供个人选课查询与学习交流使用。请严格遵守旦克与复旦树洞的服务条款，严禁高频并发请求、批量爬取数据或用于任何商业用途。评价内容仅代表原作者个人观点，不构成事实认定。

## 许可

MIT © zbc810