import { useId, useState } from "react";
import { ChevronRight, Clock3, ShieldAlert } from "lucide-react";
import { SmoothCollapse } from "./SmoothCollapse.tsx";

export interface AttentionItem {
	id: string;
	title: string;
	detail: string;
	state: "approval" | "running" | "done";
	open: () => void;
}

function AttentionRows({ items, expanded, onToggleExpand }: {
	items: AttentionItem[];
	expanded: boolean;
	onToggleExpand: () => void;
}) {
	const visible = expanded ? items : items.slice(0, 4);
	const hiddenCount = items.length - 4;
	return (
		<>
			{visible.map((item) => (
				<button type="button" className="cc-attention-row" key={item.id} onClick={item.open} title={item.title}>
					<span><strong>{item.title}</strong><small>{item.detail}</small></span>
					<ChevronRight size={13} className="cc-attention-row-arrow" aria-hidden="true" />
				</button>
			))}
			{hiddenCount > 0 && (
				<button type="button" className="cc-attention-more" onClick={onToggleExpand}>
					{expanded ? "收起" : `展开其余 ${hiddenCount} 项`}
				</button>
			)}
		</>
	);
}

export function TaskAttention({ items, openAll, showFinished, toggleFinished, onClearFinished }: {
	items: AttentionItem[];
	openAll: () => void;
	showFinished: boolean;
	toggleFinished: () => void;
	onClearFinished?: () => void;
}) {
	const finishedId = useId();
	const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
	if (!items.length) return null;
	const finished = items.filter((item) => item.state === "done");
	const toggleGroup = (key: string) => setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
	return (
		<section className="cl-group cc-task-attention" aria-label="任务动态">
			<div className="cc-attention-heading">
				<h2>任务动态</h2>
				<button type="button" className="cc-attention-all" onClick={openAll}>全部任务</button>
			</div>
			{([
				["approval", "待我处理", ShieldAlert],
				["running", "进行中", Clock3],
			] as const).map(([state, label, Icon]) => {
				const group = items.filter((item) => item.state === state);
				if (!group.length) return null;
				return (
					<div key={state} className="cc-attention-group" data-state={state}>
						<h3>
							<span className={`cc-attn-beacon is-${state}`} aria-hidden="true" />
							<Icon size={12} aria-hidden="true" />
							{label}
							<span className="cc-attention-count">{group.length}</span>
						</h3>
						<AttentionRows
							items={group}
							expanded={Boolean(expandedGroups[state])}
							onToggleExpand={() => toggleGroup(state)}
						/>
					</div>
				);
			})}
			{finished.length > 0 && (
				<div className="cc-attention-group cc-attention-finished">
					<div className="cc-attention-finished-head">
						<button
							type="button"
							className="cc-attention-disclosure"
							aria-expanded={showFinished}
							aria-controls={finishedId}
							onClick={toggleFinished}
						>
							<ChevronRight size={12} className="cc-attention-disclosure-arrow" aria-hidden="true" />
							最近结束<span className="cc-attention-count">{finished.length}</span>
						</button>
						{showFinished && onClearFinished && (
							<button type="button" className="cc-attention-clear" onClick={onClearFinished}>
								清空
							</button>
						)}
					</div>
					<div id={finishedId}>
						<SmoothCollapse open={showFinished}>
							<AttentionRows
								items={finished}
								expanded={Boolean(expandedGroups.done)}
								onToggleExpand={() => toggleGroup("done")}
							/>
						</SmoothCollapse>
					</div>
				</div>
			)}
		</section>
	);
}
