import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateReviews, normalizeTeachers, stripMedia, jwtExpiry, confidenceScore,
  pickGroups, pickMatchMode, describeNetworkError,
} from '../lib/danke.js'

test('normalizeTeachers：字符串 / 分隔符 / 数组 / 空值', () => {
  assert.deepEqual(normalizeTeachers('叶芙蓉'), ['叶芙蓉'])
  assert.deepEqual(normalizeTeachers('张三,李四'), ['张三', '李四'])
  assert.deepEqual(normalizeTeachers('张三、李四；王五'), ['张三', '李四', '王五'])
  assert.deepEqual(normalizeTeachers(['张三', '李四']), ['张三', '李四'])
  assert.deepEqual(normalizeTeachers(null), [])
  assert.deepEqual(normalizeTeachers('  '), [])
})

test('stripMedia：去掉 markdown 图片和内嵌 base64，保留正文', () => {
  const text = '第一段 ![image.png](data:image/png;base64,AAAABBBB) 后面还有字\n\n第二段'
  const cleaned = stripMedia(text)
  assert.ok(!cleaned.includes('base64'))
  assert.ok(!cleaned.includes('AAAABBBB'))
  assert.ok(cleaned.includes('第一段'))
  assert.ok(cleaned.includes('第二段'))
  assert.equal(stripMedia(undefined), '')
})

test('aggregateReviews：按老师聚合、算均分、按口碑分排序', () => {
  const courses = [
    {
      id: 1,
      teachers: '张三',
      review_list: [
        { rank: { overall: 5, content: 4, workload: 3, assessment: 4 }, vote: 3, content: '给分好', time_created: '2024-01-02T00:00:00Z' },
        { rank: { overall: 4, content: 4, workload: 2, assessment: 3 }, vote: 1, content: '作业多一点', time_created: '2024-02-02T00:00:00Z' },
      ],
    },
    {
      id: 2,
      teachers: ['张三', '李四'],
      review_list: [
        { rank: { overall: 3, content: 3, workload: 1, assessment: 2 }, vote: 0, content: '联合上课' },
      ],
    },
  ]
  const result = aggregateReviews(courses, { snippets: 2 })
  assert.equal(result.reviewCount, 3)
  assert.deepEqual(result.teachers.map((t) => t.teacher), ['张三', '李四'])
  const zhang = result.teachers[0]
  assert.equal(zhang.reviews, 3)
  assert.equal(zhang.rank.overall, 4)
  assert.equal(zhang.score, 3.8) // (4×3 + 3.5×2) / (3+2)
  assert.equal(zhang.votes, 4)
  assert.equal(zhang.snippets.length, 2)
  assert.equal(zhang.snippets[0].text, '给分好') // 按赞数优先
  assert.equal(result.teachers[1].reviews, 1)
})

test('confidenceScore：小样本被拉向 3.5，大样本贴近原始均分', () => {
  // (5×1 + 3.5×2) / 3 = 4 —— 1 条 5 分不会被当成 5 分
  assert.equal(confidenceScore(5, 1), 4)
  // (4.8×20 + 3.5×2) / 22 = 4.68 —— 20 条样本几乎不动
  assert.equal(confidenceScore(4.8, 20), 4.68)
  // 没有评价时退回先验均值
  assert.equal(confidenceScore(5, 0), 3.5)
  // 没有分数（rank 缺失）时是 null，不是 0
  assert.equal(confidenceScore(null, 5), null)
  assert.equal(confidenceScore(undefined, 5), null)
})

test('confidenceScore：样本多的压过「一条满分」', () => {
  const lucky = confidenceScore(5, 1) // 4
  const solid = confidenceScore(4.6, 18) // (82.8+7)/20 = 4.49
  assert.ok(solid > lucky)
})

test('aggregateReviews：rank 缺失的老师排在后面，且不崩', () => {
  const courses = [{
    teachers: '有分',
    review_list: [{ rank: { overall: 4 }, vote: 0, content: 'a' }],
  }, {
    teachers: '没分',
    review_list: [{ rank: null, vote: 0, content: 'b' }],
  }]
  const result = aggregateReviews(courses)
  assert.deepEqual(result.teachers.map((t) => t.teacher), ['有分', '没分'])
  assert.equal(result.teachers[1].rank.overall, null)
})

test('aggregateReviews：没有评价的课程不影响结果；空输入安全', () => {
  assert.deepEqual(aggregateReviews([]), { teachers: [], reviewCount: 0 })
  assert.deepEqual(aggregateReviews([{ teachers: '张三', review_list: [] }]), { teachers: [], reviewCount: 0 })
  assert.deepEqual(aggregateReviews(undefined), { teachers: [], reviewCount: 0 })
})

test('jwtExpiry：正常 JWT 能解出 exp，坏 token 返回 0', () => {
  const payload = Buffer.from(JSON.stringify({ exp: 1900000000 })).toString('base64url')
  assert.equal(jwtExpiry(`x.${payload}.y`), 1900000000000)
  assert.equal(jwtExpiry('not-a-jwt'), 0)
  assert.equal(jwtExpiry(''), 0)
})

const GROUPS = [
  { id: 414, name: '高级英语', reviewCount: 65 },
  { id: 5696, name: '高级英语', reviewCount: 6 },
  { id: 7001, name: '高阶英语（听说）', reviewCount: 20 },
  { id: 7002, name: '英语视听说', reviewCount: 9 },
]

test('pickMatchMode：只认 family，其它一律当 exact', () => {
  assert.equal(pickMatchMode('family'), 'family')
  assert.equal(pickMatchMode('exact'), 'exact')
  assert.equal(pickMatchMode(undefined), 'exact')
  assert.equal(pickMatchMode('随便'), 'exact')
})

test('pickGroups：exact 只取同名的，没有同名才退回搜索结果', () => {
  const picked = pickGroups(GROUPS, '高级英语', { match: 'exact' })
  assert.deepEqual(picked.map((g) => g.id), [414, 5696])

  const noExact = pickGroups(GROUPS, '高级英', { match: 'exact' })
  assert.equal(noExact.length, 3) // 退回头部，默认 exact 上限 3
})

test('pickGroups：family 把名字包含关键词的都算上，默认上限 10', () => {
  const picked = pickGroups(GROUPS, '英语', { match: 'family' })
  assert.deepEqual(picked.map((g) => g.id), [414, 5696, 7001, 7002])
  assert.deepEqual(pickGroups(GROUPS, '英语', { match: 'family', groups: 2 }).map((g) => g.id), [414, 5696])
})

test('pickGroups：上限 20 封顶，空输入安全', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: i, name: '高级英语' }))
  assert.equal(pickGroups(many, '高级英语', { match: 'family', groups: 99 }).length, 20)
  assert.deepEqual(pickGroups([], '高级英语'), [])
  assert.deepEqual(pickGroups(GROUPS, ''), [])
})

test('describeNetworkError：把 fetch 的 cause 翻成人话', () => {
  const dns = describeNetworkError(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND auth.fduhole.com' } }))
  assert.match(dns, /ENOTFOUND/)
  assert.match(dns, /域名解析失败/)

  const tls = describeNetworkError(Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_SOCKET', message: 'other side closed (SSL handshake)' } }))
  assert.match(tls, /TLS 握手失败/)
  assert.match(tls, /fake-ip/)

  const plain = describeNetworkError(new Error('fetch failed'))
  assert.match(plain, /排障顺序/)
})
