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
| PI-035 | test/subscription-controller.test.ts | 运行 test/subscription-delivery.test.ts、test/subscription-trace.test.ts、test/subscription-wait.test.ts 与 --subscription-smoke，覆盖 600 秒静默、交替重放、断网、继承管道、完成后进程停驻、文件先到、半写、失败、取消、重载与重试 | 有进展不按旧期限终止，30 分钟无进展停止。完成且结果合法时无需等待退出，残缺或矛盾结果不执行，正常收尾有退出宽限期，停驻进程被回收，停止能回收进程。已有用量只记一次，诊断可关联到正文渲染且无原文，不自动重发或切 API |
| PI-036 | test/subscription-stream.test.ts | 运行 test/subscription-session-errors.test.ts 和 --subscription-stream，阻塞回复尾段后重载，注入终止错误、错轮、工具矛盾、缺结束事件、修改历史与配置 | 首段提前显示，最终正文不重复，只有成功校验后允许调用工具。失败及时收尾，仅匹配的线程可发送增量 |
| PI-037 | test/subscription-unconfirmed.test.ts | 运行 test/subscription-session-errors.test.ts 和 --subscription-smoke，覆盖取消重载、部分确认、回执重放、缺累计值、完成前后旧基线及延迟回执 | 未确认用量单独标识，已确认部分保留，各轮只记新增量，无累计基线不复用线程 |
| PI-038 | test/siwc-integration.test.ts | 联跑 test/siwc-auth.test.ts 和 --siwc，切换账号、重启、并发刷新、撤销未应用的授权，模拟模型目录异常与代理拒绝 | 注册和凭据隔离，旧连接保留，重启重新查目录，代理连接头无令牌，退出后无法继续调用 |
| PI-039 | test/siwc-adversarial.test.ts | 联跑 test/siwc-responses.test.ts、test/siwc-integration.test.ts 和 --siwc，注入令牌失效、同一数据包内撤销、提前断流、空增量、10001 帧和多轮工具 | 无完成确认不交付工具，只有有效进展延长等待，预览连续，已确认回执保留，取消后不转付费 API |
| PI-040 | test/subscription-session-errors.test.ts | 上一轮完成后在下次续接确认时才送达关闭通知，关闭线程但保持管道，延迟成功 3.3 秒和回执 250 毫秒，注入部分答案、未知阶段、模型改派和空中断回执 | 关闭即结束，核实所属轮次，完整答案只交付一次，中断确认须有事件，显式不兼容才可选择旧模式 |
| PI-041 | test/subscription-pricing.test.ts | 联跑 test/chatgpt-rate-limits.test.ts 和 test/subscription-unconfirmed.test.ts，重放 272000 与 272001 输入、两档缓存、改派、多个额度组和缺失用量 | 逐笔计价，重启后限额一致，额度更新按组隔离，未知消耗不冒充零消耗 |
| PI-042 | test/siwc-responses.test.ts | 同跑 test/siwc-integration.test.ts 和 --siwc，检查函数分组、外部命名空间、HTTP 429、流内到限、503 与不支持能力 | 仅交付 pi 分组的函数，错误区分处理，额度暂停期间不增加请求，手动刷新后才恢复，管理用量指向 ChatGPT |
| PI-043 | test/siwc-live.test.ts | 重放无类型头、九段正文、合法参数、错误类型、错误来源、伪造首帧、过大帧、HTML 和 JSON | 只接受可信来源并验证首帧的缺头流，显式错误类型不放行 |
| PI-044 | test/siwc-live.test.ts | 模拟 603 秒无正文、工具参数、推理、空白、部分正文、挂起请求和持续 630 秒可见正文，并运行 --siwc | 默认静默两分钟或三分钟无正文收尾，正常连续输出不截断，仅本轮可手动延长一次 |
| PI-045 | test/siwc-live.test.ts | 联跑 test/siwc-adversarial.test.ts 和 --siwc，对照 14631 输入与 13 输出、正文矛盾、异源终态和中断 | 可信回执在拒绝交付时保留，错轮和未确认不冒充零消耗，不重复记账 |
| PI-046 | test/siwc-socket.test.ts | 重放 235659 字符后追问两字，先发 codex.response.metadata，替换历史、编号、凭据、连接，注入发送后断开 | 仅同一已认证连接和匹配前缀可发送增量，不支持时发送前走完整 HTTP，已发送不自动重试 |
| PI-047 | test/subscription-wait.test.ts | --siwc 中收到首段后等待两秒再重载 | 计时沿用宿主起点，正文恢复，未重发，新任务单独计时 |
| PI-048 | test/siwc-live.test.ts | 打包执行 --siwc，真实形态缺头流配合键盘延长、重载、读取、限额、停止及退出 | 检查可见阶段、命中区域、记账与请求次数，用户界面能完成全链路 |
| PI-049 | test/session-rpc-recovery.test.ts | 在读取权限及费用期间分别完成排队请求，与 test/composer-submissions.test.ts 的重排、编辑、撤回和重复草稿交叉验证 | 空闲状态和消息取自一致的事件版本，最后一条不遗漏，重复文本仍按提交编号独立交付 |
| PI-050 | test/transcript-window.test.ts | 失败后分别接收流式片段、取消、API 回复、完整订阅回复，再重载长会话 | 仅完整订阅正文能证明后续成功，旧失败保留详情，当前失败仍可见。打包版另跑 --subscription-smoke 和 --siwc |
| PI-051 | test/subscription-stream.test.ts | 分段答案后分别返回累计前缀、独立文本与跨块工具参数，再用 --subscription-stream 挡住结束事件 | 校验后的分段能在结束前显示，无重复、无参数泄漏，重载后仍显示准备工具，取消后提示消失 |
| PI-052 | test/subscription-silence.test.ts | 在 8.42 秒出现首段后断流或送入空白、不可见字符、重复片段、事件噪声和工具流，另测正常长回复、确认缺失和迟到回执 | 无进展 120 秒或无新正文 180 秒发出一次中断，确认独立限时，回执至多结算一次。另跑 --subscription-stream --subscription-stall 和 test/subscription-controller.test.ts |
| PI-053 | test/siwc-live.test.ts | 直连在首段后持续返回空白、交替片段、工具和推理，另跑 --siwc --siwc-stall 和 test/siwc-socket.test.ts 中每 30 秒收包的五种场景 | 到期切断流，无自动重发，无未确认工具。正常长回复超过十分钟可完成 |
| PI-054 | test/siwc-integration.test.ts | 交叉使用不同会话和编号，撤销授权。另跑 --subscription-stream --subscription-extend 和 --siwc | 仅当前请求可延长一次，重载保留确认，工具仅显示分类和字符数，停止后恢复空闲 |
| PI-055 | test/tool-control-extension.test.ts | 先加载 ProcessQuery，重载并回复“要”，执行一次无副作用的模拟操作后复测。另跑 --subscription-process、--process-query 和 --siwc | 两次查询均成功，中间操作只执行一次。订阅和 Codex 主控保留声明，显式禁用、子会话及其他工具的延迟加载不受影响 |
| PI-056 | test/tool-control-extension.test.ts | 覆盖全部延迟声明工具、并发精确搜索、失败回执、撤权、跨提供商、重启和切换分支 | 回退至加载前时隐藏，回到原分支时恢复。仅关键词匹配不保留。禁用后旧调用不能到达宿主 |
| PI-057 | test/native-controller-loop.test.ts | 通过 CLI、订阅兼容和独立授权将写入、隐藏工具、未知工具、拒绝和参数错误放在同一批 | Pi 给每个调用独立回执，写入仅一次，未授权和非法调用零执行，下一次请求携带错误，模拟模型可继续 |
| PI-058 | test/controller-safety.test.ts | 联跑 --siwc --siwc-guards 和 test/siwc-socket.test.ts，覆盖串行、并发、缓存轮换、跨传输重放及新引擎复用调用编号 | 仅交付一次，新响应和独立引擎可正常执行 |
| PI-059 | test/controller-safety.test.ts | 对调 read 和 write，变更编号、命名空间、参数和完成顺序 | 整批拒绝并保留可信用量，合法终态正常执行 |
| PI-060 | test/controller-safety.test.ts | 三条主控路径连续缺失 12 轮或换编号重排混合批次，另测成功纠正 | 不发起第 3 次相同失败请求，已成功的写入只执行一次，纠正后能继续 |
| PI-061 | test/controller-safety.test.ts | 三条主控路径声明中文、标点、长名称工具并返回调用 | Pi 按原名调度并保存回执，直连声明与历史别名一致 |
| PI-062 | test/controller-safety.test.ts | 仅历史含带点工具和回执，当前工具为空 | 发送成功，历史工具名有效，回执对应且不增加可执行工具 |
| PI-063 | test/execution-motion.test.ts | 首段后只收到心跳，叠加清单或重试并恢复输出 | 静默时间可见，图标停止，重试和停止优先，恢复后不残留旧状态 |
| PI-064 | review-focus | 800 像素窗口连续四次打开代码修改并按 Esc | 焦点先到返回聊天按钮，Esc 后稳定回到输入框 |
| PI-065 | job-progress | 同一轮已登记后台作业，模型发送 280 秒延时查询并传 false、null | 不创建第二个轮询进程，输入框可用，作业结束只唤醒一次 |
| PI-066 | job-steering | 工具执行期间按 Enter 追问，另测中止、唤醒、重启 | 下一个工具边界交付一次，暂停稿不随其他任务自动发送 |
| PI-067 | test/batch2-bash-bg.test.ts | 计时中重复挂起和恢复，挂起期间又启动及停止任务 | 仅消耗清醒时长，不重启已停止命令，不重置整个预算 |
| PI-068 | job-progress | 运行中更新显式进度，编辑草稿后模拟系统唤醒 | 进度可见，不消费输出，保留草稿，终态只交付一次 |
| PI-069 | test/workflow-service.test.ts | 嵌套阶段中的步骤运行时停止工作流，另测阶段内失败和重启恢复 | 所有运行中阶段记为失败并带原因和结束时间，已完成阶段保持不变 |
| PI-070 | test/subscription-stream.test.ts | 订阅流出首段后停止，另测协议失败及停止后的追问 | 停止保留已显示正文且不发布工具，失败仍丢弃预览，下一轮请求不含中止正文 |
