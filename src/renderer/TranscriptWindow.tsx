import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range as VirtualRange } from "@tanstack/react-virtual";
import type { TranscriptRow, TranscriptTarget } from "./transcript-index.ts";
import { prefersReducedMotion } from "./Presence.tsx";

const Disclosures = createContext<Map<string, boolean> | undefined>(undefined);

/** Only explicit choices persist across row eviction. A live tool's automatic expansion is transient. */
export function useDisclosure(key: string, initial?: boolean) {
	const saved = useContext(Disclosures);
	const [open, set] = useState(() => saved?.get(key) ?? initial);
	return [open, (next: boolean) => { saved?.set(key, next); set(next); }] as const;
}

export interface TranscriptNavigation {
	target?: TranscriptTarget;
	query?: string;
	onSeen?: (timestamp: number) => void;
	onLocateReview?: (element: HTMLElement) => void;
}

function highlight(container: HTMLElement, query: string | undefined, active?: string) {
	const highlights = globalThis.CSS?.highlights;
	if (!highlights || !globalThis.Highlight || !query?.trim()) return;
	const term = query.trim().toLowerCase();
	const hits = new Highlight();
	const selected = new Highlight();
	for (const row of container.querySelectorAll<HTMLElement>("[data-transcript-unit]")) {
		const ranges = row.dataset.transcriptUnit === active ? selected : hits;
		const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
		let node: Node | null;
		while (ranges.size < 1000 && (node = walker.nextNode())) {
			const text = node.nodeValue ?? "";
			const lower = text.toLowerCase();
			for (let pos = lower.indexOf(term); pos >= 0 && pos + term.length <= text.length && ranges.size < 1000;
				pos = lower.indexOf(term, pos + term.length)) {
				const range = document.createRange();
				range.setStart(node, pos);
				range.setEnd(node, pos + term.length);
				ranges.add(range);
			}
		}
	}
	highlights.set("pi-find", hits);
	highlights.set("pi-find-active", selected);
	return () => {
		highlights.delete("pi-find");
		highlights.delete("pi-find-active");
	};
}

export function TranscriptWindow({ rows, navigation, children }: {
	rows: readonly TranscriptRow[];
	navigation?: TranscriptNavigation;
	children: (row: TranscriptRow, index: number, expand: boolean) => ReactNode;
}) {
	const list = useRef<HTMLDivElement>(null);
	const [disclosures] = useState(() => new Map<string, boolean>());
	const [focused, setFocused] = useState<number>();
	const { target, query, onSeen, onLocateReview } = navigation ?? {};
	const virtual = rows.length > 64;
	const index = target ? rows.findIndex(row => row.key === target.key) : -1;
	const scroller = () => list.current?.closest<HTMLElement>(".cl-scroll,.cc-task-transcript") ?? null;
	const viewport = useVirtualizer<HTMLElement, HTMLDivElement>({
		count: rows.length,
		enabled: virtual,
		getScrollElement: scroller,
		getItemKey: useCallback((i: number) => rows[i].key, [rows]),
		estimateSize: i => rows[i].kind === "turn" ? 208 : 86,
		overscan: 6,
		initialRect: { width: 800, height: 800 },
		rangeExtractor: useCallback((range: VirtualRange) => {
			const included = defaultRangeExtractor(range);
			// Keep keyboard focus alive, and mount a selected match before scrolling to it.
			for (const pin of [focused, index]) {
				if (pin !== undefined && pin >= 0 && pin < range.count && !included.includes(pin)) included.push(pin);
			}
			return included.sort((a, b) => a - b);
		}, [focused, index]),
	});
	const items = virtual ? viewport.getVirtualItems() : undefined;
	useLayoutEffect(() => {
		if (list.current) return highlight(list.current, query, target?.kind === "find" ? target.key : undefined);
	}, [query, target, items, rows]);

	const positioned = useRef<TranscriptTarget | undefined>(undefined);
	useLayoutEffect(() => {
		const root = list.current;
		const scroll = scroller();
		if (!root || !scroll || !target || positioned.current === target || index < 0) return;
		const row = root.querySelector<HTMLElement>(`[data-transcript-unit="${CSS.escape(target.key)}"]`);
		if (!row) return;
		positioned.current = target;
		if (target.kind === "restore") {
			scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - target.offset;
			return;
		}
		if (target.kind === "review") {
			onLocateReview?.(row);
			return;
		}
		const element = row.querySelector<HTMLElement>(".cl-msg") ?? row;
		element.dataset.findHit = "true";
		const timer = window.setTimeout(() => { delete element.dataset.findHit; }, 1100);
		const behavior = virtual || prefersReducedMotion() ? "instant" : "smooth";
		const match = globalThis.CSS?.highlights?.get("pi-find-active")?.values().next().value;
		const rect = match instanceof Range && row.contains(match.startContainer) && match.getBoundingClientRect();
		// Center the actual line in a long answer instead of its often distant midpoint.
		const line = rect && rect.height > 0 && row.offsetHeight > scroll.clientHeight
			? scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top - (scroll.clientHeight - rect.height) / 2 : undefined;
		element.scrollIntoView({ behavior, block: "center" });
		if (line !== undefined) scroll.scrollTo({ top: line, behavior });
		return () => { window.clearTimeout(timer); delete element.dataset.findHit; };
	}, [index, target, virtual, onLocateReview]);

	// An offscreen row may already be mounted by overscan. Only seeing the final answer's
	// footer in a visible, focused window advances the read mark.
	useEffect(() => {
		const root = list.current;
		const scroll = scroller();
		if (!root || !scroll || !onSeen) return;
		const footers = root.querySelectorAll<HTMLElement>("[data-answer-time]");
		if (!footers.length) return;
		const check = () => {
			if (document.visibilityState !== "visible" || !document.hasFocus()) return;
			const bounds = scroll.getBoundingClientRect();
			let newest = 0;
			for (const el of footers) {
				const box = el.getBoundingClientRect();
				if (box.bottom > bounds.top && box.top < bounds.bottom && box.height > 0)
					newest = Math.max(newest, Number(el.dataset.answerTime));
			}
			if (newest) onSeen(newest);
		};
		const observer = new IntersectionObserver(check, { root: scroll });
		for (const el of footers) observer.observe(el);
		window.addEventListener("focus", check);
		document.addEventListener("visibilitychange", check);
		return () => {
			observer.disconnect();
			window.removeEventListener("focus", check);
			document.removeEventListener("visibilitychange", check);
		};
	}, [onSeen, items, rows]);
	const latestUser = rows.findLastIndex(row => row.kind === "user" && row.message.role === "user");
	const render = (row: TranscriptRow, i: number, top?: number) => (
		<div key={row.key} data-transcript-unit={row.key} data-index={i} data-last-prompt={i === latestUser || undefined}
			className="cc-transcript-row"
			ref={virtual ? viewport.measureElement : undefined}
			style={virtual ? { position: "absolute", insetInline: 0, top } : undefined}
			onFocusCapture={virtual ? () => setFocused(i) : undefined}
			onBlurCapture={virtual ? () => setFocused(undefined) : undefined}>
			{children(row, i, target?.key === row.key && target.kind !== "restore")}
		</div>
	);
	return (
		<Disclosures.Provider value={disclosures}>
			<div ref={list} className="cc-transcript-window" data-windowed={virtual || undefined}
				style={virtual ? { position: "relative", height: viewport.getTotalSize() } : undefined}>
				{items ? items.map(item => render(rows[item.index], item.index, item.start)) : rows.map((row, i) => render(row, i))}
			</div>
		</Disclosures.Provider>
	);
}
