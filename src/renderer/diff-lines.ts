export interface DiffLine {
	type: "hunk" | "add" | "del" | "ctx" | "meta";
	text: string;
	oldNum?: number;
	newNum?: number;
	hunk?: number;
	section?: string;
	oldPath?: string;
	newPath?: string;
}

export interface LineChangeCounts {
	additions: number;
	removals: number;
}

/** Compare only the changed range so small edits to long snippets still get exact counts. */
export function computeLineDiff(oldText: string, newText: string): { lines: DiffLine[]; counts?: LineChangeCounts } {
	const a = splitDiffLines(oldText);
	const b = splitDiffLines(newText);
	const lines: DiffLine[] = [];
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		lines.push({ type: "ctx", text: a[start], oldNum: start + 1, newNum: start + 1 });
		start++;
	}
	let oldEnd = a.length;
	let newEnd = b.length;
	while (oldEnd > start && newEnd > start && a[oldEnd - 1] === b[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	const m = oldEnd - start;
	const n = newEnd - start;
	let counts: LineChangeCounts | undefined;

	// Keep a bounded comparison. For a large unmatched range, display both versions without guessed counts.
	if (m * n > 40000) {
		lines.push({ type: "meta", text: "改动前（未逐行对比）" });
		for (let i = start; i < oldEnd; i++) lines.push({ type: "ctx", text: a[i], oldNum: i + 1 });
		lines.push({ type: "meta", text: "改动后（未逐行对比）" });
		for (let j = start; j < newEnd; j++) lines.push({ type: "ctx", text: b[j], newNum: j + 1 });
	} else {
		counts = { additions: 0, removals: 0 };
		let i = 0;
		let j = 0;
		if (m && n) {
			const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
			for (let row = m - 1; row >= 0; row--) {
				for (let col = n - 1; col >= 0; col--) {
					dp[row][col] = a[start + row] === b[start + col]
						? 1 + dp[row + 1][col + 1]
						: Math.max(dp[row + 1][col], dp[row][col + 1]);
				}
			}
			while (i < m && j < n) {
				if (a[start + i] === b[start + j]) {
					lines.push({ type: "ctx", text: a[start + i], oldNum: start + i + 1, newNum: start + j + 1 });
					i++;
					j++;
				} else if (dp[i + 1][j] >= dp[i][j + 1]) {
					lines.push({ type: "del", text: a[start + i], oldNum: start + i + 1 });
					counts.removals++;
					i++;
				} else {
					lines.push({ type: "add", text: b[start + j], newNum: start + j + 1 });
					counts.additions++;
					j++;
				}
			}
		}
		while (i < m) {
			lines.push({ type: "del", text: a[start + i], oldNum: start + i + 1 });
			counts.removals++;
			i++;
		}
		while (j < n) {
			lines.push({ type: "add", text: b[start + j], newNum: start + j + 1 });
			counts.additions++;
			j++;
		}
	}

	for (let i = oldEnd, j = newEnd; i < a.length; i++, j++) {
		lines.push({ type: "ctx", text: a[i], oldNum: i + 1, newNum: j + 1 });
	}
	return { lines, counts };
}

function splitDiffLines(text: string): string[] {
	if (!text) return [];
	const lines = text.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

export function summarizeLineChanges(edits: readonly { oldText: string; newText: string }[]): LineChangeCounts | undefined {
	const counts = { additions: 0, removals: 0 };
	for (const { oldText, newText } of edits) {
		const edit = computeLineDiff(oldText, newText).counts;
		if (!edit) return undefined;
		counts.additions += edit.additions;
		counts.removals += edit.removals;
	}
	return counts;
}

const unifiedHunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const gitPathEscapes: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

function diffPath(header: string): string | undefined {
	let [path] = header.replace(/\r$/, "").split("\t", 1);
	if (path.startsWith('"') && path.endsWith('"')) {
		path = path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (encoded) => {
			if (/^\\[0-7]/.test(encoded)) {
				const bytes = Array.from(encoded.matchAll(/\\([0-7]{3})/g), (match) => Number.parseInt(match[1], 8));
				return new TextDecoder().decode(Uint8Array.from(bytes));
			}
			return gitPathEscapes[encoded[1]] ?? encoded[1];
		});
	}
	return path && path !== "/dev/null" ? path.replace(/^[ab]\//, "") : undefined;
}

export function diffHunkCount(raw: string): number {
	return raw.split("\n").filter((line) => unifiedHunk.test(line)).length;
}

export interface WordDiffSpan {
	text: string;
	changed: boolean;
}

const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]+/g;

function mergeWordSpans(spans: WordDiffSpan[]): WordDiffSpan[] {
	const out: WordDiffSpan[] = [];
	for (const span of spans) {
		if (!span.text) continue;
		const prev = out[out.length - 1];
		if (prev && prev.changed === span.changed) prev.text += span.text;
		else out.push({ ...span });
	}
	return out;
}

/**
 * Token-aligned intra-line diff between a deleted line and an added line.
 * Returns `undefined` when the two lines share no meaningful non-whitespace tokens
 * (so completely rewritten lines don't get noisy full-line double highlight) or exceed
 * the bounded token matrix. Never splits identifier/keyword tokens mid-word.
 */
export function computeWordDiff(oldLine: string, newLine: string): { oldSpans: WordDiffSpan[]; newSpans: WordDiffSpan[] } | undefined {
	if (!oldLine || !newLine || oldLine === newLine || oldLine.length > 600 || newLine.length > 600) return undefined;
	const a = oldLine.match(WORD_TOKEN_RE) ?? [];
	const b = newLine.match(WORD_TOKEN_RE) ?? [];
	if (!a.length || !b.length || a.length * b.length > 16000) return undefined;

	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}

	const m = endA - start;
	const n = endB - start;
	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	for (let r = m - 1; r >= 0; r--) {
		for (let c = n - 1; c >= 0; c--) {
			dp[r][c] = a[start + r] === b[start + c] ? 1 + dp[r + 1][c + 1] : Math.max(dp[r + 1][c], dp[r][c + 1]);
		}
	}

	const oldSpans: WordDiffSpan[] = [];
	const newSpans: WordDiffSpan[] = [];
	let sharedNonWsChars = 0;
	for (let k = 0; k < start; k++) {
		if (a[k].trim()) sharedNonWsChars += a[k].length;
		oldSpans.push({ text: a[k], changed: false });
		newSpans.push({ text: b[k], changed: false });
	}
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (a[start + i] === b[start + j]) {
			const tok = a[start + i];
			if (tok.trim()) sharedNonWsChars += tok.length;
			oldSpans.push({ text: tok, changed: false });
			newSpans.push({ text: tok, changed: false });
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			oldSpans.push({ text: a[start + i], changed: true });
			i++;
		} else {
			newSpans.push({ text: b[start + j], changed: true });
			j++;
		}
	}
	while (i < m) oldSpans.push({ text: a[start + i++], changed: true });
	while (j < n) newSpans.push({ text: b[start + j++], changed: true });
	for (let k = endA; k < a.length; k++) {
		if (a[k].trim()) sharedNonWsChars += a[k].length;
		oldSpans.push({ text: a[k], changed: false });
	}
	for (let k = endB; k < b.length; k++) {
		newSpans.push({ text: b[k], changed: false });
	}

	const totalNonWs = Math.max(1, oldLine.replace(/\s+/g, "").length + newLine.replace(/\s+/g, "").length);
	if (sharedNonWsChars === 0 || (sharedNonWsChars * 2) / totalNonWs < 0.28) return undefined;

	return {
		oldSpans: mergeWordSpans(oldSpans),
		newSpans: mergeWordSpans(newSpans),
	};
}

/** Track hunk lengths so source lines such as `--- SQL comment` keep their line anchors. */
export function parseUnifiedDiff(raw: string): DiffLine[] {
	const result: DiffLine[] = [];
	let oldLine = 0;
	let newLine = 0;
	let oldRemaining = 0;
	let newRemaining = 0;
	let hunk = -1;
	let section: string | undefined;
	let paths: Pick<DiffLine, "oldPath" | "newPath"> = {};
	for (const text of raw.split("\n")) {
		const header = unifiedHunk.exec(text);
		if (header) {
			oldLine = Number(header[1]);
			oldRemaining = Number(header[2] ?? 1);
			newLine = Number(header[3]);
			newRemaining = Number(header[4] ?? 1);
			result.push({ type: "hunk", text, hunk: ++hunk, section });
		} else if (oldRemaining > 0 && text.startsWith("-")) {
			oldRemaining--;
			result.push({ type: "del", text: text.slice(1), oldNum: oldLine++, hunk, section, ...paths });
		} else if (newRemaining > 0 && text.startsWith("+")) {
			newRemaining--;
			result.push({ type: "add", text: text.slice(1), newNum: newLine++, hunk, section, ...paths });
		} else if (oldRemaining > 0 && newRemaining > 0 && text.startsWith(" ")) {
			oldRemaining--;
			newRemaining--;
			result.push({ type: "ctx", text: text.slice(1), oldNum: oldLine++, newNum: newLine++, hunk, section, ...paths });
		} else if (text) {
			if (text === "# 已暂存" || text === "# 未暂存") {
				section = text.slice(2);
				paths = {};
			} else if (text.startsWith("diff --git ")) {
				paths = {};
			} else if (text.startsWith("--- ")) {
				paths = { oldPath: diffPath(text.slice(4)) };
			} else if (text.startsWith("+++ ")) {
				paths.newPath = diffPath(text.slice(4));
			}
			result.push({ type: "meta", text });
		}
	}
	return result;
}
