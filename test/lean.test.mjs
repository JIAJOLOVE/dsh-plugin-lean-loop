import assert from 'node:assert/strict'
import {
  chooseEffort,
  effortRank,
  extractText,
  isDeepRequest,
  isSimpleRequest,
  mergeConfig,
  renderDirective,
  renderStatus,
  sortedEfforts,
} from '../src/lean.js'

const efforts = [
  { id: 'high', name: 'High' },
  { id: 'off', name: 'Off' },
  { id: 'max', name: 'Max' },
  { id: 'low', name: 'Low' },
]

assert.deepEqual(
  sortedEfforts(efforts).map((e) => e.id),
  ['off', 'low', 'high', 'max'],
)
assert.equal(effortRank({ id: 'off', name: 'Off' }), 0)
assert.equal(effortRank({ id: 'max', name: 'Max' }), 5)
assert.equal(chooseEffort(efforts, '运行 pytest -q', 0), 'off')
assert.equal(chooseEffort(efforts, '继续', 0), 'off')
assert.equal(chooseEffort(efforts, '帮我写一个模块，解释一下设计思路', 0), 'low')
assert.equal(chooseEffort(efforts, '请深入分析并详细设计方案', 0), 'high')
assert.equal(chooseEffort(efforts, 'ordinary request', 0.9), 'off')
assert.equal(chooseEffort(efforts, '请深入分析并详细设计方案', 0, undefined, 'lean'), 'off')
assert.equal(chooseEffort(efforts, '运行 pytest -q', 0, undefined, 'think'), 'high')
assert.equal(chooseEffort(efforts, '普通任务', 0, undefined, 'auto'), 'low')
assert.equal(chooseEffort([], 'anything', 0), undefined)
assert.equal(isDeepRequest('请逐步推导'), true)
assert.equal(isSimpleRequest('查看当前目录'), true)
assert.equal(isSimpleRequest('为什么这个架构会失败？'), false)
assert.equal(extractText({ content: [{ type: 'text', text: 'hello' }] }), 'hello')
assert.equal(extractText({ content: 'plain' }), 'plain')
assert.equal(chooseEffort(efforts, '普通任务', 0), 'low')
assert.equal(mergeConfig({ compactAt: 0.5 }).compactAt, 0.5)
assert.equal(mergeConfig({}).enabled, true)
assert.match(renderDirective({ needsResume: true }), /上下文刚被压缩/)
assert.match(renderStatus({ enabled: true, mode: 'think', selection: { provider: 'p', model: 'm' }, efforts, pressure: 0.5, needsResume: false }), /大思考/)
console.log('PASS lean-loop unit tests')
