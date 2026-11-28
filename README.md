# dsh-danke

[![CI](https://github.com/ZBC810/dsh-danke/actions/workflows/ci.yml/badge.svg)](https://github.com/ZBC810/dsh-danke/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
![node](https://img.shields.io/badge/node-%E2%89%A520-informational)

> 复旦**旦克（DanKe）课评**查询 —— 一个 DeepSeek Harness 插件 + 一个命令行。

选课季查「这门课哪个老师好」，本来要开网页、翻课程组、一条条读完上百条评价。
这个插件把它变成一句话：**给课程名，出一张按老师排的口碑表。**

```
「马克思主义基本原理」→ 2 个课程组 / 185 个班次 / 96 条评价
老师          评价  口碑分  overall  内容   工作量   考核
林青          4     4.5     5        2.5    1.25     4.5
韩欲立        15    4.41    4.53     2.13   1.8      4.2
刘学礼        5     4.29    4.6      2.8    2.4      3.6
```

---

## 它做什么

| 工具 | 干什么 |
| --- | --- |
| `danke_search` | 搜课程组（课程级），拿到课程组 id |
| `danke_course` | 看课程组下所有班次：学期、教师、课程号后缀、各有几条评价 |
| `danke_rank` | **主菜**：课程名 → 按老师聚合的口碑表（评价数、四项均分、口碑分、高赞片段） |
| `danke_reviews` | 读某个班次的评价原文（图片自动剥掉，避免撑爆上下文） |
| `danke_forum` | 搜树洞，找选课帖 / 避雷帖这种一手讨论 |

同一个内核还有命令行，不装 DSH 也能用：

```sh
danke search 高级英语
danke course 414
danke rank 大学物理B(下) --groups 1 --min-reviews 3
danke reviews 414 4422 --limit 5
danke forum 选课
danke whoami          # 只检查凭据能不能登录
```

---

## 装（两种，任选）

### 1. 当 DSH 插件用

```sh
git clone https://github.com/ZBC810/dsh-danke.git
dsh plugin --profile <你的 profile> add ./dsh-danke
```

> ⚠️ 如果在 **桌面版（Electron）** 里用，`profile` 由应用自己管，CLI 会拒绝写入。
> 在应用的「设置 → 插件」里装本地目录，或者把 `package.json` 的 `dsh` 字段与
> `cordis.patch.yml` 手动接上（本机就是这么接的，见文末「本机实测」）。

### 2. 当命令行用

```sh
git clone https://github.com/ZBC810/dsh-danke.git
cd dsh-danke
node bin/danke.mjs rank 马克思主义基本原理
```

零依赖，Node ≥ 20 即可（用到了全局 `fetch` 和 `AbortSignal.timeout`）。
想全局用就 `npm link`，之后直接敲 `danke`。

---

## 凭据

**仓库里没有任何账号密码。** 运行期按顺序找，命中即用：

| 顺序 | 来源 | 怎么给 |
| --- | --- | --- |
| 1 | 环境变量 | `DANKE_EMAIL=2630xxxx`、`DANKE_PASSWORD=你的 UIS 密码` |
| 2 | 本地文件 | `~/.dsh/danke.json` → `{"email":"2630xxxx","password":"…"}`（已在 `.gitignore`） |
| 3 | Windows 凭据管理器（可选） | 目标名 `DanTaMCP_UIS`，内容「用户名 / 密码」；需要在 config 里开 `useWindowsCredential: true` |

账号填学号就行，会自动补成 `学号@m.fudan.edu.cn`。

---

## 它是怎么摸出来的（给想写类似东西的人看）

这几个坑不踩一遍基本查不出来，记在这儿省事：

1. **登录走 `auth.fduhole.com`，不是 DSH / 教务系统。**
   `POST /api/login {email, password}` → `{"access": "<JWT>"}`，之后所有请求带
   `Authorization: Bearer <access>`。JWT 的 `exp` 解出来能提前续期，省一次 401 往返。

2. **评价藏在「课程组详情」里，不在独立评价端点。**
   `GET /v3/course_groups/{group_id}` 返回 `course_list[]`，每个**班次**自带
   `review_list`。而 `/api/courses/{course_id}/reviews` 这种直觉写法实测 **404**。

3. **`teachers` 字段类型不固定。** 有时是字符串 `"甲"`、有时是 `"甲,乙"`、有时是
   字符串数组。聚合前必须归一化，否则老师会被拆成一堆碎片。

4. **评价正文会内嵌 base64 图片。** 一条评价几万字符，直接塞进模型上下文就废了。
   `stripMedia()` 把 `![](data:image/...)` 换成 `[图]` 再截断。

5. **全班次可能是上百个。** 一门公共课 185 个班次很正常，所以要限制拉取数量、
   请求之间留 200ms 间隔，别把社区接口打疼（这也算基本礼貌）。

---

## 两个刻意的设计选择

**① 口碑分不是原始均分。** 直接按 overall 排，会把「1 条评价给了 5 分」的老师顶到
第一名——噪声。所以用贝叶斯收缩：

```
score = (overall × n + 3.5 × 2) / (n + 2)
```

n 越大越接近真实均分；n=1 时被拉向 3.5。想只看原始分就 `--sort overall`，
想只看样本多的人就 `--min-reviews 5`。

**② 只读，不做任何写操作。** 没有登录态写回、没有缓存落盘、没有评分提交。
它就是个查询器。

---

## 已知限制

- 接口是旦克社区的**非官方** API，随时可能变；变了解析会报错而不是瞎猜（都会带
  `code` 和原响应片段）。
- `vote`（赞）在多数课程上恒为 0，所以「高赞片段」实际退化成「长片段」。
- 一个课程组可能有多个同名组、多个学期混在一起，`danke_rank` 默认取前 3 个组；
  想更全用 `--groups 5`，想更快用 `--groups 1`。
- 树洞搜索只返回命中关键词的楼层，不保证时间排序。

## 免责

仅供个人查询学习。请遵守旦克 / 树洞的服务条款，别高频轰炸、别拿它做批量采集或
任何商业用途。评价内容是原作者的观点，不是事实认定。

## 许可

MIT © zbc810
