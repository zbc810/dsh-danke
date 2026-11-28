import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateReviews, normalizeTeachers, stripMedia, jwtExpiry, confidenceScore } from '../lib/danke.js'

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
