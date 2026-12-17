# dsh-plugin-lean-loop

DSH 插件：**Lean Loop**，用来打断这个坏循环：

```text
大思考 → 上下文膨胀 → 推理退化 → 压缩上下文 → 又大思考
```

它不是“让模型更努力思考”的提示词，而是把执行效率做成可观察、可选择的会话策略：

- 模型声明的推理强度由插件按任务选择；
- 简单命令直接走最低思考档；
- 上下文压力在失控前压缩；
- 压缩后从摘要恢复，不重新展开旧推理；
- 用户可以在输入框旁随时切换 **省思 / 自动 / 大思考**。

## 安装

### 从 GitHub 仓库安装

```powershell
# 将 <profile> 换成当前 profile 名（桌面版通常是 desktop）
dsh plugin --profile <profile> add github:JIAJOLOVE/dsh-plugin-lean-loop
```

也可以在 DSH 的 **Plugins** 页面添加以下 GitHub 地址：

```text
https://github.com/JIAJOLOVE/dsh-plugin-lean-loop
```

### 从本地目录安装（开发）

```text
plugin_manager action=install_bundle target=D:\DSH-plugins\dsh-plugin-lean-loop
```

安装后确认 Plugins 里的 `dsh-plugin-lean-loop` 已启用。插件默认开启；可以用 `/lean off` 关闭。

## 界面开关

输入框左侧工具行会显示：

```text
思考： [省思] [自动] [大思考]
```

| 模式 | 行为 | 适用场景 |
|---|---|---|
| **省思** | 始终使用模型的最低推理档（DeepSeek 为 `off`） | 运行命令、读文件、简单修改、查找信息 |
| **自动** | 简单任务降档；普通任务 `low`；要求深入分析才 `high`；上下文压力高时强制最低档 | 默认推荐 |
| **大思考** | 保留模型的高推理档（`high` / `max`） | 复杂设计、疑难调试、确实需要长推理的问题 |

切换后，客户端会调用 `/lean <mode>` 更新当前会话的 Host 策略；模式也会存到浏览器本地，供页面刷新后恢复。

> 注意：当前请求的模型选择是在进入请求前捕获的；插件在“下一条用户消息被领取”时选择推理档，所以切换到下一轮后生效。

## 命令

```text
/lean                 查看当前状态和用法
/lean status          查看当前状态
/lean auto            切到自动模式
/lean lean            切到省思模式
/lean think           切到大思考模式
/lean on              同 /lean auto
/lean off             关闭插件对该会话的自动策略
/lean compact         立即调用 DSH 压缩服务压缩历史
```

`/lean compact` 只调用 DSH 公开的 `ctx.compaction` 服务，不自己修改会话日志格式；压缩实现由当前 profile 中的 compaction 插件提供。

## 工具与 Skill

- `lean_status`：只读工具，返回当前模式、模型、当前/可用推理等级、上下文压力和压缩恢复标记。
- `lean-execution`：面向模型的短循环执行协议：

```text
观察 → 执行 → 验证 → 回答
```

它要求模型少写长计划、直接调用工具、只读相关上下文、压缩后从摘要继续。

## 配置

默认配置在 `src/lean.js`，可以在 profile 的插件配置中覆盖：

```yaml
enabled: true
defaultMode: auto
autoCompact: true
compactAt: 0.62
compactCooldownMs: 120000
pressureForceOffAt: 0.78
simpleMaxChars: 180
deepKeywords:
  - 深入
  - 仔细
  - 详细设计
  - 架构设计
  - think hard
```

字段说明：

- `enabled`：新会话是否默认启用 Lean Loop。
- `defaultMode`：`auto`、`lean` 或 `think`。
- `autoCompact`：是否在 agent 空闲且上下文压力超过阈值时自动压缩。
- `compactAt`：触发自动压缩的上下文压力比例。
- `compactCooldownMs`：两次自动压缩尝试之间的最短间隔。
- `pressureForceOffAt`：压力达到该比例时强制选择最低推理档。
- `simpleMaxChars`：自动模式下按“短请求”判断的字符上限。
- `deepKeywords`：要求使用高推理档的关键词。

## 事件链与注释

Host 端入口是 [`lib/index.js`](lib/index.js)，只做 DSH 接线：

```text
agent/created
  └─ 读取 agent.model.current()
  └─ 通过 ctx.llm.resolveModelInfo() 获取模型公开的推理等级

agent/inbox/claimed
  └─ 在 loop 捕获 model selection 之前
  └─ 按模式/任务/上下文压力调用 agent.model.select()
  └─ 只改 reasoningEffort，不改 provider/model

agent/status == idle
  └─ tokenMeter.contextPressure(session) 超过 compactAt
  └─ 调用 ctx.compaction.compactNow()

session/event == compaction/end
  └─ 标记下一次 prompt 需要“从摘要继续”
session/event == assistant/message（压缩后的下一条）
  └─ 清除恢复标记，避免提示无限重复

systemPrompt.section('lean-loop')
  └─ 注入一份很小的执行约束，不重复堆叠历史
```

纯策略函数在 [`src/lean.js`](src/lean.js)，不依赖 DSH 或 Cordis，可以直接单测：

- 任务分类：`isSimpleRequest` / `isDeepRequest`
- 推理等级排序与选择：`effortRank` / `chooseEffort`
- 压缩后恢复提示：`renderDirective`
- 状态文本：`renderStatus`

Client 半部是 [`client.js`](client.js)，通过 DSH 的模块加载器注册到 `conversation.input.left` 槽位，不引入 React 包或 `@deepseek-ai/*` 运行时依赖。

## 设计边界

- 推理强度只使用模型通过 DSH 公布的等级，不伪造厂商参数。
- 只改变当前模型的 `reasoningEffort`，不改 provider/model。
- 不修改会话日志类型，不写自定义事件。
- 自动压缩只通过公开的 `ctx.compaction` 服务；服务不存在时优雅降级。
- 插件不代替安全沙箱；命令和工具仍受 DSH 的权限、审批和沙箱策略约束。
- 客户端模式保存在 `localStorage`，通过 `/lean` 命令同步到 Host；Host 状态是当前会话行为的依据。

## 同类项目与差异

GitHub 上已经有一些方向相近的 DSH 插件，说明“推理强度 + 上下文管理”不是空白；
但它们的侧重点不同：

| 项目 | 侧重点 | 与 Lean Loop 的关系 |
|---|---|---|
| [zmd12345/dsh-plugin-thinking-level](https://github.com/zmd12345/dsh-plugin-thinking-level) | 本地启发式判断推理档位，一键切换；**只提醒，不自动切**；会话过长时提醒 | 最接近。Lean Loop 默认自动选择档位，同时提供三档常驻开关 |
| [NightFrost42/dsh-compaction-weave](https://github.com/NightFrost42/dsh-compaction-weave) | 更深入的上下文压缩、要求保留、历史回查、审计与基准 | 压缩做得更深；Lean Loop 只委托官方 compaction，不替代压缩引擎 |
| [MimicHunterZ/dsh-agent-compact](https://github.com/MimicHunterZ/dsh-agent-compact) | 让 agent 自己选择一段历史做 midpoint/span checkpoint 压缩 | 更偏手动/agent 驱动的局部压缩；Lean Loop 关注自动触发和压缩后的推理恢复 |
| [ParsonByte/dsh-damping](https://github.com/ParsonByte/dsh-damping) | 大型 UI / 上下文工作台：模型与推理控制、自动压缩、用量面板等 | 功能范围更广；Lean Loop 刻意保持小而专注 |
| [123caiji/dsh-memory-toolkit](https://github.com/123caiji/dsh-memory-toolkit) | 五层省 token 编排、记忆、路由、审计 | 偏 token 治理平台；Lean Loop 是一个轻量执行策略 |
| Claude Code 生态的 `effortless`、`effort-router` 等 | 按 prompt / step 自动选 reasoning effort | 目标相似，但平台不同；Lean Loop 使用 DSH 原生事件、模型选择与 compaction 服务 |

Lean Loop 的组合定位是：**三档可见开关 + 任务感知的自动推理档位 + 提前压缩 + 压缩后一次恢复指令 + 短循环执行 Skill**。
它不是唯一的“省思考”方案，也不是最深入的压缩引擎。

## 测试

```text
node test/lean.test.mjs
```

测试覆盖任务分类、推理档位选择、三档模式、缺失等级、压缩恢复提示和状态输出。

## License

MIT
