/**
 * dsh-danke · DSH 插件入口
 *
 * 五个工具，全部只读：查课评、看班次、读原文、按老师排口碑、搜树洞选课帖。
 * 逻辑都在 lib/danke.js，这里只做「参数校验 + 结果整形」。
 */
import { DanKeClient, DanKeError, aggregateReviews, stripMedia, normalizeTeachers } from './lib/danke.js'
import { loadCredential, CREDENTIAL_HELP, localCredentialFile } from './lib/credentials.js'

export const name = 'dsh-danke'
export const VERSION = '0.1.0'

function renderToolText(value, maxChars = 16000) {
  let text
  try { text = JSON.stringify(value, null, 2) } catch { text = String(value) }
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…（已截断，原文共 ' + text.length + ' 字符）'
  return [{ type: 'text', text }]
}

const outputSpec = {
  schema: { type: 'object' },
  render: (_args, value) => renderToolText(value),
}

function errorResult(error) {
  if (error instanceof DanKeError) {
    return { ok: false, code: error.code, message: error.message, details: error.details }
  }
  return { ok: false, code: 'INTERNAL', message: error && error.message ? error.message : String(error) }
}

function makeTools(getClient) {
  const search = {
    name: 'danke_search',
    description:
      '搜复旦旦克（DanKe）课程组，返回课程 id/课程号/学分/院系/评价数。'
      + '结果里的 id 是「课程组 id」，可继续喂给 danke_course 或 danke_rank。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '课程名关键词，如「高级英语」「马克思主义基本原理」' },
        limit: { type: 'integer', description: '最多返回几条，默认 10' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: outputSpec,
    isConcurrencySafe: () => true,
    async execute(args) {
      if (!args || typeof args.query !== 'string' || !args.query.trim()) {
        return { ok: false, code: 'BAD_ARGS', message: 'query 必填' }
      }
      try {
        const client = await getClient()
        const result = await client.searchGroups(args.query.trim(), { pageSize: args.limit || 10 })
        return { ok: true, ...result }
      } catch (error) {
        return errorResult(error)
      }
    },
  }

  const course = {
    name: 'danke_course',
    description:
      '看一个课程组下面的全部班次（开课学期、教师、课程号后缀），并统计每个班次有多少条评价。'
      + 'groupId 来自 danke_search 的 items[].id。',
    parameters: {
      type: 'object',
      properties: {
        groupId: { type: 'integer', description: '课程组 id（danke_search 返回的 id）' },
        limit: { type: 'integer', description: '最多返回几个班次，默认 60' },
      },
      required: ['groupId'],
      additionalProperties: false,
    },
    output: outputSpec,
    isConcurrencySafe: () => true,
    async execute(args) {
      const groupId = args && Number(args.groupId)
      if (!Number.isFinite(groupId) || groupId <= 0) return { ok: false, code: 'BAD_ARGS', message: 'groupId 必填且为正整数' }
      try {
        const client = await getClient()
        const detail = await client.courseGroup(groupId)
        const limit = Number.isInteger(args.limit) ? args.limit : 60
        const classes = (detail.courses || []).slice(0, limit).map((c) => ({
          courseId: c.id,
          codeId: c.code_id,
          teachers: normalizeTeachers(c.teachers),
          year: c.year,
          semester: c.semester,
          credit: c.credit,
          reviews: Array.isArray(c.review_list) ? c.review_list.length : 0,
        }))
        return {
          ok: true,
          group: { id: detail.id, name: detail.name, code: detail.code, credits: detail.credits, department: detail.department },
          classCount: (detail.courses || []).length,
          returned: classes.length,
          classes,
        }
      } catch (error) {
        return errorResult(error)
      }
    },
  }

  const rank = {
    name: 'danke_rank',
    description:
      '按老师出「口碑表」：给定课程名，自动搜课程组→拉班次→聚合评价，按口碑分排名。'
      + '每位老师给出评价数、口碑分、四项均分（overall/content/workload/assessment，1–5）、高赞片段。'
      + '口碑分＝(overall×n + 3.5×2)/(n+2)，评价少的人会被拉回中间，避免「一个人夸爆就排第一」。'
      + '这是查「这门课哪个老师好」最快的一步。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '课程名，如「马克思主义基本原理」「大学物理B(下)」' },
        groups: { type: 'integer', description: '取前几个课程组，默认 exact 3 个 / family 10 个（上限 20）' },
        snippets: { type: 'integer', description: '每位老师保留几条评价片段，默认 3' },
        match: {
          type: 'string',
          enum: ['exact', 'family'],
          description: 'exact（默认）只认名字正好等于查询词的课程组；family 把名字包含查询词的组都算上，'
            + '选课季扫一整个课程族（如所有「高阶英语」）时用。',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: outputSpec,
    isConcurrencySafe: () => true,
    async execute(args) {
      if (!args || typeof args.query !== 'string' || !args.query.trim()) {
        return { ok: false, code: 'BAD_ARGS', message: 'query 必填' }
      }
      try {
        const client = await getClient()
        const result = await client.rankTeachers(args.query.trim(), {
          groups: Number.isInteger(args.groups) ? args.groups : undefined,
          snippets: Number.isInteger(args.snippets) ? args.snippets : 3,
          match: args.match === 'family' ? 'family' : 'exact',
        })
        return { ok: true, ...result }
      } catch (error) {
        return errorResult(error)
      }
    },
  }

  const reviews = {
    name: 'danke_reviews',
    description:
      '读某个班次（courseId，来自 danke_course 的 classes[].courseId）的评价原文。'
      + '正文里的内嵌图片已替换成 [图]，长篇会按字数截断，避免撑爆上下文。',
    parameters: {
      type: 'object',
      properties: {
        groupId: { type: 'integer', description: '课程组 id（要和 courseId 对应的那个组）' },
        courseId: { type: 'integer', description: '班次 id' },
        limit: { type: 'integer', description: '最多几条，默认 10' },
        maxChars: { type: 'integer', description: '每条正文最多保留多少字，默认 600' },
      },
      required: ['groupId', 'courseId'],
      additionalProperties: false,
    },
    output: outputSpec,
    isConcurrencySafe: () => true,
    async execute(args) {
      const groupId = args && Number(args.groupId)
      const courseId = args && Number(args.courseId)
      if (!Number.isFinite(groupId) || !Number.isFinite(courseId)) {
        return { ok: false, code: 'BAD_ARGS', message: 'groupId 和 courseId 都要给' }
      }
      try {
        const client = await getClient()
        const detail = await client.courseGroup(groupId)
        const target = (detail.courses || []).find((c) => Number(c.id) === courseId)
        if (!target) return { ok: false, code: 'NOT_FOUND', message: `课程组 ${groupId} 下没有班次 ${courseId}` }
        const limit = Number.isInteger(args.limit) ? args.limit : 10
        const maxChars = Number.isInteger(args.maxChars) ? args.maxChars : 600
        const list = (Array.isArray(target.review_list) ? target.review_list : []).slice(0, limit).map((rv) => {
          const text = stripMedia(rv.content)
          return {
            id: rv.id,
            date: typeof rv.time_created === 'string' ? rv.time_created.slice(0, 10) : '',
            title: stripMedia(rv.title),
            rank: rv.rank || null,
            vote: rv.vote,
            text: text.length > maxChars ? text.slice(0, maxChars) + '…' : text,
            truncated: text.length > maxChars,
          }
        })
        return {
          ok: true,
          group: { id: detail.id, name: detail.name },
          course: { courseId: target.id, codeId: target.code_id, teachers: normalizeTeachers(target.teachers), year: target.year, semester: target.semester },
          total: Array.isArray(target.review_list) ? target.review_list.length : 0,
          reviews: list,
        }
      } catch (error) {
        return errorResult(error)
      }
    },
  }

  const forum = {
    name: 'danke_forum',
    description:
      '搜复旦树洞（forum.fduhole.com）里的帖子，用来找「选课帖 / 避雷帖 / 这门课到底怎么样」这类一手讨论。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，如课程名、老师名、「选课」' },
        size: { type: 'integer', description: '最多几条，默认 10' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: outputSpec,
    isConcurrencySafe: () => true,
    async execute(args) {
      if (!args || typeof args.query !== 'string' || !args.query.trim()) {
        return { ok: false, code: 'BAD_ARGS', message: 'query 必填' }
      }
      try {
        const client = await getClient()
        const result = await client.forumSearch(args.query.trim(), { size: Number.isInteger(args.size) ? args.size : 10 })
        return { ok: true, ...result }
      } catch (error) {
        return errorResult(error)
      }
    },
  }

  return [search, course, rank, reviews, forum]
}

export function apply(ctx, config) {
  const cfg = config && typeof config === 'object' ? config : {}
  let clientPromise = null

  async function getClient() {
    if (clientPromise) return clientPromise
    clientPromise = (async () => {
      const credential = await loadCredential({
        file: typeof cfg.credentialFile === 'string' && cfg.credentialFile.trim() ? cfg.credentialFile.trim() : undefined,
        useWindowsCredential: cfg.useWindowsCredential === true,
        windowsCredentialTarget: cfg.windowsCredentialTarget,
      })
      if (!credential) throw new DanKeError('NO_CREDENTIAL', CREDENTIAL_HELP)
      return new DanKeClient({
        email: credential.email,
        password: credential.password,
        minIntervalMs: Number.isFinite(cfg.minIntervalMs) ? cfg.minIntervalMs : 200,
        timeoutMs: Number.isFinite(cfg.timeoutMs) ? cfg.timeoutMs : 20000,
      })
    })()
    clientPromise.catch(() => { clientPromise = null })
    return clientPromise
  }

  ctx.effect(() => {
    console.log('[dsh-danke] mounted · credential file =', localCredentialFile())
    return () => { console.log('[dsh-danke] unmounted') }
  }, 'dsh-danke: lifecycle log')

  ctx.inject(['tools'], (scoped) => {
    for (const tool of makeTools(getClient)) {
      scoped.effect(() => {
        const off = scoped.tools.register(tool)
        return typeof off === 'function' ? off : () => {}
      }, 'dsh-danke: tool ' + tool.name)
    }
  })
}
