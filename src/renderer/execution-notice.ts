import { assessExecution } from "../sandbox-diagnostic.ts";
import type { Message } from "../shared.ts";
import { executionConflict, validatedExecution } from "../verification-observation.ts";

export interface ExecutionNotice {
	outcome: "error" | "unknown";
	label: string;
	reason: string;
}

/** A launch receipt, a cancelled process and missing exit data have their own UI.
 * Prefer the persisted observation over a filtered or abbreviated output sample.
 * Older RPC history may contain just a command, its output and the raw code. */
export function executionNotice(
	details: unknown, code: unknown, command?: string, output = "",
): ExecutionNotice | undefined {
	if (code !== 0) return;
	const recorded = !!details && typeof details === "object" && "execution" in details;
	const assessment = recorded ? validatedExecution(details, code)
		: command ? assessExecution(command, output, code) : undefined;
	if (!recorded && !assessment) return;
	if (assessment?.status === "completed") return;
	const reason = assessment?.reason?.trim() || executionConflict(details, code);
	const failed = assessment?.status === "failed";
	return {
		outcome: failed ? "error" : "unknown",
		label: failed ? "步骤失败 · 退出码 0" : "待核实 · 退出码 0",
		reason: reason ?? "只能确认命令退出，未能确认所有步骤都已成功。",
	};
}

export function foregroundNotice(command: unknown, result: Extract<Message, { role: "toolResult" }>) {
	if (typeof command !== "string") return;
	const details = result.details as { background?: unknown; exitCode?: unknown } | undefined;
	if (details?.background === true || details?.exitCode !== 0) return;
	const output = "execution" in details ? "" : result.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
	return executionNotice(details, details.exitCode, command, output);
}
