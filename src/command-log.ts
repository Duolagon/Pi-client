/** A zero exit code doesn't imply that every byte of the log was retained. */
export function commandLogNotice(details: unknown): string | undefined {
	if (!details || typeof details !== "object") return;
	const { fullOutputError, fullOutputPath, truncated, truncation } = details as {
		fullOutputError?: unknown; fullOutputPath?: unknown; truncated?: boolean; truncation?: { truncated?: boolean };
	};
	if (typeof fullOutputError === "string" && fullOutputError) {
		const reason = fullOutputError.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300);
		return "完整日志保存失败，仅保留部分输出" + (reason ? `（${reason}）` : "");
	}
	if (typeof fullOutputPath === "string" && fullOutputPath) return `输出已截断，完整输出保存至 ${fullOutputPath}`;
	if (truncated || truncation?.truncated) return "输出已截断，仅显示部分内容";
}
