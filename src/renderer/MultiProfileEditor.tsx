import { createPortal } from "react-dom";
import { formatEffort } from "./effort-labels.ts";
import { useEffect, useState } from "react";
import { Crown, Code2, ScanLine } from "lucide-react";
import { CODEX_CONTROLLER } from "../multi-agent.ts";
import {
	ACCESS_LABELS,
	TIERS,
	multiResources,
	recommendRoles,
	taskRoute,
	type MultiCatalog,
	type MultiResource,
	type ProfileAction,
	type ModelRating,
} from "../multi-profiles.ts";
import {
	MULTI_EXECUTORS,
	type MultiAgentSettings,
	type MultiExecutorId,
	type Settings,
	type Snapshot,
	type ThinkingLevel,
} from "../shared.ts";
import { useConfirmation } from "./ConfirmationDialog.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import { AnimatedDetails } from "./SmoothCollapse.tsx";
import "./multi-profiles.css";

import { externalExecutorDefinitions } from "../external-registry.ts";
const channels: Record<string, string> = {
	...Object.fromEntries(externalExecutorDefinitions.map(d => [d.id,d.label])),
	"pi-model": "Pi",
	codex: "Codex",
	claude: "Claude Code",
	kimi: "Kimi Code",
};
const roles = [
	{ name: "主控", icon: Crown },
	{ name: "实现", icon: Code2 },
	{ name: "审查", icon: ScanLine },
] as const;
type Role = (typeof roles)[number]["name"];
const reviewPolicies = { always: "每次独立审查", important: "重要改动独立审查", "on-demand": "按需审查" };
function label(row: MultiResource) {
	return row.native === "kimi"
		? row.id.slice(row.id.indexOf("/") + 1) + " · " + row.name
		: row.id + " · " + (row.native ? row.name : "Pi · " + row.channel.replace(/^desktop-/, ""));
}
function roleSelection(config: MultiAgentSettings, role: Role, resources: MultiResource[]) {
	if (role === "主控") {
		const c = config.controller;
		return {
			row: resources.find((r) => r.controller && r.controller === c?.model?.provider && r.id === c?.model?.id),
			model: c?.model?.id,
			effort: c?.nativeEffort ?? c?.thinkingLevel,
		};
	}
	const id = role === "实现" ? config.implementation : config.reviewer?.executor;
	const binding = role === "实现" ? id && config.executors?.[id] : config.reviewer;
	return {
		row: resources.find((r) => taskRoute(r).executor === id && taskRoute(r).model === binding?.model),
		model: binding?.model ?? (id ? channels[id] + " 默认模型" : undefined),
		effort: binding?.effort,
	};
}
export function MultiProfileEditor({
	settings,
	apply,
	onDirty,
	actions,
}: {
	actions: HTMLElement | null;
	settings: Settings;
	apply(s: Snapshot): void;
	onDirty(value: boolean): void;
}) {
	const { confirm, confirmation } = useConfirmation();
	const lib = settings.multiProfiles ?? { saved: [] },
		active = lib.active ?? "当前配置";
	const [draft, setDraft] = useState<MultiAgentSettings>(settings.multiAgent ?? {});
	const [source, setSource] = useState(active);
	const [name, setName] = useState(lib.saved.some((s) => s.name === active) ? active : active + " · 自定义");
	const [dirty, setDirty] = useState(false),
		[busy, setBusy] = useState(false),
		[notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
	const [pendingDetection,setPendingDetection] = useState<boolean>();
	const [catalog, setCatalog] = useState<MultiCatalog>(),
		[revision, refresh] = useState(0),
		[inspected, setInspected] = useState("");
	useEffect(() => {
		onDirty(dirty);
	}, [dirty, onDirty]);
	useEffect(() => {
		if (!lib.autoDetect) { setCatalog(undefined); return; }
		let live = true,
			timer: ReturnType<typeof setTimeout>;
		async function read(refreshNow: boolean) {
			try {
				const c = await window.pi.multiCatalog(refreshNow ? "refresh" : "auto");
				if (!live) return;
				setCatalog(c);
				timer = setTimeout(() => void read(false), c.scan?.running ? 800 : 60000);
			} catch (e) {
				if (live) setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
			}
		}
		void read(revision > 0);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [revision, lib.autoDetect]);
	const rows = catalog ? multiResources(catalog) : [],
		usable = rows.filter((r) => r.access === "confirmed");
	const reports = TIERS.map(t => lib.autoDetect && catalog ? recommendRoles(catalog,t,lib) : undefined);
	const plans = reports.map(r => r?.complete && !catalog?.scan?.running ? r.config : undefined);
	const saved = lib.saved.find((p) => p.name === source);
	const allowed =
		draft.allowed ??
		MULTI_EXECUTORS.filter(
			(id) =>
				usable.some((r) => taskRoute(r).executor === id) ||
				id === draft.implementation ||
				id === draft.reviewer?.executor,
		);
	function edit(config: MultiAgentSettings) {
		setDraft(config);
		setDirty(true);
		setNotice(null);
	}
	function load(config: MultiAgentSettings, title: string, isSaved: boolean) {
		setDraft(config);
		setSource(title);
		setName(isSaved ? title : title + " · 自定义");
		setDirty(false);
		setNotice(null);
	}
	async function update(action: ProfileAction) {
		if (
			dirty &&
			["apply", "undo", "activate"].includes(action.type) &&
			!(await confirm({ title: "放弃未保存的方案更改？", confirmLabel: "切换方案" }))
		)
			return;
		if (
			action.type === "delete" &&
			!(await confirm({ title: "删除「" + action.name + "」？", confirmLabel: "删除", destructive: true }))
		)
			return;
		if (action.type === "detection") setPendingDetection(action.enabled);
		setBusy(true);
		try {
			const next = await window.pi.updateMultiProfile(action);
			apply(next);
			if (action.type === "detection") { setNotice(null); return; }
			if (action.type === "rate") {
				refresh((v) => v + 1);
				return;
			}
			const a = next.settings.multiProfiles?.active ?? "当前配置";
			if (action.type === "save") {
				load(action.config, action.name, true);
				setNotice({ text: "已保存方案" });
			} else if (action.type === "rename") {
				load(draft, action.newName, true);
				setNotice({ text: "方案已重命名" });
			} else {
				load(next.settings.multiAgent ?? {}, a, !!next.settings.multiProfiles?.saved.some((p) => p.name === a));
				setNotice({ text: action.type === "delete" ? "方案已删除" : "已应用到下一轮 multi 任务" });
			}
		} catch (e) {
			setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
		} finally {
			setPendingDetection(undefined);
			setBusy(false);
		}
	}
	function select(role: Role, row: MultiResource | undefined, effort?: string) {
		const c = { ...draft };
		if (role === "主控") {
			c.controller = row
				? {
						model: { provider: row.controller!, id: row.id },
						...(row.controller === CODEX_CONTROLLER
							? { nativeEffort: effort }
							: { thinkingLevel: effort as ThinkingLevel }),
					}
				: undefined;
		} else {
			const route = row && taskRoute(row);
			if (route && c.allowed && !c.allowed.includes(route.executor)) c.allowed = [...c.allowed, route.executor];
			if (role === "实现") {
				c.implementation = route?.executor;
				if (route) {
					c.executors = { ...c.executors, [route.executor]: { model: route.model, effort } };
					c.fallbacks = c.fallbacks?.filter((id) => id !== route.executor);
				}
			} else c.reviewer = route ? { ...route, effort } : undefined;
		}
		edit(c);
	}
	const canSave =
		!!name.trim() &&
		!TIERS.some((t) => t === name.trim()) &&
		!lib.saved.some((s) => s.name === name.trim() && name.trim() !== source);
	const inspectedRow = rows.find((r) => r.key === inspected);
	return (
		<section className="multi-profiles" aria-label="Multi 协作方案">
			<header className="multi-heading">
				<div>
					<h3>Multi 协作方案</h3>
					<p>
						正在使用 <strong>{active}</strong>
					</p>
				</div>
				{lib.previous && (
					<button
						className="cc-mini-btn"
						type="button"
						disabled={busy}
						onClick={() => void update({ type: "undo" })}
					>
						撤销切换
					</button>
				)}
			</header>
			<label className="multi-detection">
				<input
					type="checkbox"
					role="switch"
					className="multi-switch-input"
					aria-label="自动识别本机模型"
					checked={pendingDetection ?? !!lib.autoDetect}
					disabled={busy}
					onChange={e => void update({type:"detection",enabled:e.target.checked})}
				/>
				<span className="multi-detection-copy">
					<strong>自动识别本机模型</strong>
					<small>开启后使用本机账号发送简短核验请求，可能消耗额度。</small>
				</span>
			</label>
			{lib.autoDetect && <small className="multi-scan-status" role="status">{!catalog ? "正在发现本机通道…" : catalog.scan?.running ?
				`正在核验 ${catalog.scan.checked}/${catalog.scan.total}，方案将随结果更新` :
				`检测完成，${usable.length} 条通道可用`}</small>}
			{lib.autoDetect && <div className="multi-presets">
				{TIERS.map((tier, i) => (
					<div key={tier} className={`multi-preset-card ${active === tier ? "is-current" : ""} ${!plans[i] ? "is-disabled" : ""}`.trim()}>
						<button
							type="button"
							className="multi-preset-apply"
							aria-label={"应用" + tier}
							disabled={busy || !plans[i]}
							onClick={() => void update({ type: "apply", name: tier, config: plans[i]! })}
						>
							<span className="multi-preset-head">
								<strong>{tier}</strong>
								<span className="multi-preset-badge">{active === tier ? "当前使用" : plans[i] ? "点击应用" : "待核验"}</span>
							</span>
							<small>{["优先能力", "兼顾能力与成本", "优先低成本"][i]}</small>
						</button>
						{reports[i]?.roles.some(r => r.passed === false) && (
							<p className="multi-missing" role="status">{reports[i]?.roles.filter(r => r.passed === false).map(r => r.role).join("、")}抽查未通过，建议手动更换模型。</p>
						)}
						{reports[i] && <AnimatedDetails summary="查看角色与依据">
							{reports[i].roles.map(r => <p key={r.role}><strong>{r.role}</strong> {r.row ?
								<>{label(r.row)} · {formatEffort(r.effort)}<br/>{r.reason}</> :
								catalog?.scan?.running ? "正在核验候选通道" : r.reason}</p>)}
						</AnimatedDetails>}
					</div>
				))}
			</div>}
			{lib.autoDetect && catalog && !catalog.scan?.running && reports[0]?.roles.filter(r => !r.row).map(r =>
				<p className="multi-missing" key={r.role}>{r.reason}</p>)}
			<div className="multi-editor">
				<div className="multi-editor-title">
					<h4>角色配置</h4>
					<SelectPopover
						ariaLabel="编辑方案"
						field
						direction="down"
						align="right"
						disabled={busy}
						value={source}
						options={[...new Set([active, ...TIERS, ...lib.saved.map((s) => s.name), source])].map((n) => ({
							value: n,
							label: n,
							disabled:
								TIERS.includes(n as (typeof TIERS)[number]) &&
								!reports[TIERS.indexOf(n as (typeof TIERS)[number])]?.roles.some((r) => r.row),
						}))}
						onChange={async (title) => {
							if (dirty && !(await confirm({ title: "放弃未保存的方案更改？", confirmLabel: "切换草稿" }))) return;
							const item = lib.saved.find((s) => s.name === title),
								i = TIERS.findIndex((t) => t === title);
							load(item?.config ?? reports[i]?.config ?? settings.multiAgent ?? {}, title, !!item);
						}}
					/>
				</div>
				<div className="multi-role-grid">
					<span />
					<small>模型与调用通道</small>
					<small>思考强度</small>
					{roles.map(({ name: role, icon: Icon }) => {
						const { row, model, effort } = roleSelection(draft, role, rows),
							options = usable.filter((r) => (role === "主控" ? r.controller : role === "审查" ? r.review : true));
						const valid = row && options.includes(row),
							value = valid ? row.key : model ? "legacy" : "";
						return (
							<div className="multi-role" key={role}>
								<strong>
									<Icon size={15} />
									{role}
								</strong>
								<SelectPopover
									ariaLabel={role + "模型"}
									field
									direction="down"
									disabled={busy}
									value={value}
									options={[
										{
											value: "",
											label: role === "主控" ? "沿用会话模型" : role === "实现" ? "由主控分配" : "自动选择只读通道",
										},
										...(value === "legacy"
											? [
													{
														value: "legacy",
														label: `${model}${row || !model?.endsWith(" 默认模型") ? "（未验证）" : ""}`,
														disabled: true,
													},
												]
											: []),
										...options.map((r) => ({
											value: r.key,
											label: label(r),
										})),
									]}
									onChange={(val) =>
										select(
											role,
											options.find((r) => r.key === val),
										)
									}
								/>
								<SelectPopover
									ariaLabel={role + "思考强度"}
									field
									direction="down"
									align="right"
									disabled={busy || !valid || !row.efforts.length}
									value={effort ?? ""}
									options={[
										{ value: "", label: "通道默认" },
										...(row?.efforts.map((v) => ({
											value: v,
											label: formatEffort(v),
										})) ?? []),
										...(effort && !row?.efforts.includes(effort)
											? [{ value: effort, label: formatEffort(effort), disabled: true }]
											: []),
									]}
									onChange={(val) => select(role, row, val || undefined)}
								/>
							</div>
						);
					})}
				</div>
				<div className="multi-save">
					<label>
						方案名称
						<input
							aria-label="方案名称"
							maxLength={60}
							value={name}
							onChange={(e) => {
								setName(e.target.value);
								setDirty(true);
							}}
						/>
					</label>
					{actions && createPortal(<>
					<button
						type="button"
						className="secondary-button"
						data-save-profile
						disabled={busy || !canSave}
						onClick={() => void update({ type: "save", name, config: draft })}
					>
						仅保存
					</button>
					<button
						type="button"
						className="primary-button"
						disabled={busy || !canSave || (!!lib.autoDetect && !reports[0]?.complete)}
						onClick={() => void update({ type: "saveAndApply", name, config: draft })}
					>
						保存并应用
					</button>
					</>, actions)}
				</div>
				{notice ? (
					<div className={notice.error ? "live-error" : "live-notice"} role={notice.error ? "alert" : "status"}>
						<span>{notice.text}</span>
					</div>
				) : dirty ? (
					<small className="multi-dirty-hint" role="status">有未保存的更改</small>
				) : null}
			</div>
			<div className="multi-supplement">
				<AnimatedDetails summary="方案策略与备用通道" bodyClassName="multi-details-body">
					<div className="multi-field-row">
						<span>实现调度</span>
						<SelectPopover
							ariaLabel="实现调度"
							field
							direction="down"
							value={draft.parallelism ?? ""}
							options={[
								{ value: "", label: "主控决定" },
								{ value: "single", label: "逐个执行" },
								{ value: "parallel", label: "独立任务并行" },
							]}
							onChange={(val) =>
								edit({ ...draft, parallelism: (val as MultiAgentSettings["parallelism"]) || undefined })
							}
						/>
					</div>
					<div className="multi-field-row">
						<span>审查策略</span>
						<SelectPopover
							ariaLabel="审查策略"
							field
							direction="down"
							value={draft.reviewPolicy ?? ""}
							options={[
								{ value: "", label: "主控决定" },
								...Object.entries(reviewPolicies).map(([v, l]) => ({ value: v, label: l })),
							]}
							onChange={(val) =>
								edit({
									...draft,
									reviewPolicy: (val as MultiAgentSettings["reviewPolicy"]) || undefined,
								})
							}
						/>
					</div>
					<div>允许主控委派的通道</div>
					<div className="multi-checks">
						{MULTI_EXECUTORS.map((id) => {
							const used =
								draft.implementation === id || draft.reviewer?.executor === id || draft.fallbacks?.includes(id);
							return (
								<label key={id}>
									<input
										type="checkbox"
										disabled={used || !usable.some((r) => taskRoute(r).executor === id)}
										checked={allowed.includes(id)}
										onChange={(e) =>
											edit({
												...draft,
												allowed: MULTI_EXECUTORS.filter((v) =>
													v === id ? e.target.checked : allowed.includes(v),
												),
											})
										}
									/>
									{channels[id]}
									{used ? "（方案使用中）" : ""}
								</label>
							);
						})}
					</div>
					<div className="multi-field-row">
						<span>首选实现通道不可用时</span>
						<SelectPopover
							ariaLabel="首选实现通道不可用时"
							field
							direction="down"
							value=""
							options={[
								{
									value: "",
									label: draft.fallbacks?.length ? "添加下一备用通道" : "停止并提示，可选择备用通道",
								},
								...allowed
									.filter(
										(id) =>
											id !== draft.implementation &&
											!draft.fallbacks?.includes(id) &&
											usable.some((r) => taskRoute(r).executor === id) &&
											(id !== "pi-model" || draft.executors?.[id]?.model),
									)
									.map((id) => ({
										value: id,
										label: channels[id],
									})),
							]}
							onChange={(val) => {
								if (val) edit({ ...draft, fallbacks: [...(draft.fallbacks ?? []), val as MultiExecutorId] });
							}}
						/>
					</div>
					{Boolean(draft.fallbacks?.length) && (
						<div className="multi-actions-row">
							{draft.fallbacks?.map((id, i) => (
								<button
									key={id}
									type="button"
									className="cc-mini-btn"
									onClick={() => edit({ ...draft, fallbacks: draft.fallbacks?.filter((f) => f !== id) })}
								>
									{i + 1}. {channels[id]} ×
								</button>
							))}
						</div>
					)}
					<small>主控或指定的审查模型不可用时会报告错误。</small>
				</AnimatedDetails>
				<AnimatedDetails
					bodyClassName="multi-details-body multi-model-inventory"
					summary={
						<>
							本机模型与通道{" "}
							<small role="status">
								{catalog?.scan?.running
									? `正在核验 ${catalog.scan.checked}/${catalog.scan.total}`
									: `${usable.length} 可用 / ${rows.length} 条`}
							</small>
						</>
					}
				>
					<div className="multi-actions-row">
						<button
							type="button"
							className="cc-mini-btn"
							disabled={busy || !lib.autoDetect || catalog?.scan?.running}
							onClick={() => refresh((v) => v + 1)}
						>
							刷新清单
						</button>
						<small>{lib.autoDetect ? "新增和过期通道会自动发送简短请求核验。" : "自动识别已关闭。"}</small>
					</div>
					{catalog?.sources.filter(s => s.issue).map(s => <small key={s.id}>{channels[s.id]} · {s.issue}</small>)}
					<SelectPopover
						ariaLabel="模型资源"
						field
						direction="down"
						value={inspected}
						options={[
							{ value: "", label: "查看模型权限和成本" },
							...rows.map((r) => ({
								value: r.key,
								label: `${label(r)} · ${ACCESS_LABELS[r.access]}`,
							})),
						]}
						onChange={(val) => setInspected(val)}
					/>
					{inspectedRow && (
						<>
							<div className="multi-actions-row">
								<small>
									{inspectedRow.subscription
										? "使用订阅额度"
										: inspectedRow.price === undefined
											? "价格未知"
											: "按模型目录计价"}{" "}
									· {inspectedRow.efforts.map(formatEffort).join(" / ") || "默认强度"}
								</small>
								<button
									type="button"
									className="cc-mini-btn"
									disabled={busy}
									onClick={async () => {
										setBusy(true);
										try {
											await window.pi.verifyMultiResource(inspected);
											refresh((v) => v + 1);
										} catch (e) {
											setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
										} finally {
											setBusy(false);
										}
									}}
								>
									重新核验此通道
								</button>
							</div>
							{(["quality", "cost"] as const).map((k) => (
								<div className="multi-field-row" key={k}>
									<span>{k === "quality" ? "能力标记" : "成本标记"}</span>
									<SelectPopover
										ariaLabel={k === "quality" ? "能力标记" : "成本标记"}
										field
										direction="down"
										value={lib.ratings?.[inspected]?.[k] ?? ""}
										options={[
											{ value: "", label: "自动" },
											...Object.entries(
												k === "quality"
													? { basic: "基础", balanced: "均衡", premium: "较强" }
													: { low: "低", medium: "中", high: "高" },
											).map(([value, t]) => ({
												value,
												label: t,
											})),
										]}
										onChange={(val) =>
											void update({
												type: "rate",
												key: inspected,
												rating: { ...lib.ratings?.[inspected], [k]: val || undefined } as ModelRating,
											})
										}
									/>
								</div>
							))}
						</>
					)}
				</AnimatedDetails>
				{saved && (
					<AnimatedDetails summary="管理已保存方案" bodyClassName="multi-details-body">
						<div className="multi-actions-row">
							<button
								className="cc-mini-btn"
								type="button"
								disabled={busy || name === source || !canSave}
								onClick={() => void update({ type: "rename", name: source, newName: name })}
							>
								按新名称重命名
							</button>
							<button
								className="cc-mini-btn danger"
								type="button"
								disabled={busy}
								onClick={() => void update({ type: "delete", name: source })}
							>
								删除「{source}」
							</button>
						</div>
					</AnimatedDetails>
				)}
			</div>
			{confirmation}
		</section>
	);
}
