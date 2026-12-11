import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";

function getXtermTheme(): ITheme {
	const mode = typeof document !== "undefined" ? document.documentElement.dataset.theme : "dark";
	if (mode === "light") {
		return {
			background: "#fbfcfd",
			foreground: "#0f172a",
			cursor: "#2563eb",
			cursorAccent: "#ffffff",
			selectionBackground: "rgba(37, 99, 235, 0.18)",
			black: "#0f172a",
			red: "#dc2626",
			green: "#0f766e",
			yellow: "#b45309",
			blue: "#2563eb",
			magenta: "#7c3aed",
			cyan: "#0891b2",
			white: "#475569",
			brightBlack: "#64748b",
			brightRed: "#ef4444",
			brightGreen: "#14b8a6",
			brightYellow: "#d97706",
			brightBlue: "#3b82f6",
			brightMagenta: "#8b5cf6",
			brightCyan: "#06b6d4",
			brightWhite: "#0f172a",
		};
	}
	if (mode === "grail") {
		return {
			background: "#090e22",
			foreground: "#eef1ff",
			cursor: "#f2c96b",
			cursorAccent: "#090e22",
			selectionBackground: "rgba(242, 201, 107, 0.22)",
			black: "#0a0f24",
			red: "#ff8fa3",
			green: "#7be0b8",
			yellow: "#f2c96b",
			blue: "#8ea2ff",
			magenta: "#c4a7ff",
			cyan: "#7dd3fc",
			white: "#dbe4ff",
			brightBlack: "#64748b",
			brightRed: "#fda4af",
			brightGreen: "#6ee7b7",
			brightYellow: "#fde68a",
			brightBlue: "#a5b4fc",
			brightMagenta: "#d8b4fe",
			brightCyan: "#a5f3fc",
			brightWhite: "#ffffff",
		};
	}
	return {
		background: "#13161b",
		foreground: "#e6e9ee",
		cursor: "#5b9cff",
		cursorAccent: "#13161b",
		selectionBackground: "rgba(91, 156, 255, 0.24)",
		black: "#16191e",
		red: "#f2706d",
		green: "#4cc38a",
		yellow: "#e0a94a",
		blue: "#5b9cff",
		magenta: "#c084fc",
		cyan: "#38bdf8",
		white: "#cbd5e1",
		brightBlack: "#64748b",
		brightRed: "#f87171",
		brightGreen: "#6ee7b7",
		brightYellow: "#fbbf24",
		brightBlue: "#93c5fd",
		brightMagenta: "#d8b4fe",
		brightCyan: "#7dd3fc",
		brightWhite: "#f8fafc",
	};
}

export function InteractiveTerminal({
	id,
	readOnly,
	onOpenPreview,
	fail,
}: {
	id: string;
	readOnly: boolean;
	onOpenPreview?: (url: string) => void;
	fail: (error: unknown) => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	const terminal = useRef<Terminal | null>(null);
	const onOpenPreviewRef = useRef(onOpenPreview);
	onOpenPreviewRef.current = onOpenPreview;

	useEffect(() => {
		if (!host.current) return;
		let disposed = false;
		let ready = false;
		let sequence = 0;
		let fitRaf: number | null = null;
		const queued = new Map<number, string>();
		const term = new Terminal({
			fontFamily: '"SF Mono", "JetBrains Mono", SFMono-Regular, Menlo, Consolas, monospace',
			fontSize: 12.5,
			lineHeight: 1.38,
			scrollback: 3000,
			cursorBlink: true,
			disableStdin: readOnly,
			theme: getXtermTheme(),
			linkHandler: {
				activate: (_event, uri) => {
					if (/^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(uri) && onOpenPreviewRef.current) {
						onOpenPreviewRef.current(uri);
						return;
					}
					if (/^https?:\/\//i.test(uri)) {
						const anchor = document.createElement("a");
						anchor.href = uri;
						anchor.target = "_blank";
						anchor.rel = "noreferrer";
						anchor.click();
					}
				},
			},
		});
		terminal.current = term;
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(host.current);
		const safeFit = () => {
			if (disposed || !host.current) return;
			if (host.current.clientWidth < 40 || host.current.clientHeight < 40) return;
			try {
				fit.fit();
			} catch {
				// Ignore transient measurement errors while panel animates.
			}
		};
		const themeObserver = new MutationObserver(() => {
			if (!disposed) term.options.theme = getXtermTheme();
		});
		themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
		const resize = term.onResize(({ cols, rows }) => {
			if (ready && !disposed && cols >= 10 && rows >= 2) {
				void window.pi.terminals.resize(id, cols, rows).catch(() => {});
			}
		});
		const observer = new ResizeObserver(() => {
			if (fitRaf !== null) cancelAnimationFrame(fitRaf);
			fitRaf = requestAnimationFrame(() => {
				fitRaf = null;
				safeFit();
			});
		});
		observer.observe(host.current);
		const input = term.onData((data) => { if (ready && !disposed && !term.options.disableStdin) void window.pi.terminals.write(id, data).catch(fail); });
		const unsubscribe = window.pi.terminals.onEvent((event) => {
			if (event.terminalId !== id) return;
			if (event.type === "terminal_exit") term.options.disableStdin = true;
			else if (!ready) queued.set(event.sequence, event.data);
			else if (event.sequence > sequence) {
				sequence = event.sequence;
				term.write(event.data);
			}
		});
		void window.pi.terminals.replay(id).then((replay) => {
			if (disposed) return;
			for (const chunk of replay.chunks) term.write(chunk.data);
			sequence = replay.nextSequence - 1;
			for (const [eventSequence, data] of [...queued].sort(([a], [b]) => a - b)) {
				if (eventSequence > sequence) {
					term.write(data);
					sequence = eventSequence;
				}
			}
			queued.clear();
			ready = true;
			if (replay.terminal.status === "exited") term.options.disableStdin = true;
			safeFit();
			if (term.cols >= 10 && term.rows >= 2) {
				void window.pi.terminals.resize(id, term.cols, term.rows).catch(() => {});
			}
			if (!readOnly && replay.terminal.status !== "exited") {
				requestAnimationFrame(() => {
					if (disposed) return;
					// Remounts happen on session/view switches; never pull keystrokes away from a field the user is typing in.
					const focused = document.activeElement as HTMLElement | null;
					const panel = host.current?.closest(".terminal-panel");
					const typingElsewhere = Boolean(focused && !panel?.contains(focused) &&
						(focused.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(focused.tagName)));
					if (!typingElsewhere) term.focus();
				});
			}
		}).catch((error) => { if (!disposed) fail(error); });
		return () => {
			disposed = true;
			if (fitRaf !== null) cancelAnimationFrame(fitRaf);
			terminal.current = null;
			themeObserver.disconnect();
			observer.disconnect();
			unsubscribe();
			input.dispose();
			resize.dispose();
			term.dispose();
		};
	}, [id, fail]);

	useEffect(() => { if (terminal.current) terminal.current.options.disableStdin = readOnly; }, [readOnly]);
	return <div className="cc-interactive-terminal" aria-label="交互终端画面" ref={host} />;
}
