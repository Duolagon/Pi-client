import { useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Folder, ChevronRight, CornerDownRight, ListChecks, LockKeyhole, Pin, Trash2 } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import type { Conversation, DesktopAPI, DesktopTask, SessionActivity } from "../shared.ts";
import { runLabels, type RunPhase } from "./run-status.ts";
import { organizeProjectHistory, projectLabels, type SidebarConversationGroups } from "./subagent-panel-state.ts";
import { SmoothCollapse } from "./SmoothCollapse.tsx";
import "./conversation-history.css";

const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const fullDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

function formatTime(timestamp: number): string {
	const date = new Date(timestamp);
	const now = new Date();
	if (
		date.getFullYear() === now.getFullYear() &&
		date.getMonth() === now.getMonth() &&
		date.getDate() === now.getDate()
	) {
		return clock.format(date);
	}
	if (date.getFullYear() === now.getFullYear()) {
		return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
	}
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type Removal = Awaited<ReturnType<DesktopAPI["removeConversations"]>>;
interface Props {
	history: SidebarConversationGroups;
	projects: { path: string; name: string }[];
	currentPath?: string;
	openProject: (path: string) => void;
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

export function ConversationHistory({
	history, projects, currentPath, openProject, scope, switchScope, multipleProjects, projectName, activeId, changing,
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
	const list = useRef<HTMLElement>(null);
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
	const [folds, setFolds] = useState<Record<string, boolean>>({});
	const [foldAll, setFoldAll] = useState(false);
	const [otherOpen, setOtherOpen] = useState(false);
	const { tree, otherProjects } = useMemo(() => organizeProjectHistory(groups, projects
		.filter(p => scope === "all" || p.path === currentPath).map(p => p.path), currentPath), [groups, projects, scope, currentPath]);
	useEffect(() => {
		setFoldAll(false);
		setOtherOpen(false);
		if (currentPath) setFolds(prev => prev[currentPath] ? { ...prev, [currentPath]: false } : prev);
		const parent = [...childrenByParent].find(([, children]) => children.some(child => child.id === activeId))?.[0];
		if (parent) setExpanded(prev => prev[parent] === false ? { ...prev, [parent]: true } : prev);
	}, [activeId, currentPath, scope]);
	// Range selection follows the rendered order. Never delete hidden rows.
	const visible = selecting ? tree.flatMap(({ path, sections }) =>
		foldAll || folds[path] ? [] : sections.flatMap(section => section.items)).concat(archiveOpen ? archived : []) : [];
	const eligible = visible.filter(item => !protectedReason(item));
	const checked = eligible.filter(item => selection?.has(item.id));
	const all = eligible.length > 0 && checked.length === eligible.length;
	const endSelection = () => {
		setSelection(null);
		anchor.current = null;
		requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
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
		if (previous.current === activeId || (activeArchived && !archiveOpen) || foldAll || (currentPath && folds[currentPath])) return;
		previous.current = activeId;
		// A search or shortcut can change chats far outside the viewport. Preserve
		// the user's scroll position when the sidebar merely reopens.
		const frame = requestAnimationFrame(() => {
			list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	}, [activeId, activeArchived, archiveOpen, currentPath, foldAll, folds]);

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
		const project = item.archived ? projectLabel(item.project) : "";
		const time = formatTime(item.updatedAt);
		const status = locked ? <span className="cl-conv-status">{locked}</span>
			: childWaiting || (!active && activity[id] === "approval") ? <span className="cl-conv-status warn">待确认{childWaiting ? " " + childWaiting : ""}</span>
			: !active && activity[id] === "running" ? <span className="cl-conv-status run">{runLabels[runPhases[id] ?? "running"]}</span>
			: unread(id) ? <span className="cl-conv-status cc-unread">未读</span>
			: !open && children.some(child => unread(child.id)) ? <span className="cl-conv-status cc-unread">子任务未读</span> : null;
		const subtitle = child ? "子 Agent" : showProjects && item.archived ? project : "";
		return (
			<div key={id} className="cl-conv-wrap">
				<div className={"cl-conv-row" + (picked || (!selecting && active) ? " selected" : "")}>
					<button
						type="button" data-conv-id={id}
						className={"cl-conv" + (child ? " cl-conv-child" : "") + (active ? " selected" : "")}
						aria-current={active ? "page" : undefined}
						role={selecting ? "checkbox" : undefined}
						aria-checked={selecting ? Boolean(picked) : undefined}
						title={[title, item.project, fullDate.format(item.updatedAt), locked].filter(Boolean).join("\n")}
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
								{item.pinned && !child && <Pin size={11} aria-label="置顶" />}
								{!subtitle && !status && <time>{time}</time>}
							</span>
							{subtitle && <span className="cl-conv-sub"><span>{subtitle}</span><time>{time}</time></span>}
						</span>
					</button>
					{!selecting && !child && <div className="cl-conv-actions">
						{children.length > 0 && <button type="button" className="cl-conv-fold" title={foldLabel} aria-label={foldLabel}
							aria-expanded={open} aria-controls={"sidebar-children-" + id} onClick={() => setExpanded(prev => ({ ...prev, [id]: !open }))}>
							<ChevronRight size={12} className="cl-conv-fold-icon" aria-hidden />{children.length}
						</button>}
						{menuButton(item)}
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

	return (
		<section ref={list} className="cl-side-history" aria-label="会话历史" onKeyDown={event => {
			if (!selecting || pending || changing) return;
			if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endSelection(); }
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") { event.preventDefault(); selectAll(true); }
		}}>
			<div className="history-tools">
				<div className="history-bar">
					{!selecting && <button className="pi-tree-fold" type="button" aria-label="工作目录" title={foldAll ? "展开项目" : "收起项目"}
						aria-expanded={!foldAll} onClick={() => setFoldAll(!foldAll)}>
						<ChevronRight size={13} />{!multipleProjects && "项目"}
					</button>}
					{selecting ? <strong aria-live="polite">{multipleProjects && (showProjects ? "全部项目 · " : "本项目 · ")}已选 {checked.length} 项</strong>
						: multipleProjects ? <div className="history-scope" role="group" aria-label="会话范围">
							<button type="button" aria-pressed={scope === "all"} onClick={() => switchScope("all")}>全部</button>
							<button type="button" aria-pressed={scope === "project"} onClick={() => switchScope("project")}>本项目</button>
						</div> : null}
					<button type="button" ref={toggle} disabled={changing}
						title={selecting ? "退出多选 (Esc)" : "批量删除会话"}
						onClick={() => { if (selecting) endSelection(); else { setFoldAll(false); setOtherOpen(false); setSelection(new Set()); } }}>
						{!selecting && <ListChecks size={15} aria-hidden />}{selecting ? "取消" : "多选"}
					</button>
				</div>
				{selecting && <div className="history-bar">
					<button type="button" disabled={changing || !eligible.length} onClick={() => selectAll(!all)}
						title="仅选择当前列表中可删除的会话">{all ? "取消全选" : "全选"} ({eligible.length})</button>
					<button type="button" className="history-delete" disabled={changing || !checked.length}
						onClick={() => setPending(checked)}><Trash2 size={14} aria-hidden />删除</button>
				</div>}
			</div>
			{!foldAll && tree.map(({ path, sections }) => {
				const name = projectLabel(path);
				const current = currentPath === path;
				const folded = folds[path];
				return <section className="pi-project" key={path} aria-label={name}>
					<div className="pi-project-heading">
						<button type="button" className="pi-tree-fold" aria-expanded={!folded}
							aria-label={(folded ? "展开 " : "收起 ") + name} onClick={() => {
								setFolds(prev => ({ ...prev, [path]: !folded }));
								anchor.current = null;
								if (!folded && selection) {
									const next = new Set(selection);
									for (const section of sections) for (const item of section.items) next.delete(item.id);
									setSelection(next);
								}
							}}><ChevronRight size={13} /></button>
						<button type="button" className={"cl-workspace-row" + (current ? " active" : "")}
							title={path} disabled={changing || selecting} aria-current={current ? "true" : undefined}
							onClick={() => {
								setFolds(prev => ({ ...prev, [path]: false }));
								openProject(path);
							}}>
							<Folder size={15} aria-hidden /><span>{name}</span>
						</button>
					</div>
					{!folded && sections.map(group => (
						<div className="cl-group" key={group.kind + ":" + group.label}>
							{group.kind === "custom" && <h3 className="cl-group-label" title={group.label}>{group.label}</h3>}
							{group.items.map(item => row(item))}
						</div>
					))}
					{!folded && !sections.length && <p className="cl-side-empty">暂无未归档会话</p>}
				</section>;
			})}
			{!foldAll && showProjects && otherProjects.length > 0 && <section className="cl-group history-other">
				<button type="button" className="cl-section-toggle" title="暂无未归档会话的项目"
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
			{archived.length > 0 && <section className="cl-group cl-group-archived">
				<button type="button" className="cl-section-toggle cl-archived-toggle"
					aria-expanded={archiveOpen} aria-controls="sidebar-archived-conversations"
					onClick={() => {
						if (archiveOpen && selection) {
							const next = new Set(selection);
							for (const item of archived) next.delete(item.id);
							setSelection(next);
						}
						setArchiveOpen(!archiveOpen);
					}}>
					<span>已归档 ({archived.length})</span><ChevronRight size={13} className="cl-conv-fold-icon" aria-hidden />
				</button>
				<div id="sidebar-archived-conversations">
					<SmoothCollapse open={archiveOpen}>
						<div className="cl-archived-list">{archived.map(item => row(item))}</div>
					</SmoothCollapse>
				</div>
			</section>}
			{pending && <Modal title={"删除 " + pending.length + " 个会话？"} close={() => { if (!changing) setPending(undefined); }}>
				<div className="simple-dialog cc-confirmation">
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
