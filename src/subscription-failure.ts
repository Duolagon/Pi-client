import { classifyExternalError, codexErrorKind, type ExternalFailureKind } from "./external-errors.ts";

type Failure = ExternalFailureKind | "service" | "access" | "launch" | "interrupted";
const hints: Partial<Record<Failure, string>> = {
	auth: "Codex 登录已失效或未登录，请重新连接 ChatGPT 订阅。",
	access: "当前账户无权访问此服务，请检查订阅权限。",
	quota: "ChatGPT 订阅额度不足，请查看订阅用量和重置时间。",
	rate_limit: "ChatGPT 订阅请求被限流，请稍后再试。",
	model: "订阅模型或推理强度不可用，请重新选择模型或降低推理强度。",
	context: "请求超过模型上下文窗口，请压缩会话或新建会话。",
	network: "Codex 网络连接失败或中断，请检查网络和代理后重试。",
	service: "ChatGPT 服务暂时不可用，请稍后重试。",
	interrupted: "Codex 进程被意外终止，请检查运行环境后重试。",
	launch: "无法启动 Codex，请检查客户端中的可执行文件设置。",
	protocol: "Codex 回复缺失或无效，请检查 CLI 版本后重试。",
	policy: "Codex 当前策略不允许此请求。",
	refusal: "Codex 拒绝了本次请求，请调整任务内容。",
};

// Neither stderr nor JSONL error bodies are safe to display. Raw status codes
// also cause the SDK to retry, which can spend the subscription twice.
export class SubscriptionError extends Error {}

export function subscriptionFailure(kind: Failure) {
	return new SubscriptionError((hints[kind] ?? "Codex 未返回有效结果，请稍后手动重试。") + "未切换至 API。");
}

export function subscriptionFailureKind(message: string, info?: unknown): Failure {
	if (info === "internalServerError" || (info && typeof info === "object" && "internalServerError" in info)) return "service";
	const structured = codexErrorKind(info);
	if (structured) return structured;
	if (/context[_ -](?:length|window)[_ -]exceeded/i.test(message)) return "context";
	if (/usage[_ -]?limit|out of credits|exceeded your (?:quota|usage)/i.test(message)) return "quota";
	if (/token (?:has )?expired|refresh[ _-]token|invalid_api_key|re-?authenticate/i.test(message)) return "auth";
	if (/model_not_found|model[^\n]{0,80}(?:not supported|not enabled|unavailable|access to)|unsupported (?:model|reasoning)/i.test(message))
		return "model";
	if (/\b403\b|forbidden/i.test(message)) return "access";
	if (/\b(?:500|502|503|504)\b|internal server error|service unavailable/i.test(message)) return "service";
	if (/ECONNRESET|timed out|connection (?:reset|closed)|error sending request|dns error/i.test(message)) return "network";
	return classifyExternalError(message, "codex");
}
