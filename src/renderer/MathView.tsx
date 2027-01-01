import { Children, isValidElement, useMemo, type ReactNode } from "react";
import { parseLatexAst, splitTextMathSegments, type MathNode } from "./math-parser.ts";

const BLACKBOARD_MAP: Record<string, string> = {
	R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ", E: "𝔼", P: "ℙ", F: "𝔽", H: "ℍ",
};

function extractPlainText(node: MathNode): string {
	if (node.type === "sym") return node.value;
	if (node.type === "group") return node.children.map(extractPlainText).join("");
	return "";
}

function renderNode(node: MathNode, key: number): ReactNode {
	switch (node.type) {
		case "sym":
			return (
				<span key={key} className={`cc-math-${node.kind}`}>
					{node.value}
				</span>
			);
		case "group":
			return <span key={key} className="cc-math-group">{node.children.map((c, i) => renderNode(c, i))}</span>;
		case "frac":
			return (
				<span key={key} className="cc-math-frac">
					<span className="cc-math-frac-num">{renderNode(node.num, 0)}</span>
					<span className="cc-math-frac-den">{renderNode(node.den, 1)}</span>
				</span>
			);
		case "sqrt":
			return (
				<span key={key} className="cc-math-sqrt">
					{node.index && <sup className="cc-math-sqrt-idx">{renderNode(node.index, 0)}</sup>}
					<span className="cc-math-sqrt-sign" aria-hidden="true">√</span>
					<span className="cc-math-sqrt-body">{renderNode(node.body, 1)}</span>
				</span>
			);
		case "scripts":
			if (node.limits) {
				return (
					<span key={key} className="cc-math-limits">
						{node.sup && <span className="cc-math-limit-top">{renderNode(node.sup, 0)}</span>}
						<span className="cc-math-limit-base">{renderNode(node.base, 1)}</span>
						{node.sub && <span className="cc-math-limit-bot">{renderNode(node.sub, 2)}</span>}
					</span>
				);
			}
			return (
				<span key={key} className="cc-math-scripts">
					<span className="cc-math-base">{renderNode(node.base, 0)}</span>
					<span className="cc-math-sub-sup">
						{node.sup && <sup className="cc-math-sup">{renderNode(node.sup, 1)}</sup>}
						{node.sub && <sub className="cc-math-sub">{renderNode(node.sub, 2)}</sub>}
					</span>
				</span>
			);
		case "style": {
			if (node.mode === "bb") {
				const raw = extractPlainText(node.body);
				const mapped = [...raw].map((ch) => BLACKBOARD_MAP[ch] ?? ch).join("");
				return <span key={key} className="cc-math-bb">{mapped}</span>;
			}
			return (
				<span key={key} className={`cc-math-style-${node.mode}`}>
					{renderNode(node.body, 0)}
				</span>
			);
		}
		case "accent": {
			const glyph =
				node.mark === "hat" ? "^"
				: node.mark === "bar" ? "‾"
				: node.mark === "vec" ? "→"
				: node.mark === "tilde" ? "˜"
				: "˙";
			return (
				<span key={key} className={`cc-math-accent is-${node.mark}`}>
					<span className="cc-math-accent-mark" aria-hidden="true">{glyph}</span>
					<span className="cc-math-accent-body">{renderNode(node.body, 0)}</span>
				</span>
			);
		}
		case "delim":
			return (
				<span key={key} className="cc-math-delim">
					{node.left && <span className="cc-math-fence">{node.left}</span>}
					<span className="cc-math-delim-body">{node.body.map((c, i) => renderNode(c, i))}</span>
					{node.right && <span className="cc-math-fence">{node.right}</span>}
				</span>
			);
		case "matrix": {
			const [lFence, rFence] =
				node.bracket === "paren" ? ["(", ")"]
				: node.bracket === "bracket" ? ["[", "]"]
				: node.bracket === "brace" ? ["{", ""]
				: node.bracket === "pipe" ? ["|", "|"]
				: ["", ""];
			return (
				<span key={key} className="cc-math-matrix-wrap">
					{lFence && <span className="cc-math-matrix-fence">{lFence}</span>}
					<span className="cc-math-matrix">
						{node.rows.map((row, rIdx) => (
							<span key={rIdx} className="cc-math-matrix-row">
								{row.map((cell, cIdx) => (
									<span key={cIdx} className="cc-math-matrix-cell">
										{cell.map((n, nIdx) => renderNode(n, nIdx))}
									</span>
								))}
							</span>
						))}
					</span>
					{rFence && <span className="cc-math-matrix-fence">{rFence}</span>}
				</span>
			);
		}
	}
}

export function MathFormula({ latex, display = false }: { latex: string; display?: boolean }) {
	const ast = useMemo(() => parseLatexAst(latex, display), [latex, display]);
	return (
		<span
			className={display ? "cc-math cc-math-block" : "cc-math cc-math-inline"}
			title={latex}
			aria-label={latex}
		>
			{ast.map((n, idx) => renderNode(n, idx))}
		</span>
	);
}

/**
 * Post-processes ReactMarkdown prose children (`p`, `li`, `td`, `th`) to render inline
 * `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` math while leaving `<code>`,
 * `<a>`, and raw AST character offsets (`data-ww-start` / `data-ww-end`) 100% untouched.
 */
export function renderChildrenWithMath(children: ReactNode): ReactNode {
	let hasCandidate = false;
	Children.forEach(children, (child) => {
		if (typeof child === "string" && (child.includes("$") || child.includes("\\(") || child.includes("\\["))) {
			hasCandidate = true;
		}
	});
	if (!hasCandidate) return children;

	const out: ReactNode[] = [];
	let key = 0;
	Children.forEach(children, (child) => {
		if (typeof child === "string") {
			const segments = splitTextMathSegments(child);
			if (segments.length === 1 && segments[0].kind === "text") {
				out.push(segments[0].value);
				return;
			}
			for (const seg of segments) {
				if (seg.kind === "text") {
					out.push(seg.value);
				} else {
					out.push(<MathFormula key={`m-${key++}`} latex={seg.latex} display={seg.display} />);
				}
			}
			return;
		}
		if (isValidElement<{ children?: ReactNode }>(child) && child.type !== "code" && child.type !== "pre") {
			out.push(child);
			return;
		}
		out.push(child);
	});
	return out;
}
