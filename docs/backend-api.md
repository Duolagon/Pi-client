# 桌面后端接入契约

本文描述独立客户端的后端、IPC 和 preload 接口。新增能力的完整界面入口仍待前端接入。完整 TypeScript 定义在 `src/shared.ts`，会话契约在 `src/session-types.ts`，CLI 历史契约在 `src/session-history-types.ts`。

渲染进程统一通过 `window.pi` 调用；不得自行启动 Shell、访问 Node 文件系统或直接发送未经定义的 IPC。所有 IPC 仍经过主窗口、主 frame 和应用本地 URL 校验。

## 输入草稿与队列

- 客户端按会话在本机保存未发送的正文和附件。发送得到 Pi 确认后，客户端从草稿移除已提交的内容。
- `window.pi.sendPrompt(id, draft, streamingBehavior?, requestId?)` 接收完整草稿。每次主动提交生成新 ID，同一提交重试沿用原 ID。`promptStatus(id, requestId)` 可查询接收结果。相同 ID 换内容会拒绝。主进程先保存意图，再执行提交。回执只保存编号、摘要和状态，保留最近 1024 条已完成回执和未确认记录。`unknown` 表示不能确认执行结果，不能据此自动重发。
- 运行中的输入可选择 `followUp`（本轮结束后）或 `steer`（下一工具步骤）。快照与事件的 `queuedPromptGroups.items` 按时机分组。桌面暂存区含草稿正文及附件，重启恢复时暂停自动交付。已转入 Pi 原生队列的位置没有单项操作句柄。
- `window.pi.actOnQueue(id, action)` 接受整队操作 `"withdraw"` 或 `"send"`，以及单项操作 `{ id, action: "withdraw" | "up" | "down" }` 或 `{ id, action: "edit", text }`。单项操作仅针对桌面端尚未交付的条目，编辑保留附件。移动仅在同组内生效。
- `Snapshot.retryWait` 和重试开始事件携带等待 ID、截止时间、尝试次数及原因。`pi.command({ type: "abort_retry", waitId }, id)` 仅能取消匹配的 Pi 重试等待，过期点击会被拒绝。提供商内部重试没有独立的取消入口。
- 文件引用使用会话对应的 `searchFiles` 查找文件和目录。`checkFileReferences` 只返回文件是否可读取的状态，客户端据此在草稿显示文件引用。引用保留在草稿正文里，发送时按项目的授权和上下文预算读取。

## 会话删除

侧栏单个会话的菜单调用 `pi.removeConversation(id)`。多选确认后调用 `pi.removeConversations(ids)`，返回 `{ snapshot, removed, skipped }`。ID 去重后逐个处理，`removed` 为成功的 ID，`skipped` 逐项提供 `id` 和 `reason`。只清除删除成功的会话草稿。运行、审批、关联任务、子会话或占用终端等情况会阻止删除。批量操作还跳过关联定时或远程任务、后台命令及进行中鉴定等会话。仅最后一份引用移除时才将共享的会话文件移到废纸篓。删除当前会话后打开同项目最近的未归档主会话，没有则创建新会话。

## 接口总览

| 命名空间 | 方法 | 用途 |
| --- | --- | --- |
| `pi.tools` | `list / setEnabled / onEvent` | 真实工具清单、分范围启停和恢复继承 |
| `pi.permissions` | `list / upsert / remove / check / onEvent` | 细粒度规则、授权预览与热更新 |
| `pi.externalAgents` | `executors / configure / start / list / snapshot / send / result / cancel / respond / replay / onEvent` | 本机 Codex／Claude／Kimi／Antigravity 协作与独立审批流 |
| `pi.git` | `begin / finish / list / diff / restore` | 工作树检查点与安全恢复 |
| `pi.terminals` | `create / list / write / resize / close / replay / onEvent / ssh / mcpOAuth / packages` | PTY 与输出回放、SSH、MCP OAuth 和 Pi CLI 扩展管理 |
| `pi.tasks` | `start / list / snapshot / result / cancel / stopAll / stopCurrentTurn / deliverNow / command / respond / files / readFile / workspace / diff / onEvent` | 后台任务、模型委派结果与指定会话操作；`stopAll` 停止会话的全部后台任务，`stopCurrentTurn` 只停止指定回合的前台和本机后台 Bash |
| `pi.worktrees` | `create / list / remove / merge` | 托管 Worktree 生命周期 |
| `pi.sessions` | `fork / clone / entries / tree / forkMessages / navigate / history / importHistory` | 会话分支、树导航和 CLI 历史导入 |
| `pi.setProjectTrust` | `setProjectTrust({ project, decision })` | 保存项目信任决定、重启相关会话并返回新快照 |
| `pi.agents` | `list / save / remove` | 自定义 Agent 定义（`.pi/agents`、`.claude/agents`） |
| `pi.mcp` | `list / save / remove` | MCP 服务器增删与启停 |
| `pi.onEvent` | 原接口保留 | 所有会话的 Pi 流式事件，按 `conversationId` 路由 |

原有前台接口继续工作。后端切换项目或会话会保留正在运行的旧会话；前端不得再假设“只有当前会话会产生事件”。前台切换时传入目标会话的 ID 调用 `pi.command(command, id)` 和 `pi.respond(response, id)`，并用 `Snapshot.activity` 显示其他会话的运行与审批状态。不同会话的写任务需要不同项目目录或 Worktree。修改全局模型连接、权限等设置前，需要停止全部运行中或排队中的任务。

同一请求 ID 的并发审批等待同一笔写入完成。`pi.respond` 写入失败时，仍有效的请求保留在 `pendingUI` 内，可以重试。写入成功仅表示答复已送入进程管道，操作结果以对应工具回执为准。

`Snapshot.snapshotWarning` 标记快照读取不完整。`metadata` 表示用量、命令或状态等信息缺失，`messages` 表示读取消息失败或连续三次未能取得稳定版本。界面保留同一会话的已显示消息，1.5 秒后自动重试一次。进程退出仍由 `engineStatus` 和 `engineError` 报告。

`pi.usageStats({ days: 30 })` 按本地日期汇总。返回的 `reviewCosts.werewolf`、`reviewCosts.grail`、`auxiliaryCosts.btw` 和 `auxiliaryCosts.commit` 已计入 `totals.cost`，不要重复相加。`legacy` 是只有金额的旧报告数，`reviewCosts.skipped` 是读取评审或辅助请求记录时的异常数。缓存预热、压缩和分支摘要的用量计入费用，不增加回复条数。费用均为模型报价的美元估算。

`pi.btw(question, conversationId)` 将侧问绑定到提交时的会话。返回 `truncated: true` 时 `answer` 可能只有部分正文或为空。切换会话、关闭卡片或重新提问不会让旧回复覆盖新卡片。侧问和生成提交说明不会向 Pi 对话写入消息，已返回的用量按请求 ID 单独记录。当前会话累计费用见 `Snapshot.auxiliaryCosts`，`pi.onAuxiliaryCosts` 通知带有会话 ID 和更新后的累计值。

`/cost`、状态栏和 `/status` 共用会话统计。`Snapshot.stats` 包含已交付的原生子任务用量。`auxiliaryCosts.tokens` 汇总侧问、提交说明及子会话的独立请求，`GrailState.tokens` 和 `WerewolfState.tokens` 分别记录当前会话的独立评审用量。实时通知与快照按同一会话的累计值合并。旧版只有金额的记录不会推算 Token 数。

`Snapshot.pendingTaskUsage` 只包含尚未计入原生统计的子任务实际用量，包括等待审批、停止、静默结束及恢复前的历史轮次。状态栏与 `/cost` 已将它加进合计。并发额度检查对每个活动轮次取预留额与实测费用的较大者。`Snapshot.reservedCostUsd` 显示扣除子任务实测费用后的预留金额，单列在会话统计中，不计入费用合计。后台回执按任务 ID 和轮次核对，写入原生 `usage` 后即由主会话接替，通知重试不重复计费。

`Snapshot.recentRequests` 在运行时按会话保留最近 8 条普通对话请求，最新在前。每条含总耗时、可选首段耗时、结束原因、响应次数和最近 8 个 HTTP 状态。Pi 提供正数报价时附带单次请求的估算费用 `estimatedCostUsd`。首段包括非空正文、推理或工具参数增量。缺少请求开始事件时从该轮开始估时。提供用量时，命中率为 `cacheRead / (input + cacheRead + cacheWrite)`。无输入时省略命中率，无回执时省略用量。HTTP 成功与模型完成分别显示。这些诊断数据只传递白名单字段，不含正文、地址、请求头或响应头，不写入会话历史，亦不参与记账。

`maxCostUsd` 覆盖主会话、子任务、摘要、独立评审、侧问和提交说明。会话费用限制会扣除独立请求的累计费用和未结算预留。主进程在本机为每个 Pi 进程绑定独立的请求授权，仅接受费用检查，不能用来调用工具。用户输入、模型请求、分段摘要和预热按各自的触发时点检查。等待余额查询时，其他进程已结算的费用也会被纳入下一次授权。授权不可用时暂停。独立评审仍受各自的上限约束，额度不足时仍可检查本地证据。已发出的请求和缺少报价的模型可能造成估算偏差。设置 `minBalance` 后，支持查询的连接遇到底线或无法确认余额时暂停。重试输入重新查询，手动连接测试除外。

手动和自动压缩、分支摘要在每段请求及摘要重试前复查额度。Pi 会话把各段已返回的用量写为 `usage` 条目，分别标为 `desktop_summary` 和 `desktop_branch_summary`。成功后摘要条目不再附加汇总用量。截断或取消时保留已收到的回执和原上下文。旧版带 `usage` 的 `compaction` 和 `branch_summary` 仍可计入统计。

独立评审按评审 ID 去重，结束时汇总各步已返回的用量。取消或超时不发布未完成的鉴定，已收到的费用仍会保存。圣杯最多显示 200 份报告，狼人杀最多显示 30 份。未保留报告的用量以 `archivedUsage` 保存，仅含 ID、时间、模型和用量，写入时按最长 365 天统计窗口清理。两种评审的 `spentUsd` 均为会话累计估算，不随报告轮换或统计窗口重置。旧版已丢失的明细和服务商未返回的用量无法补算。

切换会话时，运行中的 Bash 或 Monitor 会保留其所属的运行时。未显示且近期无任务的运行时可在后台回收。定时任务可以唤醒原会话，前台选择保持独立。同一目录存在其他写任务时，定时任务继续遵守互斥。

`BashOutput` 的普通读取继续返回自上次读取以来的新输出。传入 `filter` 可从已保留的输出中查找，传入 `cursor=0` 可回读，使用返回的 `next_cursor` 继续翻页。这两种读取保留普通读进度。

同一工作区和语言服务器共用进程，空闲后自动退出。调用取消后，桌面宿主取消相应的 LSP 请求。`diagnosticsComplete=false` 表示等待期间未收到诊断报告。

流式恢复使用 `Snapshot.liveTranscript / eventSequence` 和 `DesktopEvent.sequence`。`messages` 是 Pi 已结束的消息，`liveTranscript` 补充当前生成中的 assistant 与未完成工具进度；页面重载时应一起恢复。事件序号在本次桌面宿主进程内递增，前端只重放同一 `conversationId`、且晚于快照序号的事件，避免漏接或重复追加。正式界面通过共享的 `src/transcript.ts` 和有界事件窗口处理这一过程；完整会话历史仍由 Pi 持久化。

## 项目信任

```ts
const snapshot = await window.pi.snapshot();
if (snapshot.trust?.required && !snapshot.trust.decision) {
  // 展示资源清单，由用户决定；不要默认信任。
  await window.pi.setProjectTrust({ project: snapshot.trust.project, decision: "trusted" });
}
```

`Snapshot.trust` 只在存在前台会话时返回：

- `project`：规范化后的项目绝对路径。
- `required`：是否检测到受保护项目资源。
- `resources`：项目相对路径列表，可能包含祖先 `.agents/skills` 的 `../` 路径。
- `decision`：`trusted / untrusted`，未决定时省略。

检测范围包括 `.pi/settings.json`、`.pi/mcp.json`、`.pi/agents`、`.claude/agents`、`.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md`、`.pi/extensions`、`.pi/skills`、`.pi/prompts`、`.pi/themes`，以及工作目录到仓库根（有 `.git` 时）的祖先 `.agents/skills`。上下文文件 `AGENTS.md` / `CLAUDE.md` 不受信任门控。

启动 Pi RPC 时，存在受保护资源则显式传 `--approve`（信任）或 `--no-approve`（未信任/未决定）。这避免 RPC 模式无法弹 trust 提示时静默跳过项目配置，也避免把“未决定”误当成信任。

`setProjectTrust` 要求项目已打开、路径为绝对路径、决定为 `trusted / untrusted`；该项目存在运行中任务、直接命令或待审批时拒绝。决定变化会停止并重建该项目的运行时，使 Pi 重新读取项目资源；决定持久化在 `desktop.json` 的 `projectTrust`。信任只控制 Pi 是否加载项目配置，不是 OS 沙箱，也不限制已加载扩展/命令的系统权限。

外部 Claude 会在每次启动或恢复会话时读取所属项目的信任决定。未决定及不信任的项目只启用 Claude 用户配置。项目已有活动 Claude 外部任务时，须先结束任务才能修改信任，因为 SDK 在创建会话时加载配置。

## 编辑配置与恢复 Skill

`window.pi.agents`、`window.pi.mcp` 和 `window.pi.skills` 的 `save` 在未传 `revision` 时执行新建。同一作用域的目标已存在时，新建会失败。更新时传入从 `list(project)` 读取的原条目 `revision`，删除时也可传入该值。若版本冲突，请保留草稿并重新读取条目，核对差异后再保存。

桌面端的「Skills → 已移除」使用 `window.pi.skills.removed(project)` 列出备份。用户选择备份后，调用 `window.pi.skills.restore({ project, scope, name, archive })`，其中 `scope`、`name` 和 `archive` 均来自所选记录。恢复会拒绝覆盖现有 `SKILL.md`。界面仅支持编辑可写的 Pi Skill，导入的 Claude Skill 和内置 Skill 仍为只读。

## 自定义 Agent

```ts
const agents = await window.pi.agents.list(project);
await window.pi.agents.save({
  name: "reviewer",
  description: "Reviews correctness and missing tests",
  prompt: "You are a strict code reviewer. Do not edit files.",
  tools: ["read", "grep", "find"],
  model: "anthropic/claude-opus-5-5", // 可选，provider/model-id
  thinkingLevel: "high",             // 可选
  scope: "project",                  // .pi/agents；user 写入 ~/.pi/agent/agents
  project,
});
```

定义格式为 Markdown frontmatter + 正文提示词（支持多行 YAML 数组与嵌套 `hooks`）；兼容 Claude Code 的 `Read/Grep/Glob/Edit/Write/NotebookEdit/WebFetch/Bash` 等工具名，支持 `tools` 白名单、`disallowedTools` 黑名单、`model`（`provider/model-id` 或 `sonnet`/`opus`/`haiku`/`fable`/`inherit`）、`effort`/`thinkingLevel`、`permissionMode`（含 `default/acceptEdits/plan/dontAsk/bypassPermissions/read`，且不突破只读/Plan/显式规则上限）、`maxTurns`、预加载 `skills`、`memory`（`user/project/local`）、`isolation`、`background` 与作用域 `hooks`（子 Agent 结束时 frontmatter `Stop` 自动映射为 `SubagentStop`）。项目级定义与项目 `skills`/`memory`/`hooks` 仅在项目信任后加载。`.claude/agents` 条目只读展示，保存会在 `.pi/agents` 创建同名覆盖（保留既有 `hooks` 块）。内置 `general-purpose / Explore / Plan` 不可覆盖或删除。

`Agent` 工具的 `subagent_type` 可省略（默认 general-purpose），接受内置名或自定义名；未知名称报错并列出可用 Agent；`subagent_type: "fork"`（或兼容参数 `fork: true`）可将父会话当前干净上下文分支快照复制到子会话（裁剪未闭合末尾工具调用）。定义正文（内置 Agent 也有原生风格提示词）、预加载 Skill 与记忆写入私有文件，以 `--append-system-prompt` 追加到子 Agent 的 system prompt，首条用户消息只放任务本身；模型（调用参数 `model` 优先于定义）、思考强度、权限、轮次、工具策略按定义应用。父会话每轮的 system prompt 末尾附有可用 agent 清单（只含当前信任状态下可见的定义）。Agent 默认后台运行（设置 `subagentDefaultBackground`，默认 true），非 git 项目中的可写子 Agent 默认前台。详见 [tools-and-delegation.md](tools-and-delegation.md)。

设置（`saveSettings` / `Snapshot.settings`）中与子 Agent 相关的两项：`subagentDefaultBackground?: boolean`（缺省视为 true）和 `foregroundSubagentTimeoutMs?: number`（前台 Agent 最长等待，0–86400000 毫秒，0 表示一直等待，缺省 300000）。主进程 IPC 与宿主都会校验类型和范围；界面入口在设置弹窗的高级区域。

## 阅读、路由与用量

超过 64 个显示单元的对话使用窗口化渲染。搜索和核验继续读取完整会话。阅读记录只在本地保留最多 500 个会话的时间戳和行位置。未读跟随最终答复，单独的工具执行不会推进阅读位置。

`Settings.autoRoute` 默认关闭。标准档按明确的提问、规划、审查意图选择角色，虚拟路由仅在该轮生效。续跑与重试沿用实际模型，独立摘要不修改路由状态。圣杯盲解优先使用 Plan，对照优先使用指定鉴定模型。狼人杀先核对本机证据，需要模型时优先选 Review。可用模型与回退选择在「模型路由与评审」中预览。

`recentRequests[].miss` 是相邻请求的估算。取两次输入总量较小者，减本次缓存读取量。仅在有缓存活动记录、估算未命中量超过 1024 Token 时显示。切换分支和压缩后重置比较基线。额外费用估计取普通输入及缓存写入的加权单价与缓存读取单价的差值。价差不明确时不显示金额。这些估算不会增加账本中的用量。

Pi 1.10 的 Codemode 工具结果里，`usage` 表示脚本内分类和图片模型的直接用量。脚本开始前检查预算，结果返回时计入目标和 `/stats`。其他子任务汇总回执不重复扣费。同一脚本内部并发请求共用结果回执，已发出的请求仍可能超出预算。

原生文件工具对以 `@` 开头的相对路径使用 `./` 前缀再执行，权限规则和编辑器保留目录原名。输入框中的文件引用仍使用 `@` 语法。截断的命令输出若带有 `fullOutputError`，界面提示完整日志保存失败，核验只把保留内容当作部分证据。

## MCP 服务器

```ts
const servers = await window.pi.mcp.list(project);
await window.pi.mcp.save({
  name: "docs",
  scope: "project",
  transport: "http",
  url: "https://example.com/mcp",
  description: "Product documentation",
  enabled: true,
  project,
});
```

`pi.mcp.list` 合并用户 `~/.pi/agent/mcp.json` 与项目 `.pi/mcp.json`；项目条目可只写 `enabled/exposure` 覆盖用户条目。`save` 保留已有 `env/headers/oauth/timeout` 等字段，只更新名称、命令、参数、URL、描述和启停；保存或删除后重启当前项目会话以重新加载 MCP。OAuth 型服务器仍需在终端运行 `pi mcp login <server>`；项目级 MCP 还要求项目信任。

Pi 1.10.0 在后台连接 MCP。对于 `codemode` 或 `deferred` 服务，脚本按名称调用工具或用 `api()` 查询时才等待相应服务就绪。直接暴露给模型的工具可能延迟首轮请求，跨服务搜索也可能等待全部服务。桌面端沿用已有的工具权限与审批，暴露方式由 MCP 配置文件控制。详见[上游 MCP 说明](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/mcp.md)。

## 会话分支、克隆和树导航

```ts
const { messages: choices } = await window.pi.sessions.forkMessages(conversationId);
const forked = await window.pi.sessions.fork({
  conversationId,
  entryId: choices[0].entryId,
  title: "另一种实现",
  activate: true, // 默认 true；false 保持前台选择。
});
if (!forked.cancelled) {
  // 使用 forked.conversation.id 处理新会话；selectedText 放入输入框，等待用户发送。
}
const cloned = await window.pi.sessions.clone({ conversationId, activate: false });
const { tree, leafId } = await window.pi.sessions.tree(conversationId);
const { entries } = await window.pi.sessions.entries({ conversationId });
const updates = await window.pi.sessions.entries({ conversationId, since: entries[0].id });
const navigation = await window.pi.sessions.navigate({ conversationId, targetId: entries[0].id });
// 用 navigation.snapshot 刷新消息；有 editorDraft 时恢复正文和附件，等待用户发送。
```

省略 `conversationId` 使用当前前台会话。`fork` 复用 Pi 原生行为：从所选用户消息**之前**创建独立 JSONL，返回该消息的 `selectedText`。`clone` 复制当前所选分支直到当前叶节点。二者保留父会话和文件，新增 `parentConversationId / forkEntryId / origin` 元数据；不会复制整个树，也不会复制 Git 检查点或后台任务所有权。空叶节点不能克隆。

`tree` 和 `entries` 保留 Pi 原生条目类型、父子关系和标签；`entries` 包含完整树，`since` 按文件追加顺序返回后续条目，未知 ID 返回错误。`forkMessages` 返回整个会话树内有文本的用户消息。已卸载或项目目录已移除的会话可离线查询，不启动模型和扩展，也不改变前台选择。

`navigate` 在原 JSONL 内选择另一分支，保留全部历史。选择用户消息或 custom message 时，Pi 将上下文定位到其父节点，并返回输入框文本；其他条目定位到选中节点。仅接受存在的 `targetId`，不接受任意文件路径。导航通过宿主私有扩展调用 Pi 原生 `navigateTree`，触发原生取消钩子，固定 `summarize: false`，不请求模型。`label` 可选。取消时返回 `cancelled: true`；不存在的节点、运行中／审批中／排队任务返回错误。

所选叶节点单独持久化，重启后恢复。若第三方扩展取消恢复或 Pi 无法表达该节点，运行时会停止并明确报错，避免继续使用错误上下文。会话操作只改变对话上下文；项目文件的回退使用 `pi.git.restore`。

`fork / clone` 返回 `{ cancelled, conversation?, selectedText?, snapshot }`；`navigate` 返回 `{ cancelled, leafId, editorText?, editorDraft?, snapshot }`。旧会话缺少文本附件边界时，`editorDraft` 保留原文和已存图片。返回的 snapshot 对应操作目标，`activate: false` 时不能据此替换全局前台选择；需以 `pi.snapshot()` 获取前台。后台任务完成后可以分支／克隆，但新会话不会继承原任务 ID、状态和审批。事件继续按新会话的 `conversationId` 路由。

`pi.searchConversations(query)` 查询会话当前分支的历史，返回 `{ matches, partial }`。分支文件不可读取或达到扫描上限时，`partial` 为 `true`；空查询取消当前扫描。

## 狼人杀与自动核验（`pi.werewolf`）

自动核验和圣杯祈愿默认关闭。在「设置 → 模型路由与评审 → 代码质量评测」分别选择，或通过 `pi.saveSettings` 提交布尔字段 `werewolfEnabled` 和 `grailEnabled`。旧版本缺少字段时保持关闭。启用自动核验后，新项目默认核验，已有项目和会话沿用各自选择。关闭时停止新核验、取消正在进行的核验，隐藏报告和入口，保留已结算的费用与历史。重新开启后可查看原报告。正常结束的 Pi 回合需要有 Git 检查点和原生回复标识。纯应答且无修改或检查时跳过。受信任项目可调用复核模型或当前模型设计探针，在封存快照上执行。宿主独立核对测试、类型检查、lint 和明确的命令退出码，模型离线或输出无效时仍保留本机反证。行为探针需要可用的严格沙箱。源码摘录或无法绑定原话的结果保留为待核验。

宿主先按命令、测试范围和改动时间匹配声明，再核对退出码、数量、比例和例外说明。修复前后的回执分别取证。单文件通过不能证明全量通过，跳过或待办不能当作已通过。无法确定范围或执行时点的结论留待核验。若仅要求运行一条指定测试命令，回复只包含可完整核对的回执，且无改动、排除文件或复测要求，可直接给出本机判定，费用为零。其他任务的 `pending` 报告可以先显示本机反证，最终报告可能重新排列声明，复测指令仅对已结束的报告生效。

新版报告含 `ruleVersion: 2`、当轮输入摘录 `requests` 和范围不完整时的 `scopeIncomplete`。界面在「要求与证据对照」按原始输入列出未关联的要求和执行记录。原文核实数仅统计整段文字与可核实声明直接对应的情形，不能用局部样例推导需求完成率。回复中的结束标记、引用和假设不作为工程承诺。表格支持带命令上下文的指标值和按文件列出的通过数、失败数与退出码，每个单元格保留原文锚点。

首轮、原版重放与新版本复测共用探针范围校验。已识别的整数、区间和字符串条件限制合法输入。全称属性仅观察到符合的样例时保留待核验，对明确的全部整数唯一性可追加一组合法相反数，记录实际发现冲突的探针。新版本通过表示原反例不再出现。未覆盖的业务规则和任意自然语言条件不能由这套有限规则证明。

顶栏「狼人杀」中的「找狼人」按未解决项数列出有直接反证的回复，并汇总回复模型。只统计最近保留的最多 30 条报告。模型名称取自原生助手消息，旧报告可能没有记录。卷宗显示轮次、原话、预期、实测和版本。回复未提及的需求单列。比例只描述已提取的声明。

报告中的 `facts` 来自本轮宿主工具记录，最多列出最近 40 次可识别的检查，`omittedFacts` 表示未列出的数量。旧报告缺少这一字段时保留原证据。`facts[].id` 对应工具调用，`batch` 区分批次，同一批次内的调用视为并行。`stale` 提示检查后或同时发生了写入。每次运行各自展示，避免把重试、单文件和全量结果加在一起。管道、包装脚本、截断或互相冲突的输出可能带有 `uncertainty`，外层退出码仍可独立核对。圣杯在冻结的项目中直接执行测试时，若只截断了较早的展示日志且保留了完整、相符的末尾摘要，可用该摘要验收。

宿主从 Markdown 提取原文段落，`claims[].context` 保存所属标题、列表或表格标签，`anchor` 是当前助手消息文本块用换行连接后去除首尾空白的 UTF-16 起止位置，右端不包含在内。相同句子出现在不同文件或时间标题下时独立核对。模型无法用一段没有范围的短引文覆盖宿主结论。引用、示例、未执行的计划与验收要求不作为执行事实。页面用原话核对位置，无法精确匹配时回退到这一轮回复。

一条有效的失败记录可以推翻同一范围内的“全部通过”。“只有 A 通过”还需要排除其他文件通过的可能性，另一份文件的通过记录可以推翻它，只有 A 的记录则保留待核验。报告指向发表该声明的回复，不能据此推断谁最先引入故障。圣杯单独评价交付要求是否达成。

同一范围内一项通过即可推翻“全部失败”，但不影响“有失败”。标题限定了具体用例时，不能用整份文件的结果直接判定。执行无法确认为只读的脚本后，之前的检查只能证明当时的结果，需重新检查才能确认当前状态。仅暂停本会话的自动核验时，仍可查看该会话已经记录的本机反证。关闭全局开关后，重新启用才能查看历史报告。

- `state(conversationId)` 读取报告，`onEvent(listener)` 订阅变化。`setEnabled(conversationId, enabled)` 在全局开启后保存会话选择，优先于项目默认值。
- `configure(conversationId, {projectDefault?, budgetUsd?})` 设置项目默认开关或本会话累计预算。接口接受 0.01 至 1000 美元或 `null` 取消限制。面板提供常用金额。单次模型预算 0.03 美元，按返回用量累计，最后一次请求可能超出预算。历史报告过期不会重置累计金额。
- `replay(conversationId, reviewId, claimId)` 在原代码指纹上重放行为探针，无需模型。检查点过期后仍可查看报告。
- `setDisputed(conversationId, reviewId, claimId, disputed)` 对已结束且有直接反证的声明设置或撤销本地误判标记，返回更新后的状态。`disputedAt` 保存标记时间。原判、证据和用量不变，已标记项从待处理计数、草稿与后续自动复测中排除。不会外发反馈。
- 「生成更正草稿」仅要求按已有记录更正表述。回复未提及的需求可以生成核对草稿。这些操作不会自动发送，也不要求重放历史命令。
- 「生成修复指令」追加草稿。保持自动核验开启，在原会话分支发送带复测标记的草稿，客户端会在下一份对应的封存快照上复测已绑定的行为用例，更新原声明的 `recheck`，保留原判定。命令回执不会作为脚本重新执行。

## 导入已有 Pi CLI 历史

```ts
const history = await window.pi.sessions.history({
  // project: "/absolute/project", // 可选，省略显示全部项目。
  // sessionDir: "/absolute/cli-session-dir", // 可选，自定义 CLI --session-dir。
});
const selected = history.sessions[0];
const imported = await window.pi.sessions.importHistory({ token: selected.token, activate: true });
```

发现范围为当前 Pi 配置目录下的 `sessions/`，以及 Pi 会话目录配置；结果含 `roots / sessions / skipped / truncated`。会话项提供源路径、项目、标题、时间、消息／条目／分支数量、模型和已导入 ID。`project` 用于过滤来源项目。发现和解析不加载项目扩展、不读取密钥、不调用模型。

导入只接受本次进程发现后签发的 token，不接受原始文件路径。源文件发现后变化时必须重新发现；重启后 token 失效。符号链接、越界、超限或格式错误文件会被拒绝或列入 `skipped`。导入保留完整树、标签和压缩条目，旧版格式在内存迁移后生成新副本；原 CLI 文件内容和修改时间保持不变。

相同源路径与内容跨重启去重；源内容改变后可导入为另一独立版本。`importHistory` 返回 `{ conversationId, sessionFile, project, title, sourceSessionId, alreadyImported, conversation, snapshot }`。导入副本可继续编码，源项目目录不存在时以存档方式查看。应用不会自动导入或上传任何历史。

## 后台任务

```ts
const stopPiEvents = window.pi.onEvent(({ conversationId, event }) => {
  // 用 conversationId 分发到每个会话自己的消息 reducer 和审批队列。
});
const stopTaskEvents = window.pi.tasks.onEvent(({ task }) => {
  // 用 task.id 更新任务列表，按 revision 丢弃较旧状态。
});

const task = await window.pi.tasks.start({
  project: "/absolute/path/to/repository",
  message: "检查并修复测试失败",
  title: "修复测试",
  isolation: "worktree", // 默认值；要求仓库有已提交的 HEAD。
  // baseRef: "HEAD",
  // model: { provider: "desktop-deepseek", id: "deepseek-flash" },
  // thinkingLevel: "high",
});
const snapshot = await window.pi.tasks.snapshot(task.id);
```

`task.id` 与 `task.conversationId` 相同。`project` 是原项目，`workingDirectory` 是实际执行目录，`worktreeId` 标识隔离目录。源项目为子目录时，执行目录保持它在 Git 仓库内的相对位置。

只读或计划模式下，任务窗口为手动 Pi 任务选择 `isolation: "shared"` 并请求 `permissionMode: "read"`。IPC 仅接受收紧权限的 `read` 值。后端独立检查启动时的会话限制，并将只读约束保留在任务上。切换前台会话不会放宽已启动任务的权限。

`start()` 返回已登记的任务，不等待模型生成完成。状态为 `queued / running / waiting_for_input / completed / failed / cancelled / interrupted`；`revision` 单调递增。默认最多同时运行四个后台任务，超出后排队。`waiting_for_input` 占用并发名额。

`Snapshot.turn` 和回合事件携带 `id / active / runningShells`。后台 Bash 的 `MonitorRecord.ownerRunId` 标记启动它的回合。前台回复结束后，仍可用 `pi.tasks.stopCurrentTurn(conversationId, runId)` 停止同一轮的本机后台命令。回合 ID 已变时请求会失败，旧轮命令仍可在任务抽屉单独停止。

后台 Bash 接受 `timeout`（秒）。省略时使用 24 小时上限。启动回执提供作业 ID 和运行状态，验收等到同一作业的最终退出结果。手动停止的结果写入会话记录，无需额外调用模型。界面使用 `pi.monitors.list` 和 `pi.monitors.onEvent` 刷新本机后台命令和检查状态。

「全部放行」模式下，客户端可识别的前台 Kaggle 写操作遵循显式权限规则，无匹配的确认或拒绝规则时直接执行。默认询问模式下，这类写操作需要单次确认，内置命令栏使用原生确认窗口。纯状态查询和受控后台 Bash 或命令监听中会拒绝这类写操作。识别覆盖支持的命令形态，任意脚本仍由原有工具规则和沙箱约束。

在「工具与权限」的「权限规则」页可打开项目级本机推理拦截。设置随项目保存，适用于 Pi 的模型 Bash、直接命令、后台 Shell 和命令 Monitor。匹配范围包括常见推理入口和已识别的评测脚本。

在任务抽屉的「远端任务」页，可用 Notebook 的 `owner/slug` 和版本号，或比赛的 slug 和提交编号，跟踪已发起的 Kaggle 作业。Pi 用 Kaggle 只读接口更新状态，重启后继续追踪。使用 Kaggle 标准环境变量或用户配置认证，也可以在添加时明确选择项目的 `.secrets/kaggle_token`。查询失败保留最近一次确认的状态。`TaskList` 只返回当前会话的已缓存远端状态。移除跟踪只清理本地记录。新版 Notebook 配置可在此页选择本地 `kernel-metadata.json` 检查加速器、网络和已声明资源。

「更多工具」和命令面板的「打开 Kaggle Notebook」使用独立登录配置。前台会话的模型可调用 `KaggleComputerUse(action="inspect")` 读取其已打开的 Notebook 中可见的运行状态和输出。`run_all` 会显示单次确认，用户确认后才点击当前 Notebook 唯一可用的 Run All 控件。只读、Plan、静默拒绝模式以及纯进度查询回合拒绝运行。该工具只接受操作名称。用户也可选中文字，通过右键菜单预览并加入原会话草稿。

启用命令沙箱时，内置文件工具也会在权限规则之前检查工作区边界和敏感凭据路径。文件工具只能写入当前工作区及通过 `/add-dir` 附加的目录。搜索结果会隐藏受保护的凭据文件。Bash 与 Monitor 继续由 Seatbelt 执行命令级隔离。

同一工作目录或相互包含的目录不会并发执行写任务。`isolation: "shared"` 直接使用原目录，同目录后台任务按顺序运行；前台在该目录有写任务时，新提示会被拒绝。普通非 Git 项目可显式使用 `shared`。

新 Worktree 从选定的已提交基准创建，不复制原项目的未提交修改。也可以复用先前创建的托管目录：

```ts
const tree = await window.pi.worktrees.create({ project: "/absolute/repo", baseRef: "HEAD" });
const task = await window.pi.tasks.start({ worktreeId: tree.id, message: "分析这个独立分支" });
```

已有 Worktree 不能重新指定 `baseRef`，也不能搭配另一源仓库。新建隔离目录不改变原工作树或索引。

### 指定会话、审批和取消

```ts
await window.pi.tasks.command(task.id, { type: "steer", message: "先修复最小复现" });
await window.pi.tasks.respond(task.id, {
  type: "extension_ui_response",
  id: request.id,
  confirmed: true,
});
await window.pi.tasks.cancel(task.id);
```

审批事件仍来自 `pi.onEvent`，必须同时保留 `conversationId` 和请求 `id`。错误会话的审批会拒绝。`tasks.snapshot(id)` 不改变当前前台会话，包含该会话自己的 `pendingUI`，供页面重载后恢复审批。

继续一个任务（结束后的下一轮，或给运行中的任务补充说明）：

```ts
const sent = await window.pi.tasks.send({ taskId: task.id, message: "再补一个边界测试", notifyParent: false });
// sent.status: "resumed"（已结束的任务带完整历史开始下一轮）| "delivered_to_running_agent"
await window.pi.tasks.viewing(task.id, true); // 详情打开时上报；关闭时传 false
```

`tasks.send` 走任务状态机：`turn + 1`、重新排队、用量按轮统计。模型委派的子 Agent 默认不把用户这一轮的结果交给父会话，`notifyParent: true` 才交付。在已结束子 Agent 自己的会话里直接发送消息也会转为 `tasks.send`。已结束且无人查看的子 Agent 进程会在空闲 60 秒后被回收，下次发送时透明重启；`tasks.viewing` 上报的会话不回收。

`tasks.command` 采用现有桌面 RPC 白名单，支持提示、引导、follow-up、停止、模型／思考选择和查询等；不会开放任意切换会话路径或原始 RPC 会话替换。文件、Git 状态和差异接口均以该任务执行目录为边界。

Pi 任务收到停止请求后，列表与事件以临时字段 `cancelState` 标明进度，`stopping` 表示正在停止，`retry` 表示停止失败、可重新尝试。此时保留原任务状态，隐藏并拒绝迟到的审批，重复停止共享同一次中止操作。在运行时和结算确认之前不发布 `cancelled`。停止失败时允许重试。恢复文件前，应等会话不再执行；后端会再次检查。应用重启后未完成任务标记为 `interrupted`，不会自动重复发送提示或消耗模型额度；之后可用 `tasks.send`（模型侧为 SendMessage）显式继续。前端重新调用 `tasks.list()` 恢复列表。

## 评审、浏览器验证和代码分析

工作区面板的「本轮改动」用会话消息关联的检查点读取差异。缺少该关联时，可以切换到「整个工作区」，查看该会话目录里的全部未提交改动。逐行意见绑定文件、原文件或新文件行号及差异版本，发送前会重新确认版本。合并发送时单独向当前会话提交评审消息，输入框已有草稿继续保存在原处。

Pi 的 Bash 退出码由工具结构化结果写入会话消息的 `details.exitCode`，旧记录仍可显示工具报告的成功或失败。客户端对照后续编辑和可能写入项目的命令标记检查是否过期。「在终端重跑」将命令放入终端输入框，等待用户执行。

Pi 内置 Agent 每次模型调用使用 24 KiB 的工具正文预算。超出预算的工具文本在消息中保留简短预览。模型可通过 `ReadToolOutput` 分页回读当前分支中仍有权限查看的记录。用户可以在对应工具卡片点「查看完整输出」，它通过 `pi.readToolOutput(conversationId, id, offset?)` 读取本机会话归档。单份记录最多保留 8 MiB，容量不足时旧记录会过期，客户端会标记只保留了部分内容的记录。

每个新目标都分配独立的 `goalId`，按子任务 ID 和执行轮次记录委派关系。同一会话中途插入的其他任务不计入 `goal.spentUsd`，也不能完成该目标。子任务耗尽目标额度时保留回执，阻止自动续跑。目标上限与会话上限分别生效，`--max-cost .01` 等同于 `--max-cost 0.01`。参数缺失、值无效或重复指定会报错。最后一次已发出的请求返回完成标记并触及上限时，`status` 为 `achieved`，`costLimitReached` 为真。

目标模式只采纳当前目标、本轮请求收到的完整助手正文。输入被拦截、输出截断、空回复或无法确认已设置的目标费用上限时停止续跑。前端收到 `goal_stopped` 后更新对应会话，具体原因见 `goal.stopReason`。被拦截的后台任务不会沿用上轮结果。

目标结束或被替换时，主进程立即撤销该目标下各个 Pi 子任务轮次的请求授权，再异步中止运行。旧目标的回执不会计入新目标。用户自行恢复同一子任务会开启新轮次，不受旧目标影响。

当 Pi 隐藏了达到输出上限的回复且本轮没有后继回复时，客户端只在展示层恢复可见正文，保留手动继续入口。若后续重试成功，只补计之前尝试的用量。已产生文件改动的截断回合会记录跳过核验的原因。

新版质量鉴定在 `steps.comparison` 记录协议版本和按用户消息编号的需求对照。后续替换的要求可用 `supersededBy` 指向更新消息。模型按维度报告观察，宿主根据观察类型、需求来源、证据与代码引用形成判定。否定核心行为需要预期原文与具体差异，提出替代方案须同时说明改法、契约和代价。单独的旧版布尔值不能触发新评级。既有历史记录保留原判。

满足条件时，`steps.objective.challenge` 记录测试区分能力。在另一份临时副本中换回最多八个已修改的 JS/TS 实现文件，保留现有测试和工作区其余源文件，再运行一次项目测试。仅支持已通过测试、类型检查和 lint，且使用可识别的直接测试命令的受信任项目。两次记录可比、旧实现产生断言失败时记为 `detected`，换回后仍通过为 `survived`，其他情况为 `inconclusive`。该对照只影响最高等级，不额外请求模型。纯新增、删除、非 JS/TS 改动和不可比较的环境可能缺少最高等级所需证据。项目依赖仍从本地安装目录复制，不能证明外部环境完全一致。

开启圣杯祈愿后，由用户手动发起「质量鉴定」。关闭时 `pi.grail.state` 返回 `readiness: "disabled"`，保留累计用量，不比较工作区或启动新鉴定。已有鉴定会收到取消信号。盲解与对照共用一次预算预留，每个阶段重新检查可用额度。报告绑定发起会话、愿望编号与鉴定 ID。只有带有效改动行引用的结论才能参与评分，取消或发布失败时保留本次已收到的用量。未封存需求的首个检查点独立保留，遇到基线缺失或原始分支不匹配时无法完整鉴定。只有项目信任已确认且系统沙箱可用时，才在隔离快照上执行客观检查。顶栏下方的鉴定历史可查看原文、版本和结论。封存后历史成绩与当前需求分开显示。「查看鉴定快照」列出检查点、源码指纹和 Git HEAD。「客观检查」逐项显示实际命令、退出码、测试数量和未执行的原因，可展开查看保留的输出。报告通过现有 `pi.grail.state` 和 `pi.grail.onEvent` 提供。报告发布或封存期间，跨版本的状态读取会重新读取本地状态。页面按会话、祈愿和鉴定 ID 处理事件。盲解和对照结果各自校验 JSON、必填字段与引用，无法核验时给出原因并保留已收到的用量，不为格式错误自动发起额外请求。

计划审批使用本会话成功提交的计划，或用户显式选用的计划草稿。批准前读取文件确认基准版本，保存后检查执行权限和文件内容，然后把已批准的正文随执行请求发给 Pi。

`pi.pullRequest(conversationId, number?)` 使用 `gh` 读取 PR 和 CI 状态。 `pi.createDraftPullRequest(conversationId, { branch, title, body, base? })` 在用户提交表单后从已推送的当前分支创建草稿 PR。

`pi.checkPreview(url, mobile)` 在隔离的 Chromium 会话中访问回环地址并返回 HTTP 状态、标题、耗时和浏览器错误。验证窗口允许同源的 GET、HEAD 和 OPTIONS 请求。

`pi.inspectCode(conversationId, path, { line, column }?)` 在已信任项目启动适配的本地语言服务器。返回的行列从 1 开始，定义只能跳转到项目内文件。 `pi.writeMemoryFile("本机项目记忆", content)` 写入应用数据区，正文上限 24 KiB。项目规则和本机项目记忆会进入受信任项目的模型上下文。

新建规则使用 `pi.createMemoryRule(relativePath, content, conversationId)`。仅允许项目内的 `.claude/rules/*.md` 或 `.pi/rules/*.md` 规则路径，支持中文文件名。后端以独占方式创建，重名时拒绝写入。编辑已有文件使用 `pi.writeMemoryFile(relativePath, content, conversationId?)`，该接口可以替换目标内容。`pi.contextReport(conversationId?)`、`pi.readMemory(conversationId?)` 和 `pi.deleteMemoryRule(relativePath, conversationId?)` 也支持指定会话。编辑器传入打开时的会话 ID，避免切换项目后误写其他目录。

受信任项目中，文件引用和文件工具按目标路径发现子目录的 `AGENTS.md`、`AGENTS.override.md`、`CLAUDE.md` 及本地规则。命中的规则文件须符合当前会话的读取权限。结构化文件工具首次直接写入时，如果当前模型请求尚未看到对应规则，工具会返回规则并要求模型按规则重试。

## Git 检查点

可写模式下，新一轮 Pi 提示和直接 RPC `bash` 命令会在 Git 项目自动创建、封存检查点。同一轮运行中的引导／follow-up 共用该轮检查点。只读和 Plan 会话跳过自动检查点。PTY 的交互输入可以配合手动检查点。

```ts
const checkpoint = await window.pi.git.begin({ conversationId: task.conversationId, label: "手动调整前" });
// 执行用户明确要求的手动修改，或使用 PTY。
await window.pi.git.finish({ checkpointId: checkpoint.id, conversationId: task.conversationId });

const points = await window.pi.git.list(task.conversationId);
const changes = await window.pi.git.diff({ checkpointId: checkpoint.id, conversationId: task.conversationId });
const result = await window.pi.git.restore({
  checkpointId: checkpoint.id,
  conversationId: task.conversationId,
  paths: ["src/example.ts"], // 省略表示恢复全部变化路径。
});
```

`conversationId` 可省略，此时使用当前前台会话。`diff` 可另传 `path` 筛选单文件。检查点状态为 `pending / ready / partially-restored / restored`，`changes` 包含新增、修改、删除、类型变化、大小、权限和二进制标记。

预览和恢复只接受属于目标会话的检查点。自动检查点在首条用户消息持久化后记录原生 `userEntryId`，会话可以据此打开准确的检查点。聊天中缺少这个绑定的轮次可从检查点列表浏览。

`restore()` 的正常返回结果包含 `status / checkpoint / restored / skipped / conflicts`。`status` 为 `restored / unchanged / conflict / partial`。冲突应展示给用户，不应当作网络失败盲目重试。

恢复规则：

- 保存并恢复工作文件，Git 索引和 HEAD 保持不变；用户原先未提交的修改属于恢复基线。
- 覆盖跟踪文件及未忽略的未跟踪文件，跳过 `.git` 和忽略文件。超出单文件或总容量限制的文件会从可恢复列表排除，检查点的 `excludedFiles` 字段提供数量，回滚面板显示此限制。
- 当前内容、类型、可执行权限必须仍匹配检查点的结束状态；已等于开始状态则跳过。
- 先检查整批路径、HEAD、目录结构及内容完整性。后续外部编辑或符号链接逃逸会产生冲突。
- 跨文件恢复不是操作系统事务；执行期间发生新冲突时停止并返回 `partial` 和已恢复路径。
- 有 Pi 任务执行或该项目有未关闭 PTY 时，恢复被拒绝。只读模式也禁止恢复。
- 单文件上限 64 MB、单次捕获总内容上限 512 MB、路径上限 50,000；超限明确失败。

检查点记录开始到结束期间整个工作树的变化，可能包括外部程序同期修改，不能将它标成“仅 Agent 修改”。恢复前应提供差异审核。`pending` 必须先封存后才能恢复。

单个工作区文件可以调用 `pi.gitDiscardPreview({ conversationId, path, kind })` 取得预览版本。界面显示影响范围并获得确认后，将该版本作为 `expectedVersion` 传给 `pi.gitDiscard`。文件或暂存版本变化时应重新预览。未跟踪文件移到废纸篓，已跟踪文件恢复为暂存版本，并返回一份单文件撤销检查点。

在 Git 仓库的子目录打开工作区时，拟定说明和提交都要求暂存内容位于该工作区。拟定期间暂存区发生变化时，应重新生成说明。

## PTY 终端

```ts
const stopTerminalEvents = window.pi.terminals.onEvent((event) => {
  if (event.type === "terminal_data") {
    // 按 terminalId 路由，按 sequence 去重，再交给终端模拟器。
  }
});
const terminal = await window.pi.terminals.create({
  conversationId: task.conversationId,
  cols: 100,
  rows: 30,
});
await window.pi.terminals.write(terminal.id, "pwd\r");
await window.pi.terminals.resize(terminal.id, 120, 40);
await window.pi.terminals.write(terminal.id, "\u0003"); // Ctrl-C
const replay = await window.pi.terminals.replay(terminal.id, 0);
await window.pi.terminals.close(terminal.id);
```

创建参数也可以省略，默认绑定当前会话。`project` 不允许渲染进程指定，后端从会话解析；可选 `shell` 必须是本机可执行的绝对路径。

终端为 `forkpty` 创建的真实终端，支持持续 Shell、标准输入、前台作业信号与 `stty` 尺寸。输出来自 `terminal_data`，退出来自 `terminal_exit`。创建前先订阅事件，创建后再 `replay` 补齐初始输出并按序号去重。

`replay` 返回 `terminal / chunks / earliestSequence / nextSequence / truncated`。默认保留最近 1 MB／2048 块及 64 个已退出终端；历史被截断时应提示。终端状态为 `starting / running / closing / exited`。

单次输入上限 1 MB，总待发送队列上限 4 MB。调用方应等待 `write()`，超限会返回背压错误；不要无限重发。数据可包含 NUL、Ctrl-C 等控制字符。

只读模式禁止创建和输入；切换只读会关闭已有 PTY。关闭应用会清理终端及其前后台子进程；终端清理完成后才发退出事件。PTY 输出不自动进入模型上下文。

回放只在本次应用进程内保留，页面重载可恢复，应用退出不会维持终端进程。本轮已验收 macOS；Linux 源码可构建但未实机验收，Windows ConPTY 尚未实现。

## 工作流的任务目录

模型同步调用 `WorkflowRun` 时，等待中的父会话让出当前目录，供可写的 `shared` 步骤使用。取消这次调用会停止关联的工作流。通过界面启动的工作流和显式后台调用仍遵循共享目录的任务互斥。

Git 项目中的默认可写步骤在同一串行流程中复用 Worktree，后续步骤可以读取上一步的未提交修改。`phase` 和 `pipeline` 保持当前目录作用域，`parallel` 的回调分支各有独立作用域。显式指定 `shared` 的步骤使用父会话目录。`agent()` 返回 `workingDirectory`，使用 Worktree 时也返回 `worktreeId`。

## Worktree 审核、合并和清理

```ts
const trees = await window.pi.worktrees.list();
const result = await window.pi.worktrees.merge(task.worktreeId!);
if (result.status === "blocked") {
  // 显示 reason，由用户处理提交、分叉或目标目录状态。
}
const removed = await window.pi.worktrees.remove(task.worktreeId!, { preserveIgnored: true });
// removed.branchRetained 为 true 时，提示未合入分支仍保留。
```

只管理本应用创建的 Worktree。`merge` 固定合并到创建时记录的源目录／目标分支，仅接受干净的已提交工作树和快进；分叉、目标分支漂移、活动任务、活动终端、忽略文件覆盖风险均会阻止。它不隐式提交或推送。

`create` 默认基于本地 `HEAD`。需要其他提交时可显式指定 `baseRef`。活动任务、终端及未提交或未跟踪的普通文件会阻止清理。界面确认清理后可用 `preserveIgnored` 将忽略文件移到私有保留目录，位置通过 `retainedIgnoredPath` 返回。模型工具维持默认检查。未合入的已提交分支会保留，只读模式禁止创建、删除和合并。

清理隔离目录后，`tasks.snapshot(id)` 仍可读取持久化消息，返回 `archived: true`；检查点列表与差异也保留。前端应禁用继续执行和文件操作。恢复文件和继续任务要求实际工作目录存在。

## 构建与验证

所有命令在本仓库根目录执行：

```sh
npm ci --ignore-scripts
npm run build
npm run check
node --test test/*.test.ts
```

Pi 引擎来自精确锁定的 `@earendil-works/pi-coding-agent@1.10.0` 与 `@earendil-works/pi-ai@1.10.0`，构建从已安装的 npm 包组装运行时，无需额外构建上游仓库。`package-lock.json` 记录解析结果和发布包 integrity；升级步骤见 [UPSTREAM.md](../UPSTREAM.md)。

`npm run build:backend` 只编译后端、preload、权限／导航扩展、会话读取辅助程序和原生 PTY helper，保留已有 UI 构建产物。首次构建使用完整的 `npm run build`。

本机开发构建需要 Node.js 22.19.0 或更新版本、Git 和 C 编译器；最终应用携带 Node 运行时与已编译 helper。独立测试使用临时仓库、真实 Pi 进程与本地脚本化模型，不读取真实密钥或调用付费 API。

macOS 的 `npm run verify:release` 会在类型检查和打包后运行全量测试，再用打包后的 Electron 应用验证真实交互和用量一致性。CI 与本地 `release:local` 共用这套检查。只有 `release:local` 在通过后继续安装。

首次开发启动前执行 `node node_modules/electron/install.js`，再运行 `npm run start`。`npm run package`／`npm run dist:mac` 由 electron-builder 自行下载打包使用的 Electron 运行时。

打包 macOS 应用后，可执行 `node scripts/verify-engine-enhancements.mjs --screenshots` 来验证跨目录规则、长日志回读和质量鉴定。验证使用临时 Git 项目和本地脚本化模型。

`test/packaged-backend-smoke.ts` 可用 esbuild 打包为独立脚本，再由目标 `.app/Contents/MacOS/Pi Desktop` 以 `ELECTRON_RUN_AS_NODE=1` 执行。参数依次为目标 `Contents/Resources` 和 `test/fixtures/faux-provider.js` 的绝对路径。已从 `/tmp` 验收打包后的两路 Pi 运行时、自动检查点与恢复、Worktree 清理后存档读取，以及包内原生 PTY，未启动或修改前端。

`test/packaged-session-smoke.ts` 使用同样的参数和执行方式，另已从 `/tmp` 验证包内的分支、克隆、树查询、私有原生导航扩展、所选分支重启恢复与 CLI 历史导入。两类验收仅使用临时数据和本地 faux 模型。

## 工具控制与主动委派补充

新增 `window.pi.tools`、`window.pi.permissions` 和 `window.pi.tasks.result`；真实模型工具 Agent、TaskOutput/Stop/List 及 Worktree 工具已接入。完整参数、权限规则、热更新语义、父子事件路由和前端卡片约定见 [tools-and-delegation.md](tools-and-delegation.md)。前端页面没有随本次后端接入修改。

本机外部执行器另见 [local-external-agents.md](local-external-agents.md)。外部 Agent 的审批和事件使用独立命名空间，不能用 Pi tasks.respond/snapshot 代替；主模型使用 Agent 的 executor 和 SendMessage（兼容别名 AgentSend）持续协作。`pi.terminals.ssh(conversationId, host, startPi)` 启动 SSH 终端，使用系统 OpenSSH 配置和远端安装的 Pi。SSH 终端拥有独立的回放与生命周期。
