import { useEffect, useRef, useState, type ComponentProps } from "react";
import { MULTI_EXECUTORS, type MultiAgentSettings, type MultiExecutorId, type Settings, type Snapshot } from "../shared.ts";
import { ACCESS_LABELS, TIERS, canUse, multiResources, ratingKey, recommend, type ModelRating, type MultiCatalog, type ProfileAction } from "../multi-profiles.ts";
import { MultiAgentSettingsFields, multiAgentDraft, multiAgentFromDraft } from "./MultiAgentSettingsFields.tsx";
import "./multi-profiles.css";

const reviewLabels = { always: "每次独立审查", important: "重要改动独立审查", "on-demand": "按需审查" };
function summary(config: MultiAgentSettings) {
	const impl = config.implementation;
	const writer = impl && config.executors?.[impl];
	const reviewer = config.reviewer;
	return <>
		<span>主控　{config.controller?.model ? config.controller.model.provider + " / " + config.controller.model.id : "会话模型"} · {config.controller?.nativeEffort ?? config.controller?.thinkingLevel ?? "默认强度"}</span>
		<span>实现　{[impl ?? "由主控选择", writer?.model, writer?.effort].filter(Boolean).join(" · ")}</span>
		<span>审查　{[reviewer?.executor ?? (config.allowed && !config.allowed.some(id => id !== "kimi") ? "无可用只读执行器" : "自动选择只读执行器"), reviewer?.model, reviewer?.effort].filter(Boolean).join(" · ")}</span>
		{config.reviewPolicy && <small>{reviewLabels[config.reviewPolicy]}</small>}
	</>;
}
type Props = ComponentProps<typeof MultiAgentSettingsFields> & { settings: Settings; apply(snapshot: Snapshot): void };
export function MultiProfileEditor({ settings, apply, ...fields }: Props) {
	const { draft, setDraft } = fields;
	const [catalog, setCatalog] = useState<MultiCatalog>();
	const [revision, refresh] = useState(0);
	const [scanning, setScanning] = useState(true);
	const [working, setWorking] = useState(false);
	const [notice, setNotice] = useState("");
	const [name, setName] = useState("");
	const [selected, setSelected] = useState("");
	const [resource, setResource] = useState("");
	const editor = useRef<HTMLDivElement>(null);
	const busy = fields.disabled || working;
	const library = settings.multiProfiles ?? { saved: [] };
	useEffect(() => {
		let alive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		setScanning(true);
		async function scan(mode: "auto" | "refresh") {
			try {
				const value = await window.pi.multiCatalog(mode);
				if (!alive) return;
				setCatalog(value);
				if (value.scan?.running) timer = setTimeout(() => void scan("auto"), 900);
			} catch (error) {
				if (alive) setNotice(String(error));
			} finally {
				if (alive) setScanning(false);
			}
		}
		void scan(revision ? "refresh" : "auto");
		return () => { alive = false; clearTimeout(timer); };
	}, [revision]);
	async function change(action: ProfileAction) {
		setWorking(true);
		try {
			const next = await window.pi.updateMultiProfile(action);
			apply(next);
			const activating = ["apply", "activate", "saveAndApply", "undo"].includes(action.type);
			if (activating) {
				const config = multiAgentDraft(next.settings.multiAgent);
				setDraft(() => config);
				const active = next.settings.multiProfiles?.active ?? "";
				const saved = next.settings.multiProfiles?.saved.some(p => p.name === active);
				setSelected(saved ? active : "");
				setName(saved ? active : active ? active + " · 自定义" : "");
			}
			if (action.type === "save" || action.type === "saveAndApply") setSelected(action.name.trim());
			if (action.type === "rename") setSelected(action.newName.trim());
			if (action.type === "delete") { setSelected(""); setName(""); }
			setNotice(activating ? "已应用，下次 multi 调度生效。" : "已保存。");
		} catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
		finally { setWorking(false); }
	}
	function edit(config: MultiAgentSettings, title: string, saved = "") {
		setDraft(() => multiAgentDraft(config)); setName(title); setSelected(saved); setNotice("已载入编辑区。");
		editor.current?.scrollIntoView({ block:"start" });
	}
	const routes = draft.routes;
	function route(patch: Partial<typeof routes>) { setDraft(value => ({ ...value, routes: { ...value.routes, ...patch } })); }
	const resources = catalog ? multiResources(catalog) : [];
	const inspected = resources.find(m => m.key === resource);
	const rating = library.ratings?.[resource] ?? {};
	const allowed = routes.allowed ?? MULTI_EXECUTORS;
	const reviewer = routes.reviewer;
	const available = resources.filter(canUse);
	const reviewerModels = available.filter(r => r.native === reviewer?.executor && r.review);
	const writer = routes.implementation;
	const writerModels = writer ? available.filter(r => r.native === writer) : [];
	function updateWriter(model: string, effort: string) {
		if (writer) setDraft(value => ({...value, executors:{...value.executors,[writer]:{model, effort}}}));
	}
	const plans = TIERS.map(tier => catalog && recommend(catalog, tier, library));
	const canSave = !busy && !(TIERS as readonly string[]).includes(name.trim()) && !!name.trim() && (selected === name.trim() || !library.saved.some(p => p.name === name.trim()));
	const btn = "cc-mini-btn";
	return <MultiAgentSettingsFields {...fields} catalog={catalog} disabled={busy}>
		<div className="multi-profiles">
			<div className="multi-toolbar"><strong>当前方案 · {library.active ?? "当前自定义"}</strong>
				<button type="button" className={btn} disabled={scanning || catalog?.scan?.running || busy} onClick={() => refresh(v => v + 1)}>{scanning ? "正在发现模型…" : "刷新模型"}</button>
				{library.previous && <button type="button" className={btn} disabled={busy} onClick={() => void change({ type: "undo" })}>撤销切换</button>}
			</div>
			{catalog?.scan && <small role="status" aria-live="polite">{catalog.scan.running
				? `正在自动核验 · ${catalog.scan.checked} / ${catalog.scan.total}`
				: `已盘点 ${catalog.scan.total} 条路由 · ${resources.filter(r => r.access === "confirmed").length} 条已验证可用`}。新通道和过期结果会用短请求核验，消耗对应通道的额度。</small>}
			<details><summary>本机模型与调用通道（{resources.length}）</summary>
				<div className="multi-inventory">{["pi", ...MULTI_EXECUTORS].map(source => {
					const rows = resources.filter(r => (r.native ?? "pi") === source);
					const usable = rows.filter(r => r.access === "confirmed").length;
					return <details key={source}><summary>{({pi:"Pi",codex:"Codex",claude:"Claude Code",kimi:"Kimi Code"} as Record<string,string>)[source]} · {rows.length} 条通道 · {usable} 已验证</summary>
						{!rows.length && <small>{catalog?.sources.find(s => s.id === source)?.issue ?? "会话未列出可用模型"}</small>}
						{rows.map(r => <button type="button" key={r.key} onClick={() => setResource(r.key)} aria-pressed={resource === r.key}>
							<strong>{r.id}</strong><span>{r.name} · {ACCESS_LABELS[r.access]}</span>
							<small>{[r.controller && "主控",r.native && "实现",r.review && "只读审查"].filter(Boolean).join(" / ")}</small>
						</button>)}
					</details>;
				})}</div>
				<select aria-label="模型资源" value={resource} onChange={e => setResource(e.target.value)}><option value="">选择模型查看权限和价格</option>
					{resources.map(m => <option key={m.key} value={m.key}>{m.name} · {m.id} · {ACCESS_LABELS[m.access]}</option>)}</select>
				{resource && <><button className={btn} type="button" disabled={busy || scanning} onClick={async () => {
					setWorking(true);
					try {
						const access = await window.pi.verifyMultiResource(resource);
						setNotice(ACCESS_LABELS[access]); refresh(v => v+1);
					} catch (error) { setNotice(String(error)); } finally { setWorking(false); }
				}}>重新核验此通道</button><small>{inspected && [inspected.name, ACCESS_LABELS[inspected.access], inspected.controller ? "支持主控" : "此 CLI 通道尚未接入主控",
						inspected.native ? "支持实现" : "Pi 会话通道不承接外部实现", inspected.review ? "支持只读审查" : "未接入只读审查",
						inspected.observedAt ? "核验于 " + new Date(inspected.observedAt).toLocaleString() : "", inspected.efforts.join(" / "), inspected.subscription ? "使用订阅额度" : inspected.price === undefined ? "价格未知" : "按模型目录计价"].filter(Boolean).join(" · ")}</small>
					{(["quality", "cost"] as const).map(key => <label key={key}>{key === "quality" ? "能力标记" : "成本标记"}
						<select disabled={busy} value={rating[key] ?? ""} onChange={e => void change({ type: "rate", key: resource, rating: { ...rating, [key]: e.target.value || undefined } as ModelRating })}>
							<option value="">自动</option>{Object.entries(key === "quality" ? { basic: "基础", balanced: "均衡", premium: "较强" } : { low: "低", medium: "中", high: "高" }).map(([v,l]) => <option key={v} value={v}>{l}</option>)}
						</select></label>)}</>}
			</details>
			<div className="multi-cards">{TIERS.map((tier, index) => {
				const config = plans[index];
				const identical = config && plans.slice(0, index).findIndex(p => JSON.stringify(p) === JSON.stringify(config));
				const writer = config?.implementation;
				const model = writer && config?.executors?.[writer]?.model;
				const ctrl = resources.find(r => r.controller === config?.controller?.model?.provider && r.id === config?.controller?.model?.id);
				const row = resources.find(r => r.native === writer && r.id === model);
				const cost = writer && model && library.ratings?.[ratingKey(writer, model)]?.cost;
				return <section key={tier}><strong>{tier}</strong><small>{["优先模型能力和推理深度", "兼顾模型能力与已知成本", "优先已知低成本资源，减少额外审查"][index]}</small>
					{config ? summary(config) : <small>{scanning || catalog?.scan?.running ? "正在核验角色候选" : "需要已验证且符合能力要求的主控，以及已验证的实现模型"}</small>}
					{config && ctrl && <details><summary>分配依据</summary>
						<small>主控 · {ctrl.name}，{ACCESS_LABELS[ctrl.access]}，{ctrl.efforts.length ? "支持 " + ctrl.efforts.join(" / ") : "使用通道默认强度"}。{["优先能力分组及可用推理深度", "优先能力分组，同组优先低额外成本", "从可承担主控的资源中优先选择低额外成本"][index]}。{ctrl.subscription ? "使用已有订阅额度。" : ""}</small>
						<small>实现 · {writer}。{["优先能力，同组优先近期成功或 CLI 默认模型","优先近期成功或 CLI 默认模型，再比较能力与成本","优先订阅或有成本标记的通道，串行执行"][index]}。</small>
						<small>审查 · {config.reviewer ? (config.reviewer.executor !== writer ? "使用另一执行器的只读通道" : "当前可用的只读通道与实现来自同一执行器") : "当前没有已验证的只读通道"}。</small>
					</details>}
					{row && <small>{ACCESS_LABELS[row.access]} · {cost ? "自定成本" + { low: "低", medium: "中", high: "高" }[cost] : row.subscription ? "使用订阅额度" : "实现模型价格未知"}</small>}
					{identical !== undefined && identical >= 0 && <small>当前资源下与「{TIERS[identical]}」配置相同</small>}
					<div className="multi-toolbar"><button type="button" className={btn} disabled={!config || busy || scanning}
						onClick={() => config && void change({ type: "apply", name: tier, config })}>应用{tier}</button>
					<button type="button" className={btn} disabled={!config || busy} onClick={() => config && edit(config, tier + " · 自定义")}>基于此方案编辑</button></div>
				</section>;
			})}</div>

			<strong>我的方案</strong>
			<div className="multi-saved">{library.saved.map(profile => <article key={profile.name}>
				<header><strong>{profile.name}</strong>{library.active === profile.name && <small>使用中</small>}</header>
				{summary(profile.config)}
				<div className="multi-toolbar"><button type="button" className={btn} disabled={busy} onClick={() => edit(profile.config,profile.name,profile.name)}>编辑 {profile.name}</button>
					<button type="button" className={btn} disabled={busy} onClick={() => void change({type:"activate",name:profile.name})}>切换到 {profile.name}</button></div>
			</article>)}</div>
			<div ref={editor} className="multi-edit-heading"><strong>编辑方案</strong><small>{name || "当前配置"}</small></div>
			<div className="multi-toolbar"><select aria-label="已保存方案" value={selected} disabled={busy} onChange={e => {
				const p = library.saved.find(v => v.name === e.target.value);
				if (p) edit(p.config, p.name, p.name); else edit(settings.multiAgent ?? {}, "");
			}}><option value="">新建 / 当前配置</option>{library.saved.map(p => <option key={p.name}>{p.name}</option>)}</select>
			<input aria-label="方案名称" maxLength={60} placeholder="方案名称" value={name} onChange={e => setName(e.target.value)} />
			<button type="button" className={btn} disabled={!canSave}
				onClick={() => void change({ type: "save", name, config: multiAgentFromDraft(draft) })}>{selected === name.trim() && selected ? "更新方案" : "另存方案"}</button>
			<button type="button" className={btn} disabled={!canSave} onClick={() => void change({ type: "saveAndApply", name, config: multiAgentFromDraft(draft) })}>保存并应用</button>
			{selected && <><button type="button" className={btn} disabled={busy || !name.trim() || selected === name.trim()} onClick={() => void change({ type: "rename", name: selected, newName: name })}>重命名</button>
				<button type="button" className={btn} disabled={busy} onClick={() => void change({ type: "delete", name: selected })}>删除方案</button>
				<button type="button" className={btn} disabled={busy} onClick={() => void change({ type: "activate", name: selected })}>应用已保存方案</button></>}
			</div>
			{notice && <p role="status">{notice}</p>}
			<div className="multi-roles"><label>默认实现执行器<select disabled={busy} value={routes.implementation ?? ""} onChange={e => route({ implementation: e.target.value as MultiExecutorId || undefined })}>
				<option value="">由主控选择</option>{allowed.map(id => <option key={id}>{id}</option>)}</select></label>
			{writer && <><label>实现模型<select aria-label="实现模型" disabled={busy} value={draft.executors[writer].model} onChange={e => updateWriter(e.target.value,"")}>
				<option value="">CLI 默认</option>{writerModels.map(r => <option key={r.key}>{r.id}</option>)}
				{draft.executors[writer].model && !writerModels.some(r => r.id === draft.executors[writer].model) && <option>{draft.executors[writer].model}</option>}</select></label>
				<label>实现思考强度<select aria-label="实现思考强度" disabled={busy} value={draft.executors[writer].effort} onChange={e => updateWriter(draft.executors[writer].model,e.target.value)}>
					<option value="">CLI 默认</option>{[...new Set([...(writerModels.find(r=>r.id===draft.executors[writer].model)?.efforts ?? []),draft.executors[writer].effort].filter(Boolean))].map(v=><option key={v}>{v}</option>)}</select></label></>}
			<label>只读审查执行器<select disabled={busy} value={reviewer?.executor ?? ""} onChange={e => route({ reviewer: e.target.value ? { executor: e.target.value as MultiExecutorId } : undefined })}>
				<option value="">自动选择</option>{allowed.filter(id => id !== "kimi").map(id => <option key={id}>{id}</option>)}</select></label>
			{reviewer && <><label>审查模型<input disabled={busy} list="multi-review-models" value={reviewer.model ?? ""} placeholder="执行器默认" onChange={e => route({ reviewer: { ...reviewer, model: e.target.value, effort: undefined } })} /></label>
				<datalist id="multi-review-models">{reviewerModels.map(m => <option key={m.id}>{m.id}</option>)}</datalist>
				<label>审查思考强度<input disabled={busy} list="multi-review-efforts" value={reviewer.effort ?? ""} placeholder="执行器默认" onChange={e => route({ reviewer: { ...reviewer, effort: e.target.value } })} /></label>
				<datalist id="multi-review-efforts">{reviewerModels?.find(m => m.id === reviewer.model)?.efforts.map(v => <option key={v}>{v}</option>)}</datalist></>}
			<label>实现任务委派<select disabled={busy} value={routes.parallelism ?? ""} onChange={e => route({ parallelism: e.target.value as typeof routes.parallelism || undefined })}>
				<option value="">主控默认</option><option value="single">默认逐个执行</option><option value="parallel">独立任务并行</option></select></label>
			<label>审查策略<select disabled={busy} value={routes.reviewPolicy ?? ""} onChange={e => route({ reviewPolicy: e.target.value as typeof routes.reviewPolicy || undefined })}>
				<option value="">主控默认</option>{Object.entries(reviewLabels).map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label></div>
			<div className="multi-toolbar">允许参与{MULTI_EXECUTORS.map(id => <label key={id}><input type="checkbox" disabled={busy} checked={allowed.includes(id)} onChange={e => {
				const ids = MULTI_EXECUTORS.filter(v => v === id ? e.target.checked : allowed.includes(v));
				route({ allowed: ids, implementation: ids.includes(routes.implementation!) ? routes.implementation : undefined, reviewer: reviewer && ids.includes(reviewer.executor) ? reviewer : undefined,
					fallbacks: routes.fallbacks?.filter(v => ids.includes(v)) });
			}} />{id}</label>)}</div>
			<div className="multi-toolbar">不可用时
				<select aria-label="添加备用执行器" disabled={busy} value="" onChange={e => route({ fallbacks: [...(routes.fallbacks ?? []), e.target.value as MultiExecutorId] })}>
					<option value="">{routes.fallbacks?.length ? "添加下一顺位" : "停止并提示（可添加备用）"}</option>
					{allowed.filter(id => !routes.fallbacks?.includes(id)).map(id => <option key={id}>{id}</option>)}</select>
				{routes.fallbacks?.map(id => <button type="button" className={btn} key={id} disabled={busy} onClick={() => route({ fallbacks: routes.fallbacks?.filter(v => v !== id) })}>{id} ×</button>)}
			</div>
		</div>
	</MultiAgentSettingsFields>;
}
