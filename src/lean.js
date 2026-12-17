/**
 * Pure policy helpers for Lean Loop.
 * No Cordis or @deepseek-ai imports: safe to unit test outside DSH.
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  defaultMode: 'auto',
  simpleMaxChars: 180,
  compactAt: 0.62,
  compactCooldownMs: 120000,
  pressureForceOffAt: 0.78,
  autoCompact: true,
  deepKeywords: [
    '深入', '仔细', '深度思考', '大思考', '全面分析', '详细方案',
    '详细设计', '架构设计', '认真推理', '逐步推导', '反复验证',
    'think hard', 'deep dive', 'deeply analyze', 'thoroughly analyze',
    'step by step',
  ],
})

export const MODE_LABELS = Object.freeze({
  lean: '省思',
  auto: '自动',
  think: '大思考',
})

export function normalizeMode(value) {
  const v = String(value ?? '').trim().toLowerCase()
  if (['lean', '省思', '省思模式', 'off'].includes(v)) return v === 'off' ? 'auto' : 'lean'
  if (['think', '大思考', '思考', '大思考模式', 'high'].includes(v)) return 'think'
  return 'auto'
}

export function modeLabel(value) {
  return MODE_LABELS[normalizeMode(value)] ?? MODE_LABELS.auto
}

export function mergeConfig(input) {
  const src = input && typeof input === 'object' ? input : {}
  return {
    ...DEFAULTS,
    ...Object.fromEntries(Object.entries(src).filter(([, value]) => value !== undefined)),
  }
}

/** Extract readable text from a UserMessage or a simple text value. */
export function extractText(message) {
  if (typeof message === 'string') return message
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/**
 * Rank adapter-owned reasoning IDs without assuming one provider's spelling.
 * Off < minimal < low < medium < high < max/xhigh.
 */
export function effortRank(effort) {
  const text = `${effort?.id ?? ''} ${effort?.name ?? ''}`.toLowerCase()
  if (/^(off|none|disabled)\b|关闭|无思考/.test(text)) return 0
  if (/minimal|最小/.test(text)) return 1
  if (/low|低/.test(text)) return 2
  if (/medium|中/.test(text)) return 3
  if (/high|高/.test(text)) return 4
  if (/max|xhigh|最高/.test(text)) return 5
  return 3
}

export function sortedEfforts(efforts) {
  return [...(efforts ?? [])].sort((a, b) => effortRank(a) - effortRank(b))
}

export function isDeepRequest(text, config = DEFAULTS) {
  const value = String(text ?? '')
  return (config.deepKeywords ?? DEFAULTS.deepKeywords)
    .some((word) => value.toLowerCase().includes(String(word).toLowerCase()))
}

export function isSimpleRequest(text, config = DEFAULTS) {
  const value = String(text ?? '').trim()
  if (!value) return true
  if (isDeepRequest(value, config)) return false
  if (value.length > (config.simpleMaxChars ?? DEFAULTS.simpleMaxChars)) return false
  const complex = /(为什么|怎么|如何|设计|分析|比较|解释|规划|架构|重构|方案|详细|深入|思路|原理|权衡|为什么)/i
  if (complex.test(value)) return false
  const action = /^(运行|执行|跑|打开|查看|列出|搜索|查找|继续|检查|安装|启动|停止|重启|修改|修复|读取|写入|删除|生成|来|给我|git|npm|pnpm|python|node|jolt|ls|cat|grep|curl|wget|pip|bash|pwsh|powershell|cmd)/i
  if (action.test(value)) return true
  return false
}

function pickEffort(efforts, preferredIds) {
  for (const wanted of preferredIds) {
    const hit = efforts.find((e) => String(e.id).toLowerCase() === wanted ||
      String(e.id).toLowerCase().includes(wanted))
    if (hit) return hit.id
  }
  return undefined
}

/**
 * Choose a concrete reasoning effort from the model's advertised levels.
 * Returns undefined when the model exposes no reasoning levels.
 */
export function chooseEffort(efforts, text, pressure, config = DEFAULTS, mode = 'auto') {
  const sorted = sortedEfforts(efforts)
  if (sorted.length === 0) return undefined
  if (mode === 'lean') return sorted[0].id
  if (mode === 'think') {
    return pickEffort(sorted, ['high', 'max', 'xhigh']) ?? sorted[sorted.length - 1].id
  }
  if (isDeepRequest(text, config)) {
    return pickEffort(sorted, ['high', 'max', 'xhigh']) ?? sorted[sorted.length - 1].id
  }
  if (isSimpleRequest(text, config) || pressure >= (config.pressureForceOffAt ?? DEFAULTS.pressureForceOffAt)) {
    return sorted[0].id
  }
  return pickEffort(sorted, ['low', 'minimal']) ??
    sorted[Math.min(1, sorted.length - 1)].id
}

/** Fallback public DeepSeek effort ladder for the built-in route. */
export function fallbackEfforts(selection) {
  const provider = String(selection?.provider ?? '').toLowerCase()
  const model = String(selection?.model ?? '').toLowerCase()
  if (provider.includes('deepseek') || model.includes('deepseek')) {
    return [
      { id: 'off', name: 'Off' },
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ]
  }
  return []
}

export function renderDirective(state = {}) {
  const lines = [
    '[Lean Loop] 执行优先，短推理：',
    '- 能直接完成的小任务立即调用工具，只做必要检查，不写长篇思考或重复计划。',
    '- 需要计划时最多保留 3 个步骤，然后立即执行；一步完成一个可验证动作。',
    '- 只读取与当前目标直接相关的文件/上下文片段；不要重复读取已确认的信息。',
    '- 有足够证据就给出简短结果；不要为了形式继续扩写分析。',
  ]
  if (state.needsResume) {
    lines.push('- 上下文刚被压缩：从摘要中的未完成动作继续，不重新展开旧推理，不重做已完成步骤。')
  }
  return lines.join('\n')
}

export function renderStatus({ enabled, mode, selection, efforts, pressure, needsResume }) {
  const effort = selection?.reasoningEffort ?? 'auto'
  const levels = sortedEfforts(efforts).map((e) => e.id).join(', ') || '未声明'
  return [
    `Lean Loop：${enabled ? '开启' : '关闭'}（模式：${modeLabel(mode)}）`,
    `模型：${selection?.provider ?? '?'}/${selection?.model ?? '?'}`,
    `当前推理：${effort}（可用：${levels}）`,
    `上下文压力：${Number.isFinite(pressure) ? Math.round(pressure * 100) + '%' : '未知'}`,
    `压缩恢复标记：${needsResume ? '待恢复' : '无'}`,
  ].join('\n')
}
