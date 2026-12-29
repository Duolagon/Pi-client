import { SubscriptionWatch, type WaitBinding } from "./subscription-watch.ts";
import type { SubscriptionReport } from "./subscription-trace.ts";
import { createHash } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { watch as watchFileChanges, type FSWatcher } from "node:fs";
import { createInterface } from "node:readline";
import { killProcessGroup } from "./host-guard.ts";
import { subscriptionFailure, subscriptionFailureKind } from "./subscription-failure.ts";
import type { SubscriptionStage } from "./subscription-trace.ts";
import { redactDiagnostic } from "./external-errors.ts";
import type { MeterUsage } from "./model-budget.ts";

type Reply = { text: string; calls: { name: string; arguments: string }[] };
type Failure = ReturnType<typeof subscriptionFailureKind>;
type Timer = ReturnType<typeof setTimeout>;

// Several completed turns can be draining alongside an active request.
// Keep one process listener and remove each private guard independently.
const guards = new Set<() => void>();
function exitControllers() {
	for (const guard of guards) guard();
}
export function onCodexHostExit(guard: () => void) {
	if (!guards.size) process.once("exit", exitControllers);
	guards.add(guard);
	return () => {
		guards.delete(guard);
		if (!guards.size) process.removeListener("exit", exitControllers);
	};
}

export function parseCodexReply(text: string): Reply | undefined {
	try {
		const value = JSON.parse(text);
		if (typeof value?.text === "string" && Object.keys(value).length === 2 && Array.isArray(value.calls) && (value.text.trim() || value.calls.length) &&
			value.calls.every((call: Reply["calls"][number]) => typeof call?.name === "string" && !!call.name &&
				typeof call.arguments === "string" && Object.keys(call).length === 2)) return value;
	} catch { /* Incomplete JSON is never a final reply. */ }
}

async function readReply(path: string): Promise<Reply | undefined> {
	try { return parseCodexReply(await readFile(path, "utf8")); }
	catch { /* Absent or still being written. */ }
}

// One exec invocation owns one turn. Never infer success from item text, a
// heartbeat, or an unconfirmed file. A clean CLI exit remains compatible with
// older versions which do not send turn.completed.
export async function collectCodexTurn(proc: ChildProcessWithoutNullStreams, output: string, env: NodeJS.ProcessEnv,
	signal: AbortSignal, subscription: boolean, record?: (usage: MeterUsage) => Promise<void>,
	report?: SubscriptionReport, deferCleanup?: (drained: Promise<void>) => void, bindWait?: WaitBinding) {
	const trace = (stage: SubscriptionStage) => { try { report?.(stage, watch?.progress); } catch { /* Diagnostic only. */ } };
	let input = 0, cached = 0, cacheWrite = 0, generated = 0, hasReceipt = false;
	let tail = "", lastError: Failure | undefined, failed: Failure | undefined;
	let completed = false, started = false, exited = false, closed = false, settled = false;
	let reading = false, dirty = false, fileSeen = false, reaping = false;
	let idle: Timer, finalize: Timer | undefined, drain: Timer | undefined, confirm: Timer | undefined;
	let watcher: FSWatcher | undefined;
	let poll: ReturnType<typeof setInterval> | undefined;
	const watch = subscription ? new SubscriptionWatch(reason =>
		stop("timeout", new DOMException(reason + "未切换至 API。","TimeoutError")),
		bindWait && (extend => bindWait(() => {
			if (!extend()) return false;
			trace("nativeExtended");
			return true;
		}))) : undefined;
	const lines = createInterface({ input: proc.stdout });
	let resolve!: (reply: Reply) => void, reject!: (error: unknown) => void;
	const promise = new Promise<Reply>((ok, fail) => { resolve = ok; reject = fail; });
	const kill = () => {
		if (!proc.pid) return;
		if (proc.exitCode === null && proc.signalCode === null) killProcessGroup(proc.pid);
		else if (process.platform !== "win32") {
			try { process.kill(-proc.pid, "SIGKILL"); } catch { /* Group already gone. */ }
		}
	};
	const release = () => {
		kill();
		proc.stdin.destroy();
		proc.stdout.destroy();
		proc.stderr.destroy();
	};
	// A validated answer is independent of the CLI flushing telemetry and
	// closing stdio. Drain its pipes and retain the host-exit guard until
	// close, even if the next request is already executing.
	function reapAfterReply() {
		reaping = true;
		proc.stdout.resume();
		const drained = new Promise<void>(done => {
			let terminating = false;
			let deadline: Timer;
			const cleanup = () => {
				clearTimeout(deadline);
				proc.removeListener("close", cleanup);
				removeGuard();
				if (!terminating) trace("graceful");
				done();
			};
			proc.once("close", cleanup);
			deadline = setTimeout(() => {
				terminating = true;
				trace("terminate");
				// On POSIX only address the isolated group. Its leader can
				// already be gone while descendants still hold the pipes.
				if (proc.pid && process.platform !== "win32") {
					try { process.kill(-proc.pid, "SIGTERM"); } catch { /* Already gone. */ }
				}
				deadline = setTimeout(() => {
					trace("kill");
					release();
					deadline = setTimeout(cleanup, 1000);
				}, 500);
			}, 2000);
		});
		deferCleanup?.(drained);
	}
	function finish(outcome: {reply: Reply} | {error: unknown}) {
		if (settled) return;
		settled = true;
		watch?.close(); clearTimeout(idle);
		clearTimeout(finalize);
		clearTimeout(drain);
		clearTimeout(confirm);
		clearInterval(poll);
		watcher?.close();
		lines.close();
		if (!closed) {
			trace("cleanup");
			if ("reply" in outcome) reapAfterReply();
			else release();
		}
		if ("reply" in outcome) return resolve(outcome.reply);
		if (closed || !proc.pid) return reject(outcome.error);
		// Let cancellation and failed requests reap the isolated process before
		// a manual retry. Never wait indefinitely on an inherited pipe.
		const limit = setTimeout(() => reject(outcome.error), 1000);
		proc.once("close", () => { clearTimeout(limit); reject(outcome.error); });
	}
	function stop(stage: "cancel" | "failed" | "protocol" | "timeout", error: unknown) {
		if (settled) return;
		trace(stage);
		finish({error});
	}
	const cancel = () => stop("cancel", signal.reason);
	const invalid = () => stop("protocol", subscription ? subscriptionFailure("protocol") : new Error("Codex 主控回复缺失或无效。"));
	function renew() {
		if (watch) return watch.activity();
		clearTimeout(idle);
		idle = setTimeout(() => stop("timeout", new DOMException("Codex 主控调用超过 10 分钟，已停止。","TimeoutError")), 600_000);
	}
	// A watch notification can precede the final bytes. Re-read after close or
	// a short settling interval, including when the file predates completion.
	async function inspect(confirmed = false) {
		if (settled) return;
		if (reading) { dirty = true; return; }
		reading = true;
		const reply = await readReply(output);
		reading = false;
		if (settled) return;
		if (dirty) { dirty = false; return void inspect(); }
		if (signal.aborted) return cancel();
		if (!reply) {
			if (closed) invalid();
			return;
		}
		if (!fileSeen) {
			fileSeen = true;
			watch?.close();
			trace("file");
			// A file without a terminal event is not authority to run tools.
			if (subscription && !completed && !closed) finalize = setTimeout(invalid, 10_000);
		}
		if (!closed && !completed) return;
		if (!closed && !confirmed) {
			confirm ??= setTimeout(() => { confirm = undefined; void inspect(true); }, 150);
			return;
		}
		// A successful leader can leave stdout with descendants. A failed
		// leader still needs its terminal error to take precedence.
		if (!closed && exited && proc.exitCode !== 0) return;
		trace("parsed");
		finish({reply});
	}
	renew();
	trace("spawn");
	if (subscription) {
		// Directory watchers can miss an early rename (or be unavailable).
		// Check the one private result path at low frequency until completion.
		poll = setInterval(() => { if (!reading && !fileSeen) void inspect(); }, 2000);
		try {
			watcher = watchFileChanges(dirname(output), (_, name) => {
				if (name === "response.json" || !name) void inspect();
			});
			watcher.on("error", () => watcher?.close());
		} catch { /* Completion and close independently check the file. */ }
	}
	proc.once("error", error => stop("failed", subscription ? subscriptionFailure("launch") : error));
	proc.once("exit", () => {
		exited = true;
		trace("exit");
		if (settled) return;
		watch?.close(); clearTimeout(idle);
		// A descendant may keep stdout open after the leader has exited.
		drain = setTimeout(release, 1000);
	});
	proc.once("close", (code, exitSignal) => {
		closed = true;
		trace("close");
		if (settled) return;
		clearTimeout(drain);
		if (signal.aborted) return cancel();
		if (code !== 0 || failed !== undefined) {
			const kind = failed && failed !== "other" ? failed : exitSignal ? "interrupted" : lastError ?? subscriptionFailureKind(tail);
			return stop("failed", subscription ? subscriptionFailure(kind)
				: new Error("Codex 主控调用失败：" + redactDiagnostic(tail, env).slice(-1000)));
		}
		void inspect();
	});
	proc.stderr.on("data", bytes => { if (!settled) tail = (tail + bytes.toString()).slice(-8000); });
	proc.stdin.on("error", () => {});
	// Remember bounded fingerprints, never item bodies. Replayed events may
	// alternate IDs or arrive after a completed item on reconnect.
	const completedItems = new Set<string>();
	const seen = new Set<string>();
	lines.on("line", line => {
		if (settled) return;
		let event;
		try { event = JSON.parse(line); } catch { return; }
		if (!event || typeof event.type !== "string") return;
		if (event.type === "turn.failed" || event.type === "error") {
			const raw = event.error?.message ?? event.message ?? event.error;
			const message = typeof raw === "string" ? raw : "";
			const kind = subscriptionFailureKind(message, event.error?.codexErrorInfo ?? event.codexErrorInfo);
			if (!subscription) tail = (tail + " " + message).slice(-8000);
			if (event.type === "turn.failed") {
				failed = kind;
				if (subscription) stop("failed", subscriptionFailure(kind === "other" ? lastError ?? kind : kind));
			} else {
				trace("retry");
				if (kind !== "other") lastError = kind;
			}
			return;
		}
		if (completed && subscription) return;
		if (event.type === "turn.completed") {
			completed = true;
			const usage = event.usage;
			const tokens = usage?.input_tokens, output = usage?.output_tokens;
			const reads = usage?.cached_input_tokens ?? 0, writes = usage?.cache_write_input_tokens ?? 0;
			// Both cache buckets are included in the reported input. A malformed
			// split does not establish a billable receipt, even on CLI success.
			if ([tokens, output, reads, writes].every(n => Number.isSafeInteger(n) && n >= 0) &&
				reads + writes <= tokens && Number.isSafeInteger(tokens + output)) {
				hasReceipt = true;
				input += tokens;
				cached += reads;
				cacheWrite += writes;
				generated += output;
			}
			if (subscription) {
				watch?.close(); clearTimeout(idle);
				trace("completed");
				clearTimeout(finalize);
				finalize = setTimeout(invalid, 3000);
				clearInterval(poll);
				poll = setInterval(() => { if (!reading && !confirm) void inspect(); }, 250);
				void inspect();
			}
		} else if (subscription && !exited && event.type === "turn.started" && !started) {
			started = true;
			renew();
			trace("started");
		} else if (subscription && !exited && typeof event.item?.id === "string" && event.item.id &&
			/^item\.(?:started|updated|completed)$/.test(event.type) && event.item.id.length <= 256) {
			if (completedItems.has(event.item.id)) return;
			let key: string;
			try {
				key = createHash("sha256").update(event.type).update(JSON.stringify(event.item)).digest("hex");
			} catch { return; }
			if (seen.has(key)) return;
			if (seen.size >= 8192) seen.delete(seen.values().next().value!);
			seen.add(key);
			if (event.type === "item.completed") {
				if (completedItems.size >= 8192) completedItems.delete(completedItems.values().next().value!);
				completedItems.add(event.item.id);
			}
			renew();
			trace("item");
		}
	});
	const removeGuard = onCodexHostExit(kill);
	signal.addEventListener("abort", cancel, { once: true });
	if (signal.aborted) cancel();
	try {
		const reply = await promise;
		return { reply, input, cached, cacheWrite, generated };
	} finally {
		if (!reaping) removeGuard();
		signal.removeEventListener("abort", cancel);
		if (record && hasReceipt) {
			await record({ input: input - cached - cacheWrite, cacheRead: cached, output: generated, cacheWrite, cost: 0 });
			trace("metered");
		}
		signal.throwIfAborted();
	}
}
