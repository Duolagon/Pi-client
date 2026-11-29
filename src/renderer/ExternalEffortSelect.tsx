import { useEffect, useState } from "react";
import type { ExternalExecutor, ExternalModelEfforts } from "../external-types.ts";
import { formatEffort } from "./effort-labels.ts";
import { SelectPopover } from "./SelectPopover.tsx";

// All rows in the drawer share the same executor inventory. Reopening the drawer refreshes it.
const catalogs = new WeakMap<ExternalExecutor, { owner: string; request: Promise<ExternalModelEfforts[]> }>();

export function ExternalEffortSelect({ ariaLabel, executor, conversationId, model, value, disabled, onChange }: {
	ariaLabel: string;
	executor?: ExternalExecutor;
	conversationId?: string;
	model: string;
	value: string;
	disabled: boolean;
	onChange(value: string): void;
}) {
	const [catalog, setCatalog] = useState<{ executor: ExternalExecutor; owner: string; models: ExternalModelEfforts[] }>();
	useEffect(() => {
		if (!executor || !conversationId) return;
		let active = true;
		let pending = catalogs.get(executor);
		if (pending?.owner !== conversationId) {
			pending = { owner: conversationId, request: window.pi.externalAgents.models(executor.id, conversationId).catch(() => []) };
			catalogs.set(executor, pending);
		}
		void pending.request.then(models => { if (active) setCatalog({ executor, owner: conversationId, models }); });
		return () => { active = false; };
	}, [executor, conversationId]);

	const models = catalog && catalog.executor === executor && catalog.owner === conversationId ? catalog.models : undefined;
	const id = model.trim();
	const selected = !id || id === "inherit" ? models?.find(row => row.current) : models?.find(row => row.id === id);
	const levels = Array.from(new Set(selected?.efforts), effort => ({ value: effort, label: formatEffort(effort) }));
	return (
		<SelectPopover
			ariaLabel={ariaLabel}
			field
			direction="down"
			value={value}
			disabled={disabled || !models}
			options={[{ value: "", label: "思考强度 · 默认" }, ...levels]}
			onChange={onChange}
		/>
	);
}
