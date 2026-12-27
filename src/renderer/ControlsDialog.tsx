import { PERMISSION_LABEL } from "./model-labels.ts";
import { useExitGuard } from "./useExitGuard.ts";
import { useEffect, useRef, useState } from "react";
import { BookMarked, Cpu, Download, Play, Plus, ShieldCheck, Trash2, Upload, Webhook, Wrench } from "lucide-react";
import { editorErrorMessage, useEditorGuard } from "./useEditorGuard.ts";
import type { RemovedSkill } from "../skill-registry.ts";
import { Modal } from "../prototype/ui.tsx";
import "./utility-panel.css";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import type {
	DesktopAPI,
	DesktopToolInfo,
	HookEntry,
	HookEventName,
	HookHandlerType,
	HookRunResult,
	PermissionAction,
	PermissionRule,
	PermissionScope,
	PermissionSettings,
	SkillDefinitionEntry,
} from "../shared.ts";

type ExecutorStatus = Awaited<ReturnType<DesktopAPI["externalAgents"]["executors"]>>[number];
export type ControlsTab = "tools" | "permissions" | "hooks" | "skills" | "executors";

const HOOK_EVENTS: HookEventName[] = [
	"PreToolUse",
	"PostToolUse",
	"PostToolUseFailure",
	"PermissionRequest",
	"UserPromptSubmit",
	"Stop",
	"SubagentStart",
	"SubagentStop",
	"PreCompact",
	"PostCompact",
	"SessionStart",
	"SessionEnd",
	"Notification",
];

const toolSummary: Record<string, string> = {
	read: "读取文件和图片", bash: "在项目中执行命令", powershell: "运行 PowerShell 命令",
	write: "创建或覆盖文件", edit: "替换文件中的指定内容", grep: "按内容搜索", find: "按名称查找文件",
	ls: "列出目录内容", web_search: "联网搜索",
};

export function ControlsDialog({
	conversationId,
	project,
	initialTab = "tools",
	onNotice,
	hooksDisabled = false,
	close,
	fail,
}: {
	conversationId?: string;
	project?: string;
	initialTab?: ControlsTab;
	onNotice?: (message: string) => void;
	/** Settings switch that stops every hook from running. */
	hooksDisabled?: boolean;
	close: () => void;
	fail: (error: unknown) => void;
}) {
	const [tab, setTab] = useState<ControlsTab>(initialTab);
	const [tools, setTools] = useState<DesktopToolInfo[]>([]);
	const [perms, setPerms] = useState<PermissionSettings | null>(null);
	const [hooks, setHooks] = useState<HookEntry[]>([]);
	const [skills, setSkills] = useState<SkillDefinitionEntry[]>([]);
	const [executors, setExecutors] = useState<ExecutorStatus[]>([]);
	const [checkingExecutors, setCheckingExecutors] = useState(false);
	const [filter, setFilter] = useState("");
	const defaultScope = project ? "project" : conversationId ? "conversation" : "global";
	const [scope, setScope] = useState<PermissionScope>(defaultScope);
	const [savedScope, setSavedScope] = useState<PermissionScope>(defaultScope);
	const invalidScope = (scope === "project" && !project) || (scope === "conversation" && !conversationId);
	const [loading, setLoading] = useState(true);

	// Permission rule form
	const [savingRule, setSavingRule] = useState(false);
	const [ruleTool, setRuleTool] = useState("bash");
	const [ruleAction, setRuleAction] = useState<PermissionAction>("ask");
	const [rulePath, setRulePath] = useState("");
	const [ruleCmd, setRuleCmd] = useState("");
	const [syncMsg, setSyncMsg] = useState("");
	const [savingLocalCompute, setSavingLocalCompute] = useState(false);
	const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
	useEffect(() => {
		if (!armedDeleteId) return;
		const timer = window.setTimeout(() => setArmedDeleteId(null), 3200);
		return () => window.clearTimeout(timer);
	}, [armedDeleteId]);

	// Hook form
	const [hookEvent, setHookEvent] = useState<HookEventName>("PreToolUse");
	const [hookType, setHookType] = useState<HookHandlerType>("command");
	const [hookMatcher, setHookMatcher] = useState("");
	const [hookCommand, setHookCommand] = useState("");
	const [hookUrl, setHookUrl] = useState("");
	const [hookEnvVars, setHookEnvVars] = useState("");
	const [hookScope, setHookScope] = useState<"project" | "user">(project ? "project" : "user");
	const [hookTestResult, setHookTestResult] = useState<HookRunResult | null>(null);

	// Skill form
	const [skillName, setSkillName] = useState("");
	const [skillDesc, setSkillDesc] = useState("");
	const [skillBody, setSkillBody] = useState("");
	const [skillScope, setSkillScope] = useState<"project" | "user">(project ? "project" : "user");

	const [editing, setEditing] = useState<SkillDefinitionEntry>();
	const [removed, setRemoved] = useState<RemovedSkill[]>([]);
	const [savingSkill, setSavingSkill] = useState(false);
	const skillGeneration = useRef(0);
	const [skillError, setSkillError] = useState("");
	const guard = useEditorGuard(" Skill ", [skillName, skillDesc, skillBody, skillScope], savingSkill);

	const ruleDirty = scope !== savedScope || ruleTool !== "bash" || ruleAction !== "ask" || !!rulePath || !!ruleCmd;
	const pendingConfig = ruleDirty || !!hookCommand || !!hookUrl || !!hookMatcher || !!hookEnvVars;
	useExitGuard(pendingConfig || savingRule);
	const editSkill = (item?: SkillDefinitionEntry) => {
		guard.reset();
		setEditing(item);
		setSkillName(item?.name ?? "");
		setSkillDesc(item?.description ?? "");
		setSkillBody(item?.body ?? "");
		setSkillScope(item?.scope === "user" || !project ? "user" : "project");
		setSkillError("");
	};
	const [execPaths, setExecPaths] = useState<Record<string, string>>({});

	const requestId = useRef(0);
	const load = async (silent = false) => {
		const id = ++requestId.current;
		const generation = skillGeneration.current;
		if (!silent) setLoading(true);
		try {
			const [toolList, , execList, hookList, skillList, removedList] = await Promise.all([
				window.pi.tools.list(conversationId),
				window.pi.permissions.list(conversationId).then(settings => {
					if (id === requestId.current) setPerms(settings);
				}),
				window.pi.externalAgents.executors(),
				window.pi.hooks.list(project).catch(() => []),
				window.pi.skills.list(project).catch(() => []),
				window.pi.skills.removed(project).catch(() => []),
			]);
			if (id !== requestId.current) return;
			setTools(toolList);
			setExecutors(execList);
			setHooks(hookList);
			if (generation === skillGeneration.current) {
				setSkills(skillList);
				setRemoved(removedList);
			}
		} catch (error) {
			if (id === requestId.current) fail(error);
		} finally {
			if (id === requestId.current) setLoading(false);
		}
	};

	useEffect(() => {
		let mounted = true;
		setPerms(null);
		void load(false);
		const unsub = window.pi.tools.onEvent(() => {
			if (mounted) void load(true);
		});
		return () => {
			mounted = false;
			requestId.current++;
			unsub();
		};
	}, [conversationId, project]);

	const toggleExecutor = async (exec: ExecutorStatus) => {
		try {
			setExecutors(await window.pi.externalAgents.configure({ id: exec.id, enabled: !exec.enabled }));
		} catch (error) {
			fail(error);
		}
	};

	const checkExecutors = async () => {
		setCheckingExecutors(true);
		try {
			setExecutors(await window.pi.externalAgents.executors({ verifyCompatibility: true }));
		} catch (error) {
			fail(error);
		} finally {
			setCheckingExecutors(false);
		}
	};

	const setLocalComputeBlocked = async (blocked: boolean) => {
		if (!conversationId) return;
		setSavingLocalCompute(true);
		try {
			setPerms(await window.pi.permissions.setProjectLocalCompute(conversationId, blocked));
		} catch (error) {
			fail(error);
		} finally {
			setSavingLocalCompute(false);
		}
	};

	const saveExecutorPath = async (id: ExecutorStatus["id"], pathValue: string | null) => {
		try {
			setExecutors(await window.pi.externalAgents.configure({ id, executable: pathValue }));
			setExecPaths((prev) => ({ ...prev, [id]: "" }));
		} catch (error) {
			fail(error);
		}
	};

	const toggleTool = async (tool: DesktopToolInfo, enabled: boolean | null) => {
		if (invalidScope) return;
		try {
			setTools(
				await window.pi.tools.setEnabled({
					name: tool.name,
					enabled,
					scope,
					conversationId,
					project,
				}),
			);
		} catch (error) {
			fail(error);
		}
	};

	const addRule = async (event: React.FormEvent) => {
		event.preventDefault();
		if (!ruleTool.trim() || savingRule || invalidScope) return;
		const rule: PermissionRule = {
			id: `ui-${Date.now().toString(36)}`,
			scope,
			project: scope === "project" ? project : undefined,
			conversationId: scope === "conversation" ? conversationId : undefined,
			action: ruleAction,
			tool: ruleTool.trim(),
			path: rulePath.trim() || undefined,
			command: ruleCmd.trim()
				? /\s/.test(ruleCmd.trim())
					? { type: "prefix", argv: ruleCmd.trim().split(/\s+/) }
					: { type: "exact", value: ruleCmd.trim() }
				: undefined,
		};
		if (rule.action === "allow") {
			const where = scope === "global" ? "所有项目" : scope === "project" ? "当前项目" : "当前会话";
			const limits = [rule.path && "路径 " + rule.path, rule.command && (rule.command.type === "prefix" ? "命令前缀 " : "精确命令 ") + ruleCmd.trim()].filter(Boolean);
			if (!await guard.confirm({
				title: limits.length ? "确认添加允许规则？" : "允许此范围内的所有匹配操作？",
				message: where + " · " + rule.tool + " · " + (limits.join("，") || "不限制路径和命令") +
					"。匹配的操作可能无需再次确认。禁止规则和沙箱仍然生效。",
				confirmLabel: "确认允许", destructive: true,
			})) return;
		}
		setSavingRule(true);
		try {
			setPerms(await window.pi.permissions.upsert(rule));
			setSavedScope(scope);
			setRuleAction("ask");
			setRuleTool("bash");
			setRulePath("");
			setRuleCmd("");
		} catch (error) {
			fail(error);
		} finally { setSavingRule(false); }
	};

	const removeRule = async (id: string) => {
		try {
			setPerms(await window.pi.permissions.remove(id));
		} catch (error) {
			fail(error);
		}
	};

	const importClaudeRules = async () => {
		try {
			const res = await window.pi.importClaudePermissions();
			setPerms(await window.pi.permissions.list(conversationId));
			const skipped = res.skipped ?? [];
			const msg = `已从 .claude/settings.json 导入 ${res.imported ?? 0} 条规则` +
				(skipped.length ? `；${skipped.length} 条无法等价转换、未导入：${skipped.slice(0, 5).join("，")}${skipped.length > 5 ? " 等" : ""}` : "");
			setSyncMsg(msg);
			onNotice?.(msg);
		} catch (error) {
			fail(error);
		}
	};

	const exportClaudeRules = async () => {
		try {
			const res = await window.pi.exportClaudePermissions();
			const msg = `已导出 ${res.exported ?? 0} 条项目规则到 ${res.path}`;
			setSyncMsg(msg);
			onNotice?.(msg);
		} catch (error) {
			fail(error);
		}
	};

	const addHook = async (event: React.FormEvent) => {
		event.preventDefault();
		if (hookType === "http" ? !hookUrl.trim() : !hookCommand.trim()) return;
		const allowedEnvVars = hookEnvVars
			.split(",")
			.map((v) => v.trim())
			.filter(Boolean);
		try {
			const next = await window.pi.hooks.save({
				event: hookEvent,
				handlerType: hookType,
				matcher: hookMatcher.trim() || undefined,
				...(hookType === "http"
					? { url: hookUrl.trim(), ...(allowedEnvVars.length ? { allowedEnvVars } : {}) }
					: { command: hookCommand.trim() }),
				scope: project ? hookScope : "user",
				project,
			});
			setHooks(next);
			setHookMatcher("");
			setHookCommand("");
			setHookUrl("");
			setHookEnvVars("");
			onNotice?.("已保存 Hook");
		} catch (error) {
			fail(error);
		}
	};

	const deleteHook = async (entry: HookEntry) => {
		if (entry.scope === "agent") return;
		try {
			setHooks(await window.pi.hooks.remove({ id: entry.id, scope: entry.scope, project }));
		} catch (error) {
			fail(error);
		}
	};

	const runTestHook = async () => {
		try {
			const res = await window.pi.hooks.test({
				event: hookEvent,
				toolName: hookMatcher.trim() || "bash",
				toolInput: { command: "echo test" },
				prompt: "hook test",
				agentType: hookMatcher.trim() || "Explore",
				trigger: "manual",
				notificationType: "permission_prompt",
				project,
			});
			setHookTestResult(res);
		} catch (error) {
			fail(error);
		}
	};

	const updateSkills = async (operation: () => Promise<SkillDefinitionEntry[]>, message: string, clear = false) => {
		if (savingSkill) return;
		setSavingSkill(true);
		setSkillError("");
		try {
			const updated = await operation();
			skillGeneration.current++;
			setSkills(updated);
			if (clear) editSkill();
			setRemoved(await window.pi.skills.removed(project));
			onNotice?.(message);
		} catch (cause) {
			setSkillError(editorErrorMessage(cause));
		} finally {
			setSavingSkill(false);
		}
	};

	const addSkill = (event: React.FormEvent) => {
		event.preventDefault();
		void updateSkills(() => window.pi.skills.save({
			name: skillName.trim(), description: skillDesc.trim(), body: skillBody.trim(),
			scope: skillScope, project, revision: editing?.revision,
		}), editing ? "Skill 已更新" : "已创建 Skill", true);
	};

	const deleteSkill = async (item: SkillDefinitionEntry) => {
		const scope = item.scope;
		if (scope === "bundled" || !item.editable) return;
		if (!await guard.confirm({
			title: "移除 Skill " + item.name + "？",
			message: (scope === "project" ? "当前项目" : "用户全局") + " · 仅移除 1 个定义文件 " + item.filePath +
				"。脚本和参考资料保留。备份存放在原目录，可从「已移除」恢复。",
			confirmLabel: "确认删除 Skill " + item.name, destructive: true,
		})) return;
		await updateSkills(() => window.pi.skills.remove({ name: item.name, scope, revision: item.revision, project }), "已移除定义，可从已移除列表恢复", editing?.id === item.id);
	};

	const requestClose = async () => {
		if (savingSkill || savingRule) return;
		if (pendingConfig) {
			if (await guard.confirm({ title: "放弃未保存的配置更改？", message: "未添加的规则、Hook 或 Skill 将丢失。", confirmLabel: "放弃更改", destructive: true })) close();
		} else await guard.leave(close);
	};

	const term = filter.trim().toLowerCase();
	const filteredTools = tools.filter((t) =>
		[t.name, t.source, t.namespace, t.description, toolSummary[t.name], t.source === "builtin" && "内置"]
			.some(text => text && text.toLowerCase().includes(term)),
	);

	return (
		<Modal title="工具、MCP 与权限规则" close={() => void requestClose()} wide>
			<div className="simple-dialog pi-utilities pi-tools">
				<div className="cc-controls-head-row">
					<SlidingTabList className="cc-modal-tabs" role="tablist">
						<button type="button" role="tab" aria-selected={tab === "tools"} onClick={() => setTab("tools")}>
							<Wrench size={14} /> 工具与 MCP ({tools.length})
						</button>
						<button type="button" role="tab" aria-selected={tab === "permissions"} onClick={() => setTab("permissions")}>
							<ShieldCheck size={14} /> 权限规则 {!!perms?.rules.length && <>({perms.rules.length})</>}
						</button>
						<button type="button" role="tab" aria-selected={tab === "hooks"} onClick={() => setTab("hooks")}>
							<Webhook size={14} /> Hooks {!!hooks.length && <>({hooks.length})</>}
						</button>
						<button type="button" role="tab" aria-selected={tab === "skills"} onClick={() => setTab("skills")}>
							<BookMarked size={14} /> Skills ({skills.length})
						</button>
						<button type="button" role="tab" aria-selected={tab === "executors"} onClick={() => setTab("executors")}>
							<Cpu size={14} /> 外部执行器 ({executors.filter((e) => e.available).length}/{executors.length})
						</button>
					</SlidingTabList>
					{loading && (
						<span className="cc-controls-sync-pill" role="status" aria-live="polite">
							同步中…
						</span>
					)}
				</div>

				{(tab === "tools" || tab === "permissions") && (
					<div className="cc-modal-scope">
						<span>作用域</span>
						<SelectPopover
							ariaLabel="规则作用域"
							disabled={savingRule}
							direction="down"
							value={scope}
							options={[
								{ value: "conversation", label: "当前会话", disabled: !conversationId },
								{ value: "project", label: "当前项目", disabled: !project },
								{ value: "global", label: "全局默认" },
							]}
							onChange={(val) => {
								setScope(val as PermissionScope);
								if (tab === "tools" && !ruleDirty) setSavedScope(val as PermissionScope);
							}}
						/>
						{tab === "tools" && (
							<input
								className="cc-filter-input"
								aria-label="过滤工具"
								placeholder="搜索工具、MCP 服务或说明"
								value={filter}
								onChange={(e) => setFilter(e.target.value)}
							/>
						)}
					</div>
				)}

				<div key={tab} className="cc-tab-panel">
				{tab === "tools" && (
					<div className="cc-controls-body pi-tool-directory">
						<div className="cc-list-scroll">
							{filteredTools.map((tool) => (
								<div key={tool.name} className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											<strong>{tool.name}</strong>
											<span className="cc-source-tag">{tool.namespace || (tool.source === "builtin" ? "内置" : tool.source)}</span>
											{tool.deferred && <span className="cc-source-tag muted">延迟加载</span>}
										</div>
										<details className="pi-tool-description">
											<summary>{toolSummary[tool.name] ?? "查看工具说明"}</summary>
											<p>{tool.description}</p>
										</details>
									</div>
									<div className="cc-tool-ctrl-actions">
										{tool.override !== undefined && (
											<button
												type="button"
												className="cc-mini-btn"
												title="恢复继承默认"
												onClick={() => void toggleTool(tool, null)}
											>
												恢复默认
											</button>
										)}
										<button
											type="button"
											role="switch"
											aria-label={tool.name + " 工具"}
											aria-checked={tool.enabled}
											className={`cc-toggle-btn cc-switch-pill ${tool.enabled ? "on" : "off"}`}
											onClick={() => void toggleTool(tool, !tool.enabled)}
										>
											<span className="cc-switch-track" aria-hidden="true">
												<span className="cc-switch-thumb" />
											</span>
											<span>{tool.enabled ? "已启用" : "已停用"}</span>
										</button>
									</div>
								</div>
							))}
							{loading && !tools.length && (
								<div className="cc-skeleton-stack" aria-hidden="true">
									<span className="cc-skeleton-card" />
									<span className="cc-skeleton-card" />
								</div>
							)}
							{!loading && !filteredTools.length && <p className="subtle-note">没有匹配的工具。</p>}
						</div>
					</div>
				)}

				{tab === "permissions" && !perms && (
					<div className="cc-controls-body">
						{loading ? <p role="status" className="subtle-note">正在读取权限规则…</p> : (
							<div className="pi-task-empty" role="alert">
								<strong>无法读取权限规则</strong>
								<button type="button" className="secondary-button" onClick={() => void load()}>重试</button>
							</div>
						)}
					</div>
				)}
				{tab === "permissions" && perms && (
					<div className="cc-controls-body">
						{project && conversationId && (
							<label className="live-setting-toggle cc-perm-sync-toggle">
								<input type="checkbox" checked={perms.effective.blockLocalCompute === true}
									disabled={savingLocalCompute}
									onChange={(event) => void setLocalComputeBlocked(event.target.checked)} />
								<span>拦截已识别的本机推理与评测命令（此项目）</span>
							</label>
						)}
						<form className="cc-rule-form" inert={savingRule} onSubmit={(e) => void addRule(e)}>
							<div className="pi-rule-action">规则动作<SelectPopover
								ariaLabel="规则动作"
								direction="down"
								value={ruleAction}
								options={[
									{ value: "allow", label: "允许 (allow)" },
									{ value: "ask", label: "询问 (ask)" },
									{ value: "deny", label: "禁止 (deny)" },
								]}
								onChange={(val) => setRuleAction(val as PermissionAction)}
							/></div>
							<label>工具匹配<input aria-label="工具匹配" placeholder="如 bash、read 或 mcp__*" value={ruleTool} onChange={(e) => setRuleTool(e.target.value)} /></label>
							<label>路径匹配<input aria-label="路径匹配" placeholder="可选，如 **/.env" value={rulePath} onChange={(e) => setRulePath(e.target.value)} /></label>
							<label>命令匹配<input aria-label="命令匹配" placeholder="可选，如 npm test" value={ruleCmd} onChange={(e) => setRuleCmd(e.target.value)} /></label>
							<button type="submit" disabled={!ruleTool.trim() || savingRule || invalidScope} className="primary-button">
								<Plus size={14} /> 添加
							</button>
						</form>
						{project && (
							<div className="cc-perm-sync-bar">
								<button type="button" className="cc-mini-btn" onClick={() => void importClaudeRules()}>
									<Download size={12} /> 导入 .claude/settings.json
								</button>
								<button type="button" className="cc-mini-btn" onClick={() => void exportClaudeRules()}>
									<Upload size={12} /> 导出项目规则到 .claude/settings.json
								</button>
								{syncMsg && <span className="subtle-note">{syncMsg}</span>}
							</div>
						)}
						<div className="cc-list-scroll">
							{perms.rules.map((rule) => (
								<div key={rule.id} className="cc-rule-row">
									<span className={`cc-action-badge ${rule.action}`}>{rule.action}</span>
									<span className="cc-rule-main">
										<code>{rule.tool}</code>
										{rule.path && <span className="cc-rule-extra">path: {rule.path}</span>}
										{rule.domain && <span className="cc-rule-extra">domain: {rule.domain}</span>}
										{rule.command && (
											<span className="cc-rule-extra">
												cmd: {rule.command.type === "exact" ? rule.command.value : `${rule.command.argv.join(" ")} *`}
											</span>
										)}
									</span>
									<span className="cc-source-tag">{rule.scope}</span>
									{armedDeleteId === `rule:${rule.id}` ? (
										<div className="cc-tool-ctrl-actions">
											<button type="button" className="cc-mini-btn" onClick={() => setArmedDeleteId(null)}>取消</button>
											<button type="button" className="cc-mini-btn danger" onClick={() => { setArmedDeleteId(null); void removeRule(rule.id); }}>
												确认删除
											</button>
										</div>
									) : (
										<button type="button" className="cc-mini-btn danger" aria-label={`删除规则 ${rule.id}`} onClick={() => setArmedDeleteId(`rule:${rule.id}`)}>
											<Trash2 size={13} />
										</button>
									)}
								</div>
							))}
							{!perms.rules.length && <p className="subtle-note">暂无自定义权限规则。当前模式为「{PERMISSION_LABEL[perms.effective.dontAsk && perms.effective.mode === "ask" ? "dontAsk" : perms.effective.mode]}」。</p>}
						</div>
					</div>
				)}

				{tab === "hooks" && (
					<div className="cc-controls-body">
						<form className="cc-hook-form cc-hook-form-wide" onSubmit={(e) => void addHook(e)}>
							<div className="pi-hook-field">触发事件
								<SelectPopover
									ariaLabel="Hook 事件"
									direction="down"
									value={hookEvent}
									options={HOOK_EVENTS.map((ev) => ({ value: ev, label: ev }))}
									onChange={(val) => setHookEvent(val as HookEventName)}
								/>
							</div>
							<div className="pi-hook-field">执行方式
								<SelectPopover
									ariaLabel="Hook 类型"
									direction="down"
									value={hookType}
									options={[
										{ value: "command", label: "Shell 命令" },
										{ value: "http", label: "HTTP Webhook" },
									]}
									onChange={(val) => setHookType(val as HookHandlerType)}
								/>
							</div>
							<div className="pi-hook-field">作用域
								<SelectPopover
									ariaLabel="Hook 作用域"
									direction="down"
									value={hookScope}
									options={[
										{ value: "project", label: "当前项目 (.pi/hooks.json)", disabled: !project },
										{ value: "user", label: "全局用户" },
									]}
									onChange={(val) => setHookScope(val as "project" | "user")}
								/>
							</div>
							<label className="pi-hook-field">匹配正则（可选）<input aria-label="Hook 匹配器" placeholder="如 Bash|Write" value={hookMatcher} onChange={(e) => setHookMatcher(e.target.value)} /></label>
							{hookType === "http" ? (
								<>
									<label className="pi-hook-field">请求地址<input aria-label="Hook URL" type="url" placeholder="https://example.com/hook" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} /></label>
									<label className="pi-hook-field">允许的环境变量（可选）<input aria-label="允许的环境变量" placeholder="用逗号分隔 Header 变量" value={hookEnvVars} onChange={(e) => setHookEnvVars(e.target.value)} /></label>
								</>
							) : (
								<label className="pi-hook-field">Shell 命令<input aria-label="Hook 命令" placeholder="通过标准输入接收事件 JSON" value={hookCommand} onChange={(e) => setHookCommand(e.target.value)} /></label>
							)}
							<div className="pi-hook-actions">
								<button type="submit" className="primary-button">
									<Plus size={14} /> 添加 Hook
								</button>
								<button type="button" className="secondary-button" onClick={() => void runTestHook()} title="按当前事件模拟执行匹配 Hooks">
									<Play size={13} /> 测试触发
								</button>
							</div>
						</form>
						{hookTestResult && (
							<div className="cc-hook-test-out">
								执行 {hookTestResult.executedCount} 个 Hook · {hookTestResult.blocked ? `已拦截：${hookTestResult.reason}` : "放行"}
								{hookTestResult.additionalContext ? ` · 上下文：${hookTestResult.additionalContext}` : ""}
							</div>
						)}
						{hooksDisabled && (
							<p className="subtle-note cc-settings-current">已在设置中停用全部 Hooks，下面的 Hook 暂不运行。</p>
						)}
						<p className="subtle-note">从用户和受信任项目的 Claude 设置及项目 .pi/hooks.json 读取。测试会实际运行匹配的命令或请求。</p>
						<div className="cc-list-scroll">
							{hooks.map((item) => (
								<div key={item.id} className="cc-rule-row">
									<span className="cc-source-tag">{item.event}</span>
									<span className="cc-source-tag muted">{item.handlerType === "http" ? "HTTP" : "CMD"}</span>
									<span className="cc-rule-main" title={item.sourceFile}>
										<code>{item.handlerType === "http" ? item.url : item.command}</code>
										{item.matcher && <span className="cc-rule-extra">matcher: {item.matcher}</span>}
									</span>
									<span className="cc-source-tag muted">{item.scope}</span>
									{item.editable && (
										armedDeleteId === `hook:${item.id}` ? (
											<div className="cc-tool-ctrl-actions">
												<button type="button" className="cc-mini-btn" onClick={() => setArmedDeleteId(null)}>取消</button>
												<button type="button" className="cc-mini-btn danger" onClick={() => { setArmedDeleteId(null); void deleteHook(item); }}>
													确认删除
												</button>
											</div>
										) : (
											<button type="button" className="cc-mini-btn danger" aria-label={`删除 Hook ${item.id}`} onClick={() => setArmedDeleteId(`hook:${item.id}`)}>
												<Trash2 size={13} />
											</button>
										)
									)}
								</div>
							))}
							{!loading && !hooks.length && <p className="subtle-note">尚未配置声明式 Hooks。</p>}
						</div>
					</div>
				)}

				{tab === "skills" && (
					<div className="cc-skill-layout">
						<form className="cc-skill-form" onChange={() => setSkillError("")} onSubmit={addSkill}>
							<div className="cc-skill-title"><strong>{editing ? "编辑 Skill" : "新建 Skill"}</strong>
								{editing && <button type="button" className="cc-mini-btn" onClick={() => void guard.leave(() => editSkill())}>取消编辑</button>}
							</div>
							<label>名称<input aria-label="Skill 名称" disabled={savingSkill || !!editing} placeholder="例如 lint-check" value={skillName} onChange={(e) => setSkillName(e.target.value)} /></label>
							<div>保存位置
								<SelectPopover field ariaLabel="Skill 作用域" direction="down" align="right" value={skillScope} disabled={savingSkill || !!editing}
									options={[{ value: "project", label: "当前项目 (.pi/skills)", disabled: !project }, { value: "user", label: "用户全局" }]}
									onChange={(val) => setSkillScope(val as "project" | "user")} />
							</div>
							<label>使用场景<input aria-label="Skill 描述" disabled={savingSkill} placeholder="何时使用此技能" value={skillDesc} onChange={(e) => setSkillDesc(e.target.value)} /></label>
							<label>指令正文<textarea aria-label="Skill 指令正文" disabled={savingSkill} rows={5} placeholder="执行步骤和要求" value={skillBody} onChange={(e) => setSkillBody(e.target.value)} /></label>
							<div className="cc-skill-form-actions">
								{skillError && <p className="cc-agent-error" role="alert">{skillError}</p>}
								<button type="submit" className="primary-button" disabled={savingSkill || !skillName.trim() || !skillDesc.trim() || !skillBody.trim()}>
									{editing ? "更新 Skill" : "保存 Skill"}
								</button>
							</div>
						</form>
						<div className="cc-skill-catalog">
							{removed.length > 0 && <details><summary>已移除 ({removed.length})</summary>
								{removed.map(item => <div className="cc-skill-entry" key={item.archive}>
									<strong>/{item.name}</strong> · {item.scope === "user" ? "全局" : "项目"} · {new Date(item.removedAt).toLocaleString()}
									<button type="button" className="cc-mini-btn" disabled={savingSkill} onClick={() => void updateSkills(() => window.pi.skills.restore({ ...item, project }), "已恢复 Skill")}>恢复</button>
								</div>)}
							</details>}
							{skills.map(item => <div key={item.id} className="cc-skill-entry">
								<div className="cc-skill-title">
									<strong>/{item.name}</strong>
									<small>{item.scope === "bundled" ? "内置" : item.scope === "user" ? "全局" : "项目"}</small>
									{item.editable && <>
										<button type="button" className="cc-mini-btn" disabled={savingSkill} aria-label={"编辑 Skill " + item.name} onClick={() => void guard.leave(() => editSkill(item))}>编辑</button>
										<button type="button" className="cc-mini-btn danger" disabled={savingSkill || (guard.dirty && editing?.id === item.id)}
											aria-label={"删除 Skill " + item.name} onClick={() => void deleteSkill(item)}><Trash2 size={14} /></button>
									</>}
								</div>
								<details><summary>{item.description}</summary><pre>{item.body}</pre></details>
							</div>)}
						</div>
					</div>
				)}

				{tab === "executors" && (
					<div className="cc-controls-body">
						<div className="cc-tool-ctrl-row">
							<p className="cc-tool-ctrl-desc">兼容性检查读取本机 CLI 版本和协议，不发起模型请求。</p>
							<button type="button" className="cc-mini-btn" disabled={checkingExecutors || !executors.some((item) => item.executable)}
								onClick={() => void checkExecutors()}>
								{checkingExecutors ? "检查中…" : "检查兼容性"}
							</button>
						</div>
						<div className="cc-list-scroll">
							{executors.map((exec) => (
								<div key={exec.id} className="cc-exec-card">
									<div className="cc-tool-ctrl-row">
										<div className="cc-tool-ctrl-info">
											<div className="cc-tool-ctrl-name">
												<strong>{exec.label ?? exec.id}</strong>
												{exec.label && exec.label !== exec.id && <span className="cc-source-tag muted">{exec.id}</span>}
												<span className={`cc-action-badge ${exec.available ? "allow" : "deny"}`}>
													{exec.compatibility === "incompatible" ? "版本不兼容"
														: exec.compatibility === "compatible" ? "兼容"
															: exec.available ? "已安装" : "未检测到"}
												</span>
												{exec.version && <span className="cc-source-tag">{exec.version}</span>}
												<span className="cc-source-tag muted">{exec.capabilities.transport}</span>
											</div>
											<p className="cc-tool-ctrl-desc">
												{exec.error || exec.executable || "可通过 Agent 工具的 executor 参数直接委派"}
											</p>
											{exec.installCommand && !exec.available && (
												<p className="cc-tool-ctrl-desc">
													在终端安装 <code className="cc-exec-install-command">{exec.installCommand}</code>
												</p>
											)}
										</div>
										<div className="cc-tool-ctrl-actions">
											<button
												type="button"
												role="switch"
												aria-label={(exec.label ?? exec.id) + " 执行器"}
												aria-checked={exec.enabled}
												disabled={checkingExecutors}
												className={`cc-toggle-btn cc-switch-pill ${exec.enabled ? "on" : "off"}`}
												onClick={() => void toggleExecutor(exec)}
											>
												<span className="cc-switch-track" aria-hidden="true">
													<span className="cc-switch-thumb" />
												</span>
												<span>{exec.enabled ? "已启用" : "已停用"}</span>
											</button>
										</div>
									</div>
									<form
										className="cc-exec-path-row"
										onSubmit={(event) => {
											event.preventDefault();
											const val = (execPaths[exec.id] ?? "").trim();
											if (val) void saveExecutorPath(exec.id, val);
										}}
									>
										<input
											aria-label={`${exec.id} 可执行文件路径`}
											placeholder={exec.executable || `自定义 ${exec.id} 绝对路径…`}
											value={execPaths[exec.id] ?? ""}
											disabled={checkingExecutors}
											onChange={(event) => setExecPaths((prev) => ({ ...prev, [exec.id]: event.target.value }))}
										/>
										<button type="submit" className="cc-mini-btn" disabled={checkingExecutors || !(execPaths[exec.id] ?? "").trim()}>
											应用路径
										</button>
										{exec.executable && (
											<button type="button" className="cc-mini-btn" disabled={checkingExecutors} onClick={() => void saveExecutorPath(exec.id, null)}>
												恢复自动探测
											</button>
										)}
									</form>
								</div>
							))}
						</div>
					</div>
				)}
				</div>
			</div>
		{guard.confirmation}
		</Modal>
	);
}
