import { open, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// An orphan can be finishing a synchronous session append after the host
// disappears. Never expose its unconfirmed draft to a second writer.
export async function waitForPriorWriter(pid: number) {
	if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("排队记录中的引擎编号无效。");
	const deadline = Date.now() + 5000;
	for (;;) {
		try { process.kill(pid, 0); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
			throw error;
		}
		if (Date.now() >= deadline) throw new Error("上次会话的引擎尚未退出，暂不恢复指令。请稍后重新打开会话。");
		await delay(40);
	}
}

// Pi persists user entries synchronously after emitting message_end. Only a
// complete user entry in the managed session is a receipt.
// Read the full tree on recovery, then only the newly appended bytes.
export class ComposerDeliveryLog {
	private offset = 0;
	private file?: string;
	private identity?: string;
	private confirmed = new Set<string>();

	async read(directory: string, file: string | undefined, skipExisting = false) {
		if (!file) return this.confirmed;
		const canonical = await realpath(file).catch(error => {
			if (error.code !== "ENOENT") throw error;
		});
		if (!canonical) return this.confirmed;
		if (!canonical.startsWith(resolve(directory) + sep)) throw new Error("会话文件超出应用目录。");
		const info = await stat(canonical);
		const identity = String(info.dev) + "/" + info.ino;
		if (!info.isFile()) throw new Error("会话文件无效。");
		if (canonical !== this.file || identity !== this.identity || info.size < this.offset) {
			this.file = canonical;
			this.identity = identity;
			this.offset = 0;
			this.confirmed.clear();
		}
		if (skipExisting) this.offset = info.size;
		if (info.size === this.offset) return this.confirmed;
		const handle = await open(canonical, "r");
		try {
			const stream = handle.createReadStream({ start: this.offset, end: info.size - 1, autoClose: false, encoding: "utf8" });
			let partial = "";
			const accept = (line: string) => {
				if (!line.includes('"desktopDeliveryId"')) return;
				let entry;
				try { entry = JSON.parse(line); }
				catch { return; } // Pi ignores malformed lines left by interrupted writes.
				if (entry?.type === "message" && entry.message?.role === "user" && typeof entry.message.desktopDeliveryId === "string")
					this.confirmed.add(entry.message.desktopDeliveryId);
			};
			for await (const chunk of stream) {
				const lines = (chunk as string).split("\n");
				if (lines.length === 1) { partial += lines[0]; continue; }
				accept(partial + lines[0]);
				partial = lines.pop()!;
				for (let i = 1; i < lines.length; i++) accept(lines[i]);
			}
			// Pi accepts a valid last entry without its newline, then repairs it.
			if (partial) accept(partial);
			else this.offset = info.size;
		} finally { await handle.close(); }
		return this.confirmed;
	}
}
