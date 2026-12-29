# 打包版回归矩阵

运行 `npm run verify:client -- --reliability --background --workspace-screenshots`。单独复现可追加 `--case=queue`，名称取自第二列。窗口用例通过隔离的本地演示模型触发。第二列为文件路径的用例通过 `node --test 文件路径` 单独运行，完整发布检查自动执行这些文件。脚本见 [verify-reliability.mjs](scripts/verify-reliability.mjs)。

| 编号 | 用例 | 操作 | 通过条件 |
| --- | --- | --- | --- |
| PI-001 | queue | 输入钩子触发后台写入，停止、重载、退出再启动、撤回 | 恢复一份暂停草稿，未自动执行，撤回后输入框内容相同且队列为空，文件不存在 |
| PI-002 | path | 后台唤醒同时提交 /tmp/project/README.md 请检查文档 | 用户消息和对应回复各一条，无残留草稿或错误提示 |
| PI-003 | clock | 普通清单进度为 1/3，下一轮触发无关写入审批 | 标题与步骤保持暂停，无运行计时或倒计时，拒绝后无写入 |
| PI-004 | hide | 隐藏普通清单，重载并重启，再收到八项新清单 | 历史更新保留，旧清单不回弹，新清单显示 1/8 |
| PI-005 | parent | 780 × 620 打开八项清单和终端，拖大终端，向上滚动后跳回 | 正文、拒绝、允许、停止可命中，跳转后仍能拒绝且无写入 |
| PI-006 | child | 620 高，宽 780、850、920、1024，长标题、长路径、55 行写入和底部终端，780 宽再放大到 125% | 至少两整行可读，可滚到第 55 行，拒绝与允许可命中，拒绝不落盘 |
| PI-007 | test/queued-prompts.test.ts | 混合排队时清空请求失败，空事件先到或后到 | 未确认草稿保留且不自动交付 |
| PI-008 | test/todo-list.test.ts | 两轮同编号，分别模拟未确认、失败和成功 | 旧回执与新提案互不覆盖 |
| PI-009 | test/todo-list.test.ts | 共享清单跨轮更新非进度字段 | 旧步骤不计时，明确恢复工作后再计时 |
| PI-010 | test/todo-board-capacity.test.ts | 共享清单含删除项与 500 个有效任务，保存再读 | 仍有 500 个有效任务，末项可找回 |
| PI-011 | test/composer-crash.test.ts | 强杀独立宿主与引擎，连续启动两次并使用原请求编号重试，另见 test/composer-withdraw-race.test.ts 的撤回与出队竞态 | 持久化用户消息与暂停草稿互斥，同文不同编号、附件和重排均保留，重试不触发模型 |
| PI-012 | test/composer-resend-crash.test.ts | 重排并合并发送，分别在停止前后、原生接收、模型执行、预检拒绝、回执超时时强杀 | 原始有序草稿或合并稿可恢复，预检拒绝保留原编号和附件，已写入会话的合并稿不再出现 |
| PI-013 | crash | 打包版流式响应期间排队，强杀 Electron 宿主后重开两次 | 已执行的用户消息一条，暂停队列一条，编辑框为空，撤回只回填一次 |
| PI-014 | withdrawal | 撤回时分别在 IndexedDB 提交前和提交后确认前强杀打包版 | 已提交只恢复输入框，未提交只恢复队列，正文与附件只出现一次。撤回时引擎先自行出队的覆盖见 test/composer-withdraw-race.test.ts |
| PI-015 | duplicate | 在输入钩子中只强杀引擎，保留窗口并撤回，重开会话 | 同一请求仅保留一份可操作草稿，撤回后正文与附件各一份 |
| PI-016 | test/todo-dependencies.test.ts | 通过创建和更新向同一任务累计添加依赖，重新加载既有超限数据 | 已保存的任务可继续查询与修改，不截断依赖 |
| PI-017 | test/todo-elapsed.test.ts | 跨轮恢复后完成任务，第三轮启动下一步 | 暂停时间不进入完成耗时和后续估时 |
| PI-018 | test/todo-write-progress.test.ts | 一次提交两条进行中的普通清单步骤 | 拒绝无效替换，保留上一次确认的清单 |
| PI-019 | child-details | 子任务描述 160 字符、长路径、长审批说明与底部终端组合，含 125% 缩放 | 操作、文件名、按钮及至少两行代码同时可见，可查看完整说明 |
| PI-020 | test/process-query.test.ts | 前后台执行 ps 管道、top 和复合命令，随后用 ProcessQuery 读快照 | 失败可见且无自动重放，受控快照不含路径、参数或环境 |
| PI-021 | test/host-approval.test.ts | 已信任主会话申请单次授权，组合 Hook、后台、子任务、拒绝、撤权和取消 | 不可静默放行，普通命令仍受原沙箱约束 |
| PI-022 | test/todo-write-progress.test.ts | 审批时展开待执行清单，再强制退出测试引擎，搭配打包版 --approval-boundaries 验证 | 未执行时只显示等待提示，退出后显示未收到结果，无虚假进度 |
| PI-023 | test/execution-assessment.test.ts | 缺文件计数、失败测试接 tail 或 echo、写入被拒、无效 Git 引用和离线连接，再换成回退、诱饵、脚本及重定向 | 保留原始码，识别有证据的失败，证据不足待核实，正常回退不误报，无重放 |
| PI-024 | test/execution-presentation.test.ts | 对同一命令切换手动、工具、后台读取与完成通知，重载旧会话并执行打包版 --execution-chain | 结果标签与质量状态一致，未知或矛盾记录不计通过，重启仍保留 |
| PI-025 | test/git-snapshot-boundaries.test.ts | 创建工作树、空仓库及包含提交的子仓库，封存后新建嵌套仓库并恢复，搭配特殊文件名 | 新提问可到达模型，排除路径有提示，恢复不覆盖嵌套仓库 |
| PI-026 | test/sandbox-credentials.test.ts | macOS 真实沙箱内通过原生和子进程读取、改写环境文件，覆盖链接、离线及模板 | 受保护文件内容不可读写，模板和普通文件可用 |
| PI-027 | test/tool-control-extension.test.ts | 主会话向模型提供 ProcessQuery 后得到没有工具的答复，对照禁用、权限拒绝、空结果、子任务和后续普通提问 | 只在符合条件时给出一条可复制提示，不增加调用与费用 |
| PI-028 | test/verification-observation.test.ts | 注入退出码为零且看似通过的输出，叠加失败、不确定及损坏的执行记录 | 保留原始退出码，冲突时不得认证通过，支持旧回执 |
| PI-029 | test/external-delegation-integration.test.ts | 沙箱前后生成包含合成 .env 的检查点，访问旧任务并发起独立审查，另运行 test/grail-integration.test.ts | 模型收不到受保护差异，不完整的鉴定明确停止，本地手动回滚保留 |
| PI-030 | test/auxiliary-rpc.test.ts | 暂存环境文件、重命名原来的环境文件、在长差异末尾加入受保护路径，再换成模板对照 | 受保护暂存项在模型调用前拒绝，模板仍能起草 |
| PI-031 | test/sidebar-navigation.test.ts | 切换目录、移动项目、模拟过期顺序及损坏的设置，运行 test/sidebar-pinned.test.ts 和 --sidebar 组合全置顶、切换、折叠、归档、临时项目 | 全置顶目录不移入其他项目，会话不重复，重启保留排序与折叠，隐藏会话不进入删除预览 |
| PI-032 | test/sidebar-navigation.test.ts | 提问附比赛链接，重命名旧标题后取消，运行 --sidebar 发送同一网址后紧跟访问权限或计费明细的两条消息 | 去掉网址参数，保留不同任务，重启后仍可区分，取消不会覆盖普通手动标题 |
| PI-033 | test/session-lifecycle.test.ts | 运行 --sidebar、test/sidebar-navigation.test.ts、test/session-search.test.ts 和 test/session-history.test.ts，覆盖虚构密码、旧登录标题、重命名、搜索切片和 CLI 导入 | 标题和属性中无样例值，重启后仍脱敏，正文与导入源文件不变 |
| PI-034 | test/sidebar-navigation.test.ts | --ui-v2 拖动侧栏到 196、232、233、256、364 像素，悬停、键盘打开并关闭会话菜单 | 调整窄窗口布局七字完整可见，日期对齐，菜单可点且标题不跳动 |
| PI-035 | test/subscription-controller.test.ts | 运行 test/subscription-delivery.test.ts、test/subscription-trace.test.ts、test/subscription-wait.test.ts 与 --subscription-smoke，覆盖 600 秒静默、交替重放、断网、继承管道、完成后进程停驻、文件先到、半写、失败、取消、重载与重试 | 有进展不按旧期限终止，30 分钟无进展停止。完成且结果合法时无需等待退出，残缺或矛盾结果不执行，停止能回收进程。已有用量只记一次，诊断可关联到正文渲染且无原文，不自动重发或切 API |
