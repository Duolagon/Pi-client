import type { CSSProperties } from "react";
import { languageAccentColor } from "./highlight-tokens.ts";

/**
 * Crisp 14x14 vector language badge & monogram icons for commercial CodeBlock headers.
 */
export function LanguageGlyph({ lang, fileHint }: { lang?: string; fileHint?: string }) {
	const raw = (lang || "").toLowerCase().trim();
	const accent = languageAccentColor(raw) ?? languageAccentColor(fileHint);
	const style = accent ? ({ "--lang-accent": accent } as CSSProperties) : undefined;

	if (raw === "tsx" || raw === "jsx") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<circle cx="8" cy="8" r="1.5" fill="currentColor" />
					<ellipse cx="8" cy="8" rx="6.2" ry="2.4" stroke="currentColor" strokeWidth="1.2" />
					<ellipse cx="8" cy="8" rx="6.2" ry="2.4" stroke="currentColor" strokeWidth="1.2" transform="rotate(60 8 8)" />
					<ellipse cx="8" cy="8" rx="6.2" ry="2.4" stroke="currentColor" strokeWidth="1.2" transform="rotate(120 8 8)" />
				</svg>
			</span>
		);
	}
	if (raw === "ts" || raw === "typescript" || raw === "js" || raw === "javascript") {
		const tag = raw.startsWith("t") ? "TS" : "JS";
		return (
			<span className="cc-lang-glyph is-badge" style={style} aria-hidden="true">
				{tag}
			</span>
		);
	}
	if (raw === "py" || raw === "python") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<path d="M8 2.2c-2.6 0-2.8 1.1-2.8 2.2v1.3h2.9v.7H4.2C2.9 6.4 2 7.4 2 9s.9 2.6 2.2 2.6h1.1v-1.5c0-1.1.9-2 2-2h3.1c1 0 1.7-.7 1.7-1.7V4.4c0-1.2-.9-2.2-4.1-2.2Z" stroke="currentColor" strokeWidth="1.25" />
					<path d="M8 13.8c2.6 0 2.8-1.1 2.8-2.2v-1.3H7.9v-.7h3.9c1.3 0 2.2-1 2.2-2.6" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
				</svg>
			</span>
		);
	}
	if (raw === "rs" || raw === "rust") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.35" strokeDasharray="2.1 1.5" />
					<circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.2" />
				</svg>
			</span>
		);
	}
	if (raw === "sh" || raw === "bash" || raw === "zsh" || raw === "shell" || raw === "console") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.4" stroke="currentColor" strokeWidth="1.25" />
					<path d="M4.6 6.2 6.8 8l-2.2 1.8M8.2 10h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
				</svg>
			</span>
		);
	}
	if (raw === "json" || raw === "jsonc") {
		return (
			<span className="cc-lang-glyph is-badge" style={style} aria-hidden="true">
				{"{}"}
			</span>
		);
	}
	if (raw === "html" || raw === "xml" || raw === "svg") {
		return (
			<span className="cc-lang-glyph is-badge" style={style} aria-hidden="true">
				{"<>"}
			</span>
		);
	}
	if (raw === "css" || raw === "scss" || raw === "less") {
		return (
			<span className="cc-lang-glyph is-badge" style={style} aria-hidden="true">
				#
			</span>
		);
	}
	if (raw === "sql" || raw === "psql" || raw === "sqlite" || raw === "postgres") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<ellipse cx="8" cy="4" rx="4.8" ry="1.8" stroke="currentColor" strokeWidth="1.25" />
					<path d="M3.2 4v8c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V4M3.2 8c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8" stroke="currentColor" strokeWidth="1.25" />
				</svg>
			</span>
		);
	}
	if (raw === "mermaid") {
		return (
			<span className="cc-lang-glyph" style={style} aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
					<rect x="1.8" y="2.2" width="4.4" height="3.6" rx="1" stroke="currentColor" strokeWidth="1.25" />
					<rect x="9.8" y="2.2" width="4.4" height="3.6" rx="1" stroke="currentColor" strokeWidth="1.25" />
					<rect x="5.8" y="10.2" width="4.4" height="3.6" rx="1" stroke="currentColor" strokeWidth="1.25" />
					<path d="M4 5.8v2.2h8V5.8M8 8v2.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
				</svg>
			</span>
		);
	}
	if (raw === "diff" || raw === "patch") {
		return (
			<span className="cc-lang-glyph is-badge" style={style} aria-hidden="true">
				±
			</span>
		);
	}
	if (accent) {
		return <i className="cc-codeblock-dot" style={style} aria-hidden="true" />;
	}
	return null;
}
