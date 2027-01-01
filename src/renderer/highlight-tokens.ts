const CONTROL_KEYWORDS = new Set([
	"if", "else", "elif", "for", "while", "do", "switch", "case", "break", "continue",
	"return", "try", "catch", "except", "finally", "throw", "raise", "await", "async",
	"yield", "match", "defer", "go", "select", "fallthrough", "loop", "with", "pass",
	"assert", "guard", "when", "unless", "until",
]);

const DECL_KEYWORDS = new Set([
	// JS / TS
	"import", "from", "export", "default", "const", "let", "var", "function", "new",
	"class", "extends", "implements", "interface", "type", "enum", "in", "of", "typeof",
	"instanceof", "void", "delete", "readonly", "keyof", "infer", "satisfies", "declare",
	"namespace", "abstract", "override", "private", "protected", "public", "static", "as", "is",
	"get", "set", "using",
	// Rust & Go
	"struct", "fn", "pub", "use", "mod", "impl", "trait", "mut", "ref", "where", "unsafe",
	"extern", "crate", "move", "dyn", "func", "package", "chan", "range", "map",
	// Python & Ruby
	"def", "lambda", "nonlocal", "global", "del", "not", "and", "or", "module", "end",
	// C / C++ / Java / C#
	"include", "define", "ifdef", "ifndef", "endif", "pragma", "template", "typename",
	"virtual", "constexpr", "sizeof", "final", "synchronized", "throws",
	// SQL
	"SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN", "LEFT", "RIGHT",
	"INNER", "OUTER", "ON", "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET",
	"CREATE", "TABLE", "ALTER", "DROP", "INDEX", "VALUES", "INTO", "SET", "AND", "OR",
	"NOT", "AS", "DISTINCT", "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE", "END",
]);

const BUILTINS = new Set([
	"true", "false", "null", "undefined", "NaN", "Infinity", "this", "super",
	"None", "True", "False", "self", "Self", "nil", "nullptr", "NULL",
	"Ok", "Err", "Some", "Box", "Vec", "Option", "Result", "String",
	"console", "window", "document", "globalThis", "process", "Buffer",
	"Math", "JSON", "Object", "Array", "Promise", "Map", "Set", "WeakMap", "WeakSet",
	"Symbol", "Error", "TypeError", "RegExp", "Date", "Intl", "URL", "URLSearchParams",
	"Number", "Boolean", "BigInt", "Reflect", "Proxy",
]);

const SHELL_BUILTINS = new Set([
	"echo", "cd", "ls", "pwd", "cat", "grep", "rg", "find", "sed", "awk", "xargs", "sort", "uniq",
	"head", "tail", "wc", "mkdir", "rm", "cp", "mv", "chmod", "chown", "touch", "ln", "tar", "zip",
	"curl", "wget", "ssh", "scp", "git", "npm", "npx", "pnpm", "yarn", "bun", "node", "deno",
	"python", "python3", "pip", "cargo", "rustc", "go", "docker", "kubectl", "make", "cmake",
	"export", "source", "alias", "unset", "set", "exit", "test", "kill", "pkill", "pgrep", "ps",
]);

const HASH_COMMENT_LANGS = new Set([
	"py", "python", "sh", "bash", "zsh", "shell", "console", "yaml", "yml", "toml",
	"rb", "ruby", "dockerfile", "conf", "ini", "env", "makefile", "mk", "r", "perl", "pl",
]);
const SHELL_MODE_LANGS = new Set(["sh", "bash", "zsh", "shell", "console"]);
const DATA_KEY_LANGS = new Set(["json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "env"]);
const CSS_LANGS = new Set(["css", "scss", "sass", "less"]);
const MARKUP_LANGS = new Set(["html", "htm", "xml", "svg", "jsx", "tsx", "vue", "svelte"]);
const SQL_COMMENT_LANGS = new Set(["sql", "psql", "postgres", "sqlite", "mysql", "lua", "hs", "haskell"]);
const RUST_LANGS = new Set(["rs", "rust"]);
const DIFF_LANGS = new Set(["diff", "patch"]);

const LANG_ACCENTS: Record<string, string> = {
	ts: "#3178c6",
	typescript: "#3178c6",
	tsx: "#2b7489",
	js: "#d4a017",
	javascript: "#d4a017",
	jsx: "#0ea5e9",
	py: "#3776ab",
	python: "#3776ab",
	rs: "#c25e34",
	rust: "#c25e34",
	go: "#00add8",
	golang: "#00add8",
	sh: "#10b981",
	bash: "#10b981",
	zsh: "#10b981",
	shell: "#10b981",
	json: "#8b5cf6",
	yaml: "#cb171e",
	yml: "#cb171e",
	css: "#6366f1",
	scss: "#ec4899",
	html: "#ea580c",
	sql: "#0284c7",
	md: "#64748b",
	markdown: "#64748b",
	mermaid: "#db2777",
	diff: "#16a34a",
};

export interface HighlightSpan {
	cls?: string;
	text: string;
}

export function languageAccentColor(lang?: string): string | undefined {
	if (!lang) return undefined;
	const clean = lang.toLowerCase().trim().split(":", 1)[0];
	return LANG_ACCENTS[clean];
}

const SLASH_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|((?<=^|[=(!,:[?&|;{}\n]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n[])+\/[dgimsuvy]*)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(@[A-Za-z_$][A-Za-z0-9_$.]*)|(#[0-9a-fA-F]{3,8}\b|\b(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:n|px|em|rem|vh|vw|cqw|cqh|ms|s|deg|fr|%)?)\b)|(=>|===|!==|==|!=|<=|>=|\?\?|\?\.|&&|\|\||::|->|\|>)|(\b[A-Za-z_$][A-Za-z0-9_$-]*\b)/g;

const RUST_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(#!?\[[^\]]*\]|\b[A-Za-z_][A-Za-z0-9_]*!)|(r#*"[\s\S]*?"#*|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^'\n]+|[^'\\\n])')|\b(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))?)\b|(::|->|=>|==|!=|<=|>=|&&|\|\|)|('[A-Za-z_][A-Za-z0-9_]*\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

const HASH_TOKEN_RE =
	/(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(@[A-Za-z_][A-Za-z0-9_.]*|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|(?<=\s|^)--?[A-Za-z][A-Za-z0-9_-]*)|\b(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:n|px|em|rem|ms|s|%)?)\b|(->|==|!=|<=|>=|\|\||&&|\|=)|(\b[A-Za-z_$][A-Za-z0-9_$-]*\b)/g;

const SQL_TOKEN_RE =
	/(--[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:''|\\[\s\S]|[^'\\\n])*')|\b(\d+(?:\.\d+)?)\b|(<>|!=|<=|>=|::|=>)|(\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

const AUTO_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)#(?:!|\s)[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|(?<![&<])'(?:\\[\s\S]|[^'\\\n])*')|(@[A-Za-z_][A-Za-z0-9_.]*)|(#[0-9a-fA-F]{3,8}\b|\b(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:n|px|em|rem|ms|s|%)?)\b)|(=>|===|!==|==|!=|<=|>=|&&|\|\||::|->)|('[A-Za-z_][A-Za-z0-9_]*\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

export function inferLangFromPath(filePath?: string): string | undefined {
	if (!filePath) return undefined;
	const clean = filePath.split(":", 1)[0];
	const base = (clean.split(/[\\/]/).pop() ?? clean).toLowerCase();
	if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
	if (base === "makefile" || base === "gnumakefile") return "makefile";
	if (base === ".env" || base.startsWith(".env.")) return "env";
	if (base === ".bashrc" || base === ".zshrc" || base === ".profile") return "sh";
	const dot = base.lastIndexOf(".");
	return dot >= 0 ? base.slice(dot + 1) : undefined;
}

function isFollowedByCall(text: string, endIdx: number): boolean {
	let i = endIdx;
	while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
	return text[i] === "(";
}

function isFollowedByColon(text: string, endIdx: number): boolean {
	let i = endIdx;
	while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
	return text[i] === ":" && text[i + 1] !== ":";
}

function isPrecededByDot(text: string, startIdx: number): boolean {
	let i = startIdx - 1;
	while (i >= 0 && (text[i] === " " || text[i] === "\t")) i--;
	return i >= 0 && text[i] === ".";
}

function isMarkupTagPosition(text: string, startIdx: number): boolean {
	if (startIdx >= 1 && text[startIdx - 1] === "<") return true;
	if (startIdx >= 2 && text[startIdx - 2] === "<" && text[startIdx - 1] === "/") return true;
	return false;
}

function isFollowedByEquals(text: string, endIdx: number): boolean {
	let i = endIdx;
	while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
	return text[i] === "=" && text[i + 1] !== "=" && text[i + 1] !== ">";
}

function tokenizeDiff(text: string): HighlightSpan[] {
	const lines = text.split("\n");
	const out: HighlightSpan[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const suffix = i < lines.length - 1 ? "\n" : "";
		if (line.startsWith("@@")) {
			out.push({ cls: "tok-diff-hdr", text: line + suffix });
		} else if (line.startsWith("+") && !line.startsWith("+++")) {
			out.push({ cls: "tok-diff-add", text: line + suffix });
		} else if (line.startsWith("-") && !line.startsWith("---")) {
			out.push({ cls: "tok-diff-del", text: line + suffix });
		} else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) {
			out.push({ cls: "tok-comment", text: line + suffix });
		} else {
			out.push({ text: line + suffix });
		}
	}
	return out;
}

export function tokenizeCode(text: string, lang?: string): HighlightSpan[] {
	if (!text) return [{ text }];
	const normLang = lang?.toLowerCase().trim().split(":", 1)[0];
	if (normLang && DIFF_LANGS.has(normLang)) return tokenizeDiff(text);

	const isRust = Boolean(normLang && RUST_LANGS.has(normLang));
	const isHash = Boolean(normLang && HASH_COMMENT_LANGS.has(normLang));
	const isShell = Boolean(normLang && SHELL_MODE_LANGS.has(normLang));
	const isDataKey = Boolean(normLang && DATA_KEY_LANGS.has(normLang));
	const isCss = Boolean(normLang && CSS_LANGS.has(normLang));
	const isMarkup = Boolean(normLang && MARKUP_LANGS.has(normLang));
	const isSql = Boolean(normLang && SQL_COMMENT_LANGS.has(normLang));

	const sourceRe = !normLang
		? AUTO_TOKEN_RE
		: isRust
			? RUST_TOKEN_RE
			: isHash
				? HASH_TOKEN_RE
				: isSql
					? SQL_TOKEN_RE
					: SLASH_TOKEN_RE;

	const re = new RegExp(sourceRe.source, sourceRe.flags);
	const out: HighlightSpan[] = [];
	let last = 0;

	const push = (cls: string | undefined, content: string) => {
		if (!content) return;
		out.push(cls ? { cls, text: content } : { text: content });
	};

	const pushStringOrTemplate = (str: string, keyRole: boolean, depth = 0) => {
		if (keyRole) {
			push("tok-key", str);
			return;
		}
		if (depth < 2 && str.startsWith("`") && str.endsWith("`") && str.includes("${") && !isSql && !isShell) {
			let cursor = 0;
			while (cursor < str.length) {
				const idx = str.indexOf("${", cursor);
				if (idx === -1 || (idx > 0 && str[idx - 1] === "\\")) {
					if (idx === -1) {
						push("tok-string", str.slice(cursor));
						break;
					}
					push("tok-string", str.slice(cursor, idx + 2));
					cursor = idx + 2;
					continue;
				}
				if (idx > cursor) push("tok-string", str.slice(cursor, idx));
				// Find matching closing brace `}` accounting for nested `{}`
				let braceDepth = 1;
				let j = idx + 2;
				while (j < str.length && braceDepth > 0) {
					if (str[j] === "\\" && j + 1 < str.length) {
						j += 2;
						continue;
					}
					if (str[j] === "{") braceDepth++;
					else if (str[j] === "}") braceDepth--;
					j++;
				}
				if (braceDepth === 0) {
					push("tok-operator", "${");
					const expr = str.slice(idx + 2, j - 1);
					for (const sub of tokenizeCode(expr, normLang || "ts")) {
						out.push(sub);
					}
					push("tok-operator", "}");
					cursor = j;
				} else {
					push("tok-string", str.slice(idx));
					break;
				}
			}
			return;
		}
		push("tok-string", str);
	};

	function classifyIdentifier(ident: string, start: number, end: number) {
		if (isCss) {
			if (ident.startsWith("--")) return push("tok-prop", ident);
			if (isFollowedByCall(text, end)) return push("tok-func", ident);
			if (isFollowedByColon(text, end)) return push("tok-key", ident);
		}
		if (isDataKey && isFollowedByColon(text, end)) {
			return push("tok-key", ident);
		}
		if (isMarkup || normLang === "js" || normLang === "ts") {
			if (isMarkupTagPosition(text, start)) {
				return push(/^[A-Z]/.test(ident) ? "tok-type" : "tok-tag", ident);
			}
			if (isMarkup && isFollowedByEquals(text, end) && !CONTROL_KEYWORDS.has(ident) && !DECL_KEYWORDS.has(ident)) {
				return push("tok-attr", ident);
			}
		}
		if (isPrecededByDot(text, start)) {
			return push(isFollowedByCall(text, end) ? "tok-func" : "tok-prop", ident);
		}
		const sqlUpper = isSql ? ident.toUpperCase() : "";
		if (CONTROL_KEYWORDS.has(ident)) return push("tok-control", ident);
		if (DECL_KEYWORDS.has(ident) || (isSql && DECL_KEYWORDS.has(sqlUpper))) return push("tok-keyword", ident);
		if (BUILTINS.has(ident) || (isSql && BUILTINS.has(sqlUpper))) return push("tok-builtin", ident);
		if (isShell && SHELL_BUILTINS.has(ident)) return push("tok-func", ident);
		if (ident.startsWith("'")) return push("tok-type", ident);
		if (/^[A-Z][A-Z0-9_]{2,}$/.test(ident)) return push("tok-builtin", ident);
		if (/^[A-Z][A-Za-z0-9_]*$/.test(ident)) return push("tok-type", ident);
		if (isFollowedByCall(text, end)) return push("tok-func", ident);
		if (!isShell && !isSql && isFollowedByColon(text, end)) return push("tok-prop", ident);
		push(undefined, ident);
	}

	for (let match = re.exec(text); match !== null; match = re.exec(text)) {
		const start = match.index;
		const full = match[0];
		if (start > last) push(undefined, text.slice(last, start));
		const end = start + full.length;

		if (!normLang) {
			const [, comment, str, deco, num, op, ident] = match;
			if (comment) push("tok-comment", comment);
			else if (str) pushStringOrTemplate(str, isFollowedByColon(text, end));
			else if (deco) push("tok-decorator", deco);
			else if (num) push("tok-number", num);
			else if (op) push("tok-operator", op);
			else if (ident) classifyIdentifier(ident, start, end);
			else push(undefined, full);
		} else if (isRust) {
			const [, comment, macroOrAttr, str, num, op, ident] = match;
			if (comment) push("tok-comment", comment);
			else if (macroOrAttr) push("tok-decorator", macroOrAttr);
			else if (str) push("tok-string", str);
			else if (num) push("tok-number", num);
			else if (op) push("tok-operator", op);
			else if (ident) classifyIdentifier(ident, start, end);
			else push(undefined, full);
		} else if (isHash) {
			const [, comment, str, special, num, op, ident] = match;
			if (comment) push("tok-comment", comment);
			else if (str) push(isDataKey && isFollowedByColon(text, end) ? "tok-key" : "tok-string", str);
			else if (special) {
				if (special.startsWith("@")) push("tok-decorator", special);
				else if (special.startsWith("$")) push("tok-prop", special);
				else push("tok-attr", special);
			} else if (num) push("tok-number", num);
			else if (op) push("tok-operator", op);
			else if (ident) classifyIdentifier(ident, start, end);
			else push(undefined, full);
		} else if (isSql) {
			const [, comment, str, num, op, ident] = match;
			if (comment) push("tok-comment", comment);
			else if (str) push("tok-string", str);
			else if (num) push("tok-number", num);
			else if (op) push("tok-operator", op);
			else if (ident) classifyIdentifier(ident, start, end);
			else push(undefined, full);
		} else {
			const [, comment, regexLit, str, deco, num, op, ident] = match;
			if (comment) push("tok-comment", comment);
			else if (regexLit) push("tok-regex", regexLit);
			else if (str) pushStringOrTemplate(str, (isDataKey || str.startsWith('"')) && isFollowedByColon(text, end));
			else if (deco) push(isCss ? "tok-control" : "tok-decorator", deco);
			else if (num) push("tok-number", num);
			else if (op) push("tok-operator", op);
			else if (ident) classifyIdentifier(ident, start, end);
			else push(undefined, full);
		}

		last = end;
		if (full.length === 0) re.lastIndex++;
	}

	if (last < text.length) push(undefined, text.slice(last));
	return out;
}
