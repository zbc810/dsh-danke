/**
 * 冒烟测试：不启 DSH，直接把插件入口 apply() 到一个假的 ctx 上，
 * 检查工具挂得上、能真跑。
 *
 *   node test/smoke.mjs            # 有凭据就真连一次；没凭据只验挂载
 *   node test/smoke.mjs --offline  # 不联网，只验挂载和参数校验
 *
 * 这是本地自测脚本，不放进 `npm test`（CI 里没有账号密码）。
 */
import { apply, name } from '../index.js'
import { loadCredential } from '../lib/credentials.js'

const offline = process.argv.includes('--offline')

function fakeCtx() {
  const tools = new Map()
  const effects = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      effects.push(typeof dispose === 'function' ? dispose : () => {})
      return () => {}
    },
    inject(services, fn) {
      const scoped = {
        effect: ctx.effect,
        tools: {
          register(tool) {
            tools.set(tool.name, tool)
            return () => tools.delete(tool.name)
          },
        },
      }
      fn(scoped)
    },
    tools,
    dispose() { for (const d of effects) { try { d() } catch { /* ignore */ } } },
  }
  return ctx
}

const ctx = fakeCtx()
apply(ctx, { useWindowsCredential: true })
console.log(`✓ 插件 ${name} 已挂载，工具：`, [...ctx.tools.keys()].join(', '))

const expected = ['danke_search', 'danke_course', 'danke_rank', 'danke_reviews', 'danke_forum']
for (const toolName of expected) {
  if (!ctx.tools.has(toolName)) {
    console.error(`✗ 少了工具：${toolName}`)
    process.exit(1)
  }
}

// 参数校验：空 query 必须被拒，不该发请求
const bad = await ctx.tools.get('danke_search').execute({ query: '  ' })
if (bad.ok !== false || bad.code !== 'BAD_ARGS') {
  console.error('✗ 空 query 没被拒：', bad)
  process.exit(1)
}
console.log('✓ 参数校验正常')

if (offline) {
  console.log('· 跳过联网检查（--offline）')
} else {
  const credential = await loadCredential({ useWindowsCredential: true })
  if (!credential) {
    console.log('· 没有凭据，跳过联网检查（见 README「凭据」一节）')
  } else {
    const rank = await ctx.tools.get('danke_rank').execute({ query: '马克思主义基本原理', groups: 1, snippets: 1 })
    if (!rank.ok) {
      console.error('✗ danke_rank 失败：', rank)
      process.exit(1)
    }
    console.log(`✓ danke_rank 真跑通：${rank.classCount} 个班次 / ${rank.reviewCount} 条评价 / ${rank.teachers.length} 位老师`)
    const top = rank.teachers[0]
    if (top) console.log(`  第一名 ${top.teacher}（n=${top.reviews}, 口碑分=${top.score}, overall=${top.rank.overall}）`)
  }
}

ctx.dispose()
console.log('✓ 卸载干净')
