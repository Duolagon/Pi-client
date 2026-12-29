import { parseCodexReply } from "./codex-turn.ts";
import { SubscriptionText } from "./subscription-output.ts";

type Item = { id?: unknown; type?: unknown; phase?: unknown; text?: unknown };
type Message = { phase: unknown; raw: string; complete?: string };
const limit = 8 * 1024 * 1024;

// A phase-less message is neither a preview nor authority to invoke a tool.
// Older servers can omit phase entirely, so retain each candidate separately
// until the terminal notification confirms which message belongs to this turn.
export class SubscriptionItems {
	private messages = new Map<string, Message>();
	private finalId?: string;
	private decoder = new SubscriptionText();
	private preview = "";
	private partial = "";
	private size = 0;
	private compared = 0;

	get toolName() { return this.decoder.toolName; }
	get argumentDelta() { return this.decoder.argumentDelta; }
	get preparingTool() { return this.decoder.preparingTool; }

	// Expose validated intermediate text before the final item arrives.
	// The final may repeat that prefix or continue with an independent answer.
	takePartial() {
		const piece = this.partial.slice(this.preview.length);
		this.preview += piece;
		return piece;
	}

	item(item: Item, completed: boolean) {
		if (item.type !== "agentMessage") return true;
		if (typeof item.id !== "string" || !item.id || item.id.length > 512) return false;
		let record = this.messages.get(item.id);
		if (!record) {
			if (this.messages.size >= 1024) return false;
			record = { phase: item.phase, raw: "" };
			this.messages.set(item.id, record);
		} else if (item.phase != null && item.phase !== record.phase) {
			if (record.phase != null) return false;
			record.phase = item.phase;
		}
		if (record.phase === "final_answer") {
			if (this.finalId && this.finalId !== item.id) return false;
			this.finalId = item.id;
		}
		if (!completed || record.phase === "commentary") return true;
		const text = item.text;
		if (typeof text !== "string" || !text.startsWith(record.raw)) return false;
		if (record.complete !== undefined) return record.complete === text;
		this.size += text.length - record.raw.length;
		if (this.size > limit) return false;
		record.complete = text;
		if (record.phase === "partial_answer" && !this.finalId) {
			// An intermediate item may contain a non-answer or a tool payload.
			// Only complete, schema-valid text without calls can join the reply.
			const partial = parseCodexReply(text);
			if (partial && !partial.calls.length) {
				this.partial = partial.text.startsWith(this.partial) ? partial.text :
					this.partial + "\n\n" + partial.text;
			}
		}
		return true;
	}

	delta(id: string, chunk: string) {
		this.decoder.argumentDelta = "";
		const record = this.messages.get(id);
		if (!record || record.phase === "commentary" || record.complete !== undefined) return "";
		this.size += chunk.length;
		if (this.size > limit) return;
		record.raw += chunk;
		if (id !== this.finalId) return "";
		let piece = this.decoder.push(chunk);
		if (this.partial && this.compared < this.partial.length && piece) {
			const remaining = this.partial.length - this.compared;
			const matched = Math.min(remaining, piece.length);
			if (this.partial.slice(this.compared, this.compared + matched) === piece.slice(0, matched)) {
				this.compared += matched;
				piece = piece.slice(matched);
			} else {
				piece = "\n\n" + this.partial.slice(0, this.compared) + piece;
				this.compared = this.partial.length;
			}
		}
		this.preview += piece;
		return piece;
	}

	finish(items: unknown) {
		if (Array.isArray(items)) {
			for (const item of items) {
				if (!item || !this.item(item, true)) return;
			}
		}
		const legacy = !this.finalId && [...this.messages.values()].filter(m => m.phase == null);
		const body = this.finalId ? this.messages.get(this.finalId) :
			legacy && legacy.length === 1 ? legacy[0] : undefined;
		if (!body?.complete) return;
		const reply = parseCodexReply(body.complete);
		if (!reply) return;
		if (this.partial && !reply.text.startsWith(this.partial))
			reply.text = this.partial + (reply.text ? "\n\n" + reply.text : "");
		if (!reply.text.startsWith(this.preview)) return;
		return { reply, rest: reply.text.slice(this.preview.length) };
	}
}
