import { createHash } from "node:crypto";
import { controllerToolName } from "./multi-controller-input.ts";

type Row = Record<string, unknown>;
const wireName = (name: unknown): name is string => typeof name === "string" && /^[\w-]{1,64}$/.test(name);
const reserved = "pi_alias_";

// Per projection, shared by declarations, historical calls and incoming calls.
// Escape the reserved prefix itself so an extension cannot shadow another alias.
export class PlanToolNames {
	private readonly originals = new Map<string, string>();

	encode(name: unknown) {
		if (!controllerToolName(name)) throw Error();
		if (wireName(name) && !name.startsWith(reserved)) return name;
		const alias = reserved + createHash("sha256").update(JSON.stringify(name)).digest("base64url");
		const existing = this.originals.get(alias);
		if (existing && existing !== name) throw Error();
		this.originals.set(alias, name);
		return alias;
	}

	decode(name: unknown) {
		if (!wireName(name)) throw Error();
		if (!name.startsWith(reserved)) return name;
		const original = this.originals.get(name);
		if (!original) throw Error();
		return original;
	}
}

type Slot = {
	added?: Row;
	done?: Row;
	itemId?: string;
	deltas?: string;
	args?: string;
};
const identity = ["type", "id", "namespace", "call_id", "name"];

// Keep evidence until response.completed so even a rejected batch can
// settle its usage. A tool first seen in the final snapshot is supported.
export class PlanToolStream {
	private readonly slots = new Map<number, Slot>();
	private invalid = false;

	reject() {
		this.invalid = true;
	}

	finished(index: number) {
		return !!this.slots.get(index)?.done;
	}

	observe(event: Row, index: number, item?: Row) {
		const slot = this.slots.get(index) ?? {};
		this.slots.set(index, slot);
		if (slot.done) this.invalid = true;
		if (event.type === "response.output_item.added") {
			if (slot.added || !item || slot.deltas !== undefined || slot.args !== undefined) this.invalid = true;
			slot.added = item;
		} else if (event.type === "response.output_item.done") {
			if (!item) this.invalid = true;
			slot.done = item;
		} else {
			if (event.item_id !== undefined) {
				if (typeof event.item_id !== "string" || (slot.itemId !== undefined && slot.itemId !== event.item_id)) this.invalid = true;
				else slot.itemId = event.item_id;
			}
			if (slot.args !== undefined) this.invalid = true;
			if (event.type === "response.function_call_arguments.done") {
				if (typeof event.arguments !== "string") this.invalid = true;
				else slot.args = event.arguments;
			} else if (typeof event.delta === "string") {
				slot.deltas = (slot.deltas ?? "") + event.delta;
				if (slot.deltas.length > 16 * 1024 * 1024) throw Error();
			} else this.invalid = true;
		}
	}

	name(index: number) {
		return this.slots.get(index)?.added?.name;
	}

	matches(output: unknown) {
		if (!Array.isArray(output) || (this.invalid && output.some(item => item?.type === "function_call"))) return false;
		for (const [index, { added, done, itemId, deltas, args }] of this.slots) {
			const final = output[index];
			if (added?.type !== "function_call" && done?.type !== "function_call" && final?.type !== "function_call" &&
				deltas === undefined && args === undefined) continue;
			if (final?.type !== "function_call" || !done) return false;
			if (identity.some(key => (added?.[key] !== undefined && added[key] !== final[key]) || done[key] !== final[key])) return false;
			if ((done.status !== undefined && done.status !== "completed") || done.arguments !== final.arguments) return false;
			if (itemId !== undefined && itemId !== final.id) return false;
			if (args !== undefined && args !== final.arguments) return false;
			if (added?.arguments != null && typeof added.arguments !== "string") return false;
			if ((added?.arguments || deltas !== undefined) && (added?.arguments ?? "") + (deltas ?? "") !== final.arguments) return false;
		}
		return true;
	}
}
