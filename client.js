/**
 * Lean Loop Client half: a visible three-way reasoning-mode switch in the
 * composer's left tool row. It uses only the browser module-loader contract
 * (no Harness package imports), so it can ship without a build step.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-lean-loop',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const MODES = [
      { id: 'lean', label: '省思', title: '省思：最低推理档，适合直接执行和简单命令' },
      { id: 'auto', label: '自动', title: '自动：简单任务省思，复杂任务按需要提升' },
      { id: 'think', label: '大思考', title: '大思考：保留高推理档，适合真正复杂的问题' },
    ]

    function LeanModeSwitch(props) {
      const { sessionId, setLeanMode } = props
      const storageKey = 'lean-loop-mode:' + sessionId
      const [mode, setModeState] = React.useState(() => {
        try { return localStorage.getItem(storageKey) || 'auto' } catch { return 'auto' }
      })
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        let saved
        try { saved = localStorage.getItem(storageKey) } catch { return }
        if (saved && setLeanMode) {
          Promise.resolve(setLeanMode(saved)).then((message) => {
            if (message) setError(String(message))
          }).catch(() => {})
        }
      }, [sessionId])

      async function choose(next) {
        if (next === mode) return
        setModeState(next)
        setError('')
        try { localStorage.setItem(storageKey, next) } catch { /* private mode */ }
        if (!setLeanMode) return
        try {
          const message = await setLeanMode(next)
          if (message) setError(String(message))
        } catch (exc) {
          setError(String(exc?.message ?? exc))
        }
      }

      const boxStyle = {
        display: 'inline-flex',
        alignItems: 'stretch',
        height: 26,
        overflow: 'hidden',
        border: '1px solid currentColor',
        borderRadius: 8,
        opacity: 0.9,
      }
      const buttonStyle = (active) => ({
        border: 0,
        padding: '0 7px',
        height: '100%',
        cursor: 'pointer',
        font: 'inherit',
        fontSize: 12,
        lineHeight: '26px',
        background: active ? 'currentColor' : 'transparent',
        color: active ? 'var(--dsw-alias-bg-base, #fff)' : 'inherit',
        fontWeight: active ? 600 : 400,
        opacity: active ? 0.95 : 0.72,
        whiteSpace: 'nowrap',
      })
      return h('span', {
        title: 'Lean Loop：省思 / 自动 / 大思考',
        style: { display: 'inline-flex', alignItems: 'center', gap: 5 },
      },
      h('span', { style: { fontSize: 11, opacity: 0.65, whiteSpace: 'nowrap' } }, '思考'),
      h('span', { role: 'group', 'aria-label': 'Lean Loop 推理模式', style: boxStyle },
        MODES.map((item) => h('button', {
          key: item.id,
          type: 'button',
          title: item.title,
          'aria-pressed': mode === item.id,
          onClick: () => choose(item.id),
          style: buttonStyle(mode === item.id),
        }, item.label))),
      error ? h('span', {
        role: 'alert',
        title: error,
        style: { color: 'var(--dsw-alias-danger, #d33)', fontSize: 11 },
      }, '!') : null)
    }

    return {
      inject: ['slots', 'remote', 'remote.commands'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'lean-loop-mode',
          order: 30,
          inject: (sessionId) => ({
            setLeanMode: async (mode) => {
              const result = await ctx.remote.commands.execute(sessionId, '/lean ' + mode, [])
              if (!result.ok) return `${result.error.message} (${result.error.code})`
              return null
            },
          }),
        }, LeanModeSwitch))
      },
    }
  },
})
