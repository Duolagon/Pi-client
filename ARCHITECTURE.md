# Pi Desktop 可靠性边界

## 一条指令如何抵达引擎

1. [会话窗口](src/renderer/main.tsx) 发起操作。[类型契约](src/shared.ts)、[预加载桥](src/preload.ts) 和 [主进程](src/main.ts) 共同限定可调用接口。后端有接口时，仍需确认入口、反馈和失败恢复在窗口里可用。
2. [DesktopService](src/backend.ts) 按会话路由请求。[PromptReceipts](src/prompt-receipts.ts) 用请求编号和摘要合并重试，提前记录发送意图。超时不能证明请求未执行。
3. [QueuedPrompts](src/queued-prompts.ts) 串行处理桌面草稿和引擎队列事件。桌面持有的草稿可编辑。引擎已接收的条目由引擎负责消费，本机保留恢复副本。事件、RPC 返回和磁盘写入可能先后颠倒，检查三者时必须包含停止与撤回。
4. 队列文件含原始草稿和附件，按会话存放在应用数据目录。恢复的草稿暂停，用户可撤回核对。回执文件只保存编号、摘要和状态。测试使用临时目录，不收集用户队列或回执。

## 哪条清单可信

[参数校验](src/todo-write.ts) 确定合法结构。[历史与置顶状态](src/renderer/todo-list.ts) 将 TodoWrite 提案和成功回执配对。历史行由 [TranscriptView](src/renderer/TranscriptView.tsx) 展示。普通清单只在本机记录隐藏状态，共享清单通过 [TodoService](src/todo-service.ts) 保存进度、依赖和删除记录。

置顶区、[清单行](src/renderer/TodoChecklist.tsx)、[时间估算](src/task-eta.ts) 和输入区步骤使用同一份工作状态。会话忙碌、其他行变化或修改负责人都不能证明当前步骤正在执行。跨轮持续时间不明确时暂停估算。

## 审批如何分配空间

主会话的审批在历史滚动区内，子会话的审批在执行记录上方。[布局规则](src/renderer/task-flow.css) 依据对话容器剩余高度调整底部终端和辅助区域。[审批组件](src/renderer/PermissionDialog.tsx) 将待写内容、文件路径与按钮分开。检查正文和操作时需考虑祖先裁剪、滚动位置、缩放以及终端动画。
