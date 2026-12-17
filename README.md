# dsh-plugin-lean-loop

DSH 插件：`Lean Loop`，用来打断这个坏循环：

```text
大思考 → 上下文膨胀 → 推理退化 → 压缩上下文 → 又大思考
```

它不是“让模型更努力思考”的提示词，而是把执行效率做成确定性的会话策略。

## 功能

- 根据最后一条用户输入，自动选择模型声明的推理强度：
  - 简单命令/直接操作：最低档（DeepSeek 路由为 `off`）
  - 普通任务：`low`
  - 用户明确要求深入分析：`high`
  - 上下文压力超过阈值：强制最低档
- 上下文压力超过配置阈值时，在 agent 空闲边界自动调用 DSH 的压缩服务。
- 压缩结束后，在下一步系统提示中加入一次恢复指令：从摘要继续，不重新展开旧推理。
- `/lean on|off|status|compact` 命令。
- composer 左侧的可见三档开关：**省思 / 自动 / 大思考**。
  - 省思：始终最低推理档，适合直接命令和简单执行。
  - 自动：简单任务降档，复杂任务按需要选择。
  - 大思考：保留高推理档，只在你主动选择时使用。
- `lean_status` 只读工具，查看当前模式、推理强度、可用等级和上下文压力。
- `lean-execution` Skill：类似 Claude Code 的短循环协议（观察 → 执行 → 验证 → 回答）。

## 安装

在 DSH 会话中使用本地插件管理安装这个目录，或把目录作为 bundle 安装：

```text
plugin_manager action=install_bundle target=D:\DSH-plugins\dsh-plugin-lean-loop
```

安装后确认 Plugins 里的 `dsh-plugin-lean-loop` 已启用。插件默认开启；可以用 `/lean off` 关闭。

## 使用

```text
/lean
/lean status
/lean auto
/lean lean
/lean think
/lean off
/lean compact
```

`/lean compact` 调用 DSH 自己的压缩服务，不修改会话日志格式；压缩由当前安装的 compaction 实现完成。

## 配置

默认配置在 `src/lean.js`。可以在 profile 的插件配置中覆盖：

```yaml
enabled: true
autoCompact: true
compactAt: 0.62
compactCooldownMs: 120000
pressureForceOffAt: 0.78
simpleMaxChars: 180
```

## 设计边界

- 推理强度只使用模型通过 DSH 公布的等级，不伪造厂商参数。
- 只改变当前模型的 `reasoningEffort`，不改 provider/model。
- 不修改会话日志类型，不写自定义事件。
- 自动压缩只通过公开的 `ctx.compaction` 服务；服务不存在时自动降级。
- 插件的纯策略函数在 `src/lean.js`，`lib/index.js` 只做 DSH 事件接线。

## 测试

```text
node test/lean.test.mjs
```

## License

MIT
