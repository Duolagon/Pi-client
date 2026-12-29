// The schema declares text first. Preview only this top-level JSON string.
// An unfamiliar key order simply waits for the validated final result.
export class SubscriptionText {
	private header = "";
	private started = false;
	private stopped = false;
	private escape = "";
	private high = "";

	push(chunk: string): string {
		if (this.stopped) return "";
		if (!this.started) {
			this.header += chunk;
			const match = /^\s*\{\s*"text"\s*:\s*"/.exec(this.header);
			if (!match) {
				if (this.header.length > 128) { this.stopped = true; this.header = ""; }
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
				try { c = JSON.parse('"' + this.escape + '"'); }
				catch { this.stopped = true; break; }
				this.escape = "";
			} else if (c === "\\") {
				this.escape = c;
				continue;
			} else if (c === '"' || c.charCodeAt(0) < 32) {
				this.stopped = true;
				break;
			}
			if (this.high) {
				if (!/[\uDC00-\uDFFF]/.test(c)) { this.stopped = true; break; }
				value += this.high + c;
				this.high = "";
			} else if (/[\uD800-\uDBFF]/.test(c)) this.high = c;
			else if (/[\uDC00-\uDFFF]/.test(c)) { this.stopped = true; break; }
			else value += c;
		}
		return value;
	}
}
