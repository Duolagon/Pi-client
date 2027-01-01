import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Undo2 } from "lucide-react";
import type { QueueAction, QueuedPrompt, QueuedPromptGroups } from "../shared.ts";
import { useFlipList } from "./Presence.tsx";
import "./queued-instructions.css";

interface Actions {
	busy: boolean;
	apply: (action: QueueAction) => Promise<boolean>;
}

function Instruction({ item, position, first, last, busy, apply }: Actions & {
	item: QueuedPrompt;
	position: number;
	first: boolean;
	last: boolean;
}) {
	const [edit, setEdit] = useState<string>();
	const save = async () => {
		if (edit !== undefined && await apply({ id: item.id, action: "edit", text: edit })) setEdit(undefined);
	};
	const which = `第 ${position} 条指令`;
	return (
		<div className="cc-queue-item cc-queue-entry" data-flip-id={item.id}>
			<div className="cc-queue-body">
				{item.paused && <strong>已暂停，不会自动发送。请撤回并核对记录后再发送。</strong>}
				{edit === undefined ? (
					item.text && <p title={item.text}>{item.text}</p>
				) : (
					<textarea autoFocus rows={2} aria-label={`修改${which}`} value={edit}
						onChange={event => setEdit(event.currentTarget.value)}
						onKeyDown={event => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								setEdit(undefined);
							} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
								event.preventDefault();
								void save();
							}
						}} />
				)}
				{item.files.length > 0 && <small>附件 · {item.files.join("、")}</small>}
			</div>
			<div className="cc-queue-entry-actions">
				{edit === undefined ? <>
					<button type="button" className="cc-mini-btn" title="上移" aria-label={`上移${which}`} disabled={busy || first}
						onClick={() => void apply({ id: item.id, action: "up" })}><ArrowUp size={14} /></button>
					<button type="button" className="cc-mini-btn" title="下移" aria-label={`下移${which}`} disabled={busy || last}
						onClick={() => void apply({ id: item.id, action: "down" })}><ArrowDown size={14} /></button>
					<button type="button" className="cc-mini-btn" title="编辑指令" aria-label={`编辑${which}`} disabled={busy}
						onClick={() => setEdit(item.text)}><Pencil size={14} /></button>
					<button type="button" className="cc-mini-btn" title="撤回到输入框" aria-label={`撤回${which}`} disabled={busy}
						onClick={() => void apply({ id: item.id, action: "withdraw" })}><Undo2 size={14} /></button>
				</> : <>
					<button type="button" className="cc-mini-btn" disabled={busy} onClick={() => setEdit(undefined)}>取消</button>
					<button type="button" className="cc-mini-btn" disabled={busy || (!item.files.length && !edit.trim())} onClick={() => void save()}>保存指令</button>
				</>}
			</div>
		</div>
	);
}

export function QueuedInstructions({ groups, busy, apply }: Actions & { groups: QueuedPromptGroups }) {
	const listRef = useRef<HTMLDivElement>(null);
	const itemKeys = useMemo(
		() =>
			(["steering", "followUp"] as const).flatMap((lane) =>
				(groups.items?.[lane] ?? []).map((item, idx) => item?.id ?? `${lane}:${idx}`),
			),
		[groups],
	);
	useFlipList(listRef, itemKeys);
	return (
		<div ref={listRef} className="cc-queue-list" role="group" aria-label="指令列表" tabIndex={0}>
			{(["steering", "followUp"] as const).map(lane => {
				const label = lane === "steering" ? "下一工具步骤" : "本轮结束后";
				const controls = groups.items?.[lane] ?? [];
				const first = controls.findIndex(Boolean);
				return groups[lane].length > 0 && (
					<div className="cc-queue-group" key={lane} role="group" aria-label={label}>
						<span>{label}</span>
						{groups[lane].map((value, index) => {
							const item = controls[index];
							return item
								? <Instruction key={item.id} item={item} position={index + 1} busy={busy} apply={apply}
									first={index === first} last={index === controls.length - 1} />
								: <p className="cc-queue-item" key={index}>{value}</p>;
						})}
					</div>
				);
			})}
		</div>
	);
}
