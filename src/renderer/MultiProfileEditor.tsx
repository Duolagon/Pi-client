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
}: {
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
		[notice, setNotice] = useState("");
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
				if (live) setNotice(String(e));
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
		setNotice("");
	}
	function load(config: MultiAgentSettings, title: string, isSaved: boolean) {
		setDraft(config);
		setSource(title);
		setName(isSaved ? title : title + " · 自定义");
		setDirty(false);
		setNotice("");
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
			if (action.type === "detection") { setNotice(""); return; }
			if (action.type === "rate") {
				refresh((v) => v + 1);
				return;
			}
			const a = next.settings.multiProfiles?.active ?? "当前配置";
			if (action.type === "save") {
				load(action.config, action.name, true);
				setNotice("已保存方案");
			} else if (action.type === "rename") {
				load(draft, action.newName, true);
				setNotice("方案已重命名");
			} else {
				load(next.settings.multiAgent ?? {}, a, !!next.settings.multiProfiles?.saved.some((p) => p.name === a));
				setNotice(action.type === "delete" ? "方案已删除" : "已应用到下一轮 multi 任务");
			}
		} catch (e) {
			setNotice(e instanceof Error ? e.message : String(e));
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
				<input type="checkbox" role="switch" aria-label="自动识别本机模型" checked={pendingDetection ?? !!lib.autoDetect} disabled={busy}
					onChange={e => void update({type:"detection",enabled:e.target.checked})} />
				<strong>自动识别本机模型</strong>
				<small>开启后使用本机账号发送简短核验请求，可能消耗额度。</small>
			</label>
			{lib.autoDetect && <small role="status">{!catalog ? "正在发现本机通道…" : catalog.scan?.running ?
				`正在核验 ${catalog.scan.checked}/${catalog.scan.total}，方案将随结果更新` :
				`检测完成，${usable.length} 条通道可用`}</small>}
			{lib.autoDetect && <div className="multi-presets">
				{TIERS.map((tier, i) => (
					<div key={tier} className={active === tier ? "is-current" : ""}>
						<button
							type="button"
							aria-label={"应用" + tier}
							disabled={busy || !plans[i]}
							onClick={() => void update({ type: "apply", name: tier, config: plans[i]! })}
						>
							{tier}
						</button>
						<small>{["优先能力", "兼顾能力与成本", "优先低成本"][i]}</small>
						{reports[i] && <details><summary>查看角色与依据</summary>
							{reports[i].roles.map(r => <p key={r.role}><strong>{r.role}</strong> {r.row ?
								<>{label(r.row)} · {r.effort ?? "通道默认"}<br/>{r.reason}</> :
								catalog?.scan?.running ? "正在核验候选通道" : r.reason}</p>)}
						</details>}
					</div>
				))}
			</div>}
			{lib.autoDetect && catalog && !catalog.scan?.running && reports[0]?.roles.filter(r => !r.row).map(r =>
				<p className="multi-missing" key={r.role}>{r.reason}</p>)}
			<div className="multi-editor">
				<div className="multi-editor-title">
					<h4>角色配置</h4>
					<select
						aria-label="编辑方案"
						value={source}
						onChange={async (e) => {
							const title = e.target.value;
							if (dirty && !(await confirm({ title: "放弃未保存的方案更改？", confirmLabel: "切换草稿" }))) return;
							const item = lib.saved.find((s) => s.name === title),
								i = TIERS.findIndex((t) => t === title);
							load(item?.config ?? reports[i]?.config ?? settings.multiAgent ?? {}, title, !!item);
						}}
					>
						{[...new Set([active, ...TIERS, ...lib.saved.map((s) => s.name), source])].map((n) => (
							<option
								key={n}
								disabled={
									TIERS.includes(n as (typeof TIERS)[number]) && !reports[TIERS.indexOf(n as (typeof TIERS)[number])]?.roles.some(r => r.row)
								}
							>
								{n}
							</option>
						))}
					</select>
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
								<select
									aria-label={role + "模型"}
									disabled={busy}
									value={value}
									onChange={(e) =>
										select(
											role,
											options.find((r) => r.key === e.target.value),
										)
									}
								>
									<option value="">
										{role === "主控" ? "沿用会话模型" : role === "实现" ? "由主控分配" : "自动选择只读通道"}
									</option>
									{value === "legacy" && (
										<option value="legacy" disabled>
											{model}
											{row || !model?.endsWith(" 默认模型") ? "（未验证）" : ""}
										</option>
									)}
									{options.map((r) => (
										<option key={r.key} value={r.key}>
											{label(r)}
										</option>
									))}
								</select>
								<select
									aria-label={role + "思考强度"}
									disabled={busy || !valid || !row.efforts.length}
									value={effort ?? ""}
									onChange={(e) => select(role, row, e.target.value || undefined)}
								>
									<option value="">通道默认</option>
									{row?.efforts.map((v) => (
										<option key={v}>{v}</option>
									))}
									{effort && !row?.efforts.includes(effort) && <option disabled>{effort}</option>}
								</select>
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
					<button
						type="button"
						className="secondary-button"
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
				</div>
				{(notice || dirty) && <small role="status">{notice || "有未保存的更改"}</small>}
			</div>
			<div className="multi-supplement">
				<details>
					<summary>方案策略与备用通道</summary>
					<label>
						实现调度
						<select
							value={draft.parallelism ?? ""}
							onChange={(e) =>
								edit({ ...draft, parallelism: (e.target.value as MultiAgentSettings["parallelism"]) || undefined })
							}
						>
							<option value="">主控决定</option>
							<option value="single">逐个执行</option>
							<option value="parallel">独立任务并行</option>
						</select>
					</label>
					<label>
						审查策略
						<select
							value={draft.reviewPolicy ?? ""}
							onChange={(e) =>
								edit({
									...draft,
									reviewPolicy: (e.target.value as MultiAgentSettings["reviewPolicy"]) || undefined,
								})
							}
						>
							<option value="">主控决定</option>
							{Object.entries(reviewPolicies).map(([v, l]) => (
								<option value={v} key={v}>
									{l}
								</option>
							))}
						</select>
					</label>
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
					<label>
						首选实现通道不可用时
						<select
							value=""
							onChange={(e) =>
								edit({ ...draft, fallbacks: [...(draft.fallbacks ?? []), e.target.value as MultiExecutorId] })
							}
						>
							<option value="">
								{draft.fallbacks?.length ? "添加下一备用通道" : "停止并提示，可选择备用通道"}
							</option>
							{allowed
								.filter(
									(id) =>
										id !== draft.implementation &&
										!draft.fallbacks?.includes(id) &&
										usable.some((r) => taskRoute(r).executor === id) &&
										(id !== "pi-model" || draft.executors?.[id]?.model),
								)
								.map((id) => (
									<option key={id} value={id}>
										{channels[id]}
									</option>
								))}
						</select>
					</label>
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
					<small>主控或指定的审查模型不可用时会报告错误。</small>
				</details>
				<details>
					<summary>
						本机模型与通道{" "}
						<small role="status">
							{catalog?.scan?.running
								? `正在核验 ${catalog.scan.checked}/${catalog.scan.total}`
								: `${usable.length} 可用 / ${rows.length} 条`}
						</small>
					</summary>
					<button
						type="button"
						className="cc-mini-btn"
						disabled={busy || !lib.autoDetect || catalog?.scan?.running}
						onClick={() => refresh((v) => v + 1)}
					>
						刷新清单
					</button>
					<small>{lib.autoDetect ? "新增和过期通道会自动发送简短请求核验。" : "自动识别已关闭。"}</small>
					{catalog?.sources.filter(s => s.issue).map(s => <small key={s.id}>{channels[s.id]} · {s.issue}</small>)}
					<select aria-label="模型资源" value={inspected} onChange={(e) => setInspected(e.target.value)}>
						<option value="">查看模型权限和成本</option>
						{rows.map((r) => (
							<option key={r.key} value={r.key}>
								{label(r)} · {ACCESS_LABELS[r.access]}
							</option>
						))}
					</select>
					{inspectedRow && (
						<>
							<small>
								{inspectedRow.subscription
									? "使用订阅额度"
									: inspectedRow.price === undefined
										? "价格未知"
										: "按模型目录计价"}{" "}
								· {inspectedRow.efforts.join(" / ") || "默认强度"}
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
										setNotice(String(e));
									} finally {
										setBusy(false);
									}
								}}
							>
								重新核验此通道
							</button>
							{(["quality", "cost"] as const).map((k) => (
								<label key={k}>
									{k === "quality" ? "能力标记" : "成本标记"}
									<select
										value={lib.ratings?.[inspected]?.[k] ?? ""}
										onChange={(e) =>
											void update({
												type: "rate",
												key: inspected,
												rating: { ...lib.ratings?.[inspected], [k]: e.target.value || undefined } as ModelRating,
											})
										}
									>
										<option value="">自动</option>
										{Object.entries(
											k === "quality"
												? { basic: "基础", balanced: "均衡", premium: "较强" }
												: { low: "低", medium: "中", high: "高" },
										).map(([value, t]) => (
											<option key={value} value={value}>
												{t}
											</option>
										))}
									</select>
								</label>
							))}
						</>
					)}
				</details>
				{saved && (
					<details>
						<summary>管理已保存方案</summary>
						<button
							className="cc-mini-btn"
							type="button"
							disabled={busy || name === source || !canSave}
							onClick={() => void update({ type: "rename", name: source, newName: name })}
						>
							按新名称重命名
						</button>
						<button
							className="cc-mini-btn"
							type="button"
							disabled={busy}
							onClick={() => void update({ type: "delete", name: source })}
						>
							删除「{source}」
						</button>
					</details>
				)}
			</div>
			{confirmation}
		</section>
	);
}
