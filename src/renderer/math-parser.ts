/**
 * Zero-dependency LaTeX math tokenizer & AST parser for commercial Markdown math rendering.
 * Supports display (`$$...$$`, `\[...\]`) and inline (`$...$`, `\(...\)`) math with strict
 * currency/shell false-positive guards (`$100`, `$HOME`, `\$`).
 */

export type MathSegment =
	| { kind: "text"; value: string }
	| { kind: "math"; latex: string; display: boolean };

const LATEX_SYMBOLS: Record<string, string> = {
	alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
	zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
	lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
	tau: "τ", upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
	Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
	Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
	infty: "∞", partial: "∂", nabla: "∇", ell: "ℓ", hbar: "ℏ", emptyset: "∅",
	forall: "∀", exists: "∃", neg: "¬", in: "∈", notin: "∉", ni: "∋",
	subset: "⊂", subseteq: "⊆", supset: "⊃", supseteq: "⊇", cup: "∪", cap: "∩",
	pm: "±", mp: "∓", times: "×", div: "÷", cdot: "·", cdots: "⋯", ldots: "…", dots: "…",
	leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", equiv: "≡",
	sim: "∼", simeq: "≃", propto: "∝", perp: "⊥", parallel: "∥", angle: "∠",
	to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔",
	Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", mapsto: "↦", iff: "⟺",
	implies: "⟹", land: "∧", lor: "∨", oplus: "⊕", otimes: "⊗", star: "⋆",
	sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭", oint: "∮",
	lim: "lim", max: "max", min: "min", sup: "sup", inf: "inf",
	sin: "sin", cos: "cos", tan: "tan", cot: "cot", sec: "sec", csc: "csc",
	arcsin: "arcsin", arccos: "arccos", arctan: "arctan", sinh: "sinh", cosh: "cosh", tanh: "tanh",
	log: "log", ln: "ln", exp: "exp", det: "det", dim: "dim", ker: "ker", arg: "arg", deg: "deg",
	quad: "\u2003", qquad: "\u2003\u2003", ",": "\u2009", ";": "\u2004", ":": "\u2005", " ": "\u00a0",
	"{": "{", "}": "}", "%": "%", "$": "$", "&": "&", "#": "#", "_": "_",
};

const UPRIGHT_OPS = new Set([
	"lim", "max", "min", "sup", "inf", "sin", "cos", "tan", "cot", "sec", "csc",
	"arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "exp",
	"det", "dim", "ker", "arg", "deg",
]);

const BIG_OPS = new Set(["∑", "∏", "∐", "∫", "∬", "∭", "∮", "lim", "max", "min", "sup", "inf"]);

export type MathNode =
	| { type: "sym"; value: string; kind: "var" | "num" | "op" | "bigop" }
	| { type: "group"; children: MathNode[] }
	| { type: "frac"; num: MathNode; den: MathNode }
	| { type: "sqrt"; index?: MathNode; body: MathNode }
	| { type: "scripts"; base: MathNode; sub?: MathNode; sup?: MathNode; limits?: boolean }
	| { type: "style"; mode: "text" | "bold" | "cal" | "bb" | "rm" | "mono"; body: MathNode }
	| { type: "accent"; mark: "hat" | "bar" | "vec" | "tilde" | "dot"; body: MathNode }
	| { type: "delim"; left: string; right: string; body: MathNode[] }
	| { type: "matrix"; bracket: "none" | "paren" | "bracket" | "brace" | "pipe"; rows: MathNode[][][] };

/** Split a prose string into plain text and LaTeX math segments without touching currency like `$100`. */
export function splitTextMathSegments(input: string): MathSegment[] {
	if (!input || (!input.includes("$") && !input.includes("\\(") && !input.includes("\\["))) {
		return [{ kind: "text", value: input }];
	}
	const out: MathSegment[] = [];
	let buf = "";
	let i = 0;

	const flushText = () => {
		if (buf) {
			out.push({ kind: "text", value: buf });
			buf = "";
		}
	};

	while (i < input.length) {
		// Escaped \$ -> literal $
		if (input[i] === "\\" && input[i + 1] === "$") {
			buf += "$";
			i += 2;
			continue;
		}
		// \[ ... \] display math
		if (input[i] === "\\" && input[i + 1] === "[") {
			const end = input.indexOf("\\]", i + 2);
			if (end > i + 2) {
				flushText();
				out.push({ kind: "math", latex: input.slice(i + 2, end).trim(), display: true });
				i = end + 2;
				continue;
			}
		}
		// \( ... \) inline math
		if (input[i] === "\\" && input[i + 1] === "(") {
			const end = input.indexOf("\\)", i + 2);
			if (end > i + 2) {
				flushText();
				out.push({ kind: "math", latex: input.slice(i + 2, end).trim(), display: false });
				i = end + 2;
				continue;
			}
		}
		// $$ ... $$ display math
		if (input[i] === "$" && input[i + 1] === "$") {
			const end = input.indexOf("$$", i + 2);
			if (end > i + 2) {
				const inner = input.slice(i + 2, end).trim();
				if (inner) {
					flushText();
					out.push({ kind: "math", latex: inner, display: true });
					i = end + 2;
					continue;
				}
			}
		}
		// $ ... $ inline math (reject `$ 10`, `$100 and $200` currency pairs)
		if (input[i] === "$" && input[i + 1] !== "$") {
			const nextCh = input[i + 1];
			// Opening $ must not be followed by space/tab/newline, nor preceded by alphanumeric
			const prevCh = i > 0 ? input[i - 1] : "";
			if (nextCh && !/\s/.test(nextCh) && !/[0-9A-Za-z]/.test(prevCh)) {
				let close = -1;
				for (let j = i + 1; j < input.length; j++) {
					if (input[j] === "\n") break;
					if (input[j] === "\\" && input[j + 1] === "$") {
						j++;
						continue;
					}
					if (input[j] === "$") {
						// Closing $ must not be preceded by space, nor followed by digit (e.g. $10 + $20)
						const beforeClose = input[j - 1];
						const afterClose = input[j + 1] ?? "";
						if (!/\s/.test(beforeClose) && !/[0-9]/.test(afterClose)) {
							close = j;
						}
						break;
					}
				}
				if (close > i + 1) {
					const inner = input.slice(i + 1, close);
					// Currency guard: pure digits/commas like `$100` (if somehow closed) with no math cues
					const looksLikeCurrencyPair = /^\d[\d,.]*\s+[A-Za-z]+\s+\$/.test(inner);
					if (!looksLikeCurrencyPair) {
						flushText();
						out.push({ kind: "math", latex: inner, display: false });
						i = close + 1;
						continue;
					}
				}
			}
		}
		buf += input[i++];
	}
	flushText();
	return out;
}

export function parseLatexAst(latex: string, display = false): MathNode[] {
	let pos = 0;
	const src = latex.trim();

	const skipWs = () => {
		while (pos < src.length && /\s/.test(src[pos])) pos++;
	};

	const readTextArg = (): string => {
		skipWs();
		if (src[pos] === "{") {
			pos++;
			let depth = 1;
			let out = "";
			while (pos < src.length && depth > 0) {
				if (src[pos] === "{") depth++;
				else if (src[pos] === "}") {
					depth--;
					if (depth === 0) break;
				}
				out += src[pos++];
			}
			if (src[pos] === "}") pos++;
			return out;
		}
		return src[pos++] ?? "";
	};

	const parseAtom = (): MathNode | null => {
		skipWs();
		if (pos >= src.length || src[pos] === "}" || src[pos] === "&") return null;

		if (src[pos] === "{") {
			pos++;
			const children = parseSequence("}");
			if (src[pos] === "}") pos++;
			return children.length === 1 ? children[0] : { type: "group", children };
		}

		if (src[pos] === "\\") {
			pos++;
			if (pos >= src.length) return null;
			// Single non-letter escaped char like \, \; \{ \} \\
			if (!/[A-Za-z]/.test(src[pos])) {
				const ch = src[pos++];
				const mapped = LATEX_SYMBOLS[ch] ?? ch;
				return { type: "sym", value: mapped, kind: "op" };
			}
			let cmd = "";
			while (pos < src.length && /[A-Za-z]/.test(src[pos])) cmd += src[pos++];

			if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
				const num = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				const den = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "frac", num, den };
			}
			if (cmd === "sqrt") {
				skipWs();
				let index: MathNode | undefined;
				if (src[pos] === "[") {
					pos++;
					const idxNodes = parseSequence("]");
					if (src[pos] === "]") pos++;
					index = idxNodes.length === 1 ? idxNodes[0] : { type: "group", children: idxNodes };
				}
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "sqrt", index, body };
			}
			if (cmd === "text" || cmd === "textrm" || cmd === "mathrm" || cmd === "operatorname") {
				const txt = readTextArg();
				return { type: "style", mode: cmd === "text" ? "text" : "rm", body: { type: "sym", value: txt, kind: "op" } };
			}
			if (cmd === "mathbf" || cmd === "boldsymbol" || cmd === "bm") {
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "style", mode: "bold", body };
			}
			if (cmd === "mathbb") {
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "style", mode: "bb", body };
			}
			if (cmd === "mathcal") {
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "style", mode: "cal", body };
			}
			if (cmd === "mathtt") {
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "style", mode: "mono", body };
			}
			if (cmd === "hat" || cmd === "widehat" || cmd === "bar" || cmd === "overline" || cmd === "vec" || cmd === "overrightarrow" || cmd === "tilde" || cmd === "widetilde" || cmd === "dot") {
				const mark =
					cmd.includes("hat") ? "hat"
					: cmd.includes("bar") || cmd.includes("line") ? "bar"
					: cmd.includes("vec") || cmd.includes("arrow") ? "vec"
					: cmd.includes("tilde") ? "tilde"
					: "dot";
				const body = parseAtom() ?? { type: "sym", value: "", kind: "op" };
				return { type: "accent", mark, body };
			}
			if (cmd === "left") {
				skipWs();
				let left = src[pos++] ?? "(";
				if (left === "\\" && pos < src.length) left = LATEX_SYMBOLS[src[pos++]] ?? "{";
				if (left === ".") left = "";
				const inner = parseSequence("\\right");
				let right = ")";
				if (src.slice(pos, pos + 6) === "\\right") {
					pos += 6;
					skipWs();
					right = src[pos++] ?? ")";
					if (right === "\\" && pos < src.length) right = LATEX_SYMBOLS[src[pos++]] ?? "}";
					if (right === ".") right = "";
				}
				return { type: "delim", left, right, body: inner };
			}
			if (cmd === "begin") {
				const env = readTextArg().trim();
				const endTag = `\\end{${env}}`;
				const endIdx = src.indexOf(endTag, pos);
				if (endIdx >= 0) {
					const content = src.slice(pos, endIdx);
					pos = endIdx + endTag.length;
					const bracket: MathNode & { type: "matrix" } extends { bracket: infer B } ? B : never =
						env === "pmatrix" ? "paren"
						: env === "bmatrix" ? "bracket"
						: env === "Bmatrix" || env === "cases" ? "brace"
						: env === "vmatrix" ? "pipe"
						: "none";
					const rows = content
						.split(/\\\\/)
						.map((r) => r.trim())
						.filter(Boolean)
						.map((rowStr) => rowStr.split("&").map((cell) => parseLatexAst(cell, false)));
					return { type: "matrix", bracket: env === "cases" ? "brace" : bracket, rows };
				}
			}

			const sym = LATEX_SYMBOLS[cmd];
			if (sym !== undefined) {
				if (BIG_OPS.has(sym)) return { type: "sym", value: sym, kind: "bigop" };
				if (UPRIGHT_OPS.has(sym)) return { type: "sym", value: sym, kind: "op" };
				return { type: "sym", value: sym, kind: /^[A-ZΑ-Ω]/.test(sym) ? "op" : "var" };
			}
			return { type: "sym", value: cmd, kind: "op" };
		}

		// Numbers
		if (/[0-9]/.test(src[pos])) {
			let num = "";
			while (pos < src.length && /[0-9.]/.test(src[pos])) num += src[pos++];
			return { type: "sym", value: num, kind: "num" };
		}

		// Variables (ASCII letters)
		if (/[A-Za-z]/.test(src[pos])) {
			return { type: "sym", value: src[pos++], kind: "var" };
		}

		// Operators & punctuation
		const ch = src[pos++];
		const prettyOp = ch === "-" ? "−" : ch === "*" ? "∗" : ch;
		return { type: "sym", value: prettyOp, kind: "op" };
	};

	const parseScripted = (): MathNode | null => {
		const base = parseAtom();
		if (!base) return null;
		let sub: MathNode | undefined;
		let sup: MathNode | undefined;

		while (true) {
			skipWs();
			if (src[pos] === "_" && !sub) {
				pos++;
				sub = parseAtom() ?? undefined;
			} else if (src[pos] === "^" && !sup) {
				pos++;
				sup = parseAtom() ?? undefined;
			} else if (src[pos] === "'" && !sup) {
				let primes = "";
				while (src[pos] === "'") {
					primes += "′";
					pos++;
				}
				sup = { type: "sym", value: primes, kind: "op" };
			} else {
				break;
			}
		}

		if (!sub && !sup) return base;
		const limits = display && base.type === "sym" && base.kind === "bigop" && ["∑", "∏", "∐", "lim", "max", "min", "sup", "inf"].includes(base.value);
		return { type: "scripts", base, sub, sup, limits };
	};

	const parseSequence = (stopToken?: string): MathNode[] => {
		const list: MathNode[] = [];
		while (pos < src.length) {
			skipWs();
			if (pos >= src.length) break;
			if (stopToken && src.slice(pos, pos + stopToken.length) === stopToken) break;
			if (src[pos] === "}") break;
			const node = parseScripted();
			if (!node) break;
			list.push(node);
		}
		return list;
	};

	return parseSequence();
}
