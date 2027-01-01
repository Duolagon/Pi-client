import { TriadMark } from "./LightMotion.tsx";
import { useMemo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Folder, ChevronRight, CornerDownRight, ListChecks, LockKeyhole, Pin, Trash2, MoreHorizontal, Plus, Archive, LoaderCircle } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import type { Conversation, DesktopAPI, DesktopTask, SessionActivity } from "../shared.ts";
import { runLabels, type RunPhase } from "./run-status.ts";
import { sidebarProjectHistory, projectLabels, type SidebarConversationGroups } from "./subagent-panel-state.ts";
import { SmoothCollapse } from "./SmoothCollapse.tsx";
import { useFlipList } from "./Presence.tsx";
import { useSidebarLayout } from "./useSidebarLayout.ts";
import { historyTime, isVerificationProject } from "./sidebar-navigation.ts";
import { DehydrateScrollMotif, PhotoidBoundaryBar, StarsConstellationMotif } from "./three-body-motifs.tsx";
import "./conversation-history.css";

const fullDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

type Removal = Awaited<ReturnType<DesktopAPI["removeConversations"]>>;
interface Props {
	history: SidebarConversationGroups;
	projects: { path: string; name: string }[];
	currentPath?: string;
	openProject: (path: string) => void;
	openDirectory: () => void;
	scope: "all" | "project";
	switchScope: (scope: "all" | "project") => void;
	multipleProjects: boolean;
	projectName: (path: string) => string;
	activeId?: string;
	changing: boolean;
	activity: Record<string, SessionActivity>;
	runPhases: Record<string, RunPhase>;
	tasks: DesktopTask[];
	unread: (id: string) => boolean;
	onSelect: (id: string) => void;
	onMenu: (id: string, anchor: HTMLButtonElement, point?: { x: number; y: number }) => void;
	menuButton: (session: Conversation) => ReactNode;
	onRemove: (ids: string[]) => Promise<Removal | undefined>;
}

function ProjectConversationGroup({
	label,
	custom,
	items,
	renderRow,
}: {
	label: string;
	custom: boolean;
	items: Conversation[];
	renderRow: (item: Conversation) => ReactNode;
}) {
	const groupRef = useRef<HTMLDivElement>(null);
	const ids = useMemo(() => items.map((i) => i.id), [items]);
	useFlipList(groupRef, ids);
	return (
		<div ref={groupRef} className="cl-group">
			{custom && <h3 className="cl-group-label" title={label}>{label}</h3>}
			{items.map((item) => renderRow(item))}
		</div>
	);
}

export function ConversationHistory({
	history, projects, currentPath, openProject, openDirectory, scope, switchScope, multipleProjects, projectName, activeId, changing,
	activity, runPhases, tasks, unread, onSelect, onMenu, menuButton, onRemove,
}: Props) {
	const { groups, archived, childrenByParent } = history;
	const [expanded, setExpanded] = useState<Record<string, boolean>>({});
	const [archiveOpen, setArchiveOpen] = useState(false);
	const [selection, setSelection] = useState<Set<string> | null>(null);
	const [pending, setPending] = useState<Conversation[]>();
	const [failures, setFailures] = useState<{ removed: number; items: Array<{ title: string; reason: string }> }>();
	const anchor = useRef<string | null>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	const cancel = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	const list = useRef<HTMLElement>(null);
	const pinnedRef = useRef<HTMLElement>(null);
	const previous = useRef(activeId);
	const selecting = selection !== null;
	const showProjects = multipleProjects && scope === "all";
	const linked = new Set(tasks.flatMap(task => [task.conversationId, task.parentConversationId]));
	const protectedReason = (item: Conversation) => {
		if (activity[item.id] === "approval") return "待确认";
		if (activity[item.id] || item.goal?.active) return "运行中";
		if (childrenByParent.has(item.id)) return "含子会话";
		if (linked.has(item.id)) return "关联任务";
		return "";
	};
	const labels = useMemo(() => projectLabels(projects), [projects]);
	const projectLabel = (path: string) => labels.get(path) ?? projectName(path);
	const layout = useSidebarLayout(projects);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 60000);
		return () => window.clearInterval(timer);
	}, []);
	const [options, setOptions] = useState(false);
	const tools = useRef<HTMLDivElement>(null);
	const [auditOpen, setAuditOpen] = useState(false);
	useEffect(() => {
		if (!options) return;
		const outside = (event: Event) => {
			if (!tools.current?.contains(event.target as Node)) setOptions(false);
		};
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("focusin", outside);
		return () => {
			document.removeEventListener("pointerdown", outside, true);
			document.removeEventListener("focusin", outside);
		};
	}, [options]);
	const [foldAll, setFoldAll] = useState(false);
	const [otherOpen, setOtherOpen] = useState(false);
	const { tree, audits, pinned, otherProjects } = useMemo(
		() => sidebarProjectHistory(groups, layout.paths, currentPath, scope),
		[groups, layout.paths, currentPath, scope],
	);
	const pinnedIds = useMemo(() => pinned.map((item) => item.id), [pinned]);
	useFlipList(pinnedRef, pinnedIds);
	const knownPaths = new Set(layout.paths);
	const order = tree.map(p => p.path).filter(path => knownPaths.has(path));
	const visibleTree = auditOpen ? tree.concat(audits) : tree;
	const lastSelection = useRef(activeId);
	useEffect(() => {
		setFoldAll(false);
		setOtherOpen(false);
		setOptions(false);
		setAuditOpen(Boolean(currentPath && isVerificationProject(currentPath)));
		// Preserve manual folds on remount. Reveal the destination of an explicit switch.
		if (currentPath && lastSelection.current !== activeId)
			layout.fold(currentPath, false);
		lastSelection.current = activeId;
		const parent = [...childrenByParent].find(([, children]) => children.some(child => child.id === activeId))?.[0];
		if (parent) setExpanded(prev => prev[parent] === false ? { ...prev, [parent]: true } : prev);
	}, [activeId, currentPath, scope]);
	// Range selection follows the rendered order. Never delete hidden rows.
	const visible = selecting ? [
		...pinned,
		...visibleTree.flatMap(({ path, sections }) =>
			foldAll || layout.folded.has(path) ? [] : sections.flatMap(section => section.items)),
		...(archiveOpen ? archived : []),
	] : [];
	const eligible = visible.filter(item => !protectedReason(item));
	const checked = eligible.filter(item => selection?.has(item.id));
	const all = eligible.length > 0 && checked.length === eligible.length;
	// The disclosure disappears on entry. Move focus in the same commit so an
	// immediate Escape or Select All never falls through to the document.
	useLayoutEffect(() => {
		if (selecting) cancel.current?.focus({ preventScroll: true });
		else if (returnFocus.current && !changing) {
			returnFocus.current = false;
			toggle.current?.focus({ preventScroll: true });
		}
	}, [selecting, changing]);
	const endSelection = () => {
		returnFocus.current = true;
		setSelection(null);
		anchor.current = null;
	};
	useEffect(() => {
		setSelection(null);
		anchor.current = null;
	}, [activeId, scope]);
	const activeArchived = archived.some(item => item.id === activeId || childrenByParent.get(item.id)?.some(child => child.id === activeId));
	useEffect(() => {
		if (activeArchived) setArchiveOpen(true);
	}, [activeArchived, activeId]);
	useEffect(() => {
		if (previous.current === activeId || (activeArchived && !archiveOpen) || foldAll || (currentPath && layout.folded.has(currentPath))) return;
		previous.current = activeId;
		// A search or shortcut can change chats far outside the viewport. Preserve
		// the user's scroll position when the sidebar merely reopens.
		const frame = requestAnimationFrame(() => {
			list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	}, [activeId, activeArchived, archiveOpen, currentPath, foldAll, layout.folded, auditOpen]);

	const selectAll = (value: boolean) => {
		anchor.current = null;
		setSelection(new Set(value ? eligible.map(item => item.id) : []));
	};
	const choose = (id: string, range: boolean) => {
		const next = new Set(selection);
		const start = eligible.findIndex(item => item.id === anchor.current);
		const end = eligible.findIndex(item => item.id === id);
		if (range && start >= 0 && end >= 0) {
			for (const item of eligible.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item.id);
		} else {
			if (next.has(id)) next.delete(id);
			else next.add(id);
			anchor.current = id;
		}
		setSelection(next);
	};
	const remove = async () => {
		if (!pending || changing) return;
		const result = await onRemove(pending.map(item => item.id));
		setPending(undefined);
		if (!result) return;
		endSelection();
		if (result.skipped.length) {
			const names = new Map(pending.map(item => [item.id, item.title]));
			setFailures({
				removed: result.removed.length,
				items: result.skipped.map(item => ({ title: names.get(item.id) ?? "会话", reason: item.reason })),
			});
		}
	};

	const row = (item: Conversation, child = false): ReactNode => {
		const { id, title } = item;
		const children = childrenByParent.get(id) ?? [];
		const open = expanded[id] ?? children.some(child => child.id === activeId);
		const foldLabel = open ? "收起子 Agent 会话" : "展开 " + children.length + " 个子 Agent 会话";
		const childWaiting = children.filter(child => activity[child.id] === "approval").length;
		const active = id === activeId;
		const locked = selecting ? protectedReason(item) : "";
		const picked = !locked && selection?.has(id);
		const time = historyTime(item.updatedAt, now);
		const indicator = !active && activity[id] === "running" ? runLabels[runPhases[id] ?? "running"]
			: unread(id) ? "未读" : !open && children.some(child => unread(child.id)) ? "子任务未读" : "";
		const status = locked ? <span className="cl-conv-status">{locked}</span>
			: childWaiting || (!active && activity[id] === "approval") ? <span className="cl-conv-status warn">待确认{childWaiting ? " " + childWaiting : ""}</span>
			: indicator ? <span className="cl-conv-status history-indicator" title={indicator}>
				{activity[id] === "running" && !active ? <><TriadMark size={18} /><LoaderCircle size={13} aria-hidden /></> : <i />}
				<span className="history-sr">{indicator}</span>
			</span> : null;
		const subtitle = child ? "子 Agent" : showProjects && (item.archived || item.pinned) ? projectLabel(item.project) : "";
		return (
			<div key={id} className="cl-conv-wrap" data-flip-id={id}>
				<div className={"cl-conv-row" + (picked || (!selecting && active) ? " selected" : "")}>
					<button
						type="button" data-conv-id={id}
						className={"cl-conv" + (child ? " cl-conv-child" : "") + (active ? " selected" : "")}
						aria-current={active ? "page" : undefined}
						role={selecting ? "checkbox" : undefined}
						aria-checked={selecting ? Boolean(picked) : undefined}
						title={[title, item.project, fullDate.format(item.updatedAt), locked || indicator].filter(Boolean).join("\n")}
						disabled={changing || Boolean(locked)}
						onClick={event => selecting ? choose(id, event.shiftKey) : onSelect(id)}
						onContextMenu={selecting || child ? undefined : event => {
							event.preventDefault();
							onMenu(id, event.currentTarget, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
						}}
					>
						{selecting ? locked ? <LockKeyhole size={14} aria-hidden /> :
							<span className="history-check" aria-hidden>{picked && <Check size={12} strokeWidth={3} />}</span>
							: child && <CornerDownRight size={14} aria-hidden />}
						<span className="cl-conv-copy">
							<span className="cl-conv-line">
								<span className="cl-conv-title">{title}</span>{status}
							</span>
							{subtitle && <span className="cl-conv-sub"><span>{subtitle}</span></span>}
						</span>
					</button>
					{!selecting && <div className="cl-conv-actions">
						{!child && children.length > 0 && <button type="button" className="cl-conv-fold" title={foldLabel} aria-label={foldLabel}
							aria-expanded={open} aria-controls={"sidebar-children-" + id} onClick={() => setExpanded(prev => ({ ...prev, [id]: !open }))}>
							<ChevronRight size={12} className="cl-conv-fold-icon" aria-hidden />{children.length}
						</button>}
						<span className="history-tail">
							<time title={fullDate.format(item.updatedAt)}>{time}</time>
							{!child && menuButton(item)}
						</span>
					</div>}
				</div>
				{!selecting && !child && children.length > 0 && <div id={"sidebar-children-" + id}>
					<SmoothCollapse open={open}>
						<div className="cl-conv-children">{children.map(child => row(child, true))}</div>
					</SmoothCollapse>
				</div>}
			</div>
		);
	};

	const projectRow = ({ path, sections }: typeof tree[number]) => {
		const name = projectLabel(path);
		const sortable = !selecting && !changing && order.length > 1 && knownPaths.has(path) && !isVerificationProject(path);
		const current = currentPath === path;
		const folded = layout.folded.has(path);
		return <section className="pi-project" key={path} aria-label={name}>
			<div className="pi-project-heading">
				<button type="button" className="pi-tree-fold" aria-expanded={!folded}
					aria-label={(folded ? "展开 " : "收起 ") + name} onClick={() => {
						layout.fold(path, !folded);
						anchor.current = null;
						if (!folded && selection) {
							const next = new Set(selection);
							for (const section of sections) for (const item of section.items) next.delete(item.id);
							setSelection(next);
						}
					}}><ChevronRight size={13} /></button>
				<button type="button" className={"cl-workspace-row" + (current ? " active" : "")}
					{...(sortable ? layout.sortProps(path, order) : {})}
					data-drop={layout.target === path || undefined}
					title={path + (sortable ? "\n拖动或按 Option + ↑ / ↓ 调整顺序" : "")}
					disabled={changing || selecting} aria-current={current ? "true" : undefined}
					onClick={() => {
						layout.fold(path, false);
						openProject(path);
					}}>
					<Folder size={15} aria-hidden /><span>{name}</span>
				</button>
			</div>
			{!folded && sections.map(group => (
				<ProjectConversationGroup
					key={group.kind + ":" + group.label}
					label={group.label}
					custom={group.kind === "custom"}
					items={group.items}
					renderRow={(item) => row(item)}
				/>
			))}
			{!folded && !sections.length && <p className="cl-side-empty">{pinned.some(item => item.project === path) ? "会话已置顶" : "暂无未归档会话"}</p>}
		</section>;
	};

	return (
		<section ref={list} className="cl-side-history" aria-label="会话历史" onKeyDown={event => {
			if (options && event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setOptions(false);
				toggle.current?.focus();
				return;
			}
			if (!selecting || pending || changing) return;
			if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endSelection(); }
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") { event.preventDefault(); selectAll(true); }
		}}>
			<span className="history-sr" aria-live="polite">{layout.announcement}</span>
			<div className="history-tools" ref={tools}>
				<div className="history-bar">
					{selecting ? <>
						<strong aria-live="polite">{multipleProjects && (showProjects ? "全部项目 · " : "本项目 · ")}已选 {checked.length} 项</strong>
						<button type="button" ref={cancel} disabled={changing} onClick={endSelection}>取消</button>
					</> : <>
						<button className="pi-tree-fold" type="button" aria-label="工作目录" title={foldAll ? "展开项目" : "收起项目"}
							aria-expanded={!foldAll} onClick={() => { setOptions(false); setFoldAll(!foldAll); }}>
							<ChevronRight size={13} />{showProjects || !multipleProjects ? "项目" : "本项目"}
						</button>
						<button type="button" disabled={changing} aria-label="打开项目" title="打开项目文件夹" onClick={openDirectory}><Plus size={16} /></button>
						<button type="button" ref={toggle} disabled={changing} aria-expanded={options} aria-label="会话列表选项"
							title="筛选、多选与归档" onClick={() => setOptions(!options)}><MoreHorizontal size={16} /></button>
					</>}
				</div>
				{options && !selecting && <div className="history-options" role="group" aria-label="会话管理">
					{multipleProjects && <div className="history-scope" role="group" aria-label="会话范围">
						{(["all","project"] as const).map(value => <button key={value} type="button" aria-pressed={scope === value}
							onClick={() => { setOptions(false); switchScope(value); toggle.current?.focus(); }}>
							{value === "all" ? "全部" : "本项目"}
						</button>)}
					</div>}
					<button type="button" disabled={changing} title="批量删除会话" onClick={() => {
						setOptions(false); setFoldAll(false); setOtherOpen(false); setSelection(new Set());
					}}><ListChecks size={15} />多选</button>
					{archived.length > 0 && <button type="button" onClick={() => {
						setOptions(false); setArchiveOpen(true);
						requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(".cl-archived-toggle")?.focus());
					}}><Archive size={15} />已归档 ({archived.length})</button>}
				</div>}
				{selecting && <div className="history-bar">
					<button type="button" disabled={changing || !eligible.length} onClick={() => selectAll(!all)}
						title="仅选择当前列表中可删除的会话">{all ? "取消全选" : "全选"} ({eligible.length})</button>
					<button type="button" className="history-delete" disabled={changing || !checked.length}
						onClick={() => setPending(checked)}><Trash2 size={14} aria-hidden />删除</button>
				</div>}
			</div>
			{!foldAll && pinned.length > 0 && <section ref={pinnedRef} className="history-pinned" aria-label="已置顶">
				<h3 className="cl-group-label"><Pin size={12} aria-hidden />已置顶<StarsConstellationMotif count={pinned.length} /></h3>
				{pinned.map(item => row(item))}
			</section>}
			{!foldAll && tree.map(projectRow)}
			{!foldAll && showProjects && otherProjects.length > 0 && <section className="cl-group history-other">
				<button type="button" className="cl-section-toggle" title="没有普通会话的项目"
					aria-expanded={otherOpen} aria-controls="sidebar-other-projects"
					disabled={selecting} onClick={() => setOtherOpen(!otherOpen)}>
					<span>其他项目 ({otherProjects.length})</span><ChevronRight size={13} className="cl-conv-fold-icon" aria-hidden />
				</button>
				<div id="sidebar-other-projects" hidden={!otherOpen}>
					{otherOpen && otherProjects.map(path => (
						<button key={path} type="button" className="cl-workspace-row" title={path}
							disabled={changing || selecting} onClick={() => openProject(path)}>
							<Folder size={15} aria-hidden /><span>{projectLabel(path)}</span>
						</button>
					))}
				</div>
			</section>}
			{!foldAll && audits.length > 0 && <button type="button" className="cl-section-toggle"
				aria-expanded={auditOpen} disabled={selecting} onClick={() => setAuditOpen(!auditOpen)}>
				<span>临时验收项目 ({audits.length})</span><ChevronRight size={13} className="cl-conv-fold-icon" />
			</button>}
			{!foldAll && auditOpen && audits.map(projectRow)}
			{archived.length > 0 && (archiveOpen || selecting) && <section className="cl-group cl-group-archived">
				<button type="button" className="cl-section-toggle cl-archived-toggle"
					aria-expanded={archiveOpen} aria-controls="sidebar-archived-conversations"
					onClick={() => {
						if (archiveOpen && selection) {
							const next = new Set(selection);
							for (const item of archived) next.delete(item.id);
							setSelection(next);
						}
						setArchiveOpen(!archiveOpen);
						if (archiveOpen && !selecting) toggle.current?.focus();
					}}>
					<span>已归档 ({archived.length})</span><DehydrateScrollMotif open={archiveOpen} /><ChevronRight size={13} className="cl-conv-fold-icon" aria-hidden />
				</button>
				<div id="sidebar-archived-conversations">
					<SmoothCollapse open={archiveOpen}>
						<div className="cl-archived-list">{archived.map(item => row(item))}</div>
					</SmoothCollapse>
				</div>
			</section>}
			{pending && <Modal title={"删除 " + pending.length + " 个会话？"} close={() => { if (!changing) setPending(undefined); }}>
				<div className="simple-dialog cc-confirmation">
					<PhotoidBoundaryBar
						scopeLabel={`批量移除 ${pending.length} 个会话`}
						recoverability="记录将移入系统废纸篓，未删除成功项将保留选中供逐条核查"
					/>
					<p>会话记录将移到废纸篓，草稿将清除。项目文件不受影响。</p>
					<ul className="history-preview">{pending.map(item => <li key={item.id}>
						<strong>{item.title}</strong>
						<span title={item.project}>{[item.id === activeId && "当前会话", item.archived && "已归档", item.pinned && "置顶", projectLabel(item.project), fullDate.format(item.updatedAt)].filter(Boolean).join(" · ")}</span>
					</li>)}</ul>
					<div className="dialog-actions">
						<button type="button" className="secondary-button" data-autofocus disabled={changing} onClick={() => setPending(undefined)}>取消</button>
						<button type="button" className="secondary-button cc-confirm-danger" disabled={changing} onClick={remove}>
							{changing ? "正在删除…" : "移到废纸篓"}
						</button>
					</div>
				</div>
			</Modal>}
			{failures && <Modal title={"已删除 " + failures.removed + " 个会话，" + failures.items.length + " 个未删除"} close={() => setFailures(undefined)}>
				<div className="simple-dialog">
					<ul className="history-preview">{failures.items.map((item, index) => <li key={index}>
						<strong>{item.title}</strong><span>{item.reason}</span>
					</li>)}</ul>
					<div className="dialog-actions"><button type="button" className="secondary-button" data-autofocus onClick={() => setFailures(undefined)}>知道了</button></div>
				</div>
			</Modal>}
		</section>
	);
}
