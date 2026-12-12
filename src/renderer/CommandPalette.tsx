import { useEffect, useState, type ReactNode } from "react";
import {
	Archive,
	BookOpen,
	Bot,
	Command as CommandIcon,
	FileCode2,
	Files,
	FolderOpen,
	GitCompareArrows,
	GitFork,
	Globe,
	History,
	Layers,
	ListTodo,
	Plug,
	Plus,
	Search,
	Settings,
	ShieldCheck,
	SlidersHorizontal,
	Sparkles,
	Terminal,
} from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import type { FileEntry } from "../shared.ts";

export interface PaletteAction {
	id: string;
	label: string;
	shortcut?: string;
	keywords?: string;
	disabled?: boolean;
	run: () => void;
}

function actionIcon(id: string): ReactNode {
	switch (id) {
		case "new":
			return <Plus size={14} />;
		case "search":
		case "find":
			return <Search size={14} />;
		case "open":
			return <FolderOpen size={14} />;
		case "sandbox":
		case "perms":
			return <ShieldCheck size={14} />;
		case "theme":
		case "init":
			return <Sparkles size={14} />;
		case "plan":
		case "tasks":
			return <ListTodo size={14} />;
		case "rewind":
			return <History size={14} />;
		case "agents":
			return <Bot size={14} />;
		case "mcp":
			return <Plug size={14} />;
		case "hooks":
		case "skills":
		case "tools":
			return <SlidersHorizontal size={14} />;
		case "sessions":
			return <GitFork size={14} />;
		case "memory":
			return <BookOpen size={14} />;
		case "context":
		case "status":
			return <Layers size={14} />;
		case "preview":
			return <Globe size={14} />;
		case "terminal":
			return <Terminal size={14} />;
		case "changes":
			return <GitCompareArrows size={14} />;
		case "files":
			return <Files size={14} />;
		case "quick-file":
			return <FileCode2 size={14} />;
		case "compact":
			return <Archive size={14} />;
		case "settings":
			return <Settings size={14} />;
		default:
			return <CommandIcon size={14} />;
	}
}

function parseFileQuery(raw: string): { pathQuery: string; line?: number } {
	const trimmed = raw.trim();
	const match = /^(.*?):(\d+)(?::\d+)?$/.exec(trimmed);
	if (!match || !match[1].trim()) return { pathQuery: trimmed };
	const line = Number(match[2]);
	return { pathQuery: match[1].trim(), ...(Number.isSafeInteger(line) && line > 0 ? { line } : {}) };
}

function highlightQuery(text: string, rawQuery: string): ReactNode {
	const tokens = rawQuery
		.trim()
		.split(/\s+/)
		.map((t) => t.replace(/:\d+(?::\d+)?$/, ""))
		.filter(Boolean);
	if (!tokens.length) return text;
	const escaped = tokens.map((tok) => tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	const pattern = new RegExp(`(${escaped.join("|")})`, "ig");
	const parts = text.split(pattern);
	if (parts.length <= 1) return text;
	const lowerTokens = new Set(tokens.map((t) => t.toLowerCase()));
	return parts.map((part, idx) =>
		lowerTokens.has(part.toLowerCase()) ? <mark key={idx} className="cc-search-mark">{part}</mark> : part,
	);
}

export function CommandPalette({
	actions,
	conversationId,
	onOpenFile,
	close,
}: {
	actions: PaletteAction[];
	conversationId?: string;
	onOpenFile?: (path: string, line?: number) => void;
	close: () => void;
}) {
	const [query, setQuery] = useState("");
	const [index, setIndex] = useState(0);
	const [fileSearch, setFileSearch] = useState<{ query: string; conversationId: string; hits: FileEntry[] }>();
	const term = query.trim();
	const { pathQuery, line: requestedLine } = parseFileQuery(term);
	const searchEnabled = Boolean(onOpenFile);
	const currentFileSearch = fileSearch?.query === pathQuery && fileSearch.conversationId === conversationId ? fileSearch : undefined;
	const pendingFiles = Boolean(pathQuery && conversationId && searchEnabled && !currentFileSearch);

	useEffect(() => {
		setFileSearch(undefined);
		if (!pathQuery || !conversationId || !searchEnabled) {
			return;
		}
		let cancelled = false;
		const settle = (entries: FileEntry[]) => {
			if (!cancelled) setFileSearch({ query: pathQuery, conversationId, hits: entries.filter((entry) => !entry.directory).slice(0, 8) });
		};
		const timer = window.setTimeout(() => {
			void window.pi.searchFiles(conversationId, pathQuery).then(settle, () => settle([]));
		}, 60);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [pathQuery, conversationId, searchEnabled]);

	const queryTokens = term.toLowerCase().split(/\s+/).filter(Boolean);
	const matchedActions = actions.filter((a) => {
		if (a.disabled) return false;
		if (!queryTokens.length) return true;
		const shortcut = a.shortcut ?? "";
		const aliases = shortcut.replace("⌘", "cmd+").replace("⇧", "shift+");
		const haystack = `${a.label} ${a.keywords ?? ""} ${a.id} ${shortcut} ${aliases}`.toLowerCase();
		return queryTokens.every((tok) => haystack.includes(tok));
	});
	const fileActions: PaletteAction[] = onOpenFile
		? (currentFileSearch?.hits ?? []).map((entry) => ({
				id: `file:${entry.path}`,
				label: requestedLine ? `打开文件：${entry.name}:${requestedLine}` : `打开文件：${entry.name}`,
				keywords: requestedLine ? `${entry.path}:${requestedLine}` : entry.path,
				run: () => onOpenFile(entry.path, requestedLine),
			}))
		: [];
	const filtered = [...matchedActions, ...fileActions];
	const activeIdx = filtered.length ? Math.min(index, filtered.length - 1) : 0;

	useEffect(() => {
		if (filtered[activeIdx]) {
			document.getElementById(`cc-cmd-opt-${activeIdx}`)?.scrollIntoView({ block: "nearest" });
		}
	}, [activeIdx, filtered[activeIdx]?.id, query]);

	return (
		<Modal title="命令面板 (⌘P)" close={close}>
			<div className="simple-dialog cc-command-palette">
				<div className="search-dialog-input">
					<CommandIcon size={16} />
					<input
						autoFocus data-autofocus
						role="combobox"
						aria-expanded="true"
						aria-controls="cc-cmd-results"
						aria-activedescendant={filtered[activeIdx] ? `cc-cmd-opt-${activeIdx}` : undefined}
						aria-label="搜索客户端命令"
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setIndex(0);
						}}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "ArrowDown" && filtered.length) {
								e.preventDefault();
								setIndex((i) => (i + 1) % filtered.length);
							} else if (e.key === "ArrowUp" && filtered.length) {
								e.preventDefault();
								setIndex((i) => (i - 1 + filtered.length) % filtered.length);
							} else if (e.key === "Enter" && filtered.length) {
								e.preventDefault();
								filtered[activeIdx].run();
								close();
							}
						}}
						placeholder={conversationId ? "搜索命令、快捷键或项目文件…" : "搜索命令或快捷键…"}
					/>
					<span className="cc-palette-count" aria-hidden="true">{filtered.length}</span>
				</div>
				<SlidingTabList variant="list" className="search-results" id="cc-cmd-results" role="listbox" aria-label="命令" aria-busy={pendingFiles}>
					{filtered.map((item, idx) => (
						<button
							type="button"
							key={item.id}
							id={`cc-cmd-opt-${idx}`}
							role="option"
							aria-selected={idx === activeIdx}
							tabIndex={-1}
							className={idx === activeIdx ? "active" : ""}
							onMouseMove={() => setIndex(idx)}
							onClick={() => {
								item.run();
								close();
							}}
						>
							<div className="cc-palette-row-main">
								<span className="cc-palette-icon" aria-hidden="true">
									{actionIcon(item.id.startsWith("file:") ? "quick-file" : item.id)}
								</span>
								<div className="cc-palette-result-text">
									<strong>{highlightQuery(item.label, query)}</strong>
									{item.id.startsWith("file:") && item.keywords && (
										<span title={item.keywords}>{highlightQuery(item.keywords, query)}</span>
									)}
								</div>
							</div>
							{item.shortcut && <kbd>{item.shortcut}</kbd>}
						</button>
					))}
					{!filtered.length && <p className="subtle-note cc-search-empty" role="status">{pendingFiles ? "正在搜索文件…" : "没有匹配的命令或文件。"}</p>}
				</SlidingTabList>
				<div className="cc-palette-foot" aria-hidden="true">
					<span><kbd>↑↓</kbd> 导航</span>
					<span><kbd>↵</kbd> 执行</span>
					<span><kbd>Esc</kbd> 关闭</span>
					{conversationId && <small>文件名后加 :行号 可定位到代码</small>}
				</div>
			</div>
		</Modal>
	);
}
