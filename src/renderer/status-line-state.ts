import type { Provider, ProviderBalanceResult } from "../shared.ts";

const PROVIDERS: readonly Provider[] = ["anthropic", "openai", "google", "openrouter", "deepseek"];

/** Desktop connection provider of a runtime model provider ("desktop-deepseek" → "deepseek"). */
export function desktopProvider(modelProvider: string | undefined): Provider | undefined {
	const name = modelProvider?.startsWith("desktop-") ? modelProvider.slice(8) : undefined;
	return PROVIDERS.find((item) => item === name);
}

type BalanceEntry = { at: number; result?: ProviderBalanceResult; pending?: Promise<void> };
const balances = new Map<Provider, BalanceEntry>();
const listeners = new Set<() => void>();

export function subscribeBalances(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

export function cachedBalance(provider: Provider) {
	return balances.get(provider);
}

/** Invalidation also detaches older pending responses from a replaced connection. */
export function publishBalance(provider: Provider, result?: ProviderBalanceResult) {
	if (result) balances.set(provider, { at: Date.now(), result });
	else balances.delete(provider);
	for (const listener of listeners) listener();
}

export function requestBalance(provider: Provider, lookup: () => Promise<ProviderBalanceResult>) {
	const prior = balances.get(provider);
	if (prior?.pending) return prior.pending;
	const next: BalanceEntry = { at: Date.now(), result: prior?.result };
	balances.set(provider, next);
	next.pending = lookup().then(result => { next.result = result; }, () => { next.result = undefined; }).finally(() => {
		next.pending = undefined;
		if (balances.get(provider) === next) for (const listener of listeners) listener();
	});
	return next.pending;
}
