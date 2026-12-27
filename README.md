# Pi Desktop

Pi Desktop 是面向 macOS 的代码助手，通过 Pi RPC 引擎在本地项目中读取代码、执行命令和修改文件。侧栏可以切换项目与会话，主窗口用于编写任务、查看工具执行过程、处理审批和审查本轮改动。

打开项目后，可从新会话的建议开始，也可直接输入任务。输入区支持 `@` 引用文件、`/` 命令和技能检索。选好模型、思考强度和权限后，按 Enter 发送。代码差异与文件可并排查看，窗口较窄时可在全宽审查和聊天之间切换。

这是独立客户端源码仓库。Pi 引擎通过精确版本的 npm 依赖集成，当前固定为 `1.10.0`；依赖版本与发布包完整性记录在 `package-lock.json`。上游来源及升级流程见 [UPSTREAM.md](UPSTREAM.md)，许可与归属见 [NOTICE.md](NOTICE.md) 和 [LICENSE](LICENSE)。

## UI 2.0 使用指南

- **项目与会话** 侧栏优先显示当前项目。其他没有未归档会话的目录收在「其他项目」中，归档会话仍可从「已归档」打开。点击文件夹旁的箭头收起会话，点击文件夹名切换项目。选择「本项目」可专注于当前目录，选择「全部」可恢复项目列表。
- **编写任务** 点击输入框左下角的「＋」添加附件、引用项目文件或查找技能。「＋ → 编排档位」可切换标准、多路并行和外部协作。模型和思考强度在同一组，旁边是权限模式与沙箱。按 Shift+Tab 可切换权限模式。
- **执行与审批** 输入框上沿显示当前进度和用时。审批卡展开时，点击「执行记录」可核对已执行的步骤。连续查询同一后台命令时，收起的摘要显示查询次数和结果，展开后可查看原始回执。
- **审查结果** 点击步骤摘要查看执行记录，点击文件行展开改动，点击检查结果查看命令与退出码。展开回复时间旁的箭头可查看本轮模型和用量。审查与回滚入口保留在有变更的回复末尾。
- **工作区** 在宽屏下终端停靠在对话右侧。打开其他工作面板或缩窄窗口后，终端改在下方显示。拖动分隔线调整大小，双击恢复默认值。
- **设置** 「设置 → 项目工具与扩展」可管理 Agent、MCP、技能和项目规则。搜索设置项也能直接找到这些入口。「更多工具 → 扩展与集成」可打开本地预览和 Kaggle。代码质量评审在「设置 → 模型路由与评审」中按需开启。
- **权限与退出** 「设置 → 权限与外观 → 管理权限规则」可直接打开规则页。「更多工具 → 工具与权限」可以按中文说明搜索并展开工具详情。新规则默认询问，添加允许规则会再次显示作用域和匹配条件。退出时若有未保存的设置、Agent、MCP、Skill 等编辑或活跃任务，选「取消」可继续编辑或等待。确认放弃后不会自动保存草稿。

## 客户端截图

正式 Electron 客户端的实际运行界面。截图使用本地演示模型和临时示例项目，展示真实 Pi 文件／命令工具、会话和 Git 差异。

![Pi Desktop 新会话与任务建议（本地演示模型）](docs/screenshots/client-welcome.png)

<details>
<summary>任务结果、代码差异与圣杯主题</summary>

![Pi Desktop 浅色界面中的工具调用与编码结果（本地演示模型）](docs/screenshots/client-light.png)

![Pi Desktop 深色界面中的代码差异审查（本地演示模型）](docs/screenshots/client-dark.png)

![Pi Desktop 圣杯主题（本地演示模型）](docs/screenshots/client-grail.png)

</details>

## 启动与打包

开发环境需要 Node.js **22.19.0 或更新版本**、npm、Git 和 C 编译器。macOS 可使用 Xcode Command Line Tools 提供的编译器。测试直接运行 TypeScript 源码，类型检查使用仓库锁定的 TypeScript 与 Node 类型包。

在本仓库根目录安装并构建：

```sh
npm ci --ignore-scripts
npm run build
```

构建直接使用已安装 Pi npm 包中的运行时，不需要另行克隆或构建 Pi 核心。`--ignore-scripts` 会跳过 Electron 的安装脚本，首次开发启动前须显式下载 Electron 平台运行时：

```sh
node node_modules/electron/install.js
npm run start
```

生成可运行的应用目录或 macOS ZIP：

```sh
npm run package
npm run dist:mac
```

打包时 electron-builder 会自行下载配置指定的 Electron 运行时，不要求先执行开发启动用的下载步骤。macOS Apple Silicon 的应用目录输出为 `release/desktop/mac-arm64/Pi Desktop.app`；应用内置 Electron 的 Node 运行时与 Pi RPC bundle，最终用户不需要安装 Node、编译器或 Pi。打包配置见 `desktop-builder.json`。日常构建使用未签名的开发包，发行包可运行 `npm run dist:mac:signed`。签名发行需要 Developer ID Application 证书和 Apple 公证凭据，凭据通过环境变量提供。Windows 构建跳过 POSIX PTY，Windows 客户端使用单次命令面板。 [electron-builder 签名文档](https://www.electron.build/v26/docs/features/code-signing/)

## 模型配置

默认读取 Pi 标准目录 `~/.pi/agent`，包括已有模型、认证、设置和扩展。若设置了 `PI_CODING_AGENT_DIR`，则读取该目录。可在客户端设置中指定其他配置目录。

### 用 ChatGPT 订阅进行普通对话

打开「设置 → 连接与模型 → ChatGPT 订阅」。客户端会检查本机 Codex CLI 的登录状态。若尚未登录，点「登录 ChatGPT」并在浏览器完成授权。已使用 API Key 登录 Codex 的用户请注意，这一步会改变本机 Codex 的登录方式。选好订阅模型后点「连接并使用」，它会成为当前普通会话和新会话的默认模型。也可以在输入框下方切换带有「订阅」标记的模型。无需启用 Multi。

- 需要支持隔离执行和结构化输出的 Codex CLI。可选模型、思考强度、剩余额度和重置时间取自本机 Codex 返回的信息。「刷新状态」不发送会话内容。没有用量信息时，客户端不会推算剩余额度。
- 登录凭据由 Codex 管理。桌面端保留模型清单和选择，断开订阅不会注销 Codex。桌面端按需读取登录和额度信息，各会话共享 5 分钟缓存，不在后台轮询。手动刷新会更新缓存，订阅调用失败会使缓存失效。若 Codex 明确报告普通额度不可用则停止。订阅请求失败时，普通会话不会通过智能路由、失败升级或备用模型切换到计费 API。单独配置的子 Agent、评审和 Multi 仍按各自的连接执行。
- 支持文本、代码和 Pi 工具。每一步把系统指令、工具声明和有长度限制的对话上下文送给 Codex，收到完整结果后显示回复或交给 Pi 按原有权限执行工具。暂不支持图片和逐字输出。订阅消耗计入 Token 统计，美元估算不含订阅用量。

### 订阅模型的上下文

在「设置 → 连接与模型 → ChatGPT 订阅」查看所选模型的默认容量和可用上下文。Pi 优先读取 Codex 返回的模型目录，缺少窗口时仅按完整模型 ID 匹配当前 Codex 主目录的 `models_cache.json`。旧连接重启引擎后也会补读本地目录。若两处都未提供容量，则标记 128,000 Token 为保守估值。刷新状态后点「设为默认并使用」可重新应用模型信息。

- 目录提供可用比例时，Pi 将默认容量乘以该比例并向下取整。例如 500,000 × 95% 得到 475,000 Token。可在目录允许的范围内选择 272K、500K 或 872K，并点击「设为默认并使用」。选择带「默认」的选项可恢复目录值。设置按模型保存，只用于 Pi 发起的订阅请求，不修改 Codex 配置。目录缩小或不再提供上限时，不再使用失效的自选值。
- 输入 `/context` 查看当前使用量、可用余量和自动压缩阈值。开启自动压缩后，Pi 从可用窗口中扣除实际预留量。若预留 16,384 Token，872K 且可用比例为 95% 的模型可用 828,400 Token，超过 812,016 Token 时触发容量压缩。输入框右下角显示订阅窗口，点击可查看可用量。工具和规则的本地估算独立显示。
- 上下文、每周订阅额度与本地会话限额分别计算。Pi 交给 Codex 的单次文本另受 1,048,576 个 Unicode 字符限制，包括指令、工具和序列化历史。超过时优先缩短长工具输出，再精简早期轮次，并在转交内容中标注省略。原始会话仍保留。必要内容仍超出限制时会提示拆分请求。

### 按模型限额和订阅折算

选择订阅模型后，侧栏左下角显示账号剩余额度、本会话订阅 Token 和 API 等值。收起侧栏后，摘要移至输入框上方。点击摘要或输入 `/stats`，可查看账号各时间窗的已用比例、剩余比例和重置时间。手动点击「刷新额度和用量」可立即更新。账号额度包含其他客户端的活动，无法精确分摊到单个会话。

明细表分别展示本次任务、当前会话、今天、本周和本月的订阅 Token、API 等值及计费估算。本次任务统计当前分支最后一条用户消息之后主模型的直接调用。日、周、月按本机日历汇总所有本地会话，周一开始，独立于账号额度重置周期。范围互相重叠，不能相加。「全部用量 · 30 天」保留原有的按日、按模型统计。

在「设置 → 预算与通知 → 按模型设置会话限额」选择模型，分别设置 Token 和美元上限。留空表示不限。每个主会话分别累计，子任务、侧问和独立评审使用相同模型时共用额度。切换模型或重启不会清零。限额从本版本开始按收到的用量记录计数，历史统计仍可在 `/stats` 查看。已发出和并行中的请求可能超出上限。

- 模型返回用量后更新本地计数。达到任一上限后，拦截后续请求。没有额外的逐笔远端额度查询。
- API 模型按 Pi 返回的费用估算。ChatGPT 订阅使用同名 OpenAI 模型的内置报价，或在限额面板填入输入、缓存读取和输出单价（美元 / 百万 Token）。折算额等于各类 Token 数分别乘以单价，求和后除以一百万。缓存读取已从普通输入中扣除。
- 订阅折算只用于对比和订阅模型的限额。它不会计入会话费用或 API 账单。报价变更会按新价格重算折算额。缺少报价时仍可设置 Token 限额。可在状态栏、`/cost` 和近 30 天的 `/stats` 查看。

### 使用 API Key

在「连接与模型 → API Key」选择 DeepSeek、Anthropic、OpenAI、Google 或 OpenRouter，填写 API Key 后保存即可。客户端已内置官方地址、接口协议、推荐模型和模型能力参数；模型下拉列表也可直接选择其他内置模型，不需要手输模型 ID。不要将密钥发送到聊天中。

DeepSeek 默认使用 `deepseek-flash`，并提供 `deepseek-v4-pro`；模型与能力来自此版本 Pi 的内置目录。保存服务商后，聊天区的模型选择器会显示其全部内置模型，切换后可恢复。

第三方中转或自建服务请展开“高级设置”，使用自定义接口并按服务商说明填写模型 ID、基础地址和协议。可选择 Anthropic Messages、OpenAI Responses、OpenAI Chat Completions 或 Google Gemini。API 地址不包含具体请求路径、密钥或查询参数；兼容 OpenAI 的中转接口通常选择 Chat Completions，地址是否包含 `/v1` 以服务商说明为准。已有自定义连接会保留，切回官方预设需主动选择。

“测试连接”可在保存前验证密钥和所选模型。测试通过独立 Pi 进程发送一条最小请求，不加载项目文件、上下文、工具或第三方扩展，不写入当前会话；请求可能计入模型用量。保存的连接会用于当前会话和新会话，已有会话恢复其原来的模型。未修改的密钥留空即可保留。

客户端内新增的密钥通过 Electron `safeStorage` 加密保存。客户端自定义连接注册为独立的 `desktop-<provider>`，不会覆盖 Pi 的原有 `auth.json`、`models.json` 或登录状态。密钥不会返回渲染进程，也不放在进程启动参数中。其他已有的订阅或 OAuth 登录可通过原有 Pi 配置复用。

## 已接入

以下列出界面已有功能与后端能力。检查点审核／恢复、交互 PTY、后台任务／外部执行器／Worktree、工具与权限规则、项目信任、会话分支／树导航／CLI 历史导入均已接入界面入口与 `window.pi` 接口。

- 新建、切换和重命名会话，重启后可继续上次的工作。置顶、自定义分组和子会话保留在所属项目下。
- 侧栏支持批量删除会话。点击「多选」勾选会话，按住 Shift 点击可连续选择。「全选」只选当前列表中可删除的会话，收起的项目和归档不参与。折叠时会取消其中已选的会话。点击「删除」核对清单，确认后记录移入废纸篓，草稿会清除。按 Esc 可退出多选。
- 真实模型列表、模型切换、支持的思考强度、流式文本、思考过程（`∴ Thought`）与用量/上下文统计。
- Pi 的真实读写文件、多段编辑和命令工具；Claude Code 式无边框工具树、`⎿` 结果摘要、内联红绿 Diff 与代码语法着色。
- 手动确认、接受编辑、跳过确认（危险）和只读模式；接受编辑仅自动允许项目内文件编辑，命令仍按规则询问；权限弹窗支持 Diff/源码预览，单次允许与长期授权分开操作。长期授权需确认范围，可在「更多工具 → 工具与权限」撤销。扩展确认、选择、输入和编辑器对话框。
- 停止任务（含 `Esc` 快捷键）、运行中追加引导消息、直接执行命令、停止命令；`Shift+Tab` 快速切换权限模式与 `↑`/`↓` 历史输入翻阅。
- 发送时按请求编号防重。排队指令按「下一工具步骤」和「本轮结束后」分组。仍由桌面端保管的指令可单独编辑、在组内移动或连同附件撤回。已经交给引擎的指令会锁定。重启后，未确认的队列保持暂停，核对历史后再决定是否发送。
- 长对话只渲染阅读位置附近的内容。搜索和狼人杀卷宗能定位并展开命中的记录。切换会话后，可从上次阅读处继续，后台的新答复会标记未读。
- 「设置 → 模型路由与评审 → 标准档智能模型路由」默认关闭。开启后用本机规则判断新请求的意图，按已有的 Explore、Plan、Review 配置选用模型。先核对各角色的服务商，选中的服务商会收到会话上下文。没有匹配的角色时沿用主模型。
- Pi 等待自动重试时，会显示剩余时间。可单独取消此次等待。已开始的 HTTP 请求和服务商内部重试仍由原有的停止操作处理。命令日志保存失败时会标明只保留了部分输出。
- 实际项目文件查看、Git 分支状态及语法着色的修改差异审核，支持一键插入 `@文件引用`。
- 新会话中的任务建议只填入草稿，确认后再发送。输入区点击「＋ → 引用文件」在光标处插入引用，或在空草稿中打开「快捷指令」。点击「更多工具 → 命令面板」或用 `⌘P` 搜索命令、快捷键或项目文件，输入 `文件名:行号` 可定位代码。
- 设置中用 `⌘F` 搜索并按回车定位，`⌘S` 保存。校验失败时会跳回对应字段。模型列表较长时可输入名称筛选，`Esc` 只关闭当前弹层。
- 文本和图片附件、可检索 Skills 浮层、`@` 文件与 `/` 命令补全、会话 HTML 导出与上下文压缩。
- 工具清单、工具与细粒度权限管理弹窗：支持全局／项目／会话作用域启停、恢复继承以及 `allow / ask / deny` 规则增删。
- MCP 服务器管理（`/mcp`）：读写用户 `~/.pi/agent/mcp.json` 与项目 `.pi/mcp.json`，支持 stdio/HTTP 增删、启停和描述；保存后重启当前项目会话，已启用的 HTTP 服务器可从管理面板打开 OAuth 登录终端，凭据由 Pi 保存。
- 项目信任：打开含 `.pi/settings.json`、`.pi/mcp.json`、`.pi/agents`、`.claude/agents`、`.pi/extensions`、`.pi/skills`、`.pi/prompts`、`.pi/SYSTEM.md` 或祖先 `.agents/skills` 的项目时显示信任横幅与资源清单；未信任时不加载这些项目配置，信任后重启会话生效，顶栏可随时更改。`跳过确认（危险）` 模式有常驻风险提示。
- 回复下方汇总本轮输入、输出和估算费用，包括自动重试前已收到的用量。回复达到输出上限时会提示截断。点击「填入继续请求」只会追加草稿，确认发送后才会继续。
- `/cost`、输入框中的上下文圆环和 `/status` 显示当前会话的累计用量和费用，包括单独发出的侧问、提交说明、圣杯鉴定和狼人核验。`/stats` 汇总近 30 天的本地记录。取消评审或报告轮换后仍保留已收到的用量。费用以模型报价估算，缺少用量或报价时可能低于服务商账单。
- `/btw` 的回答只显示在提问的会话中。关闭卡片会隐藏结果，已发送的请求仍会结算。回复达到输出上限时会提示截断。用量记录不保存侧问正文或暂存区内容。
- [狼人杀](docs/backend-api.md#狼人杀与自动核验piwerewolf)和圣杯祈愿默认关闭。可在「设置 → 模型路由与评审 → 代码质量评测」分别开启。开启狼人杀后，受信任项目中带 Git 检查点的回复可能额外调用模型。点回复下的「本机记录」可查看每次检查的范围、测试数量与退出码。客户端结合标题、列表、表格及改动时点核对原话。只有明确反证才会指认，范围不明时保留待核验。
- 开启狼人杀后，在顶栏选择「狼人杀 → 找狼人」，按回复显示有反证的声明。打开卷宗可定位原话，核对当轮文件、发言模型和证据。「要求与证据对照」列出尚未关联的输入和回执。全称承诺只通过个别样例时保留待核验。报告写错时可生成更正草稿，行为缺陷可生成修复指令。误判可在本机标记或撤销，原始记录会保留。核验设置可调整项目默认开关及会话预算。
- 主对话、子 Agent、手动和自动压缩、独立评审、侧问和提交说明共用会话费用上限。并发请求会预留额度，余额查询返回后、实际发送前复查，结算后释放未用部分。摘要分段生成时，每段调用前检查额度，收到用量就记账。压缩中断或截断时保留原有上下文。已发出的请求仍可能导致超限。
- 点开状态栏的会话统计，展开「最近请求」可查看本次运行中当前会话最近 8 次请求的耗时、首段响应、HTTP 状态、用量、缓存命中率和可用的单次费用估算。中断时没有收到用量会明确提示。子任务已产生的用量在结果交付前也计入合计，停止父会话或重启不会清除这笔费用。并发请求的预留额度单列，不计入合计。
- 连续工具调用合并显示。执行时显示当前动作，结束后显示步骤数和耗时。展开后可检查每步的命令与输出。
- 「最近请求」按请求构造时的 JSON 统计系统指令、对话消息和工具定义的字符数，列出工具总数和可识别的核心工具。字符数不能直接换算为 Token，也无法确认服务端实际接收的内容。这里也提示相邻请求中可能未复用的输入量、请求间隔和模型切换。报价可用时估算额外费用，这部分已包含在合计中。`/context` 的会话累计命中率与单次请求均把缓存写入计入输入总量。
- `/goal --max-cost 0.50 --max-turns 5 修复测试` 给本次目标设定美元额度和轮数。目标费用包含所属 Pi 子任务，独立对话不会消耗目标额度。同一轮连续调用前，按本轮已结算的单笔最高费用估算下一笔，剩余额度不足时提前停止，估算值不计入账单。首次请求或费用突增时仍可能超限。超限回复提出的工具操作会被拦截。目标完成、达到上限、手动停止或被新目标替换时，客户端也会停止该目标委派的子任务。用 `/goal` 查看花费及停止原因。最后一笔已完成目标但超支时，两项结果都会显示。
- 取消后台任务后先显示“正在停止”。此时不再接受追加指令或审批，任务停止并完成结算后才显示“已取消”。
- 设置余额底线后，支持余额查询的连接在余额达到底线或无法查询时暂停请求，重试时重新查询。连接测试除外。服务商数据可能延迟，余额底线无法保证严格限额。
- 开启圣杯祈愿后，仍需手动发起鉴定。切换外观不会启用任何评测。圣杯主题下的「请圣杯鉴定」在其他主题称为「质量鉴定」。主任务的命令回执与鉴定器的独立检查分开记录。手动鉴定会按当前愿望的基线检查改动。适用的 JS/TS 项目还会保留现有测试，在额外的隔离副本上换回旧实现，检查测试能否发现差异。封存后可在愿望簿或鉴定历史查看旧报告。
- 模型主动 `Agent` 委派、前台等待／后台结果回传、只读 Explore／Plan 与 Worktree 编码子任务；后台任务与 Worktree 弹窗支持查看详情、子任务审批、停止、快进合并与安全清理。新建外部任务和方案对比会读取所选执行器的模型清单，每个候选只显示对应模型支持的思考强度。模型未公布强度时可使用执行器默认值。
- 「任务与子 Agent」默认列出当前会话的任务。切换到「全部会话」可查看其他会话和独立任务。未提交的任务指令和选项按来源会话暂存，关闭任务窗口后可恢复，重载客户端后清除。手动启动 Pi 任务会创建独立会话并切换到全部列表。只读和计划模式下使用共享目录，并保留任务的只读限制。「停止全部后台任务」仅在当前会话视图提供，覆盖该会话的后台子任务及运行中的监控。清单暂停时停止显示倒计时，估时不全时单列待估项。
- 自定义 Agent（`/agents`）：兼容读取 `.claude/agents` 与 `.pi/agents`（项目级需项目信任），支持名称、描述、提示词、工具白名单 / `disallowedTools`、模型/别名（`sonnet`/`opus`/`haiku`/`inherit`）、思考强度（`effort`/`thinkingLevel`）、`permissionMode`（含 `dontAsk`）、`maxTurns`、预加载 `skills`、`memory`（`agent-memory`）、`isolation`/`background` 与作用域 `hooks`；`Agent` 工具可按名称委派，支持 `fork: true` 继承父会话上下文快照，只读定义自动共享、可写定义默认 Worktree。
- 本机 Codex／Claude Code／Kimi Code／Antigravity CLI 执行器：主动委派、原生会话持续协作、审批、结果回传和取消；支持在界面启用/停用、配置可执行路径并管理任务审批与续写。
- 「＋ → 编排档位」中的「外部协作」对应 `multi`，「多路并行」对应 `ultracode`。可在「设置 → 模型路由与评审」选择主控模型及思考强度，并为 Codex、Claude Code、Kimi Code 分别配置模型和思考强度。可写任务在独立 Worktree 中运行，结果附带文件变更摘要供主控审查。自动推荐按角色优先选择抽查通过的模型，再考虑未抽查和抽查失败的模型。同等条件下按所选档位权衡能力与成本。
- Git 检查点（`/rewind`）：Pi 提示和直接命令自动捕获，支持弹窗差异对比、按单文件或全部安全恢复及冲突提示。每个项目滚动保留最近 30 个已封存检查点，额外保留已登记外部任务的首轮和最新检查点。若检测到历史任务首轮丢失，累计审查、应用和丢弃将提示先核对 Git 差异。
- Git 暂存、放弃修改与提交，以及 Unified / Split（分栏）Diff 视图切换。
- 原生交互式 PTY 终端：界面支持单次命令与交互 PTY 双页签，支持多终端创建、标准输入、Ctrl-C、输出回放与子进程清理。
- 会话分支树与 Pi CLI 历史导入（`/sessions`）：浏览会话分支树、节点跳转/分叉、克隆当前分支，以及发现并显式导入 Pi CLI 历史副本。
- Claude Code 对等增强（Phase 1–3）：
  - **引擎级 Plan 模式 & 结构化交互**：独立 `plan` 权限模式（只读调研、放行 `WebFetch` 与 `Explore/Plan` 只读子 Agent、允许写入 `.pi/plans/<id>.md` 并阻断源码写入与写命令），配合 `ExitPlanMode`、计划正文预览/编辑审批栏与 `AskUserQuestion` 多选/表单提问卡片；另内置 `TodoWrite` 任务进度清单、`WebFetch`（带内网隔离）与 `NotebookEdit`（`.ipynb` 单元格编辑）。
  - **Claude 兼容 Hooks 引擎（`/hooks`）**：支持 `~/.claude/settings*.json`、`~/.pi/agent/hooks.json`、受信任项目内 `.claude/settings*.json` / `.pi/hooks.json` 以及 Agent frontmatter 作用域 hooks，涵盖 11 个事件（`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`PermissionRequest`、`UserPromptSubmit`、`Stop`、`SubagentStart`、`SubagentStop`、`PreCompact`、`SessionStart`、`Notification`），支持 `command` 与 `http`（`allowedEnvVars` Header 注入）handler、正则 matcher、`updatedInput`（带权限二次重验）、exit code `2` / JSON 决策拦截、防循环 Stop 阻断与测试触发。
  - **上下文分析、分层记忆与压缩控制（`/memory` / `/context` / `/status`）**：支持编辑根目录 `AGENTS.md` / `AGENTS.override.md` / `CLAUDE.md` / `CLAUDE.local.md` 与 `.claude/rules/*.md`（含 `paths:` 与 `@import` 解析）、`/init` 引导、分段上下文占用可视化、缓存命中率、`autoCompaction` / `autoRetry` 开关以及 `/compact [指令]`。
  - 项目记忆编辑器支持中文规则名。输入已存在的名称可打开原文件。草稿按文件保留，关闭弹窗再打开仍可继续编辑，重载或退出窗口前请先保存。
  - **权限规则共享、Skills、侧问与效率工具**：支持将项目规则双向导入/导出 `.claude/settings.json`；`/skills` 可查看导入的 Claude Skills，也可新建、编辑和恢复 Pi Skills；支持 `/btw <问题>` 不污染主会话的独立侧问、`/preview` 本地网页预览（仅 `localhost`）、`⌘F` 会话内检索、`⌘P` 全局命令面板、窗口失焦桌面通知，以及设置中可选的 macOS `sandbox-exec`（Seatbelt）Bash 命令沙箱开关。

新增后端能力通过 preload/IPC 提供给负责界面的开发者。完整接入契约、示例与限制见 [后端接口文档](docs/backend-api.md)。

工具控制及 Claude Code 风格的子任务卡片接入见 [工具与委派文档](docs/tools-and-delegation.md)。外部执行器使用方式、能力限制和前端事件契约见 [本机多 Agent 接入](docs/local-external-agents.md)。

权限确认作用于 Pi 工具调用，默认不等同于操作系统沙箱。在 macOS 设置中启用 Seatbelt 后，Bash 命令仅可写当前项目和临时目录，并可关闭网络访问。交互终端、MCP、Hooks 和模型连接各自运行。

### 日常工作流

1. 在前台会话运行时，可从侧栏切到其他会话。待确认的工具可选「稍后处理」，切回原会话恢复审批、流式内容和当前窗口的独立草稿。并行写入使用不同项目或 Worktree。关闭桌面应用会结束本地进程，重新启动后可以读取已保存历史。
2. 在「代码修改」点击 Diff 行号，将带文件路径和行号的评审反馈加入会话草稿。「PR 与 CI」使用已登录的 `gh` 读取 PR、每 30 秒刷新检查状态，并可从已推送分支创建草稿 PR。「本地网页预览」的「验证页面」使用隔离的 Chromium 读取同源页面，报告 HTTP 状态、标题和浏览器错误。
3. 信任项目后，文件面板的「代码分析」可检查诊断和文档符号，并按文件位置跳到项目内定义。JS／TS、Python、Go、Rust 分别需要在 PATH 配置 `typescript-language-server`、`pyright-langserver`、`gopls`、`rust-analyzer`。项目规则支持 `.claude/rules`、`.pi/rules` 和 `paths` 匹配，支持展开项目内 `@文件` 和 Markdown 导入。通过 `/memory` 编辑的「本机项目记忆」保存在应用数据中，在受信任的同项目会话间复用。
4. 在设置中开启 macOS 命令沙箱，可附加网络隔离。在 MCP 面板点击「OAuth 登录」。终端的「Pi 扩展」可列出、安装、更新或移除用户级 npm 扩展包，「SSH」可用系统 OpenSSH 配置打开远端 Shell 或 Pi。远端接入使用独立终端，审批与会话记录留在远端。

## 数据和限制

桌面会话索引及客户端设置保存在 Electron 的应用数据目录，实际会话 JSONL 保存在该目录的 `sessions/`。桌面端不自动导入 CLI 的所有历史会话。

项目信任决定保存在应用数据目录 `desktop.json` 的 `projectTrust` 字段。未信任项目只加载用户级 Pi 配置与 `AGENTS.md` / `CLAUDE.md`；信任后才会加载项目 `.pi` 受保护资源，并重启该项目会话。该机制不等于 OS 沙箱。

终端面板同时提供原单次命令模式与真实交互式 PTY 页签（`window.pi.terminals`）；网页预览出于安全原因仅允许加载 `localhost` / `127.0.0.1` 本地地址。SSH 支持在桌面终端连接远端或启动远端已安装的 Pi。云端托管、手机接管、将 SSH 会话纳入本地 Agent 委派与审批，以及自动更新仍待实现。自定义连接匹配 Pi 已知的服务商和模型 ID 时，沿用其能力与计费元数据；未知模型使用通用上下文、输出上限和占位价格。

`PI_DESKTOP_DATA_DIR` 和 `PI_DESKTOP_WORKSPACE` 可指定独立的数据和初始项目目录，供开发及隔离验证使用。普通启动会等待用户选择项目，不会把 Finder 的当前目录当成项目。

## 校验

```sh
npm run check
node --test test/*.test.ts
```

首次校验前先执行 `npm ci --ignore-scripts` 和 `npm run build`。类型检查不启动模型；测试使用的原生 PTY helper 由构建步骤生成。

[架构边界](ARCHITECTURE.md) · [设计记录](DECISIONS.md) · [发布验收](QUALITY-GATES.md) · [问题表](KNOWN-ISSUES.md) · [回归矩阵](REGRESSION-MATRIX.md)

macOS 上运行 `npm run verify:release` 可依次完成缺陷与测试入口核对、类型检查、打包、全部后端与状态测试、打包版窗口验收。任一步失败都会中止，不会安装应用。`npm run release:local` 通过同一套验收后才会替换本机安装。

只验证打包版窗口时，可执行以下命令。

```sh
npm run package
npm run verify:client
npm run verify:editors
npm run verify:ui
# 同时重新生成上方的客户端截图：
npm run verify:client -- --screenshots
```

`npm run verify:client -- --review-regressions` 单独复测审批、子任务、用量键盘操作和设置跳转。窄窗用例在 780 × 620 打开并拖大底部终端，验证长代码预览、审批按钮、执行记录和补充输入框仍可操作。已纳入 `verify:ui`。

`npm run verify:client -- --approval-boundaries` 使用独立的本地演示进程验证长会话中的审批定位、写入与子 Agent 混合排队、异常任务清单下的窗口重载，以及引擎异常退出时的状态清理。并发用例在输入钩子中触发后台唤醒，核对请求只处理一次、队列排空且输入框无残留。已纳入 `verify:ui`。

`npm run verify:ui` 使用本地演示模型和模拟订阅检查项目多选、键盘交互、终端布局、可选评审、额度缓存与用量统计。`npm run verify:client -- --ui-v2 --workspace-screenshots` 可单独保存布局验收截图。

`npm run verify:editors` 在临时用户和项目目录中检查窄窗口、草稿保护、同名冲突和 Skill 恢复。加上 `-- --workspace-screenshots` 可将验收截图写入 `artifacts/workspace-regressions/`。

新建 Agent、MCP 或 Skill 时，同一位置已有同名配置会阻止保存。编辑期间原文件有变化时，请先复制草稿再打开最新版本。移除 Skill 仅将 `SKILL.md` 改名为原目录下的隐藏备份 `.removed-*.bak`，脚本与参考资料会保留。可在「Skills → 已移除」恢复。项目备份可能出现在 Git 的未跟踪文件中，提交前请检查。

用 `npm run verify:client -- --multi-smoke` 单独回放 Multi 的主控派发、工作树写入及只读补丁审查。它覆盖 Pi 和 Codex 主控、所有已注册的实现通道，以及 Pi、Codex 和 Claude 审查。五种桌面模型连接也会通过各自的 SDK 协议跑完三个角色。回放使用打包应用、本地模拟 CLI 和 HTTP 端点，不消耗模型额度。全量验证包含这些用例。

可用 `npm run verify:client -- --subscription-smoke` 在打包应用中验证 ChatGPT 订阅入口、模拟登录、用量、普通对话和设置恢复。测试通过临时目录中的模拟 Codex CLI 完成，无需真实账号。

可用 `npm run verify:client -- --controller-smoke` 单独回放 Codex 主控长历史场景。测试通过打包应用发送真实会话，由本地模拟 CLI 检查最终输入长度、当前请求和工具声明。

交互验证会启动正式打包应用，使用独立临时目录和本地演示模型，检查模型／思考选择、附件隔离与限制、工具审批、流式重载恢复与停止、文件修改与 Git 差异、命令面板，以及真实 preload 的会话树、检查点、PTY、后台任务和 Worktree 接口。

测试使用独立临时目录与脚本化本地测试模型，运行真实 Pi Agent 循环和读写/命令工具，不使用真实模型凭据或付费 API。

模型连接测试另外启动本地 HTTP/SSE 服务，验证实际 Pi 请求的协议、认证、错误处理和密钥隔离。macOS 客户端另已完成 DeepSeek 真实连接及只读项目分析验收；凭据和会话数据不随源码发布。Google 协议尚未完成本地服务或真实服务验证，其他服务商的真实账户权限也未逐一验收。

## Langfuse 追踪

Pi Desktop 从本机加密设置读取 Langfuse 地址和两把密钥。自托管地址使用实例根地址，客户端会自动添加 `/api/public/otel/v1/traces`。也可以通过 `LANGFUSE_BASE_URL`、`LANGFUSE_PUBLIC_KEY` 和 `LANGFUSE_SECRET_KEY` 为一次启动指定连接。

首次配置或更换密钥前先退出客户端。在 macOS 的 zsh 终端交互式输入，保存后即可从 Dock 正常启动。

```zsh
read -r 'LANGFUSE_BASE_URL?Langfuse URL: '
read -r 'LANGFUSE_PUBLIC_KEY?Langfuse public key: '
read -rs 'LANGFUSE_SECRET_KEY?Langfuse secret key: '
printf '\n'
LANGFUSE_BASE_URL="$LANGFUSE_BASE_URL" \
  LANGFUSE_PUBLIC_KEY="$LANGFUSE_PUBLIC_KEY" \
  LANGFUSE_SECRET_KEY="$LANGFUSE_SECRET_KEY" \
  node -e 'const e=process.env; process.stdout.write(JSON.stringify({baseUrl:e.LANGFUSE_BASE_URL,publicKey:e.LANGFUSE_PUBLIC_KEY,secretKey:e.LANGFUSE_SECRET_KEY}))' \
  | '/Applications/Pi Desktop.app/Contents/MacOS/Pi Desktop' --configure-langfuse
unset LANGFUSE_PUBLIC_KEY LANGFUSE_SECRET_KEY LANGFUSE_BASE_URL
```

在 Langfuse 的 Traces 中筛选环境 `pi-desktop`。每轮 Pi Agent、`/btw`、`/grail` 各评审阶段和狼人杀规划调用分别记录运行 Trace，下面显示模型 Generation 和工具耗时。相同会话通过匿名 ID 分组。Generation 记录模型、结束状态、用量、缓存读写和 Pi 报告的美元费用。可设置 `LANGFUSE_RELEASE` 为提交号，用于区分版本。

评审在同一运行期通过 `origin_trace_id` 关联原任务。主任务的 `execution` 标明是否调用了工具、出现工具错误或审批被拒。对能识别出明确工具调用要求但没有任何工具执行的回复，客户端显示未执行提示，追踪标为 `not_executed`。这项检查无法证明整个任务已完成。审批等待时长与其余处理耗时分开记录。生成节点的 `request_shape` 只含数量、长度和预设核心工具名。它不会导出系统提示词或工具定义。

默认只发送元数据。需要查看正文时，先退出客户端，再运行 `'/Applications/Pi Desktop.app/Contents/MacOS/Pi Desktop' --enable-langfuse-content`。用 `--disable-langfuse-content` 恢复仅元数据。一次性环境配置可以通过 `LANGFUSE_CAPTURE_CONTENT=1` 启用。

开启后，常规对话的 Trace 记录当轮用户可见文本和助手回复，Generation 记录当轮已观测的消息、可见输出和工具名称，工具步骤记录完成状态。`/btw` 只记录用户输入的侧问和成功返回的答复。`/grail` 和狼人杀仅记录模型、用量、费用、耗时和状态等元数据。正文会去除常见凭据及内网 IP 并限制长度。附件、引用文件正文、隐藏推理、原始工具参数与结果保留在本机。外部 Agent 适配器内部的独立模型调用目前由各自的运行时管理。跨机器传输时使用 HTTPS。 [Langfuse OpenTelemetry 文档](https://langfuse.com/integrations/native/opentelemetry)

## 旧界面原型

```sh
npm run prototype
npm run prototype:app
```

`prototype/index.html`、端口 4317 的原型页面及 `Pi Desktop Preview.app` 均是早期演示入口，不连接正式客户端后端。演示中的代码和执行输出为预设数据；正式入口是 `Pi Desktop.app`。

## 源码与本地数据

提交客户端源码、文档、合成测试数据和锁文件。构建产物、依赖目录、环境文件、密钥、个人 Pi 配置、会话 JSONL、终端记录和运行日志不应进入仓库；测试和应用数据使用仓库外的独立目录。发布源码前也应检查暂存清单，避免把本地验收数据、截图或录制带入提交。
