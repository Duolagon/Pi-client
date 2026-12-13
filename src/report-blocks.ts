import type { Heading, Paragraph, RootContent, Table, TableCell } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export interface ReportBlock {
	/** Half-open UTF-16 offsets in the original reply, including any inline Markdown. */
	start: number;
	end: number;
	text: string;
	/** Outermost heading first. Context is never spliced into the quoted text. */
	context: string[];
	ignored?: boolean;
	metric?: { label: string; scope: string[] };
}

function metricName(label: string) {
	return /^(通过|失败|总数|退出码|tests|total|pass(?:ed)?|fail(?:ed)?|exit(?: code)?)$/i.test(label);
}

type Span = Pick<ReportBlock, "start" | "end" | "text">;

function span(raw: string, offset: number): Span {
	const start = offset + raw.length - raw.trimStart().length;
	const text = raw.trim();
	return { text, start, end: start + text.length };
}

function label(text: string) {
	return text.trim().replace(/[\\:：]$/u, "").trim()
		.replace(/^(\*\*|__)(.+)\1$/u, "$2").replace(/[:：]$/u, "").trim();
}

const file = /(?<![\w./@-])[\w./@-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|rb|php|kt|swift|cs)\b/i;
const files = new RegExp(file.source, "gi");
const fileColumn = /^(?:文件(?:名|路径)?|测试文件|路径|file(?:name)?|path|test file)$/i;
const phaseColumn = /^(?:(?:测试|执行)?(?:阶段|时点|轮次|版本)|(?:test )?(?:phase|stage|period|revision|version))$/i;
const scopeColumn = /^(?:(?:测试)?(?:用例|场景|子项|范围|筛选|过滤|模块)(?:名|名称|条件|编号)?|(?:test )?(?:case|name|scenario|scope|filter|module)(?: name| id)?)$/i;
const period = /^(?:(?:改动|修改|更改|变更|更新|修复|修正|调整|编辑|补丁)(?:之)?[前后]|第[一二三四五六七八九十\d]+[轮次]|首次|最初|本轮|本次|(?:before|after) (?:the |this )?(?:change|fix|patch|edit)s?|initially|(?:on the )?(?:first|second|last) run)(?:的?(?:测试)?结果)?$/i;
// A standalone bold result can itself contain a claim. It must not be
// consumed as a heading for an unrelated result that follows it.
const result = /通过|失败|成功|全绿|没过|报错|已完成|退出码|\b(?:pass(?:es|ed|ing)?|fail(?:s|ed|ing|ure)?|green|succeed(?:s|ed)?|exit|completed)\b/i;
const nonReport = /验收(?:要求|标准|条件)|示例|样例|期望|预期|原话|引用|转述|文档说|用户说|用户要求|要求如下|建议|计划|待办|待执行|下一步|\b(?:examples?|quotes?|goals?|expected|requirements?|acceptance criteria|plans?|todo|next steps?)\b/i;
const conditional = /假设|假如|如果|倘若|应当|应该|^若(?!干)|\b(?:assuming|if|should|would|user said)\b/i;
const scopeNote = /^(?:[（(]\s*(?:仅|只|限于|范围|only\b|scope\b)[^（）()\r\n]+[）)][。.]?$|(?:测试|验证|检查|执行)?范围\s*[:：]|scope\s*:|(?:仅指|仅限|仅|only)\s+)/i;

function excluded(text: string) {
	// "expected.test.ts" and "plan.test.js" are file names, not instructions.
	const words = text.replace(/\x60[^\x60]*\x60/g, "").replace(files, "");
	return nonReport.test(words) || conditional.test(words);
}

function looseHeading(raw: string): boolean {
	const title = label(raw);
	if (!title) return false;
	// Preserve a trailing case/filter note in the actual label. Dropping
	// the entire label here would turn the next line into a suite claim.
	const bare = title.replace(/\s*[（(][^()（）]+[）)]$/u, "");
	const fileLabel = file.test(bare) && /^(?:\s|[\x60*#（）()、,，/]|和|与|及|文件|验证|测试|结果|的|and\b|results?\b)*$/i.test(bare.replace(files, ""));
	if (fileLabel) return true;
	// A conditional can itself name the desired outcome, e.g. “若测试通过：”.
	if (excluded(title) && (/[:：]$/u.test(raw) || /^(?:假设|假如|如果|倘若|若|if\b|assuming\b)/i.test(title)) &&
		!/[。！？!?；;.]$/u.test(title)) return true;
	if (result.test(title.replace(files, ""))) return false;
	if (/[:：]$/u.test(raw) || /^(\*\*|__).+\1$/u.test(raw) || scopeNote.test(title)) return true;
	if (/[。！？!?；;.]$/u.test(title)) return false;
	return period.test(title) || excluded(title);
}

function lastSentence(text: string) {
	let start = 0;
	for (const end of text.replace(/[。！？!?；;.]$/u, "").matchAll(/[。！？!?；;\r\n]|\.(?=\s)/gu)) start = end.index + 1;
	return start;
}

/** Preserve the same GFM section, list and table structure as the transcript.
 * Leave sentence boundaries and the interpretation of each claim to the caller. */
export function reportBlocks(reply: string): ReportBlock[] {
	const tree = fromMarkdown(reply, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
	const blocks: ReportBlock[] = [];
	function content(node: Heading | Paragraph | TableCell): Span {
		// Cell and heading node positions include pipes or heading markers.
		const start = node.children[0]?.position?.start.offset ?? 0;
		const end = node.children.at(-1)?.position?.end.offset ?? start;
		return span(reply.slice(start, end), start);
	}
	function emit(part: Span, context: string[], ignored: boolean) {
		if (!part.text) return;
		const quoted = /^(?:“[^”]*”|「[^」]*」|"[^"]*"|\x60[^\x60]*\x60|~~[^~]*~~)[。.!！]?$/u.test(part.text);
		blocks.push({ ...part, context, ...(ignored || quoted || context.some(excluded) ? { ignored: true } : {}) });
	}
	function table(node: Table, context: string[], ignored: boolean) {
		const [header, ...rows] = node.children;
		const columns = header.children.map(cell => label(content(cell).text));
		const keys = columns.flatMap((name, index) => fileColumn.test(name) ? [index] : []);
		const qualifiers = columns.flatMap((name, index) => phaseColumn.test(name) || scopeColumn.test(name) ? [index] : []);
		for (const row of rows) {
			const cells = row.children.map(content);
			// Use a named file column even if it isn't first. Without one,
			// keep all possible file keys so an ambiguous row stays ambiguous.
			const names = new Set(keys.length ? keys : cells.flatMap(({ text }, index) =>
				file.test(text) && looseHeading(text) ? [index] : []));
			for (const index of qualifiers) names.add(index);
			if (!names.size && cells.length > 1) names.add(0);
			const labels = Array.from(names, index => {
				const value = label(cells[index]?.text ?? "");
				// A case called "current" or "测试" must not silently become
				// a neutral heading. A file-level receipt cannot resolve it.
				return value && scopeColumn.test(columns[index]) ? `${columns[index]}：${value}` : value;
			}).filter(Boolean);
			cells.forEach((cell, index) => {
				if (names.has(index)) return;
				const previous = blocks.length;
				emit(cell, [...context, columns[index], ...labels].filter(Boolean),
					ignored || !labels.length || labels.length !== names.size || !columns[index]);
				if (blocks.length === previous || cells.length !== columns.length) return;
				const vertical = columns.length === 2 && /^(指标|项目|metric|field)$/i.test(columns[0]) &&
					/^(值|实际值|结果|value|actual)$/i.test(columns[1]);
				if (vertical || (keys.length === 1 && columns.every((_, i) => names.has(i) || metricName(columns[i]))))
					blocks[previous].metric = vertical ? { label: labels[0], scope: context } :
						{ label: columns[index], scope: [...context, ...labels] };
			});
		}
	}
	function paragraph(node: Paragraph, context: string[], ignored: boolean): string[] {
		const part = content(node);
		// A soft break can put a label in the very same paragraph as its
		// result. Preserve runs of ordinary prose intact for paired counts.
		let lead: string[] = [];
		let start = 0;
		for (const match of part.text.matchAll(/[^\r\n]+/gu)) {
			const line = match[0].trim();
			if (match.index > 0 && match.index + match[0].length === part.text.length && scopeNote.test(line)) continue;
			if (!looseHeading(line)) continue;
			const before = span(part.text.slice(start, match.index), part.start + start);
			if (before.text) {
				emit(before, [...context, ...lead], ignored);
				lead = [];
			}
			lead.push(label(line));
			start = match.index + match[0].length;
		}
		const tail = span(part.text.slice(start), part.start + start);
		if (!tail.text) return lead;
		const scope = [...context, ...lead];
		// A trailing note like “（仅 a.test.ts）” can qualify the immediately
		// preceding result, never an earlier sentence, paragraph or list item.
		const at = lastSentence(tail.text);
		const note = tail.text.slice(at).trim();
		if (at && scopeNote.test(note) && !result.test(note.replace(files, ""))) {
			const before = span(tail.text.slice(0, at), tail.start);
			const split = lastSentence(before.text);
			const adjacent = span(before.text.slice(split), before.start + split);
			if (result.test(adjacent.text)) {
				emit(span(before.text.slice(0, split), before.start), scope, ignored);
				emit(adjacent, [...scope, note], ignored);
				return [];
			}
		}
		emit(tail, scope, ignored);
		return [];
	}
	function visit(nodes: RootContent[], parent: string[], ignored = false, inItem = false) {
		let headings: { depth: number; title: string }[] = [];
		let pending: string[] = [];
		for (const [index, node] of nodes.entries()) {
			if (node.type === "heading") {
				pending = [];
				headings = headings.filter(entry => entry.depth < node.depth);
				const part = content(node);
				const title = label(part.text);
				if (result.test(title.replace(files, ""))) {
					emit(part, [...parent, ...headings.map(h => h.title)], ignored || excluded(title));
				}
				headings.push({ depth: node.depth, title });
				continue;
			}
			const previous = pending;
			const context = [...parent, ...headings.map(h => h.title), ...previous];
			pending = [];
			if (node.type === "paragraph") {
				const before = blocks.length;
				pending = paragraph(node, context, ignored);
				if (blocks.length === before) pending = [...previous, ...pending];
				if (inItem && index === 0 && nodes.length > 1) {
					// A parent item scopes its children, never its sibling items.
					parent = [...context, ...(pending.length ? pending : [label(content(node).text)])];
					pending = [];
				}
			} else if (node.type === "list") {
				for (const item of node.children) visit(item.children, context, ignored || item.checked === false, true);
			} else if (node.type === "table") {
				table(node, context, ignored);
			}
			// Block quotes, code, HTML, definitions and thematic breaks end
			// loose scope. They never produce an assistant assertion.
		}
	}
	visit(tree.children, []);
	return blocks;
}
