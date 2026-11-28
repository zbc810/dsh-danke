/**
 * 旦克（DanKe）内核 —— 复旦课程评价查询。
 *
 * 只用全局 fetch，零第三方依赖。三个站点：
 *   auth.fduhole.com    登录换 JWT
 *   danke.fduhole.com   课程组 / 班次 / 评价
 *   forum.fduhole.com   树洞搜索（选课帖）
 *
 * 注意（2026-11 实测）：
 *   · `GET /api/courses/{id}/reviews` 单课评价端点**返回 404**，评价要从
 *     `GET /v3/course_groups/{group_id}` 的 `course_list[].review_list` 里取；
 *   · 评价正文可能内嵌 `![](data:image/...base64,...)`，直接透传会把上下文撑爆，
 *     所以一律先过 stripMedia()；
 *   · `teachers` 有时是字符串、有时是字符串数组，用 normalizeTeachers() 兜。
 */

export const AUTH_BASE = 'https://auth.fduhole.com/api'
export const DANKE_BASE = 'https://danke.fduhole.com/api'
export const FORUM_BASE = 'https://forum.fduhole.com/api'
export const USER_AGENT = 'dsh-danke/0.1.0'

export class DanKeError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'DanKeError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** JWT 的 exp 是秒；解不出来就当作「不知道过期时间」。 */
export function jwtExpiry(token) {
  try {
    const payload = token.split('.')[1]
    if (!payload) return 0
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof json.exp === 'number' ? json.exp * 1000 : 0
  } catch {
    return 0
  }
}

/**
 * 去掉评价正文里的图片（base64 内嵌那种尤其要命）和多余空白。
 * 保留文字，方便人读、也方便模型读。
 */
export function stripMedia(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g, '[图]')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

/** teachers 可能是 '张三'、'张三,李四'、['张三','李四']，统一成 ['张三','李四']。 */
export function normalizeTeachers(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean)
  if (typeof value !== 'string') return []
  return value
    .split(/[,，、;；/]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

const RANK_KEYS = ['overall', 'content', 'workload', 'assessment']

/** 贝叶斯收缩的「先验」：默认认为一门课值 3.5 分，先验权重相当于 2 条评价。 */
const PRIOR_SCORE = 3.5
const PRIOR_WEIGHT = 2

function avg(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return null
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100
}

/**
 * 口碑分：把「1 条评价给了 5 分」这种噪声压下去。
 * score = (overall × n + 3.5 × 2) / (n + 2)
 * n 越大越接近真实均分；n=1 时会被拉向 3.5，避免「一个人夸爆就排第一」。
 */
export function confidenceScore(overall, reviews) {
  if (typeof overall !== 'number' || !Number.isFinite(overall)) return null
  const n = Number.isFinite(reviews) && reviews > 0 ? reviews : 0
  return Math.round(((overall * n + PRIOR_SCORE * PRIOR_WEIGHT) / (n + PRIOR_WEIGHT)) * 100) / 100
}

/**
 * 把若干班次的 review_list 按**老师**聚合成一张口碑表。
 * 纯函数：不联网、不改入参，方便单测。
 *
 * @param {Array<{id?:number, teachers?:any, review_list?:any[]}>} courses
 * @param {{snippets?:number}} [options] 每位老师保留几条高赞片段
 */
export function aggregateReviews(courses, options = {}) {
  const snippetCount = Number.isInteger(options.snippets) ? options.snippets : 3
  const byTeacher = new Map()
  let total = 0

  for (const course of Array.isArray(courses) ? courses : []) {
    const reviews = Array.isArray(course && course.review_list) ? course.review_list : []
    if (!reviews.length) continue
    const names = normalizeTeachers(course.teachers)
    const keys = names.length ? names : ['(未标老师)']

    for (const review of reviews) {
      const rank = (review && review.rank) || {}
      const text = stripMedia(review && review.content)
      const vote = typeof review.vote === 'number' ? review.vote : 0
      total += 1
      for (const key of keys) {
        if (!byTeacher.has(key)) {
          byTeacher.set(key, { teacher: key, reviews: 0, ranks: { overall: [], content: [], workload: [], assessment: [] }, votes: [], snippets: [] })
        }
        const entry = byTeacher.get(key)
        entry.reviews += 1
        for (const k of RANK_KEYS) {
          if (typeof rank[k] === 'number' && Number.isFinite(rank[k])) entry.ranks[k].push(rank[k])
        }
        entry.votes.push(vote)
        if (text) {
          entry.snippets.push({
            vote,
            date: typeof review.time_created === 'string' ? review.time_created.slice(0, 10) : '',
            title: stripMedia(review.title),
            text,
          })
        }
      }
    }
  }

  const teachers = [...byTeacher.values()].map((entry) => {
    const rank = Object.fromEntries(RANK_KEYS.map((k) => [k, avg(entry.ranks[k])]))
    return {
      teacher: entry.teacher,
      reviews: entry.reviews,
      rank,
      score: confidenceScore(rank.overall, entry.reviews),
      votes: entry.votes.reduce((a, b) => a + b, 0),
      snippets: entry.snippets
        .sort((a, b) => b.vote - a.vote || b.text.length - a.text.length)
        .slice(0, snippetCount),
    }
  })

  teachers.sort((a, b) => {
    const as = a.score === null ? -1 : a.score
    const bs = b.score === null ? -1 : b.score
    return bs - as || b.reviews - a.reviews
  })

  return { teachers, reviewCount: total }
}

const MATCH_MODES = new Set(['exact', 'family'])
const DEFAULT_GROUP_LIMIT = { exact: 3, family: 10 }
const MAX_GROUP_LIMIT = 20

/** 归一化 match 参数：只认 'family'，其它一律当 'exact'（保持旧行为）。 */
export function pickMatchMode(match) {
  return MATCH_MODES.has(match) ? match : 'exact'
}

/**
 * 从搜索结果里挑出这次要拉详情的课程组（纯函数，方便单测）。
 *   exact  —— 名字正好等于 query 的优先；一个都没有才退回整批搜索结果的头部
 *   family —— 名字包含 query 的全都算（选课季扫一整个课程族时用）
 * groups 不传时按 mode 给默认值；无论传多少都不超过 20，免得把社区接口打疼。
 */
export function pickGroups(items, query, options = {}) {
  const mode = pickMatchMode(options.match)
  const list = Array.isArray(items) ? items : []
  const needle = String(query || '').trim()
  if (!list.length || !needle) return []

  let candidates = list
  if (mode === 'exact') {
    const exact = list.filter((g) => String((g && g.name) || '').trim() === needle)
    if (exact.length) candidates = exact
  } else {
    const hit = list.filter((g) => String((g && g.name) || '').includes(needle))
    if (hit.length) candidates = hit
  }

  const wanted = Number.isInteger(options.groups) && options.groups > 0
    ? options.groups
    : DEFAULT_GROUP_LIMIT[mode]
  return candidates.slice(0, Math.min(wanted, MAX_GROUP_LIMIT))
}

/**
 * 把 fetch 层的异常翻成人能看懂的话。
 * Node 的 fetch 失败只会给一个 "fetch failed"，真原因藏在 cause 里
 * （ENOTFOUND / ECONNREFUSED / 证书错误 …），这里把它挖出来并给出排障顺序。
 */
export function describeNetworkError(error) {
  const cause = error && error.cause
  const code = cause && (cause.code || cause.name) ? String(cause.code || cause.name) : ''
  const detail = (cause && cause.message) || (error && error.message) || String(error)
  const blob = `${code} ${detail}`
  const hints = []
  if (/ENOTFOUND|EAI_AGAIN/i.test(blob)) {
    hints.push('域名解析失败：可能没连校园网，或 DNS 被代理劫持')
  } else if (/CERT|SSL|TLS|handshake|self.signed/i.test(blob)) {
    hints.push('TLS 握手失败：常见于代理软件的 fake-ip（把域名映射成 198.18.x.x 这类假 IP）')
  } else if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR/i.test(blob)) {
    hints.push('连接被拒绝或超时：可能不在校内网络，或上游暂时不可用')
  } else {
    hints.push('可能不在校内网络，或有代理 / DNS 在中间插了一手')
  }
  hints.push('排障顺序：① 给 fduhole.com 加直连规则，或临时关掉代理 ② 确认在校园网 ③ 上游挂了就过会儿再试')
  return `网络请求失败${code ? `（${code}）` : ''}：${detail}。${hints.join('；')}`
}

export class DanKeClient {
  #email
  #password
  #token = null
  #expiresAt = 0
  #minGapMs
  #timeoutMs
  #fetchImpl
  #lastCallAt = 0
  #loginPromise = null

  /**
   * @param {{email:string, password:string, minIntervalMs?:number, timeoutMs?:number, fetchImpl?:Function}} options
   */
  constructor(options) {
    const o = options || {}
    if (!o.email || !o.password) throw new DanKeError('NO_CREDENTIAL', '缺少账号或密码')
    this.#email = o.email
    this.#password = o.password
    this.#minGapMs = Number.isFinite(o.minIntervalMs) ? o.minIntervalMs : 200
    this.#timeoutMs = Number.isFinite(o.timeoutMs) ? o.timeoutMs : 20000
    this.#fetchImpl = o.fetchImpl || globalThis.fetch
    if (typeof this.#fetchImpl !== 'function') throw new DanKeError('NO_FETCH', '运行环境没有 fetch（需要 Node 18+）')
  }

  /** 简单节流：两次请求之间至少隔 minGapMs，别把社区接口打疼。 */
  async #throttle() {
    const wait = this.#lastCallAt + this.#minGapMs - Date.now()
    if (wait > 0) await sleep(wait)
    this.#lastCallAt = Date.now()
  }

  async #login() {
    if (this.#loginPromise) return this.#loginPromise
    this.#loginPromise = (async () => {
      await this.#throttle()
      const email = this.#email.includes('@') ? this.#email : `${this.#email}@m.fudan.edu.cn`
      let response
      try {
        response = await this.#fetchImpl(`${AUTH_BASE}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
          body: JSON.stringify({ email, password: this.#password }),
          signal: AbortSignal.timeout(this.#timeoutMs),
        })
      } catch (error) {
        throw new DanKeError('NETWORK', `${describeNetworkError(error)} 目标：auth.fduhole.com/api/login`, { cause: error && error.message })
      }
      const text = await response.text()
      let payload = null
      try { payload = text ? JSON.parse(text) : null } catch { /* 下面统一报错 */ }
      if (!response.ok) {
        throw new DanKeError('LOGIN_FAILED', `登录失败（HTTP ${response.status}）：${(payload && (payload.message || payload.detail)) || text.slice(0, 200)}`, { status: response.status })
      }
      const token = payload && payload.access
      if (!token) throw new DanKeError('LOGIN_FAILED', '登录响应里没有 access 令牌')
      this.#token = token
      this.#expiresAt = jwtExpiry(token)
      return token
    })().finally(() => { this.#loginPromise = null })
    return this.#loginPromise
  }

  async #authHeader(forceLogin) {
    const stale = !this.#token || (this.#expiresAt && Date.now() > this.#expiresAt - 60000)
    if (forceLogin || stale) await this.#login()
    return { authorization: `Bearer ${this.#token}` }
  }

  async #get(url, { params, auth = true, retryOn401 = true } = {}) {
    const target = new URL(url)
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && value !== '') target.searchParams.set(key, String(value))
    }
    await this.#throttle()
    const headers = { 'user-agent': USER_AGENT, accept: 'application/json' }
    if (auth) Object.assign(headers, await this.#authHeader(false))
    let response
    try {
      response = await this.#fetchImpl(target.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
    } catch (error) {
      throw new DanKeError('NETWORK', `${describeNetworkError(error)} 目标：${target.hostname}${target.pathname}`, { cause: error && error.message })
    }
    const text = await response.text()
    if (response.status === 401 && auth && retryOn401) {
      this.#token = null
      return await this.#get(url, { params, auth, retryOn401: false })
    }
    if (!response.ok) {
      throw new DanKeError('HTTP_ERROR', `请求失败（HTTP ${response.status}）：${target.pathname}`, { status: response.status, body: text.slice(0, 300) })
    }
    if (!text) return null
    try { return JSON.parse(text) } catch {
      throw new DanKeError('BAD_JSON', `响应不是 JSON：${target.pathname}`)
    }
  }

  /** 搜课程组（课程级，不是班次级）。 */
  async searchGroups(query, { page = 1, pageSize = 10 } = {}) {
    const data = await this.#get(`${DANKE_BASE}/v3/course_groups/search`, {
      params: { query, page, page_size: pageSize },
    })
    const items = Array.isArray(data && data.items) ? data.items : []
    return {
      query,
      items: items.map((g) => ({
        id: g.id,
        name: g.name,
        code: g.code,
        credits: g.credits,
        department: g.department,
        campus: g.campus_name,
        courseCount: g.course_count,
        reviewCount: g.review_count,
      })),
    }
  }

  /** 课程组详情：里面带全部班次，每个班次带自己的 review_list。 */
  async courseGroup(groupId) {
    const data = await this.#get(`${DANKE_BASE}/v3/course_groups/${encodeURIComponent(groupId)}`)
    const courses = Array.isArray(data && data.course_list) ? data.course_list : []
    return {
      id: data && data.id,
      name: data && data.name,
      code: data && data.code,
      credits: data && data.credits,
      department: data && data.department,
      reviewCount: data && data.review_count,
      courses,
    }
  }

  /**
   * 按老师出「口碑表」——本插件的主菜。
   * 搜课程名 → 取前若干个课程组 → 拉详情 → 按老师聚合。
   *
   * @param {string} query
   * @param {{groups?:number, snippets?:number, match?:'exact'|'family'}} [options]
   *   match='exact'（默认）：只认名字正好等于查询词的课程组；没有同名的才退回搜索结果。
   *   match='family'：把名字包含查询词的课程组全算进来（选课季扫一整个课程族时用）。
   */
  async rankTeachers(query, { groups, snippets = 3, match = 'exact' } = {}) {
    const mode = pickMatchMode(match)
    const found = await this.searchGroups(query, { pageSize: mode === 'family' ? 20 : 10 })
    if (!found.items.length) {
      return { query, matchMode: mode, matched: [], teachers: [], reviewCount: 0, note: '没搜到课程组' }
    }

    const picked = pickGroups(found.items, query, { match: mode, groups })

    const details = []
    for (const group of picked) {
      details.push(await this.courseGroup(group.id))
    }
    const courses = details.flatMap((d) => d.courses || [])
    const aggregated = aggregateReviews(courses, { snippets })
    return {
      query,
      matchMode: mode,
      matched: picked.map((g) => ({ id: g.id, name: g.name, code: g.code, reviewCount: g.reviewCount })),
      classCount: courses.length,
      reviewCount: aggregated.reviewCount,
      teachers: aggregated.teachers,
    }
  }

  /** 树洞搜索（选课帖、避雷帖常在这儿）。 */
  async forumSearch(query, { size = 10 } = {}) {
    const data = await this.#get(`${FORUM_BASE}/floors/search`, { params: { search: query, size } })
    const floors = Array.isArray(data) ? data : (Array.isArray(data && data.data) ? data.data : [])
    return {
      query,
      floors: floors
        .map((floor) => ({
          holeId: floor.hole_id,
          floorId: floor.floor_id,
          date: typeof floor.time_created === 'string' ? floor.time_created.slice(0, 10) : '',
          text: stripMedia(floor.content),
          like: floor.like,
          dislike: floor.dislike,
        }))
        .filter((floor) => floor.text),
    }
  }
}
