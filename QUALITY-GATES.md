# 发布验收

## 缺陷如何关闭

1. 在 [问题表](KNOWN-ISSUES.md) 记录故障、编号、严重度与状态。在 [回归矩阵](REGRESSION-MATRIX.md) 记录触发动作和失败判据。两份表各保留一行，表格位于文件末尾。
2. 先在旧实现复现。修复后复跑相同操作，再换事件顺序、会话或窗口条件检查。请另一位审查者或已获授权的独立智能体复查高风险路径。记录未能独立验证的部分。
3. 只有对应场景通过后才把 open 改为 verified。复发沿用原编号。P0 指严重数据损坏或越权，P1 指指令丢失、错误执行或关键操作不可达。两者未解决时阻止发布。P2 为功能偏差，P3 为轻微显示问题。低级别未解决项仍应在交付说明列出。
4. 第二列用打包版用例名或 `test/*.test.ts` 中的实际文件路径。尚未编写测试的 open 项可填 `-`。新增的窗口回归项必须进入矩阵。

## 检查范围

- `npm run verify:quality` 核对表格、编号、状态、严重度和测试入口。它只检查登记信息，无法判断用例断言是否充分。
- `npm run verify:release` 是 macOS 发布检查入口。依次运行登记检查、类型检查、打包、后端与状态测试、编辑器、专项窗口及完整客户端测试。任一步失败都需要排查。该命令不会安装、推送或发起付费请求。
- 快速排查可先执行 `npm run package`，再用 `npm run verify:client -- --reliability --background --workspace-screenshots`。检查 `artifacts/workspace-regressions/quality-*.png` 的正文、焦点、裁切和错误反馈。窗口自动化使用本地演示模型。自动点击可能滚动页面，需要在操作前检查原位置是否可见。
- macOS 进程查询与授权使用 `npm run verify:client -- --background --process-query --workspace-screenshots`。在隔离项目验证命令被拦截后工具可见、前台单次授权与拒绝、后续仍在沙箱内、离线检索与按需加载。核对 `artifacts/workspace-regressions/process-approval.png` 中的命令、原因和拒绝按钮。用 `--approval-boundaries` 展开待执行清单后再退出引擎，检查提案没有显示为实际进度。
- 强杀专项在 macOS 执行 `node --test test/composer-crash.test.ts test/composer-resend-crash.test.ts test/composer-withdraw-race.test.ts test/composer-engine.test.ts`。测试只向临时进程发出 SIGKILL，末行场景在进程退出后另行截断临时文件。检查两次启动、原编号重试、模型调用数、顺序与附件。Windows 跳过依赖 POSIX 进程组的用例。
- 打包后分别运行 `npm run verify:client -- --background --reliability --case=crash` 和 `npm run verify:client -- --background --reliability --case=withdrawal`。后者分别中断草稿事务和已提交的确认。更改扩展加载方式时，将同一应用复制到仓库外，用 `--executable` 指向副本重跑，避免开发目录依赖影响结果。
- `--reliability --case=duplicate` 在发送回执之前只中断临时 Pi 引擎，核对同一窗口中撤回前后的正文、附件和重启结果。`--reliability --case=child-details` 组合 160 字符任务名、真实的 PreToolUse 审批说明和长路径，在多种宽度及 125% 缩放下检查动作、文件名、正文、详情和键盘焦点。两个用例均包含在完整可靠性回归中。
- 清单交叉测试包含 `test/todo-dependencies.test.ts`、`test/todo-elapsed.test.ts` 与 `test/todo-write-progress.test.ts`，分别检查大清单重读、跨轮时间及异步读取顺序与工具执行和历史重放的一致性。
- 修改源代码后重新打包，记录构建标识、命令、退出结果和剩余风险。只重载窗口不能证明进程重启后状态仍正确。单独运行打包版测试时，确认实际可执行文件路径。
- 执行链使用 `npm run verify:client -- --background --execution-chain --workspace-screenshots`，覆盖真实 macOS 命令沙箱、Git 边界、前台与手动结果、后台通知、BashOutput、键盘展开与整进程重启。检查 `execution-chain.png` 中失败和待核实的标签与原始码。用 `--process-query` 检查 `process-recovery.png` 的纠正提示、焦点及复制操作。两项已列入 `verify:ui`。
- 沙箱开启后复核历史任务差异与新检查点。使用合成凭据标记，运行 `node --test test/external-delegation-integration.test.ts test/grail-integration.test.ts test/sandbox-credentials.test.ts`。核对模型回执、独立审查和圣杯请求没有携带受保护的差异。
- 侧栏使用 `npm run verify:client -- --background --sidebar --workspace-screenshots` 检查本地演示模型的初始标题、重命名取消、登录信息脱敏、同站点不同任务标题、全置顶后切换项目、拖动排序、重启、临时项目与批量删除。再运行 `--ui-v2 --workspace-screenshots` 核对 196、232、233、256、364 像素下的缩进、七字标题实际溢出、时间列、菜单命中、键盘顺序及切换范围。
- 订阅等待执行 `node --test test/subscription-controller.test.ts test/subscription-delivery.test.ts test/subscription-trace.test.ts test/subscription-wait.test.ts test/chatgpt.test.ts`，再用打包版执行 `npm run verify:client -- --background --subscription-smoke --workspace-screenshots`。让本地演示 CLI 写完文件、发送完成事件后保持运行，核对正文只出现一次、用量、退出和渲染回执。另在模型停驻期间重载窗口，检查等待时长、停止后进程退出、断网提示与手动恢复。自动化只模拟时间和本地 CLI，不连接真实订阅。
- 订阅增量运行 `node --test test/subscription-stream.test.ts test/subscription-session-errors.test.ts test/subscription-unconfirmed.test.ts` 和 `npm run verify:client -- --background --subscription-stream --workspace-screenshots`。本地演示 CLI 在窗口显示并重载首段前扣住结尾。检查 `subscription-stream.png`、最终正文、追问输入和两次计量。兼容模式另用 `--subscription-smoke` 检查后台退出和取消后的用量提示。
- 独立授权运行 `node --test test/siwc-*.test.ts test/subscription-pricing.test.ts test/chatgpt-rate-limits.test.ts` 和 `npm run verify:client -- --background --siwc --workspace-screenshots`。在本地演示模型下检查 `siwc-connected.png` 和 `siwc-stopped.png`，核对键盘登录、未应用授权的撤销入口、首段重载、Pi 读取合成文件、工具续传、限额错误、停止及退出。浏览器、系统密钥和 OpenAI 服务由隔离替身提供。线上账号授权、网络时延和套餐可用性需另行验证。
- 独立授权长等待运行 `npm run verify:client -- --background --siwc --siwc-stall --workspace-screenshots`。模拟上游连续推理而不发正文，真实计时并重载页，检查三分钟自动停止、无重发、未确认用量和无原文泄漏。另运行 `node --test test/siwc-live.test.ts test/siwc-socket.test.ts`，覆盖缺头、异源、空白、长生成、续接及失效。真实订阅验收另用隔离项目，不能用改写响应的结果替代正式包实测。
- 首段后静默运行 `node --test test/subscription-silence.test.ts test/subscription-wait.test.ts test/siwc-live.test.ts test/siwc-integration.test.ts`。打包后分别运行 `npm run verify:client -- --background --subscription-stream --subscription-stall` 和 `npm run verify:client -- --background --subscription-stream --subscription-extend`。检查真实计时、键盘延长、重新载入、停止、自动到期、用量和调用次数。对比有新正文、只有参数增长、完全断流三个场景，确认倒计时使用执行端相同期限。
- 执行动效先运行 `node --test test/execution-motion.test.ts`，再在 macOS 打包版运行 `npm run verify:client -- --background --execution-motion --workspace-screenshots`。检查 `motion-*.png` 中的等待、工具、行号、分支和重试，覆盖流式输入框位置、键盘操作、窄窗反复切换、取消、重载和减少动态效果。用 `--reliability --case=review-focus` 单独检查 800 像素差异页焦点，用 `--subscription-stream --workspace-screenshots` 核对 `subscription-stream-gap.png` 的无进展时长和静止图标。测试均使用隔离项目和本地演示模型。
- 后台任务先运行 `node --test test/batch2-bash-bg.test.ts test/queued-prompts.test.ts test/task-eta.test.ts`。打包后使用 `npm run verify:client -- --background --reliability --case=job-progress --workspace-screenshots` 检查 `quality-progress.png`、重复查询、草稿保留和单次通知。使用 `--case=job-steering` 检查输入在真实工具边界交付，再运行完整可靠性测试核对暂停与撤回。系统事件由测试进程注入，不等同于硬件合盖。窗口与工具测试均用本地演示模型。
