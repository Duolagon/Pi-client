import { useMemo, type CSSProperties, type ReactNode } from "react";
import { highlightCode, inferLangFromPath } from "./highlight.tsx";

import { computeLineDiff, computeWordDiff, parseUnifiedDiff, type DiffLine, type WordDiffSpan } from "./diff-lines.ts";

function renderLineWithWordSpans(text: string, spans: WordDiffSpan[] | undefined, lang: string | undefined, kind: "add" | "del"): ReactNode {
	if (!spans?.length) return highlightCode(text || " ", lang);
	const cls = kind === "add" ? "cc-diff-word-add" : "cc-diff-word-del";
	return spans.map((span, idx) =>
		span.changed ? (
			<span key={idx} className={cls}>
				{highlightCode(span.text, lang)}
			</span>
		) : (
			<span key={idx}>{highlightCode(span.text, lang)}</span>
		),
	);
}

function pairWordDiffs(lines: readonly DiffLine[]): Map<DiffLine, WordDiffSpan[]> {
	const map = new Map<DiffLine, WordDiffSpan[]>();
	let idx = 0;
	while (idx < lines.length) {
		if (lines[idx].type !== "del") {
			idx++;
			continue;
		}
		const dels: DiffLine[] = [];
		const adds: DiffLine[] = [];
		while (idx < lines.length && lines[idx].type === "del") dels.push(lines[idx++]);
		while (idx < lines.length && lines[idx].type === "add") adds.push(lines[idx++]);
		if (dels.length === adds.length && dels.length <= 12) {
			for (let k = 0; k < dels.length; k++) {
				const wd = computeWordDiff(dels[k].text, adds[k].text);
				if (wd) {
					map.set(dels[k], wd.oldSpans);
					map.set(adds[k], wd.newSpans);
				}
			}
		}
	}
	return map;
}

export interface DiffReviewAnchor {
	side: "old" | "new";
	line: number;
	text: string;
	section?: string;
	hunk?: number;
}

export function UnifiedDiffView({
	diff,
	mode = "unified",
	className = "",
	hideFileHeader = false,
	filePath,
	activeHunk,
	bladePulse = false,
	onReview,
}: {
	diff: string;
	mode?: "unified" | "split";
	className?: string;
	hideFileHeader?: boolean;
	filePath?: string;
	activeHunk?: number;
	bladePulse?: boolean;
	onReview?: (anchor: DiffReviewAnchor) => void;
}) {
	const parsed = useMemo(() => {
		const lines = parseUnifiedDiff(diff);
		return hideFileHeader ? lines.filter((line) => line.type !== "meta" || !/^(?:diff --git |index |--- |\+\+\+ )/.test(line.text)) : lines;
	}, [diff, hideFileHeader]);
	const bladeBounds = useMemo(() => {
		if (activeHunk === undefined) return undefined;
		let start = -1;
		let end = -1;
		parsed.forEach((line, idx) => {
			if (line.hunk !== activeHunk || line.type === "hunk" || line.type === "meta") return;
			if (line.type === "add" || line.type === "del") {
				if (start === -1) start = idx;
				end = idx;
			}
		});
		return start >= 0 ? { start, end } : undefined;
	}, [parsed, activeHunk]);
	const splitRows = useMemo(() => {
		if (mode !== "split") return [];
		const rows: Array<{ left?: DiffLine; right?: DiffLine; meta?: DiffLine }> = [];
		let idx = 0;
		while (idx < parsed.length) {
			const line = parsed[idx];
			if (line.type === "meta" || line.type === "hunk") {
				rows.push({ meta: line });
				idx++;
			} else if (line.type === "ctx") {
				rows.push({ left: line, right: line });
				idx++;
			} else {
				const dels: DiffLine[] = [];
				const adds: DiffLine[] = [];
				while (idx < parsed.length && parsed[idx].type === "del") dels.push(parsed[idx++]);
				while (idx < parsed.length && parsed[idx].type === "add") adds.push(parsed[idx++]);
				const len = Math.max(dels.length, adds.length);
				for (let k = 0; k < len; k++) rows.push({ left: dels[k], right: adds[k] });
			}
		}
		return rows;
	}, [parsed, mode]);

	const number = (side: "old" | "new", row?: DiffLine) => {
		const line = side === "old" ? row?.oldNum : row?.newNum;
		return onReview && row && line !== undefined
			? <button
				type="button"
				className="cc-diff-num cc-review-line"
				aria-label={`评审${side === "old" ? "原" : "新"}行 ${line}`}
				title="添加逐行评审意见"
				onClick={() => onReview({ side, line, text: row.text, section: row.section, hunk: row.hunk })}
			>{line}</button>
			: <span className="cc-diff-num">{line ?? ""}</span>;
	};
	const wordSpansByLine = useMemo(() => pairWordDiffs(parsed), [parsed]);
	const renderCode = (line: DiffLine, side: "old" | "new") => {
		const candidates = side === "old" ? [line.oldPath, line.newPath] : [line.newPath, line.oldPath];
		const lang = inferLangFromPath(candidates[0] ?? candidates[1] ?? filePath);
		const spans = wordSpansByLine.get(line);
		if (spans && (line.type === "add" || line.type === "del")) {
			return renderLineWithWordSpans(line.text, spans, lang, line.type);
		}
		return highlightCode(line.text || " ", lang);
	};

	if (!diff.trim()) {
		return <div className={`cc-diff empty ${className}`}>此文件没有可显示的文本差异。</div>;
	}
	if (mode === "split") {
		return (
			<div className={`cc-diff cc-diff-split ${className}`}>
				{splitRows.map((row, idx) =>
					row.meta ? (
						<div key={idx} className={`cc-diff-line cc-diff-${row.meta.type}`} data-diff-hunk={row.meta.hunk}>
							<span className="cc-diff-code">{row.meta.text || " "}</span>
						</div>
					) : (
						<div key={idx} className="cc-diff-split-row">
							<div className={`cc-diff-split-cell ${row.left ? `cc-diff-${row.left.type}` : "cc-diff-pad"}`}>
								{number("old", row.left)}
								<span className="cc-diff-sign">{row.left?.type === "del" ? "-" : " "}</span>
								<span className="cc-diff-code">{row.left ? renderCode(row.left, "old") : ""}</span>
							</div>
							<div className={`cc-diff-split-cell ${row.right ? `cc-diff-${row.right.type}` : "cc-diff-pad"}`}>
								{number("new", row.right)}
								<span className="cc-diff-sign">{row.right?.type === "add" ? "+" : " "}</span>
								<span className="cc-diff-code">{row.right ? renderCode(row.right, "new") : ""}</span>
							</div>
						</div>
					),
				)}
			</div>
		);
	}
	return (
		<div className={`cc-diff ${className}`} data-tb-motif={bladeBounds ? "04" : undefined} data-blade-pulse={bladePulse || undefined}>
			{parsed.map((line, idx) => (
				<div
					key={idx}
					className={`cc-diff-line cc-diff-${line.type}`}
					data-diff-hunk={line.type === "hunk" ? line.hunk : undefined}
					data-nanoblade={bladeBounds?.start === idx ? "start" : bladeBounds?.end === idx ? "end" : undefined}
				>
					{number("old", line)}
					{number("new", line)}
					<span className="cc-diff-sign">
						{line.type === "add" ? "+" : line.type === "del" ? "-" : line.type === "ctx" ? " " : ""}
					</span>
					<span className="cc-diff-code">
						{line.type === "add" || line.type === "del" || line.type === "ctx" ? renderCode(line, line.type === "del" ? "old" : "new") : line.text || " "}
					</span>
				</div>
			))}
		</div>
	);
}

export function InlineEditDiff({ oldText, newText, filePath }: { oldText: string; newText: string; filePath?: string }) {
	const lang = useMemo(() => inferLangFromPath(filePath), [filePath]);
	const { lines } = useMemo(() => computeLineDiff(oldText, newText), [oldText, newText]);
	const wordSpansByLine = useMemo(() => pairWordDiffs(lines), [lines]);
	return (
		<div className="cc-diff cc-diff-inline">
			{lines.map((line, idx) => (
				<div key={idx} className={`cc-diff-line cc-diff-${line.type}`}>
					<span className="cc-diff-num">{line.oldNum ?? line.newNum ?? ""}</span>
					<span className="cc-diff-sign">{line.type === "add" ? "+" : line.type === "del" ? "-" : " "}</span>
					<span className="cc-diff-code">
						{line.type === "add" || line.type === "del"
							? renderLineWithWordSpans(line.text, wordSpansByLine.get(line), lang, line.type)
							: line.type === "ctx"
								? highlightCode(line.text || " ", lang)
								: line.text || " "}
					</span>
				</div>
			))}
		</div>
	);
}

export function CodeLines({
	content,
	startLine = 1,
	activeLine,
	lang,
	onLineClick,
}: {
	content: string;
	startLine?: number;
	activeLine?: number;
	lang?: string;
	onLineClick?: (line: number, column: number) => void;
}) {
	const lines = useMemo(() => content.replace(/\r?\n$/, "").split("\n"), [content]);
	return (
		<div className={`cc-code-lines ${onLineClick ? "is-interactive" : ""}`.trim()}
			style={{ "--line-digits": String(startLine + lines.length - 1).length } as CSSProperties}>
			{lines.map((line, idx) => {
				const lineNum = startLine + idx;
				return (
					<div
						key={idx}
						id={`workspace-line-${lineNum}`}
						className={`cc-code-line${activeLine === lineNum ? " active" : ""}`}
						onClick={
							onLineClick
								? (event) => {
										const sel = window.getSelection();
										if (sel && !sel.isCollapsed) return;
										let col = 1;
										if (sel && sel.anchorNode && event.currentTarget.contains(sel.anchorNode)) {
											const textSpan = event.currentTarget.querySelector(".cc-code-text");
											if (textSpan) {
												const range = document.createRange();
												range.setStart(textSpan, 0);
												try {
													range.setEnd(sel.anchorNode, sel.anchorOffset);
													col = Math.max(1, range.toString().length + 1);
												} catch {
													col = 1;
												}
											}
										}
										onLineClick(lineNum, col);
									}
								: undefined
						}
					>
						<span className="cc-code-num">{lineNum}</span>
						<span className="cc-code-text">{highlightCode(line || " ", lang)}</span>
					</div>
				);
			})}
		</div>
	);
}
