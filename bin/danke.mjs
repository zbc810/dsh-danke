#!/usr/bin/env node
/**
 * dsh-danke 命令行 —— 不装 DSH 也能查课评。
 *
 *   danke search 高级英语
 *   danke course 414
 *   danke rank 马克思主义基本原理 --groups 3
 *   danke reviews 414 4422
 *   danke forum 选课
 *   danke whoami
 *
 * 加 --json 就输出原始 JSON（方便和别的脚本接）。
 */
import { DanKeClient, normalizeTeachers, stripMedia } from '../lib/danke.js'
import { loadCredential, CREDENTIAL_HELP, localCredentialFile } from '../lib/credentials.js'

const command = process.argv[2]
const rawArgs = process.argv.slice(3)
const json = rawArgs.includes('--json')
const flags = {}
const positional = []
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i]
  if (arg.startsWith('--')) {
    const key = arg.slice(2)
    const next = rawArgs[i + 1]
    if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i += 1 } else { flags[key] = true }
  } else {
    positional.push(arg)
  }
}

function fail(message) {
  console.error('✗ ' + message)
  process.exit(1)
}

function pad(text, width) {
  const value = String(text === undefined || text === null ? '' : text)
  // 中文按 2 个宽度算，够用了
  const visual = [...value].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0)
  return value + ' '.repeat(Math.max(0, width - visual))
}

function number(value, fallback = '—') {
  return value === null || value === undefined ? fallback : String(value)
}

async function main() {
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log([
      'danke —— 复旦旦克课评查询',
      '',
      '  danke search <关键词>            搜课程组',
      '  danke course <groupId>           看课程组下的班次',
      '  danke rank <课程名>              按老师出口碑表（主菜）',
      '      --match family               名字包含关键词的课程组全算（扫整个课程族）',
      '      --groups N / --min-reviews N / --sort overall|reviews',
      '  danke reviews <groupId> <courseId>  读评价原文',
      '  danke forum <关键词>             搜树洞',
      '  danke whoami                     检查凭据能不能用',
      '',
      '通用参数：--json（原始 JSON）、--limit N / --groups N / --snippets N / --size N',
      '',
      '凭据来源（按优先级）：',
      '  1. 环境变量 DANKE_EMAIL / DANKE_PASSWORD',
      `  2. ${localCredentialFile()}`,
      '  3. 可选：Windows 凭据管理器 DanTaMCP_UIS（需 DANKE_WIN_CREDENTIAL=1）',
    ].join('\n'))
    return
  }

  const credential = await loadCredential({ useWindowsCredential: process.env.DANKE_WIN_CREDENTIAL === '1' })
  if (!credential) fail(CREDENTIAL_HELP)
  if (!json) console.error(`· 凭据来源：${credential.source}`)

  const client = new DanKeClient({ email: credential.email, password: credential.password })
  const int = (key, fallback) => (Number.isFinite(Number(flags[key])) ? Number(flags[key]) : fallback)

  if (command === 'whoami') {
    const result = await client.searchGroups('高等数学', { pageSize: 1 })
    if (json) return console.log(JSON.stringify({ ok: true, account: credential.email, source: credential.source, probe: result.items.length }, null, 2))
    console.log(`✓ 登录正常：${credential.email}（来源 ${credential.source}）`)
    return
  }

  if (command === 'search') {
    const query = positional[0]
    if (!query) fail('用法：danke search <关键词>')
    const result = await client.searchGroups(query, { pageSize: int('limit', 10) })
    if (json) return console.log(JSON.stringify(result, null, 2))
    if (!result.items.length) return console.log('没搜到课程组。')
    console.log(`${pad('id', 6)}${pad('课程号', 16)}${pad('课程名', 28)}${pad('学分', 6)}${pad('评价', 6)}院系`)
    for (const item of result.items) {
      console.log(`${pad(item.id, 6)}${pad(item.code, 16)}${pad(item.name, 28)}${pad((item.credits || []).join('/'), 6)}${pad(item.reviewCount, 6)}${item.department || ''}`)
    }
    return
  }

  if (command === 'course') {
    const groupId = Number(positional[0])
    if (!Number.isFinite(groupId)) fail('用法：danke course <groupId>')
    const detail = await client.courseGroup(groupId)
    if (json) return console.log(JSON.stringify({ ...detail, courses: detail.courses.map(({ review_list, ...rest }) => ({ ...rest, reviews: review_list ? review_list.length : 0 })) }, null, 2))
    console.log(`${detail.name}（${detail.code}）· ${detail.department || ''} · ${detail.courses.length} 个班次`)
    console.log(`${pad('courseId', 10)}${pad('课程号', 20)}${pad('年份', 6)}${pad('学期', 6)}${pad('评价', 6)}教师`)
    for (const c of detail.courses.slice(0, int('limit', 60))) {
      console.log(`${pad(c.id, 10)}${pad(c.code_id, 20)}${pad(c.year, 6)}${pad(c.semester, 6)}${pad(c.review_list ? c.review_list.length : 0, 6)}${normalizeTeachers(c.teachers).join('、')}`)
    }
    return
  }

  if (command === 'rank') {
    const query = positional[0]
    if (!query) fail('用法：danke rank <课程名>')
    const result = await client.rankTeachers(query, {
      groups: Number.isFinite(Number(flags.groups)) ? Number(flags.groups) : undefined,
      snippets: int('snippets', 3),
      match: flags.match === 'family' ? 'family' : 'exact',
    })
    if (json) return console.log(JSON.stringify(result, null, 2))
    const minReviews = int('min-reviews', 0)
    let teachers = result.teachers.filter((t) => t.reviews >= minReviews)
    const sortBy = typeof flags.sort === 'string' ? flags.sort : 'score'
    if (sortBy === 'reviews') teachers = [...teachers].sort((a, b) => b.reviews - a.reviews)
    if (sortBy === 'overall') {
      teachers = [...teachers].sort((a, b) => {
        const av = a.rank.overall === null ? -1 : a.rank.overall
        const bv = b.rank.overall === null ? -1 : b.rank.overall
        return bv - av || b.reviews - a.reviews
      })
    }
    if (!teachers.length) return console.log(`「${query}」没有聚合出教师口碑（可能一条评价都没有）。`)
    const modeTag = result.matchMode === 'family' ? '（family 匹配：名字含关键词的组全算）' : ''
    console.log(`「${query}」→ ${result.matched.length} 个课程组 / ${result.classCount} 个班次 / ${result.reviewCount} 条评价${modeTag}`)
    console.log(`${pad('老师', 14)}${pad('评价', 6)}${pad('口碑分', 8)}${pad('overall', 9)}${pad('内容', 7)}${pad('工作量', 9)}${pad('考核', 7)}赞`)
    for (const t of teachers) {
      console.log(`${pad(t.teacher, 14)}${pad(t.reviews, 6)}${pad(number(t.score), 8)}${pad(number(t.rank.overall), 9)}${pad(number(t.rank.content), 7)}${pad(number(t.rank.workload), 9)}${pad(number(t.rank.assessment), 7)}${t.votes}`)
    }
    console.log('\n· 分数均为 1–5；口碑分＝(overall×n + 3.5×2)/(n+2)，评价少的人会被拉回中间，别只看 overall。')
    console.log('· 排序默认按口碑分，可用 --sort overall / --sort reviews、--min-reviews 3 过滤噪声。')
    for (const t of teachers) {
      if (!t.snippets.length) continue
      console.log(`\n— ${t.teacher} —`)
      for (const s of t.snippets) {
        console.log(`  ${s.vote > 0 ? `[赞${s.vote}]` : '[  ]'} ${s.date} ${s.title ? s.title + '：' : ''}${s.text.slice(0, 240)}${s.text.length > 240 ? '…' : ''}`)
      }
    }
    return
  }

  if (command === 'reviews') {
    const groupId = Number(positional[0])
    const courseId = Number(positional[1])
    if (!Number.isFinite(groupId) || !Number.isFinite(courseId)) fail('用法：danke reviews <groupId> <courseId>')
    const detail = await client.courseGroup(groupId)
    const target = detail.courses.find((c) => Number(c.id) === courseId)
    if (!target) fail(`课程组 ${groupId} 下没有班次 ${courseId}`)
    const limit = int('limit', 10)
    const maxChars = int('maxChars', 600)
    const list = (target.review_list || []).slice(0, limit).map((rv) => {
      const text = stripMedia(rv.content)
      return {
        id: rv.id,
        date: rv.time_created ? String(rv.time_created).slice(0, 10) : '',
        title: stripMedia(rv.title),
        rank: rv.rank || null,
        vote: rv.vote,
        text: text.length > maxChars ? text.slice(0, maxChars) + '…' : text,
      }
    })
    if (json) return console.log(JSON.stringify({ group: { id: detail.id, name: detail.name }, course: { courseId: target.id, codeId: target.code_id, teachers: normalizeTeachers(target.teachers) }, total: (target.review_list || []).length, reviews: list }, null, 2))
    console.log(`${detail.name} ${target.code_id} · ${normalizeTeachers(target.teachers).join('、')} · 共 ${(target.review_list || []).length} 条评价，显示 ${list.length} 条`)
    for (const rv of list) {
      const rank = rv.rank ? `O${number(rv.rank.overall)}/C${number(rv.rank.content)}/W${number(rv.rank.workload)}/A${number(rv.rank.assessment)}` : ''
      console.log(`\n[${rv.date}]${rv.vote ? ` 赞${rv.vote}` : ''} ${rank} ${rv.title || ''}`)
      console.log('  ' + rv.text)
    }
    return
  }

  if (command === 'forum') {
    const query = positional[0]
    if (!query) fail('用法：danke forum <关键词>')
    const result = await client.forumSearch(query, { size: int('size', 10) })
    if (json) return console.log(JSON.stringify(result, null, 2))
    if (!result.floors.length) return console.log('树洞里没搜到。')
    for (const floor of result.floors) {
      console.log(`\n[${floor.date}] #${floor.holeId} 赞${floor.like || 0}`)
      console.log('  ' + floor.text.slice(0, 300) + (floor.text.length > 300 ? '…' : ''))
    }
    return
  }

  fail(`不认识的命令：${command}（试 danke help）`)
}

main().catch((error) => {
  fail(error && error.message ? error.message : String(error))
})
