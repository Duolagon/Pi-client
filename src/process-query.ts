import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateDesktopToolInput } from "./tool-control-types.ts";

const exec = promisify(execFile);

// ucomm contains the executable name only. Never request args, paths or environment.
// Names are untrusted data even in a snapshot returned by the operating system.
export function processSnapshot(output: string, input: Record<string, unknown>) {
	const filter = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
	const rows = [];
	let valid = 0;
	for (const line of output.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+)\s+([\d:-]+)\s+(.+?)\s*$/.exec(line);
		if (!match) continue;
		const [, pid, parent, cpu, memory, rss, elapsed, raw] = match;
		const name = raw.replace(/[\p{Cc}\p{Cf}]/gu, "").split("/").at(-1)!.trim().slice(0, 80);
		if (!name) continue;
		valid++;
		if (input.pid !== undefined && Number(pid) !== input.pid) continue;
		if (!name.toLowerCase().includes(filter)) continue;
		rows.push({ pid: Number(pid), ppid: Number(parent), name, cpu_percent: Number(cpu),
			memory_percent: Number(memory), rss_kib: Number(rss), elapsed });
	}
	if (!valid) throw new Error("无法解析系统进程快照，请稍后重试。");
	const sort = input.sort ?? "cpu";
	rows.sort((a, b) => (sort === "memory" ? b.rss_kib - a.rss_kib : sort === "cpu" ? b.cpu_percent - a.cpu_percent : 0) || a.pid - b.pid);
	return { matched: rows.length, processes: rows.slice(0, Number(input.limit ?? 20)) };
}

export async function queryProcesses(input: Record<string, unknown>, signal: AbortSignal) {
	if (process.platform !== "darwin") throw new Error("当前系统不支持 macOS 进程查询。");
	const query = validateDesktopToolInput("ProcessQuery", input);
	signal.throwIfAborted();
	// Fixed executable, fields and environment. User filters only apply to the result.
	const { stdout } = await exec("/bin/ps", ["-A", "-o", "pid=,ppid=,%cpu=,%mem=,rss=,etime=,ucomm="], {
		encoding: "utf8", env: { LC_ALL: "C" }, cwd: "/", signal, timeout: 3000, maxBuffer: 4 * 1024 * 1024,
	});
	signal.throwIfAborted();
	return processSnapshot(stdout, query);
}
