import { useState } from "react";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { equivalentUsd, findModel, type ModelBudget, type ModelIdentity, type Rates, type MeterView } from "../model-budget.ts";
import { sessionDollars } from "../session-usage.ts";
import type { Model } from "../shared.ts";
import { SelectPopover } from "./SelectPopover.tsx";

type Option = Pick<Model, "provider" | "id" | "name" | "subscriptionRates" | "cost">;
const key = (m: ModelIdentity) => m.provider + "\0" + m.id;
const rateFields = [["input", "输入"], ["cacheRead", "缓存读取"], ["output", "输出"]] as const;

export function ModelBudgetEditor({ models, active, budgets, change, disabled, usage }: {
	models: Option[];
	active?: ModelIdentity;
	budgets: ModelBudget[];
	change: (value: ModelBudget[]) => void;
	disabled: boolean;
	usage?: MeterView[];
}) {
	const [chosen, choose] = useState(active ? key(active) : "");
	const list: Option[] = [...models, ...budgets.filter(b => !findModel(models, b)).map(b => ({ ...b, name: b.id }))];
	const model = list.find(m => key(m) === chosen) ?? list[0];
	if (!model) return null;
	const rule = findModel(budgets, model);
	const spent = findModel(usage, model);
	const subscription = model.provider === CHATGPT_PROVIDER;
	const catalog = model.subscriptionRates;
	const rates = rule?.rates ?? catalog;
	const preview = spent && rates && rates.input > 0 && rates.output > 0 && rates.cacheRead >= 0
		? equivalentUsd(spent, rates) : undefined;
	const set = (patch?: Partial<ModelBudget>) => {
		const updated = budgets.filter(b => key(b) !== key(model));
		const next = { provider: model.provider, id: model.id, ...rule, ...patch };
		if (patch && (next.usd !== undefined || next.tokens !== undefined || next.rates)) updated.push(next);
		change(updated);
	};
	const input = (name: string, value: number | undefined, apply: (n: number | undefined) => void, placeholder = "不限制") =>
		<input type="number" aria-label={name} value={value ?? ""} min="0" step="any" disabled={disabled} placeholder={placeholder}
			onChange={event => apply(event.target.value === "" ? undefined : event.target.valueAsNumber)} />;
	const custom = (field: keyof Rates, n: number | undefined) => {
		const values = { ...(rule?.rates ?? catalog), [field]: n };
		set({ rates: Object.values(values).some(v => v !== undefined) ? values as Rates : undefined });
	};
	return <div className="cc-model-budget">
		<div className="cc-sub-row">
			<strong>按模型设置会话限额</strong>
			{rule && <button className="cc-mini-btn" type="button" disabled={disabled} onClick={() => set()}>重置此模型</button>}
		</div>
		<SelectPopover ariaLabel="限额模型" field direction="down" value={key(model)} disabled={disabled} onChange={choose}
			options={list.map(m => ({ value: key(m), label: m.name || m.id, hint:
				[findModel(budgets, m) && "已设置", m.provider === CHATGPT_PROVIDER ? "ChatGPT 订阅" : m.provider].filter(Boolean).join(" · ") }))} />
		{spent && <div className="subtle-note">本会话已用 {spent.tokens.toLocaleString()} Token · {subscription
			? preview === undefined ? "暂无完整报价" : "API 折算 " + sessionDollars(preview)
			: "费用 " + sessionDollars(spent.cost)}</div>}
		<div className="cc-model-grid">
			<label className="field-label">Token 上限{input("模型 Token 上限", rule?.tokens, tokens => set({ tokens }))}</label>
			<label className="field-label">{subscription ? "API 折算上限" : "费用上限"}（美元）{input("模型金额上限", rule?.usd, usd => set({ usd }))}</label>
		</div>
		{subscription && <details key={key(model)} open={!rates || !!rule?.rates} className="cc-model-rates">
			<summary>{rule?.rates ? "自定义报价" : catalog ? "内置 API 报价" : "暂无同名报价，填写后可折算"} · 美元 / 百万 Token</summary>
			<div className="cc-model-grid">
				{rateFields.map(([field, label]) => <label className="field-label" key={field}>{label}
					{input("折算" + label + "单价", rule?.rates?.[field], n => custom(field, n), catalog?.[field]?.toString() ?? "待填写")}
				</label>)}
			</div>
			{rule?.rates && <button type="button" disabled={disabled} className="cc-mini-btn" onClick={() => set({ rates: undefined })}>清除自定义报价</button>}
		</details>}
		<small className="subtle-note">每个会话单独累计，包含子任务。任一上限达到后暂停后续调用，已发出的请求可能超出上限。留空不限。{subscription && "折算金额不计入实际费用。"}</small>
	</div>;
}
