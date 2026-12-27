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
- 强杀专项在 macOS 执行 `node --test test/composer-crash.test.ts test/composer-resend-crash.test.ts test/composer-withdraw-race.test.ts test/composer-engine.test.ts`。测试只向临时进程发出 SIGKILL，末行场景在进程退出后另行截断临时文件。检查两次启动、原编号重试、模型调用数、顺序与附件。Windows 跳过依赖 POSIX 进程组的用例。
- 打包后分别运行 `npm run verify:client -- --background --reliability --case=crash` 和 `npm run verify:client -- --background --reliability --case=withdrawal`。后者分别中断草稿事务和已提交的确认。更改扩展加载方式时，将同一应用复制到仓库外，用 `--executable` 指向副本重跑，避免开发目录依赖影响结果。
- `--reliability --case=duplicate` 在发送回执之前只中断临时 Pi 引擎，核对同一窗口中撤回前后的正文、附件和重启结果。`--reliability --case=child-details` 组合 160 字符任务名、真实的 PreToolUse 审批说明和长路径，在多种宽度及 125% 缩放下检查动作、文件名、正文、详情和键盘焦点。两个用例均包含在完整可靠性回归中。
- 清单交叉测试包含 `test/todo-dependencies.test.ts`、`test/todo-elapsed.test.ts` 与 `test/todo-write-progress.test.ts`，分别检查大清单重读、跨轮时间及异步读取顺序与工具执行和历史重放的一致性。
- 修改源代码后重新打包，记录构建标识、命令、退出结果和剩余风险。只重载窗口不能证明进程重启后状态仍正确。单独运行打包版测试时，确认实际可执行文件路径。
