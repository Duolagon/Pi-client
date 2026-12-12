import { useCallback, useEffect, useRef, useState } from "react";
import { answerTime, updateReadingMark, type ReadingMark, type ReadingPosition } from "./transcript-index.ts";
import type { Message } from "../shared.ts";

type Record = { mark?: ReadingMark; position?: ReadingPosition };
const storageKey = "pi.desktop.reading.v1";
const cap = 500;

function read() {
	const records = new Map<string, Record>();
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
		if (Array.isArray(stored)) for (const pair of stored.slice(-cap)) {
			if (!Array.isArray(pair) || typeof pair[0] !== "string" || !pair[1]) continue;
			const [id, { position, mark }] = pair;
			const record: Record = {};
			if (typeof position?.key === "string" && position.key.length < 128 && Number.isFinite(position.offset))
				record.position = { key: position.key, offset: position.offset };
			if (Number.isSafeInteger(mark?.received) && Number.isSafeInteger(mark.seen) && mark.seen >= 0 && mark.received >= mark.seen)
				record.mark = { received: mark.received, seen: mark.seen };
			records.set(id, record);
		}
	} catch { /* Losing a local reading position should never block opening a transcript. */ }
	return records;
}

/** Persist only numeric timestamps and the visible row anchor. Never store any message text. */
export function useReadingTrail() {
	const [records] = useState(read);
	const [, render] = useState(0);
	const timer = useRef<number | undefined>(undefined);
	const flush = useCallback(() => {
		if (timer.current === undefined) return;
		window.clearTimeout(timer.current);
		timer.current = undefined;
		try { localStorage.setItem(storageKey, JSON.stringify([...records])); } catch { /* in-memory only */ }
	}, [records]);
	useEffect(() => {
		window.addEventListener("pagehide", flush);
		return () => { window.removeEventListener("pagehide", flush); flush(); };
	}, [flush]);
	const save = useCallback((id: string, record: Record) => {
		records.delete(id);
		records.set(id, record);
		if (records.size > cap) records.delete(records.keys().next().value!);
		timer.current ??= window.setTimeout(flush, 250);
	}, [records, flush]);
	const update = useCallback((id: string, timestamp: number, seen: boolean) => {
		const previous = records.get(id);
		const mark = updateReadingMark(previous?.mark, timestamp, seen);
		if (mark === previous?.mark) return;
		save(id, { ...previous, mark });
		render(count => count + 1);
	}, [records, save]);
	const receive = useCallback((id: string, message: Message) => {
		const time = answerTime(message);
		if (time !== undefined) update(id, time, false);
	}, [update]);
	const seen = useCallback((id: string, time: number) => update(id, time, true), [update]);
	const unread = (id: string) => {
		const mark = records.get(id)?.mark;
		return mark && mark.received > mark.seen ? mark.received : undefined;
	};
	const remember = useCallback((id: string, viewport: HTMLElement, atBottom: boolean) => {
		const previous = records.get(id);
		if (atBottom) {
			if (previous?.position) save(id, { mark: previous.mark });
			return;
		}
		const top = viewport.getBoundingClientRect().top;
		for (const row of viewport.querySelectorAll<HTMLElement>("[data-transcript-unit]")) {
			const box = row.getBoundingClientRect();
			if (box.bottom <= top || box.top >= top + viewport.clientHeight) continue;
			save(id, { ...previous, position: { key: row.dataset.transcriptUnit!, offset: box.top - top } });
			return;
		}
	}, [records, save]);
	return { receive, seen, unread, remember, position: (id: string) => records.get(id)?.position };
}
