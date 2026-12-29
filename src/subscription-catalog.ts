import { providerModels } from "./provider-presets.ts";
import type { Rates } from "./model-budget.ts";

// OpenAI Standard: 12-hour writes cost twice the 30-minute rate.
// https://developers.openai.com/api/docs/guides/prompt-caching
function writes<T extends { cacheWrite: number }>(rate: T) {
	return { ...rate, cacheWrite12h: rate.cacheWrite * 2 };
}

const quotes = new Map<string, Rates>();
for (const { id, cost } of providerModels.openai) {
	if (!cost?.input || !cost.output || !Number.isFinite(cost.cacheRead)) continue;
	quotes.set(id, { ...writes(cost), tiers: cost.tiers?.map(writes) });
}

/** Only exact IDs from the pinned catalog. Never substitute a similarly named model. */
export function catalogRates(id: string): Rates | undefined {
	return quotes.get(id);
}
