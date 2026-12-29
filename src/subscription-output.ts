import { publicTool } from "./subscription-trace.ts";
// The schema declares text first. Preview only this top-level JSON string.
// An unfamiliar key order simply waits for the validated final result.
export class SubscriptionText {
	private header = "";
	private started = false;
	private stopped = false;
	private escape = "";
	private high = "";
	private suffix?: string;
	private tool = false;

	get preparingTool() {
		return this.tool;
	}

	// Decode only the schema's ordered calls header and JSON string boundary.
	// The argument fragment is consumed locally by the watchdog, never emitted.
	private argument = false;
	private escaped = false;
	private nextCall = false;
	toolName?: string;
	argumentDelta = "";

	private afterText(chunk: string) {
		if (this.suffix === undefined) return;
		for (let i = 0; i < chunk.length; i++) {
			const ch = chunk[i];
			if (this.argument) {
				if (!this.escaped && ch === '"') {
					this.argument = false;
					this.nextCall = true;
					this.suffix = "";
					continue;
				}
				this.escaped = !this.escaped && ch === "\\";
				this.argumentDelta += ch;
				continue;
			}
			if (this.suffix.length >= 320) {
				this.suffix = undefined;
				return;
			}
			this.suffix += ch;
			if (ch === "{" && /^\s*,\s*"calls"\s*:\s*\[\s*\{$/.test(this.suffix)) this.tool = true;
			if (!this.tool || ch !== '"') continue;
			const header = this.nextCall
				? this.suffix.replace(/^\s*}\s*,\s*\{/, "{")
				: this.suffix.replace(/^\s*,\s*"calls"\s*:\s*\[\s*/, "");
			const name = /^\{\s*"name"\s*:\s*"([^"\\]{1,128})"/.exec(header);
			if (name) this.toolName = publicTool(name[1]);
			if (/^\{\s*"name"\s*:\s*"[^"\\]{1,128}"\s*,\s*"arguments"\s*:\s*"$/.test(header)) {
				this.argument = true;
				this.suffix = "";
			}
		}
	}

	push(chunk: string): string {
		this.argumentDelta = "";
		if (this.stopped) {
			this.afterText(chunk);
			return "";
		}
		if (!this.started) {
			this.header += chunk;
			const match = /^\s*\{\s*"text"\s*:\s*"/.exec(this.header);
			if (!match) {
				if (this.header.length > 128) {
					this.stopped = true;
					this.header = "";
				}
				return "";
			}
			this.started = true;
			chunk = this.header.slice(match[0].length);
			this.header = "";
		}
		let value = "";
		for (let i = 0; i < chunk.length; i++) {
			let c = chunk[i];
			if (this.escape) {
				this.escape += c;
				if (this.escape[1] === "u" && this.escape.length < 6) continue;
				try {
					c = JSON.parse('"' + this.escape + '"');
				} catch {
					this.stopped = true;
					break;
				}
				this.escape = "";
			} else if (c === "\\") {
				this.escape = c;
				continue;
			} else if (c === '"' || c.charCodeAt(0) < 32) {
				if (c === '"' && !this.high) {
					this.suffix = "";
					this.afterText(chunk.slice(i + 1));
				}
				this.stopped = true;
				break;
			}
			if (this.high) {
				if (!/[\uDC00-\uDFFF]/.test(c)) {
					this.stopped = true;
					break;
				}
				value += this.high + c;
				this.high = "";
			} else if (/[\uD800-\uDBFF]/.test(c)) this.high = c;
			else if (/[\uDC00-\uDFFF]/.test(c)) {
				this.stopped = true;
				break;
			} else value += c;
		}
		return value;
	}
}
