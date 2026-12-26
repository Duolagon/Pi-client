/** Only lengths and known public tool identifiers cross RPC. These are JSON
 * character counts at the provider hook, not token counts or wire receipts. */
export const REQUEST_SHAPE_KEY = "pi-desktop.request-shape.v1";
const core = ["read", "edit", "write", "bash", "WebSearch", "deepseek_web_search"];
export interface RequestShape {
	messages: number;
	systemChars: number;
	historyChars: number;
	toolChars: number;
	tools: number;
	core: string[];
}

type Payload = { tools?: unknown; messages?: unknown; input?: unknown; instructions?: unknown; system?: unknown };
function length(value: unknown): number {
	return value == null ? 0 : (JSON.stringify(value)?.length ?? 0);
}

export function summarizeRequest(payload: unknown): RequestShape | undefined {
	if (!payload || typeof payload !== "object") return;
	try {
		const { tools, messages, input, instructions, system } = payload as Payload;
		const items = messages ?? input;
		if (!Array.isArray(items) && typeof items !== "string") return;
		const definitions = Array.isArray(tools) ? tools : [];
		const names = new Set(definitions.map(t => t?.function?.name ?? t?.name ?? t?.type));
		let systemChars = length(system) + length(instructions), historyChars = 0;
		const list = typeof items === "string" ? [items] : items;
		for (const item of list) {
			if (item?.role === "system" || item?.role === "developer") systemChars += length(item);
			else historyChars += length(item);
		}
		return { messages: list.length, systemChars, historyChars, toolChars: length(tools),
			tools: definitions.length, core: core.filter(name => names.has(name)) };
	} catch {
		// Instrumentation must never prevent a provider request.
		return;
	}
}

export function parseRequestShape(text?: string): RequestShape | undefined {
	if (!text || text.length > 384) return;
	try {
		const { messages, systemChars, historyChars, toolChars, tools, core: names } = JSON.parse(text) as RequestShape;
		if (![messages, systemChars, historyChars, toolChars, tools].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff) ||
			!Array.isArray(names) || names.length > tools || new Set(names).size !== names.length || !names.every(name => core.includes(name))) return;
		return { messages, systemChars, historyChars, toolChars, tools, core: names };
	} catch { return; }
}
