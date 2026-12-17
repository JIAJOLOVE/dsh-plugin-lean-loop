/**
 * dsh-plugin-lean-loop — Host plugin entry.
 *
 * Breaks the loop:
 *   high reasoning -> context bloat -> degraded reasoning -> compaction -> high reasoning
 *
 * It is deliberately dependency-free (node builtins only), because the DSH
 * profile does not install the @deepseek-ai package scope for plugins.
 */
import {
  chooseEffort,
  extractText,
  fallbackEfforts,
  mergeConfig,
  renderDirective,
  renderStatus,
  sortedEfforts,
} from '../src/lean.js'

export const name = 'lean-loop'
export const inject = ['commands', 'tools', 'systemPrompt']

const DEFAULTS = mergeConfig({})

function keep(disposers, disposer) {
  if (typeof disposer === 'function') disposers.push(disposer)
}

function sessionKey(agentOrSession) {
  return String(agentOrSession?.id ?? agentOrSession?.session?.id ?? 'unknown')
}

function safeGet(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : ctx[key]
  } catch {
    return undefined
  }
}

function pressureOf(ctx, agent) {
  try {
    const meter = safeGet(ctx, 'tokenMeter')
    if (!meter || typeof meter.contextPressure !== 'function') return 0
    const p = meter.contextPressure(agent.session)
    const used = p?.pressureTokens ?? p?.projectedTokens
    const window = p?.contextWindow
    if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0) return 0
    return Math.max(0, Math.min(1, used / window))
  } catch {
    return 0
  }
}

function apply(ctx, rawConfig = {}) {
  const config = mergeConfig(rawConfig)
  const disposers = []
  const states = new Map()
  const timers = new Set()
  let enabledGlobal = config.enabled !== false

  const ensureState = (agentOrSession) => {
    const key = sessionKey(agentOrSession)
    let state = states.get(key)
    if (!state) {
      state = {
        enabled: enabledGlobal,
        mode: config.defaultMode || 'auto',
        efforts: [],
        selection: undefined,
        needsResume: false,
        lastCompactionSeq: -1,
        compacting: false,
        lastCompactAt: 0,
      }
      states.set(key, state)
      while (states.size > 256) {
        const oldest = states.keys().next().value
        if (oldest === undefined) break
        states.delete(oldest)
      }
    }
    state.selection = agentOrSession?.model?.current?.() ?? state.selection
    return state
  }

  const chooseForAgent = (agent, text) => {
    const state = ensureState(agent)
    if (!state.enabled) return undefined
    const selection = agent?.model?.current?.()
    if (!selection?.provider || !selection?.model) return undefined
    state.selection = selection
    const efforts = state.efforts.length ? state.efforts : fallbackEfforts(selection)
    const pressure = pressureOf(ctx, agent)
    const chosen = chooseEffort(efforts, text, pressure, config, state.mode)
    if (!chosen) return undefined
    try {
      if (typeof agent.model?.select === 'function' && selection.reasoningEffort !== chosen) {
        agent.model.select({
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: chosen,
        })
      }
    } catch {
      // Unsupported or unavailable selection must never fail the turn.
    }
    return chosen
  }

  const statusText = (agent) => {
    const state = ensureState(agent)
    const selection = agent?.model?.current?.() ?? state.selection
    const efforts = state.efforts.length ? state.efforts : fallbackEfforts(selection)
    return renderStatus({
      enabled: state.enabled,
      mode: state.mode,
      selection,
      efforts,
      pressure: pressureOf(ctx, agent),
      needsResume: state.needsResume,
    })
  }

  const initializeAgent = async (agent) => {
    const state = ensureState(agent)
    const selection = agent?.model?.current?.()
    if (!selection?.provider || !selection?.model) return
    state.selection = selection
    try {
      const llm = safeGet(ctx, 'llm')
      const info = await llm?.resolveModelInfo(selection.provider, selection.model)
      state.efforts = info?.reasoning?.efforts ?? []
    } catch {
      state.efforts = []
    }
  }

  // 1) System prompt: one small, stable execution contract. A compaction
  //    marker adds one line; no growing history or repeated user messages.
  if (typeof ctx.systemPrompt?.section === 'function') {
    try {
      keep(disposers, ctx.systemPrompt.section({
        name: 'lean-loop',
        order: 950,
        text: (context) => {
          const state = states.get(sessionKey(context?.session))
          if (state ? !state.enabled : !enabledGlobal) return ''
          if (state?.mode === 'think') return ''
          return renderDirective(state ?? { needsResume: false })
        },
      }))
    } catch { /* prompt surface unavailable */ }
  }

  // 2) Attach per-agent model capability metadata once the agent exists.
  if (typeof ctx.on === 'function') {
    try {
      keep(disposers, ctx.on('agent/created', async ({ agent }) => {
        await initializeAgent(agent)
      }))
    } catch { /* event bus unavailable */ }
    try {
      keep(disposers, ctx.on('agent/disposed', ({ agent }) => {
        const key = sessionKey(agent)
        states.delete(key)
      }))
    } catch { /* event bus unavailable */ }

    // 3) The claim happens before the loop captures model selection.
    //    Therefore selecting the effort here changes the upcoming step.
    try {
      keep(disposers, ctx.on('agent/inbox/claimed', ({ agent, message }) => {
        chooseForAgent(agent, extractText(message))
      }))
    } catch { /* event bus unavailable */ }

    // 4) Track compaction boundaries. Keep a one-step resume marker until the
    //    next assistant message, so the prompt sees it exactly once.
    try {
      keep(disposers, ctx.on('session/event', (session, event) => {
        const state = states.get(sessionKey(session))
        if (!state) return
        if (event?.type === 'compaction/end') {
          state.needsResume = true
          state.lastCompactionSeq = Number(event.seq ?? -1)
        } else if (event?.type === 'assistant/message' && state.needsResume &&
                   Number(event.seq ?? -1) > state.lastCompactionSeq) {
          state.needsResume = false
        }
      }))
    } catch { /* event bus unavailable */ }

    // 5) Early compaction: compact an idle session once pressure is above
    //    our threshold, before it reaches the extreme loop regime.
    try {
      keep(disposers, ctx.on('agent/status', ({ agent, status }) => {
        if (status !== 'idle') return
        const state = ensureState(agent)
        if (!state.enabled || !config.autoCompact || state.compacting) return
        const now = Date.now()
        if (now - state.lastCompactAt < config.compactCooldownMs) return
        if (pressureOf(ctx, agent) < config.compactAt) return
        const compaction = safeGet(ctx, 'compaction')
        if (!compaction || typeof compaction.compactNow !== 'function') return
        state.compacting = true
        state.lastCompactAt = now
        const timer = setTimeout(() => {
          timers.delete(timer)
          const controller = new AbortController()
          Promise.resolve(compaction.compactNow(agent, controller.signal))
            .catch(() => {})
            .finally(() => { state.compacting = false })
        }, 50)
        timers.add(timer)
      }))
    } catch { /* event bus unavailable */ }
  }

  // 6) Human commands. They are intentionally tiny; manual compaction uses
  //    the same public compaction service as /compact.
  if (typeof ctx.commands?.register === 'function') {
    try {
      keep(disposers, ctx.commands.register({
        name: 'lean',
        description: 'Lean Loop：控制短推理/自动压缩。用法：/lean on|off|status|compact',
        input: { hint: '[on|off|status|compact]' },
        async handler(invocation) {
          const agent = invocation?.agent
          const state = ensureState(agent)
          const arg = String(invocation?.rawInput ?? '').trim().toLowerCase()
          if (arg === 'on' || arg === '开启' || arg === '启用' || arg === 'auto' || arg === '自动') {
            state.enabled = true
            state.mode = 'auto'
            enabledGlobal = true
            return { kind: 'success', text: 'Lean Loop 已开启：自动模式。\n' + statusText(agent) }
          }
          if (arg === 'lean' || arg === '省思' || arg === '省思模式') {
            state.enabled = true
            state.mode = 'lean'
            enabledGlobal = true
            return { kind: 'success', text: 'Lean Loop 已开启：省思模式（最低推理档）。\n' + statusText(agent) }
          }
          if (arg === 'think' || arg === '大思考' || arg === '思考' || arg === '大思考模式') {
            state.enabled = true
            state.mode = 'think'
            enabledGlobal = true
            return { kind: 'success', text: 'Lean Loop 已开启：大思考模式（保留高推理档）。\n' + statusText(agent) }
          }
          if (arg === 'off' || arg === '关闭' || arg === '停用') {
            state.enabled = false
            return { kind: 'success', text: 'Lean Loop 已关闭，不再自动改写推理强度。\n' + statusText(agent) }
          }
          if (arg === 'compact' || arg === '压缩') {
            const compaction = safeGet(ctx, 'compaction')
            if (!compaction?.compactNow) {
              return { kind: 'error', text: '当前 DSH 没有可用的上下文压缩服务。' }
            }
            try {
              const result = await compaction.compactNow(agent, invocation.signal, invocation.commandId)
              if (result === null) return { kind: 'success', text: '当前没有可压缩的历史。' }
              return {
                kind: 'success',
                text: `已压缩 ${result.shadowedSeqs?.length ?? 0} 条历史，节省约 ${result.shadowedTokenCount ?? 0} tokens。下一次回答会从摘要继续。`,
                sourceEventSeq: result.summarySeq,
              }
            } catch {
              return { kind: 'error', text: '压缩失败：当前 agent 可能在运行，或已有压缩任务。' }
            }
          }
          return {
            kind: 'success',
            text: statusText(agent) + '\n\n用法：/lean auto|lean|think|off|status|compact',
          }
        },
      }))
    } catch { /* command surface unavailable */ }
  }

  // 7) Read-only status tool, useful to the model before choosing a long path.
  if (typeof ctx.tools?.register === 'function') {
    try {
      keep(disposers, ctx.tools.register({
        name: 'lean_status',
        description: '查看 Lean Loop 当前状态：模式、当前推理强度、可用等级、上下文压力和压缩恢复标记。只读。',
        parameters: { type: 'object', properties: {} },
        output: {
          schema: { type: 'string' },
          render(_args, value) {
            return [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }]
          },
        },
        isConcurrencySafe: () => true,
        async execute(_args, exec) {
          return statusText(exec?.agent)
        },
      }))
    } catch { /* tool surface unavailable */ }
  }

  // 8) Skill: a compact Claude-Code-like execution loop, loaded on demand.
  const skills = safeGet(ctx, 'skills')
  if (typeof skills?.register === 'function') {
    try {
      keep(disposers, skills.register({
        name: 'lean-execution',
        description: '短循环执行协议：少想、直接调用工具、按证据推进、上下文压缩后从摘要继续。适合长任务、终端工作和减少过度大思考。',
        content: [
          '# Lean Loop — execution-first protocol',
          '',
          'Working loop: **observe -> act -> verify -> answer**. Do not produce a long solo plan before acting.',
          '',
          '- For a direct command, file read, or small fix: call the appropriate tool immediately.',
          '- Keep a plan to at most three concrete steps; revise only when evidence changes.',
          '- Read targeted ranges instead of dumping a whole repository into context.',
          '- After context compaction, continue from the summary and unfinished action; do not re-plan from scratch.',
          '- Stop when the user goal is satisfied or a concrete blocker is proven. Give a concise result.',
          '- Do not claim a command ran unless its tool result is present.',
        ].join('\n'),
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'lean-loop',
        source: `plugin:${name}`,
        metadata: { leanLoop: 'execution-first' },
      }))
    } catch { /* skill surface unavailable */ }
  }

  // 8b) Initialize agents that existed before this plugin was hot-installed.
  const agents = safeGet(ctx, 'agents')
  if (typeof agents?.list === 'function') {
    for (const agent of agents.list()) {
      Promise.resolve(initializeAgent(agent)).catch(() => {})
    }
  }

  // 9) Cleanup: stop timers and unregister every effect.
  const disposeAll = () => {
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose() } catch { /* already disposed */ }
    }
    states.clear()
  }
  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => disposeAll)
    } catch { /* effects unavailable */ }
  }
  return disposers
}

export { apply, DEFAULTS }
