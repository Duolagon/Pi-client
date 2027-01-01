import { useEffect, useLayoutEffect, useReducer, useRef, useState, type UIEvent } from "react";
import { Package, Plus, Server, Square, Terminal as TerminalIcon, Trash2, X } from "lucide-react";
import { InteractiveTerminal } from "./InteractiveTerminal.tsx";
import { IconButton } from "../prototype/ui.tsx";
import { useConfirmation } from "./ConfirmationDialog.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import { SmoothCollapse } from "./SmoothCollapse.tsx";
import { stripAnsi } from "./ansi.ts";
import type { PiPackageAction, TerminalInfo } from "../shared.ts";

function formatTerminalPath(raw?: string): string {
	if (!raw) return "";
	const homeShort = raw.replace(/^\/Users\/[^/]+/, "~");
	if (homeShort.length <= 40) return homeShort;
	const parts = homeShort.split("/").filter(Boolean);
	if (parts.length <= 2) return homeShort;
	return `…/${parts.slice(-2).join("/")}`;
}

export function TerminalPanel({
	conversationId,
	focusId,
	project,
	ready,
	blocked,
	readOnly,
	bashBusy,
	bashOutput,
	prefill,
	onRunBash,
	onAbortBash,
	onOpenPreview,
	onClose,
	fail,
}: {
	conversationId?: string;
	focusId?: string;
	project?: string;
	ready: boolean;
	blocked: boolean;
	readOnly: boolean;
	bashBusy: boolean;
	bashOutput: string;
	prefill?: { command: string; requestId: number };
	onRunBash: (cmd: string) => Promise<void>;
	onAbortBash: () => void;
	onOpenPreview?: (url: string) => void;
	onClose: () => void;
	fail: (error: unknown) => void;
}) {
	const { confirm, confirmation } = useConfirmation();
	const [mode, setMode] = useState<"bash" | "pty">(focusId && !prefill ? "pty" : "bash");
	const [packageForm, setPackageForm] = useState(false);
	const [packageSource, setPackageSource] = useState("");
	const [sshForm, setSshForm] = useState(false);
	const [sshHost, setSshHost] = useState("");
	const [sshPi, setSshPi] = useState(true);
	const [creating, setCreating] = useState(false);
	const [shellInput, setShellInput] = useState(prefill?.command ?? "");
	const shellHistory = useRef<string[]>([]);
	const historyAt = useRef(-1);
	const [ptyInput, setPtyInput] = useState("");
	const [xtermView, setXtermView] = useState(true);
	const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
	const [activeId, setActiveId] = useState<string | null>(null);
	// PTY output lands here per chunk; only the plain-text view pays a re-render.
	const ptyBuffers = useRef<Record<string, string>>({});
	const [, bumpPtyView] = useReducer((n: number) => n + 1, 0);
	const ptyTextViewRef = useRef(false);
	const shellDraft = useRef("");
	const shellRef = useRef<HTMLDivElement>(null);
	const followOutput = useRef(true);
	const commandInput = useRef<HTMLInputElement>(null);
	const shellOutput = mode === "bash" ? bashOutput : activeId ? ptyBuffers.current[activeId] : undefined;
	const terminalView = mode === "bash" ? "bash" : activeId;
	const updateFollowOutput = (event: UIEvent<HTMLDivElement>) => {
		const element = event.currentTarget;
		followOutput.current = element.scrollHeight - element.clientHeight - element.scrollTop < 32;
	};
	useEffect(() => {
		if (!prefill) return;
		setMode("bash");
		setShellInput(prefill.command);
		requestAnimationFrame(() => commandInput.current?.focus());
	}, [prefill]);

	useLayoutEffect(() => {
		followOutput.current = true;
		const element = shellRef.current;
		if (element) element.scrollTop = element.scrollHeight;
	}, [conversationId, terminalView]);
	useLayoutEffect(() => {
		const element = shellRef.current;
		if (element && followOutput.current) element.scrollTop = element.scrollHeight;
	}, [shellOutput]);

	useEffect(() => {
		if (!conversationId) return;
		void window.pi.terminals.list(conversationId).then(async (list) => {
			setTerminals(list);
			const live = list.find((t) => t.id === focusId) ?? [...list].reverse().find((t) => t.status === "running" || t.status === "starting") ?? list[list.length - 1];
			if (!prefill && (focusId || list.some((t) => t.status === "running" || t.status === "starting"))) setMode("pty");
			if (live) {
				setActiveId(live.id);
				try {
					const rep = await window.pi.terminals.replay(live.id);
					ptyBuffers.current[live.id] = stripAnsi(rep.chunks.map((c) => c.data).join("")).slice(-80000);
					bumpPtyView();
				} catch {
					/* ignore replay error on closed terminal */
				}
			}
		}).catch(fail);

		const unsub = window.pi.terminals.onEvent((event) => {
			if (event.conversationId !== conversationId) return;
			if (event.type === "terminal_data") {
				ptyBuffers.current[event.terminalId] = ((ptyBuffers.current[event.terminalId] ?? "") + stripAnsi(event.data)).slice(-80000);
				if (ptyTextViewRef.current) bumpPtyView();
			} else if (event.type === "terminal_exit") {
				setTerminals((prev) =>
					prev.map((t) => (t.id === event.terminalId ? { ...t, status: "exited", exitCode: event.exitCode } : t)),
				);
			}
		});
		return unsub;
	}, [conversationId, focusId]);

	const selectTerminal = async (id: string) => {
		setActiveId(id);
		setMode("pty");
		const replay = await window.pi.terminals.replay(id);
		setTerminals((prev) =>
			prev.some((item) => item.id === id)
				? prev.map((item) => (item.id === id ? replay.terminal : item))
				: [...prev, replay.terminal],
		);
		ptyBuffers.current[id] = stripAnsi(replay.chunks.map((chunk) => chunk.data).join("")).slice(-80000);
		bumpPtyView();
	};

	const closePty = async (id: string) => {
		const target = terminals.find((item) => item.id === id);
		if (
			target && target.status !== "exited" &&
			!await confirm({ title: "关闭交互终端", message: "终端里正在运行的进程会被结束。", confirmLabel: "关闭终端", destructive: true })
		) return;
		try {
			await window.pi.terminals.close(id);
			setTerminals((prev) => {
				const remaining = prev.filter((item) => item.id !== id);
				if (activeId === id) {
					const fallback = [...remaining].reverse().find((t) => t.status === "running" || t.status === "starting") ?? remaining[remaining.length - 1];
					setActiveId(fallback?.id ?? null);
				}
				return remaining;
			});
			delete ptyBuffers.current[id];
			bumpPtyView();
		} catch (error) {
			fail(error);
		}
	};

	const createPty = async (remote = false) => {
		if (!conversationId || !project || creating || readOnly) return;
		setCreating(true);
		try {
			const info = remote
				? await window.pi.terminals.ssh(conversationId, sshHost.trim(), sshPi)
				: await window.pi.terminals.create({ conversationId, cols: 100, rows: 24 });
			await selectTerminal(info.id);
			setSshForm(false);
		} catch (error) {
			fail(error);
		} finally {
			setCreating(false);
		}
	};

	const managePackage = async (action: PiPackageAction) => {
		if (!conversationId || creating || readOnly) return;
		setCreating(true);
		try {
			const info = await window.pi.terminals.packages(conversationId, action, packageSource.trim());
			await selectTerminal(info.id);
			setPackageForm(false);
		} catch (error) {
			fail(error);
		} finally {
			setCreating(false);
		}
	};

	const activePty = terminals.find((t) => t.id === activeId);
	ptyTextViewRef.current = mode === "pty" && Boolean(activePty) && !activePty!.label && !xtermView;

	return (
		<section className="terminal-panel" aria-label="集成终端">
			<header className="cc-term-header">
				<span className="cc-term-brand">
					<TerminalIcon size={14} aria-hidden="true" />
					<SlidingTabList variant="compact" className="cc-term-title" role="tablist" aria-label="终端模式">
						<button
							type="button"
							role="tab"
							aria-selected={mode === "bash"}
							className={`cc-term-tab ${mode === "bash" ? "active" : ""}`}
							onClick={() => setMode("bash")}
						>
							单次命令
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={mode === "pty"}
							className={`cc-term-tab ${mode === "pty" ? "active" : ""}`}
							onClick={() => {
								setMode("pty");
								const live = [...terminals].reverse().find((t) => t.status === "running" || t.status === "starting");
								if (live) setActiveId(live.id);
								else void createPty();
							}}
						>
							交互 PTY ({terminals.filter((t) => t.status === "running" || t.status === "starting").length})
						</button>
					</SlidingTabList>
				</span>
				<span className="terminal-demo" title={project}>{formatTerminalPath(project)}</span>
				<div className="cc-term-actions">
					{conversationId && <>
						<button type="button" className={`cc-mini-btn ${sshForm ? "active" : ""}`} disabled={readOnly || creating} onClick={() => { setPackageForm(false); setSshForm(!sshForm); }}>
							<Server size={12} /> SSH
						</button>
						<button type="button" className={`cc-mini-btn ${packageForm ? "active" : ""}`} disabled={readOnly || creating} onClick={() => { setSshForm(false); setPackageForm(!packageForm); }}>
							<Package size={12} /> Pi 扩展
						</button>
					</>}
					{mode === "pty" && terminals.length > 1 && (
						<SelectPopover
							ariaLabel="选择交互终端"
							direction="down"
							align="right"
							value={activeId ?? ""}
							options={terminals.map((terminal, index) => ({
								value: terminal.id,
								label: `${terminal.label ?? `终端 ${index + 1}`}${terminal.status === "exited" ? " · 已退出" : ""}`,
							}))}
							onChange={(val) => void selectTerminal(val).catch(fail)}
						/>
					)}
					{mode === "bash" && bashBusy && (
						<button type="button" className="cc-mini-btn danger" onClick={onAbortBash}>
							<Square size={11} /> 停止命令
						</button>
					)}
					{mode === "pty" && (
						<>
							{activePty && !activePty.label && (
								<button
									type="button"
									className={`cc-mini-btn ${!xtermView ? "active" : ""}`.trim()}
									onClick={() => setXtermView((v) => !v)}
									title="在全真 xterm 终端与纯文本流视图之间切换"
								>
									{xtermView ? "纯文本视图" : "全真终端"}
								</button>
							)}
							<button type="button" className="cc-mini-btn" disabled={readOnly || creating} onClick={() => void createPty()} title="新建 PTY" aria-label="新建 PTY">
								<Plus size={13} />
							</button>
							{activePty && activePty.status === "running" && (
								<button type="button" className="cc-mini-btn" onClick={() => void window.pi.terminals.write(activePty.id, "\x03")}>
									Ctrl-C
								</button>
							)}
							{activePty && (
								<button
									type="button"
									className="cc-mini-btn danger"
									title="关闭并销毁当前交互终端"
									aria-label="关闭当前交互终端"
									onClick={() => void closePty(activePty.id)}
								>
									<Trash2 size={12} />
								</button>
							)}
						</>
					)}
					<IconButton icon={X} label="关闭终端" onClick={onClose} />
				</div>
			</header>
			<SmoothCollapse open={packageForm}>
				<div className="cc-ssh-form">
					<button type="button" className="cc-mini-btn" disabled={creating || readOnly} onClick={() => void managePackage("list")}>列出用户扩展包</button>
					<input aria-label="npm 扩展包" placeholder="npm:包名@版本" value={packageSource} onChange={(event) => setPackageSource(event.target.value)} />
					<button type="button" className="cc-mini-btn" disabled={creating || readOnly || !packageSource.trim()} onClick={async () => {
						if (await confirm({ title: "安装 Pi 扩展包", message: "Pi 扩展包可以在你的账户下运行代码。", confirmLabel: "安装" })) void managePackage("install");
					}}>安装</button>
					<button type="button" className="cc-mini-btn" disabled={creating || readOnly || !packageSource.trim()} onClick={() => void managePackage("update")}>更新</button>
					<button type="button" className="cc-mini-btn danger" disabled={creating || readOnly || !packageSource.trim()} onClick={async () => {
						if (await confirm({ title: "移除 Pi 扩展包", message: "从 Pi 用户配置中移除此扩展包。", confirmLabel: "移除", destructive: true })) void managePackage("remove");
					}}>移除</button>
					<small>在新会话中加载变更。</small>
				</div>
			</SmoothCollapse>
			<SmoothCollapse open={sshForm}>
				<form className="cc-ssh-form" onSubmit={(event) => { event.preventDefault(); void createPty(true); }}>
					<input aria-label="SSH 主机" placeholder="主机别名或 user@host" required value={sshHost} onChange={(event) => setSshHost(event.target.value)} />
					<label className="live-setting-toggle cc-ssh-toggle"><input type="checkbox" checked={sshPi} onChange={(event) => setSshPi(event.target.checked)} /> <span>启动远端 Pi</span></label>
					<button className="cc-mini-btn primary" disabled={readOnly || creating}>连接</button>
				</form>
			</SmoothCollapse>

			{mode === "bash" ? (
				<div className="terminal-output" data-empty={!bashOutput || undefined} ref={shellRef} onScroll={updateFollowOutput}>
					{bashOutput ? (
						<pre>{stripAnsi(bashOutput)}</pre>
					) : (
						<div className="cc-term-empty-card">
							<pre>直接输入命令在当前项目运行，输出会加入会话上下文。</pre>
							<div className="cc-term-empty-hints" aria-hidden="true">
								<span><kbd>Enter</kbd> 运行命令</span>
								<span><kbd>↑</kbd><kbd>↓</kbd> 历史记录</span>
								{project && <span>目录 · {formatTerminalPath(project)}</span>}
							</div>
						</div>
					)}
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (shellInput.trim()) {
								const cmd = shellInput.trim();
								if (shellHistory.current[shellHistory.current.length - 1] !== cmd) shellHistory.current.push(cmd);
								historyAt.current = -1;
								void onRunBash(cmd);
								setShellInput("");
							}
						}}
					>
						<label htmlFor="shell-command">$</label>
						<input
							id="shell-command"
							aria-label="终端命令" ref={commandInput}
							value={shellInput}
							onChange={(event) => setShellInput(event.target.value)}
							onKeyDown={(event) => {
								const list = shellHistory.current;
								if (!list.length || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
								event.preventDefault();
								if (historyAt.current === -1) shellDraft.current = shellInput;
								let at = historyAt.current === -1 ? list.length : historyAt.current;
								at = event.key === "ArrowUp" ? Math.max(0, at - 1) : at + 1;
								if (at >= list.length) {
									historyAt.current = -1;
									setShellInput(shellDraft.current);
								} else {
									historyAt.current = at;
									setShellInput(list[at]);
								}
							}}
							disabled={blocked || !ready || !conversationId || readOnly}
							placeholder={readOnly ? "只读模式下不可执行命令" : "输入命令后按 Enter"}
						/>
					</form>
				</div>
			) : activePty && (activePty.label || xtermView) ? (
				<InteractiveTerminal
					key={activePty.id}
					id={activePty.id}
					readOnly={readOnly || activePty.status === "exited"}
					onOpenPreview={onOpenPreview}
					fail={fail}
				/>
			) : (
				<div className="terminal-output" ref={shellRef} onScroll={updateFollowOutput}>
					<pre>{activeId ? ptyBuffers.current[activeId] || "PTY 已就绪，输入命令并回车…" : "点击上方 + 创建交互式终端"}</pre>
					{activeId && (
						<form
							onSubmit={(event) => {
								event.preventDefault();
								void window.pi.terminals.write(activeId, `${ptyInput}\r`).catch(fail);
								setPtyInput("");
							}}
						>
							<label htmlFor="pty-command">&gt;</label>
							<input
								id="pty-command"
								aria-label="PTY 输入"
								value={ptyInput}
								onChange={(event) => setPtyInput(event.target.value)}
								disabled={readOnly || !activePty || activePty.status === "exited"}
								placeholder={activePty?.status === "exited" ? "进程已退出" : "发送标准输入（支持交互命令）"}
							/>
						</form>
					)}
				</div>
			)}
			{confirmation}
		</section>
	);
}
