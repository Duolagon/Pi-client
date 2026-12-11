import type { ReactNode } from "react";

const KEYWORDS = new Set([
	// JS / TS
	"import", "from", "export", "default", "const", "let", "var", "function", "return", "async", "await",
	"if", "else", "for", "while", "do", "switch", "case", "break", "continue", "try", "catch", "finally",
	"throw", "new", "class", "extends", "implements", "interface", "type", "enum", "in", "of", "typeof",
	"instanceof", "void", "delete", "true", "false", "null", "undefined", "this", "super", "readonly",
	"keyof", "infer", "satisfies", "declare", "namespace", "abstract", "override", "private", "protected",
	"public", "static", "yield", "as", "is",
	// Rust & Go
	"struct", "fn", "pub", "use", "mod", "match", "impl", "trait", "mut", "ref", "where", "unsafe",
	"extern", "crate", "Self", "move", "loop", "dyn", "func", "package", "defer", "go", "chan", "select",
	"fallthrough", "range", "map", "nil",
	// Python & Ruby
	"def", "lambda", "with", "pass", "raise", "elif", "except", "nonlocal", "global", "assert", "del",
	"not", "and", "or", "None", "True", "False", "self",
	// C / C++ / Java / C#
	"include", "define", "ifdef", "ifndef", "endif", "pragma", "template", "typename", "virtual",
	"constexpr", "nullptr", "sizeof", "final", "synchronized", "throws",
	// SQL
	"SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER",
	"ON", "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "CREATE", "TABLE", "ALTER", "DROP",
	"INDEX", "VALUES", "INTO", "SET", "AND", "OR", "NOT", "NULL", "AS", "DISTINCT",
]);

const HASH_COMMENT_LANGS = new Set([
	"py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "rb", "ruby",
	"dockerfile", "conf", "ini", "env", "makefile", "mk", "r", "perl", "pl",
]);

const SQL_COMMENT_LANGS = new Set(["sql", "psql", "postgres", "sqlite", "mysql", "lua", "hs", "haskell"]);
const RUST_LANGS = new Set(["rs", "rust"]);

// Slash-comment languages (JS/TS/Go/C/Java/CSS/HTML): includes multi-line /* */, HTML <!-- -->, regex literals, template/double/single strings.
const SLASH_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|((?<=^|[=(!,:[?&|;{}\n]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n[])+\/[dgimsuvy]*|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(#[0-9a-fA-F]{3,8}\b|\b(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:n|px|em|rem|ms|s|%)?)\b)|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

// Rust: lifetimes ('a, 'static, '_) must not be parsed as unterminated strings; supports raw strings r#"..."# and char literals.
const RUST_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(r#*"[\s\S]*?"#*|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^'\n]+|[^'\\\n])')|\b(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))?)\b|('[A-Za-z_][A-Za-z0-9_]*\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

// Python / Shell / YAML: supports triple-quoted strings ("""...""", '''...''') and # comments.
const HASH_TOKEN_RE =
	/(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|\b(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?(?:n|px|em|rem|ms|s|%)?)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

// SQL / Lua: supports -- line comments and /* */ block comments.
const SQL_TOKEN_RE =
	/(--[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:''|\\[\s\S]|[^'\\\n])*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

// Auto mode (unknown language): conservative # comment detection + Rust lifetime guard (&'a / <'a).
const AUTO_TOKEN_RE =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)#(?:!|\s)[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\\n])*"|(?<![&<])'(?:\\[\s\S]|[^'\\\n])*')|(#[0-9a-fA-F]{3,8}\b|\b(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:n|px|em|rem|ms|s|%)?)\b)|('[A-Za-z_][A-Za-z0-9_]*\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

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

function selectTokenizer(normLang?: string): RegExp {
	if (!normLang) return AUTO_TOKEN_RE;
	if (RUST_LANGS.has(normLang)) return RUST_TOKEN_RE;
	if (HASH_COMMENT_LANGS.has(normLang)) return HASH_TOKEN_RE;
	if (SQL_COMMENT_LANGS.has(normLang)) return SQL_TOKEN_RE;
	return SLASH_TOKEN_RE;
}

/** Lightweight, zero-dependency syntax highlighter returning styled spans for a single line or code block. */
export function highlightCode(text: string, lang?: string): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	let key = 0;
	const normLang = lang?.toLowerCase().trim().split(":", 1)[0];
	const sourceRe = selectTokenizer(normLang);
	const re = new RegExp(sourceRe.source, sourceRe.flags);

	for (let match = re.exec(text); match !== null; match = re.exec(text)) {
		if (match.index > last) {
			out.push(text.slice(last, match.index));
		}
		const [full, comment, str, num, ident] = match;
		if (comment) {
			out.push(
				<span key={key++} className="tok-comment">
					{comment}
				</span>,
			);
		} else if (str) {
			out.push(
				<span key={key++} className="tok-string">
					{str}
				</span>,
			);
		} else if (num) {
			out.push(
				<span key={key++} className="tok-number">
					{num}
				</span>,
			);
		} else if (ident) {
			if (ident.startsWith("'") || /^[A-Z][A-Za-z0-9_]*$/.test(ident)) {
				if (KEYWORDS.has(ident)) {
					out.push(
						<span key={key++} className="tok-keyword">
							{ident}
						</span>,
					);
				} else {
					out.push(
						<span key={key++} className="tok-type">
							{ident}
						</span>,
					);
				}
			} else if (KEYWORDS.has(ident) || (normLang && SQL_COMMENT_LANGS.has(normLang) && KEYWORDS.has(ident.toUpperCase()))) {
				out.push(
					<span key={key++} className="tok-keyword">
						{ident}
					</span>,
				);
			} else {
				out.push(full);
			}
		}
		last = match.index + full.length;
		if (full.length === 0) re.lastIndex++;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}
