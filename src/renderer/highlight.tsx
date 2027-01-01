import type { ReactNode } from "react";
import { inferLangFromPath, languageAccentColor, tokenizeCode } from "./highlight-tokens.ts";

export { inferLangFromPath, languageAccentColor, tokenizeCode };

export function highlightCode(text: string, lang?: string): ReactNode[] {
	return tokenizeCode(text, lang).map((span, idx) =>
		span.cls ? (
			<span key={idx} className={span.cls}>
				{span.text}
			</span>
		) : (
			span.text
		),
	);
}
