import { createHash } from "node:crypto";
import { extensionDelay, subscriptionDeadlines, publicTool, type SubscriptionProgress } from "./subscription-trace.ts";

export const visibleDelta = (s: string) => /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(s);
export type WaitBinding = (extend: () => boolean) => () => void;

// Network traffic, useful activity and visible answer text are separate clocks.
// Repeated fragments still belong to the original output. Only their ability to
// renew the watchdog is suppressed. Never retain the fragment itself.
export class SubscriptionWatch {
	private idle?: NodeJS.Timeout;
	private silent?: NodeJS.Timeout;
	private closed = false;
	private detach?: () => void;
	private expire: (reason: string) => void;
	private recent = new Map<string, Set<string>>();
	private state: SubscriptionProgress;

	constructor(expire: (reason: string) => void, bind?: WaitBinding) {
		this.expire = expire;
		const start = Date.now();
		this.state = {
			start,
			packetAt: start,
			activeAt: start,
			bodyAt: start,
			toolAt: start,
			bodyChars: 0,
			toolChars: 0,
			extension: "available",
		};
		this.schedule(true);
		this.detach = bind?.(() => this.extend());
	}

	get progress(): SubscriptionProgress {
		return { ...this.state };
	}

	packet() {
		this.state.packetAt = Date.now();
	}

	activity() {
		if (this.closed) return;
		this.packet();
		this.state.activeAt = this.state.packetAt;
		this.schedule(false);
	}

	delta(kind: "body" | "tool" | "reasoning", fragment: string, tool?: string) {
		if (this.closed) return false;
		this.packet();
		const s = this.state;
		if (kind === "tool") s.tool = publicTool(tool);
		if (!visibleDelta(fragment)) return false;
		const key = createHash("sha256")
			.update(fragment.replace(/[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, ""))
			.digest("hex");
		let recent = this.recent.get(kind);
		if (!recent) this.recent.set(kind, (recent = new Set()));
		const fresh = !recent.has(key);
		// Count actual payload units even when the same token legitimately recurs.
		if (kind === "body") s.bodyChars += fragment.length;
		if (kind === "tool") s.toolChars += fragment.length;
		if (!fresh) return false;
		if (recent.size >= 8) recent.delete(recent.values().next().value!);
		recent.add(key);
		s.packetAt = s.activeAt = Date.now();
		if (kind === "tool") s.toolAt = s.activeAt;
		if (kind === "body") {
			s.bodyAt = s.activeAt;
			if (s.extension === "active") s.extension = "spent";
		}
		this.schedule(kind === "body");
		return true;
	}

	extend() {
		if (this.closed || this.state.extension !== "available" || Date.now() - this.state.bodyAt < extensionDelay)
			return false;
		this.state.extension = "active";
		this.schedule(true);
		return true;
	}

	private schedule(resetBody: boolean) {
		const { idle, silent } = subscriptionDeadlines(this.state);
		const now = Date.now();
		clearTimeout(this.idle);
		this.idle = setTimeout(() => this.timeout(false), Math.max(1, idle - now));
		if (!resetBody) return;
		clearTimeout(this.silent);
		this.silent = setTimeout(() => this.timeout(true), Math.max(1, silent - now));
	}

	private timeout(silent: boolean) {
		if (this.closed) return;
		this.close();
		this.expire(
			this.state.extension === "active"
				? "已延长等待，仍未收到有效正文。已停止本次请求，请拆分任务后重试。"
				: silent
				? "订阅连续三分钟没有可见正文更新，已停止等待。请缩短任务或降低推理强度后重试。"
				: "订阅连续两分钟没有有效进展，已停止等待。请检查任务状态后手动重试。"
		);
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.idle);
		clearTimeout(this.silent);
		this.detach?.();
	}
}
