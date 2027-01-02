import { bindNativeWait, runPlanRequest } from "./siwc-worker.ts";
import { SUBSCRIPTION_TRACE } from "./subscription-trace.ts";
import { secretEnv } from "./env-secrets.ts";
import { CHATGPT_PROVIDER, SUBSCRIPTION_LIMITS, subscriptionSettings } from "./chatgpt-types.ts";
import { SubscriptionSession } from "./subscription-session.ts";
import { nativeControllerProvider, subscriptionProvider } from "./multi-controller-provider.ts";
import { CODEX_CONTROLLER } from "./multi-agent.ts";
import { memoryLimit, projectMemoryContext, projectMemoryHeading, projectReferenceContext, userMemoryContext } from "./project-memory.ts";
import { parseTodoWrite, todoWriteLimits, type TodoWriteItem } from "./todo-write.ts";
import { staleTodoReminder } from "./todo-reminder.ts";
import { isDesktopWorkspaceContext, wrapDesktopWorkspaceContext } from "./file-references.ts";
import { get as getHttp } from "node:http";
import { get as getHttps } from "node:https";
import { Readable } from "node:stream";
import { lookup } from "node:dns/promises";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, ModelRegistry, ProviderModelConfig, ToolDefinition, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import type { ConnectionMode, ConnectionProtocol, Provider } from "./shared.ts";
import { connectionDefaults, connectionMode } from "./model-connections.ts";
import { providerModels } from "./provider-presets.ts";
import { registerSpendingGuard, subscriptionPermit } from "./model-spending.ts";
import { registerProviderMetrics } from "./provider-metrics.ts";
import { createTurnRouter } from "./turn-router.ts";
import { registerSummaryRequests } from "./summary-requests.ts";
export { sessionCost } from "./model-usage.ts";
import { evaluatePermission, isDirectHostCommand, loadRuntimePermissionPolicy, observedWorkspaceReadPath, preserveLiteralToolPath, redactSearchOutput } from "./permission-policy.ts";
import { piWorkerReadTools, piWorkerWriteTools, type RuntimePermissionPolicy } from "./permission-types.ts";
import { isStatusOnlyRequest } from "./remote-operation.ts";
import { formatWebSearchResults, injectDeepSeekBuiltinSearch, isDeepSeekModel, searchWithDeepSeekApi } from "./web-search.ts";
import { planRelativePath } from "./plan-path.ts";
import { AgentRegistry } from "./agent-definitions.ts";
import { HooksService } from "./hooks-service.ts";
import type { HookEventName } from "./hook-types.ts";
import { executionConflict } from "./verification-observation.ts";
import { isVerifyCommand } from "./verification-command.ts";
import { ESCALATION_MESSAGE_TYPE, FALLBACK_MESSAGE_TYPE, sanitizeFallbackModel } from "./model-routing.ts";
import { CODING_TIER_SECTION, type CodingTierRuntimeConfig } from "./coding-tier.ts";
import { RIGOR_MAX_NUDGES, RIGOR_PROMPT, RIGOR_SECTION, rigorGate, type RigorRunState } from "./rigor.ts";
import { readToolOutputPage, ToolOutputBudget } from "./tool-output-archive.ts";
import { modelOutputPageBytes, toolOutputIdPattern, toolOutputReference } from "./tool-output-types.ts";
export { ESCALATION_MESSAGE_TYPE, FALLBACK_MESSAGE_TYPE } from "./model-routing.ts";

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function textFromBlocks(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b): b is { type?: unknown; text?: unknown } => Boolean(b && typeof b === "object"))
		.filter((b) => b.type === "text" && typeof b.text === "string")
		.map((b) => b.text as string)
		.join("\n");
}

function applyUpdatedInput(target: Record<string, unknown>, patch: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(patch)) {
		if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
		target[key] = value;
	}
}

const hookHome = () => process.env.PI_DESKTOP_HOOK_HOME || homedir();
const hookAgentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(hookHome(), ".pi", "agent");
const hookConfigs = new HooksService({ agentDir: hookAgentDir, homeDir: hookHome });
const hookAgentDefinitions = new AgentRegistry({ agentDir: hookAgentDir, homeDir: hookHome });

function hookEventForRequest(body: Record<string, unknown>, child: boolean): HookEventName | undefined {
	switch (body.phase) {
		case "pre": return "PreToolUse";
		case "permission": return "PermissionRequest";
		case "post": return body.isError === true ? "PostToolUseFailure" : "PostToolUse";
		case "stop": return child ? "SubagentStop" : "Stop";
		case "compact": return "PreCompact";
		default: return undefined; // "max_turns" is a host state transition.
	}
}

/** Use the same sources and parser as host dispatch, then skip HTTP for absent events. */
async function mayHaveHookForRequest(body: Record<string, unknown>): Promise<boolean> {
	if (process.env.PI_DESKTOP_HOOK_FASTPATH !== "1") return true;
	const child = process.env.PI_DESKTOP_CHILD === "1";
	const event = hookEventForRequest(body, child);
	if (!event) return true;
	const project = process.env.PI_DESKTOP_TRUST_PROJECT || process.env.PI_DESKTOP_MEMORY_ROOT || process.cwd();
	const projectTrusted = process.env.PI_DESKTOP_HOOK_PROJECT_TRUSTED !== "0";
	const agentProject = process.env.PI_DESKTOP_AGENT_HOOK_PROJECT ?? project;
	const agentProjectTrusted = process.env.PI_DESKTOP_AGENT_HOOK_PROJECT_TRUSTED ?? process.env.PI_DESKTOP_HOOK_PROJECT_TRUSTED;
	const definitionTrusted = agentProjectTrusted !== "0";
	const subagentStop = event === "SubagentStop";
	const configured = await hookConfigs.list(subagentStop ? agentProject : project, subagentStop ? definitionTrusted : projectTrusted);
	if (configured.some((entry) => entry.event === event)) return true;
	const agentType = child && process.env.PI_DESKTOP_AGENT_HOOK_TYPE;
	if (!agentType) return false;
	// An agent definition can be edited between tool calls without restarting the child.
	const definition = await hookAgentDefinitions.resolve(agentProject, agentType, definitionTrusted);
	return definition?.hooks?.some((entry) => entry.event === event || subagentStop && entry.event === "Stop") ?? false;
}

async function callHost(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
	const url = secretEnv("PI_DESKTOP_HOST_URL");
	const token = secretEnv("PI_DESKTOP_HOST_TOKEN");
	if (!url || !token || !/^[a-f0-9]{64}$/.test(token)) return undefined;
	if (path === "/hook" && !(await mayHaveHookForRequest(body).catch(() => true))) return undefined;
	const response = await fetch(`${new URL(url).origin}${path}`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify(body),
		signal,
		redirect: "error",
	});
	const result = (await response.json()) as { ok?: boolean; data?: Record<string, unknown>; error?: string };
	if (!response.ok || result?.ok !== true) throw new Error(result?.error ?? `Desktop host error (${response.status})`);
	return result.data ?? {};
}

interface Connection {
	baseUrl?: string;
	modelId?: string;
	/** Mode-0600 file holding the API key; passed to Pi as a `!cat` command. */
	keyFile?: string;
	/** Shell command that prints the API key. */
	keyCommand?: string;
	/** Extra request headers; values get escaped for Pi's config syntax. */
	headers?: Record<string, string>;
	api?: ConnectionProtocol;
	mode?: ConnectionMode;
	presetBaseUrl?: string;
	/** Where the account balance of this connection can be queried. */
	balance?: unknown;
}


const maxFetchBytes = 2 * 1024 * 1024;
const fakeIpRefusal =
	"目标域名解析到了代理的 fake-ip 地址（198.18.0.0/15），无法确认真实目的地是否为内网，已拒绝。如果你在用 Clash / Surge 等代理的 fake-ip 模式，可在设置 → 网络中打开「允许代理 fake-ip 地址」。";
const maxRedirects = 5;

// 198.18.0.0/15 is the benchmarking range that proxy tools (Clash, Surge, sing-box)
// hand out as fake-ip DNS answers. The proxy then resolves the real destination, which
// this check cannot see (it may be private). Allow it only from DNS resolution, never as
// a literal IP, and only when the user turned on allowProxyFakeIp.
function blockedIpv4(ip: string, allowFakeIp = false): boolean {
	const parts = ip.split(".").map(Number);
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
	const [a, b, c] = parts;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0) ||
		(!allowFakeIp && a === 198 && (b === 18 || b === 19)) ||
		(a === 198 && b === 51 && c === 100) ||
		(a === 203 && b === 0 && c === 113)
	);
}

/** Expand an IPv6 literal into its eight 16-bit groups; undefined when malformed. */
function expandIpv6(ip: string): number[] | undefined {
	const zoned = ip.toLowerCase().split("%", 1)[0];
	if (!zoned) return undefined;
	const halves = zoned.split("::");
	if (halves.length > 2) return undefined;
	const parse = (part: string): number[] | undefined => {
		const groups = part ? part.split(":") : [];
		const last = groups.at(-1);
		if (last !== undefined && last.includes(".")) {
			const parts = last.split(".").map(Number);
			if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined;
			groups.splice(-1, 1, ((parts[0] << 8) | parts[1]).toString(16), ((parts[2] << 8) | parts[3]).toString(16));
		}
		if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;
		return groups.map((group) => Number.parseInt(group, 16));
	};
	const head = parse(halves[0]);
	const tail = halves.length === 2 ? parse(halves[1]) : [];
	if (!head || !tail) return undefined;
	if (halves.length === 1 && head.length !== 8) return undefined;
	if (head.length + tail.length > 7) return undefined;
	return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

function blockedIpv6(ip: string, allowFakeIp = false): boolean {
	const groups = expandIpv6(ip);
	if (!groups) return true;
	const embeddedV4 = (high: number, low: number) =>
		blockedIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, allowFakeIp);
	const [g0, g1, g2, , , g5, g6, g7] = groups;
	// IPv4-compatible (::a.b.c.d, also covers :: and ::1), mapped ::ffff:a.b.c.d,
	// NAT64 64:ff9b::/96 and 6to4 2002::/16 all carry an embedded IPv4 address.
	if (groups.slice(0, 5).every((group) => group === 0) && (g5 === 0 || g5 === 0xffff)) return embeddedV4(g6, g7);
	if (g0 === 0x0064 && g1 === 0xff9b) return embeddedV4(g6, g7);
	if (g0 === 0x2002) return embeddedV4(g1, g2);
	// fc00::/7 unique-local, fe80::/9 link-local plus site-local, ff00::/8 multicast.
	return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xff80) === 0xfe80 || (g0 & 0xff00) === 0xff00;
}

export function blockedAddress(address: string, allowFakeIp = false): boolean {
	return isIP(address) === 4 ? blockedIpv4(address, allowFakeIp) : isIP(address) === 6 ? blockedIpv6(address, allowFakeIp) : true;
}

async function publicAddresses(hostname: string): Promise<{ address: string; family: number }[]> {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost" || host.endsWith(".local"))
		throw new Error("Refusing to fetch private or loopback network addresses.");
	const family = isIP(host);
	if (family) {
		if (blockedAddress(host)) throw new Error("Refusing to fetch private or loopback network addresses.");
		return [{ address: host, family }];
	}
	let addresses: Array<{ address: string; family: number }>;
	try {
		addresses = (await lookup(host, { all: true, verbatim: true })) as Array<{ address: string; family: number }>;
	} catch {
		throw new Error("无法解析目标主机。");
	}
	const allowFakeIp = process.env.PI_DESKTOP_ALLOW_FAKE_IP === "1";
	if (!addresses.length || addresses.some(({ address }) => blockedAddress(address, allowFakeIp))) {
		// Only fake-ip answers blocked us: tell the user which setting unlocks it instead of a generic refusal.
		const onlyFakeIp = addresses.length > 0 && !allowFakeIp && addresses.every(({ address }) => !blockedAddress(address, true));
		throw new Error(onlyFakeIp ? fakeIpRefusal : "Refusing to fetch private or loopback network addresses.");
	}
	return addresses;
}

async function fetchPinned(url: URL, signal: AbortSignal): Promise<Response> {
	if (url.username || url.password) throw new Error("WebFetch URLs cannot contain credentials.");
	signal.throwIfAborted();
	// Node's TLS still sees the original URL hostname. Only address resolution is pinned.
	const addresses = await publicAddresses(url.hostname);
	signal.throwIfAborted();
	const get = url.protocol === "https:" ? getHttps : getHttp;
	const first = addresses[0]!;
	return new Promise((resolve, reject) => {
		const request = get(url, {
			agent: false,
			signal,
			lookup: (_host, options, callback) => {
				if (options.all) callback(null, addresses);
				else callback(null, first.address, first.family);
			},
			headers: { "user-agent": "Pi-Desktop", "accept-encoding": "identity" },
		}, (incoming) => {
			try {
				const headers = new Headers();
				for (const [name, value] of Object.entries(incoming.headers)) {
					if (typeof value === "string") headers.set(name, value);
					else if (Array.isArray(value)) for (const item of value) headers.append(name, item);
				}
				const status = incoming.statusCode ?? 502;
				if (status < 200) throw new Error(`Unsupported HTTP status ${status}`);
				const empty = status === 204 || status === 205 || status === 304;
				if (empty) incoming.resume();
				resolve(new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {
					status, statusText: incoming.statusMessage, headers,
				}));
			} catch (error) {
				incoming.destroy();
				reject(error);
			}
		});
		request.once("error", reject);
	});
}

async function readLimited(response: Response): Promise<{ text: string; truncated: boolean }> {
	if (!response.body) return { text: "", truncated: false };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (total + value.byteLength > maxFetchBytes) {
				chunks.push(value.subarray(0, maxFetchBytes - total));
				total = maxFetchBytes;
				truncated = true;
				await reader.cancel().catch(() => {});
				break;
			}
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}
	return { text: new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))), truncated };
}

/**
 * Follow redirects only within the requested host. A redirect to another host
 * is returned to the model so the new URL goes through the permission check
 * (domain rules, hooks, approvals) like a fresh WebFetch call, as in Claude Code.
 */
async function fetchPublic(url: URL, signal: AbortSignal): Promise<{ response: Response; url: URL } | { redirect: URL; status: number }> {
	let current = url;
	for (let redirects = 0; redirects <= maxRedirects; redirects++) {
		const response = await fetchPinned(current, signal);
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers.get("location");
			await response.body?.cancel().catch(() => {});
			if (!location) throw new Error(`HTTP ${response.status} redirect without Location.`);
			const next = new URL(location, current);
			if (next.protocol !== "http:" && next.protocol !== "https:")
				throw new Error("Only http and https redirects are supported.");
			if (next.hostname.toLowerCase() !== url.hostname.toLowerCase()) return { redirect: next, status: response.status };
			current = next;
			continue;
		}
		return { response, url: current };
	}
	throw new Error("Too many redirects.");
}

/** Header values are literal; escape Pi's "$VAR" and "!command" syntax. */
function connectionHeaders(connection: Connection): Record<string, string> | undefined {
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(connection.headers ?? {}))
		headers[name] = escapeConfigValue(value);
	return Object.keys(headers).length ? headers : undefined;
}

/** Pi reads "$$" as a literal dollar and a leading "$!" as a literal "!". */
export function escapeConfigValue(value: string): string {
	const dollar = String.fromCharCode(36);
	const escaped = value.split(dollar).join(dollar + dollar);
	return escaped.startsWith("!") ? dollar + escaped : escaped;
}

/** Returns true when a bash command string is a test, typecheck, lint, or build verification run. */
export function isVerificationBashCommand(command: unknown): boolean {
	if (typeof command !== "string" || command.length > 8192) return false;
	const profile = process.env.PI_DESKTOP_SANDBOX_PROFILE;
	if (profile) {
		const prefix = "/usr/bin/sandbox-exec -f " + shellQuote(profile) + " /bin/sh -c ";
		if (command.startsWith(prefix)) {
			const quoted = command.slice(prefix.length);
			const inner = quoted.slice(1, -1).replaceAll("'\\''", "'");
			if (shellQuote(inner) === quoted) return isVerifyCommand(inner);
		}
	}
	return isVerifyCommand(command);
}

const CODING_DISCIPLINE_GUIDELINES = [
	"Inspect target files and relevant call sites (`grep` or `LSP`) before editing; use `LSP` with `operation: \"workspaceOutline\"` to map unfamiliar directories in one step instead of reading many files blindly. Check the actual tool list before reporting tools unavailable. Web search does not replace local tools. For requested actions, use the available authorized tool and report its observed result or denial.",
	"Make minimal, surgical root-cause changes matching existing conventions; avoid speculative abstractions or unrelated refactors.",
	"After modifying code, run the narrowest relevant test or typecheck command to verify before concluding, and never mask failures with `.skip`, `.only`, `@ts-ignore`, `as any`, or weakened assertions.",
] as const;

/**
 * Decides whether a final provider error should switch to the fallback model. Returns a short
 * Chinese reason for overload, rate limits and server errors; undefined for everything else
 * (aborts, authentication, invalid requests, context overflow, quota/billing, network issues).
 */
export function fallbackReason(errorMessage: unknown): string | undefined {
	if (typeof errorMessage !== "string") return undefined;
	const text = errorMessage.slice(0, 4096);
	if (!text.trim()) return undefined;
	const code = (pattern: string) => new RegExp(`(?<![a-z0-9.])(?:${pattern})(?![a-z0-9])`, "i");
	// Never fall back on errors another model cannot fix or that the user caused.
	if (/abort|cancel/i.test(text)) return undefined;
	if (code("400|401|403|404|413|422").test(text)) return undefined;
	if (/insufficient.?(?:quota|balance|funds)|quota.?exceeded|billing|out of budget|usage limit|available balance/i.test(text)) return undefined;
	if (code("529").test(text)) return "过载";
	if (code("429").test(text)) return "限流";
	if (code("5[0-9]{2}").test(text)) return "服务端错误";
	if (/unauthori[sz]ed|forbidden|authenticat|permission.?denied|invalid.{0,12}(?:api.?key|token|x-api-key)|incorrect api key|api.?key/i.test(text)) return undefined;
	if (/invalid.?request|bad.?request|validation/i.test(text)) return undefined;
	if (/context.?(?:length|window|overflow)|maximum context|too many tokens|prompt is too long|token limit|exceeds? the (?:model'?s? )?(?:maximum|limit)/i.test(text)) return undefined;
	if (/insufficient.?(?:quota|balance|funds)|quota.?exceeded|billing|out of budget|credit|usage limit|available balance/i.test(text)) return undefined;
	if (/overload|server.?busy|servers are currently busy|high demand|at capacity|capacity/i.test(text)) return "过载";
	if (/rate.?limit|too many requests|throttl/i.test(text)) return "限流";
	if (/service.?(?:is.?)?(?:temporarily.?)?unavailable|bad.?gateway|gateway.?time.?out|server.?error|internal.?(?:server.?)?error/i.test(text))
		return "服务端错误";
	return undefined;
}

/** Parses PI_DESKTOP_FALLBACK_MODEL; malformed values disable the fallback. */
export function parseFallbackModel(raw: string | undefined): { provider: string; id: string } | undefined {
	if (!raw) return undefined;
	try {
		return sanitizeFallbackModel(JSON.parse(raw));
	} catch {
		return undefined;
	}
}

function escalationModels(raw: string | undefined) {
	if (!raw) return [];
	try {
		const value: unknown = JSON.parse(raw);
		return (Array.isArray(value) ? value.slice(0, 2) : [value]).flatMap((item) => {
			const ref = sanitizeFallbackModel(item);
			return ref ? [ref] : [];
		});
	} catch {
		return [];
	}
}

function verificationExit(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 126;
}

const verificationWrites = new Set(["edit", "write", "NotebookEdit"]);

export default function permissions(pi: ExtensionAPI) {
	const turnRouter = createTurnRouter(pi);
	// This JSON is supplied by the desktop host, separate from the user's Pi files.
	const connections = JSON.parse(secretEnv("PI_DESKTOP_CONNECTIONS") ?? "{}") as Partial<Record<Provider, Connection>>;
	const connectionTest = process.env.PI_DESKTOP_CONNECTION_TEST === "1";
	const limitConnectionOutput = connectionTest || process.env.PI_DESKTOP_AUXILIARY === "1";
	const testingConnection = limitConnectionOutput || process.env.PI_DESKTOP_GRAIL_REVIEW === "1";
	const outputRoot = process.env.PI_DESKTOP_TOOL_OUTPUT_ROOT;
	const outputOwner = process.env.PI_DESKTOP_TOOL_OUTPUT_OWNER;
	const outputBudget = !testingConnection && outputRoot && outputOwner ? new ToolOutputBudget(outputRoot, outputOwner) : undefined;
	if (outputBudget && outputRoot && outputOwner) {
		pi.on("turn_start", () => outputBudget.reset());
		pi.registerTool({
			name: "ReadToolOutput",
			label: "ReadToolOutput",
			description: "Read a page of a prior tool's archived text in the current conversation. Use the ID shown in that tool result. Offset is a UTF-8 byte position; follow the returned next offset for more.",
			parameters: {
				type: "object", additionalProperties: false, required: ["id"], properties: {
					id: { type: "string", pattern: toolOutputIdPattern.source },
					offset: { type: "integer", minimum: 0, maximum: 8 * 1024 * 1024 },
					limit: { type: "integer", minimum: 4, maximum: modelOutputPageBytes },
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: true,
			executionMode: "sequential",
			async execute(_callId, rawInput, signal, _onUpdate, ctx) {
				const input = rawInput as { id: string; offset?: number; limit?: number };
				const branch = ctx.sessionManager.getBranch();
				const artifactIndex = branch.findLastIndex((entry) => {
					if (entry.type !== "message" || entry.message.role !== "toolResult") return false;
					const reference = toolOutputReference(entry.message.details);
					return reference?.id === input.id && reference.conversationId === outputOwner;
				});
				const artifact = branch[artifactIndex];
				if (artifact?.type !== "message" || artifact.message.role !== "toolResult")
					throw new Error("此工具输出不在当前会话分支中。");
				const sourceId = artifact.message.toolCallId;
				const sourceTool = artifact.message.toolName;
				const source = branch.slice(0, artifactIndex)
					.flatMap((entry) => entry.type === "message" && entry.message.role === "assistant" ? entry.message.content : [])
					.findLast((part) => part.type === "toolCall" && part.id === sourceId && part.name === sourceTool);
				if (!source || source.type !== "toolCall") throw new Error("找不到对应的工具调用。");
				const decision = await evaluatePermission(await loadRuntimePermissionPolicy(), { toolName: source.name, input: source.arguments });
				if (decision.action === "deny") throw new Error(decision.reason);
				const limit = Math.min(input.limit ?? modelOutputPageBytes, outputBudget.remaining);
				if (limit < 4) return { content: [{ type: "text", text: "This round's tool output budget is exhausted. Read this offset again in the next round." }], details: {} };
				signal?.throwIfAborted();
				const page = await readToolOutputPage(outputRoot, outputOwner, input.id, input.offset, limit);
				outputBudget.remaining -= Buffer.byteLength(page.text);
				const footer = page.nextOffset !== null ? `\n\n[Next byte offset: ${page.nextOffset}]` : "";
				return { content: [{ type: "text", text: page.text + footer }], details: {} };
			},
		});
	}
	const forkChild = process.env.PI_DESKTOP_FORK_CHILD === "1";
	const isChild = process.env.PI_DESKTOP_CHILD === "1" || process.env.PI_DESKTOP_READ_ONLY_CHILD === "1";
	let activeTodoWriteItems: TodoWriteItem[] = [];
	const sharedTodoItems = new Map<string, { content: string; status: string }>();
	let checklist: "simple" | "shared" = "simple";
	let callsSinceTodoUpdate = 0;
	if (!testingConnection && (!isChild || forkChild) && secretEnv("PI_DESKTOP_HOST_URL")) {
		pi.registerTool({
			name: "TodoWrite",
			label: "TodoWrite",
			description:
				"Manage a structured task checklist for multi-step work so the user can track progress. " +
				"The user sees only the latest call, so call it again every time a step finishes or starts: " +
				"mark finished items completed right away (do not batch them), keep at most one item in_progress, " +
				"and rewrite the list when the plan changes. Give each item content in imperative form (\"Run the tests\") and activeForm in present-continuous form (\"Running the tests\"); the in_progress item shows its activeForm. " +
				"Include estimatedSeconds when a step may take noticeable time so the user sees an ETA. Always pass the whole list.",
			promptSnippet: "Track multi-step task progress with a structured checklist",
			parameters: {
				type: "object",
				additionalProperties: false,
				required: ["todos"],
				properties: {
					todos: {
						type: "array",
						maxItems: todoWriteLimits.items,
						items: {
							type: "object",
							additionalProperties: false,
							required: ["id", "content", "status"],
							properties: {
								id: { type: "string", minLength: 1, maxLength: todoWriteLimits.id },
								content: { type: "string", minLength: 1, maxLength: todoWriteLimits.text },
								activeForm: {
									type: "string",
									minLength: 1,
									maxLength: todoWriteLimits.text,
									description: "Present-continuous form shown while the item is in_progress, e.g. \"Running the tests\"",
								},
								status: { type: "string", enum: ["pending", "in_progress", "completed"] },
								estimatedSeconds: {
									type: "integer",
									minimum: 1,
									maximum: todoWriteLimits.seconds,
									description: "Optional rough duration estimate in seconds so the UI can show ETA",
								},
							},
						},
					},
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: true,
			executionMode: "sequential",
			async execute(_toolCallId, input) {
				const todos = parseTodoWrite(input);
				if (!todos) throw new Error("任务清单格式无效。请使用唯一的任务 ID，最多将一项设为 in_progress，检查各项内容和状态后重试。");
				activeTodoWriteItems = todos;
				checklist = "simple";
				callsSinceTodoUpdate = 0;
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								todos,
								message:
									"Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress: call TodoWrite immediately whenever a step finishes or starts, and keep at most one item in_progress.",
							}),
						},
					],
					details: { todos },
				};
			},
		});
		pi.registerTool({
			name: "WebFetch",
			label: "WebFetch",
			description: "Fetch text or documentation from a public HTTP/HTTPS URL and return readable content.",
			promptSnippet: "Fetch public web documentation via HTTP/HTTPS",
			parameters: {
				type: "object",
				additionalProperties: false,
				required: ["url"],
				properties: {
					url: { type: "string", minLength: 1, maxLength: 4096 },
					max_chars: { type: "integer", minimum: 200, maximum: 100000 },
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: true,
			executionMode: "parallel",
			async execute(_toolCallId, input, signal) {
				const rec = input as { url?: string; max_chars?: number };
				const rawUrl = typeof rec?.url === "string" ? rec.url.trim() : "";
				const parsed = new URL(rawUrl);
				if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
					throw new Error("Only http and https URLs are supported.");
				const maxChars = typeof rec.max_chars === "number" ? Math.min(Math.max(200, rec.max_chars), 100000) : 24000;
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 15000);
				const onAbort = () => controller.abort();
				signal?.addEventListener("abort", onAbort, { once: true });
				try {
					const fetched = await fetchPublic(parsed, controller.signal);
					if ("redirect" in fetched) {
						return {
							content: [{
								type: "text",
								text: `HTTP ${fetched.status} redirect to a different host: ${fetched.redirect.toString()}\nThe redirect was not followed. Call WebFetch again with this URL if you still need it.`,
							}],
							details: { url: parsed.toString(), status: fetched.status, truncated: false, redirect: fetched.redirect.toString() } as { url: string; status: number; truncated: boolean; redirect?: string },
						};
					}
					const { response, url } = fetched;
					if (!response.ok) {
						await response.body?.cancel().catch(() => {});
						throw new Error(`HTTP ${response.status} ${response.statusText}`);
					}
					const body = await readLimited(response);
					const contentType = response.headers.get("content-type") ?? "";
					const readable = contentType.includes("html")
						? body.text
								.replace(/<script[\s\S]*?<\/script>/gi, " ")
								.replace(/<style[\s\S]*?<\/style>/gi, " ")
								.replace(/<[^>]+>/g, " ")
								.replace(/\s+/g, " ")
								.trim()
						: body.text;
					const truncated = body.truncated || readable.length > maxChars;
					return {
						content: [{ type: "text", text: readable.slice(0, maxChars) + (truncated ? "\n\n[Truncated]" : "") }],
						details: { url: url.toString(), status: response.status, truncated },
					};
				} finally {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				}
			},
		});
		if (process.env.PI_DESKTOP_WEB_SEARCH_ENABLED !== "0") {
			pi.registerTool({
				name: "WebSearch",
				label: "WebSearch",
				description:
					"Search the web for titles, URLs, snippets and optional page content. Calls to the standalone DeepSeek Search API are metered.",
				promptSnippet: "Search the web for up-to-date information",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["query"],
					properties: {
						query: { type: "string", minLength: 1, maxLength: 128 },
						count: { type: "integer", minimum: 1, maximum: 50 },
						need_content: { type: "boolean" },
					},
				} as ToolDefinition["parameters"],
				exposure: "model-only",
				defaultActive: true,
				executionMode: "parallel",
				async execute(_toolCallId, input, signal) {
					const rec = input as { query?: string; count?: number; need_content?: boolean };
					const apiKey = secretEnv("PI_DESKTOP_WEB_SEARCH_KEY") ?? "";
					const result = await searchWithDeepSeekApi({
						query: String(rec?.query ?? ""),
						count: typeof rec?.count === "number" ? rec.count : undefined,
						needContent: rec?.need_content === true,
						apiKey,
						endpoint: process.env.PI_DESKTOP_WEB_SEARCH_ENDPOINT,
						signal,
					});
					return {
						content: [{ type: "text", text: formatWebSearchResults(result) }],
						details: { query: result.query, count: result.results.length, total: result.total },
					};
				},
			});
			pi.on("before_provider_request", async (event, ctx) => {
				const model = turnRouter.physical(ctx.model);
				if (!isDeepSeekModel(model)) return undefined;
				try {
					const policy = await loadRuntimePermissionPolicy();
					if (policy.disabledTools.includes("WebSearch")) return undefined;
				} catch {
					// If policy file isn't readable, proceed cleanly.
				}
				return injectDeepSeekBuiltinSearch(event.payload, model?.api);
			});
		}
		pi.registerTool({
			name: "AskUserQuestion",
			label: "AskUserQuestion",
			description: "Ask the user 1-4 structured multiple-choice or free-text questions when requirements or preferences need clarification.",
			promptSnippet: "Ask the user structured clarifying questions",
			parameters: {
				type: "object",
				additionalProperties: false,
				required: ["questions"],
				properties: {
					questions: {
						type: "array",
						minItems: 1,
						maxItems: 4,
						items: {
							type: "object",
							additionalProperties: false,
							required: ["question", "options"],
							properties: {
								header: { type: "string", minLength: 1, maxLength: 60 },
								question: { type: "string", minLength: 1, maxLength: 1000 },
								multiSelect: { type: "boolean" },
								options: {
									type: "array",
									minItems: 1,
									maxItems: 8,
									items: {
										type: "object",
										additionalProperties: false,
										required: ["label"],
										properties: {
											label: { type: "string", minLength: 1, maxLength: 120 },
											description: { type: "string", maxLength: 400 },
										},
									},
								},
							},
						},
					},
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: true,
			executionMode: "sequential",
			async execute(_toolCallId, input, _signal, _onUpdate, ctx) {
				const rec = input as { questions?: unknown[] };
				const questions = Array.isArray(rec?.questions) ? rec.questions.slice(0, 4) : [];
				if (!questions.length) throw new Error("At least one question is required.");
				const signal = _signal ?? ctx.signal;
				const answer = await ctx.ui.input("__PI_ASK_QUESTIONS__", JSON.stringify({ questions }), { signal });
				if (signal?.aborted || answer === undefined) throw new Error("用户取消了提问。");
				let parsed: unknown = answer;
				try {
					parsed = JSON.parse(answer);
				} catch {
					parsed = { raw: answer };
				}
				return {
					content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(parsed) }],
					details: { questions, response: parsed },
				};
			},
		});
		let planFile: string | undefined;
		const describePlan = "Submit the implementation plan for approval. Pass the full Markdown in plan.";
		pi.registerTool({
			name: "ExitPlanMode",
			label: "ExitPlanMode",
			description: describePlan,
			prepareLoadout: () => planFile ? { descriptions: {
				ExitPlanMode: `${describePlan} You may omit plan only if already saved to \`${planFile}\`.`,
			} } : undefined,
			promptSnippet: "Submit the implementation plan's Markdown for user approval",
			parameters: {
				type: "object",
				additionalProperties: false,
				properties: {
					title: { type: "string", maxLength: 200 },
					plan: { type: "string", maxLength: 262144 },
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: false,
			executionMode: "sequential",
			async execute(toolCallId, input, signal) {
				const rec = input as { title?: string; plan?: string };
				const hostResult = await callHost("/plan-exit", {
					toolCallId,
					title: typeof rec?.title === "string" ? rec.title : undefined,
					plan: typeof rec?.plan === "string" ? rec.plan : undefined,
				}, signal);
				if (hostResult?.saved !== true) throw new Error("计划未提交，请确认客户端已连接，并提供计划正文。");
				return {
					content: [{ type: "text", text: JSON.stringify(hostResult) }],
					details: hostResult,
				};
			},
		});
		pi.on("session_start", (_event, ctx) => {
			planFile = planRelativePath(ctx.sessionManager.getSessionId());
			const active = pi.getActiveTools();
			if (active.includes("ExitPlanMode")) pi.setActiveTools(active);
		});
		pi.registerTool({
			name: "NotebookEdit",
			label: "NotebookEdit",
			description: "Edit, insert, or delete a cell in a Jupyter Notebook (.ipynb) file.",
			promptSnippet: "Modify cells in a Jupyter .ipynb notebook",
			parameters: {
				type: "object",
				additionalProperties: false,
				required: ["notebook_path", "new_source"],
				properties: {
					notebook_path: { type: "string", minLength: 1, maxLength: 4096 },
					cell_id: { type: "string", maxLength: 120 },
					cell_number: { type: "integer", minimum: 0, maximum: 10000 },
					new_source: { type: "string", maxLength: 512 * 1024 },
					cell_type: { type: "string", enum: ["code", "markdown"] },
					edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
				},
			} as ToolDefinition["parameters"],
			exposure: "model-only",
			defaultActive: true,
			executionMode: "sequential",
			async execute(_toolCallId, input, _signal, _onUpdate, ctx) {
				const rec = input as {
					notebook_path: string;
					cell_id?: string;
					cell_number?: number;
					new_source: string;
					cell_type?: "code" | "markdown";
					edit_mode?: "replace" | "insert" | "delete";
				};
				if (!rec.notebook_path.endsWith(".ipynb")) throw new Error("NotebookEdit 仅支持 .ipynb 文件。");
				const target = await realpath(resolve(ctx.cwd, rec.notebook_path));
				const raw = await readFile(target, "utf8");
				const nb = JSON.parse(raw) as { cells?: Array<{ id?: string; cell_type: string; source: string[] | string; metadata?: Record<string, unknown>; outputs?: unknown[]; execution_count?: unknown }> };
				if (!Array.isArray(nb.cells)) throw new Error("无效的 Notebook 格式（缺少 cells 数组）。");
				const mode = rec.edit_mode ?? "replace";
				const sourceLines = rec.new_source.split("\n").map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line));
				let idx = rec.cell_id ? nb.cells.findIndex((c) => c.id === rec.cell_id) : (rec.cell_number ?? 0);
				if (mode === "insert") {
					const insertAt = Math.max(0, Math.min(nb.cells.length, rec.cell_id ? idx + 1 : idx));
					const cellType = rec.cell_type ?? "code";
					nb.cells.splice(insertAt, 0, {
						id: `cell-${Date.now().toString(36)}`,
						cell_type: cellType,
						metadata: {},
						source: sourceLines,
						...(cellType === "code" ? { outputs: [], execution_count: null } : {}),
					});
					idx = insertAt;
				} else {
					if (idx < 0 || idx >= nb.cells.length) throw new Error(`找不到指定的 Notebook 单元格（index=${idx}）。`);
					if (mode === "delete") {
						nb.cells.splice(idx, 1);
					} else {
						const cell = nb.cells[idx];
						if (rec.cell_type) cell.cell_type = rec.cell_type;
						cell.source = sourceLines;
					}
				}
				await writeFile(target, `${JSON.stringify(nb, null, 1)}\n`, "utf8");
				return {
					content: [{ type: "text", text: `Updated notebook ${rec.notebook_path} (${mode} at cell ${idx})` }],
					details: { notebook_path: rec.notebook_path, edit_mode: mode, cell_index: idx, total_cells: nb.cells.length },
				};
			},
		});
	}
	function registerConnection(provider: Provider, connection: Connection, registry?: ModelRegistry) {
		const definition = connectionDefaults[provider];
		if (!definition) return;
		if ((connection.keyFile || connection.keyCommand) && connection.modelId) {
			const mode = connectionMode({ ...connection, provider });
			const ids = mode === "preset" ? providerModels[provider].map((model) => model.id) : [connection.modelId];
			const models: ProviderModelConfig[] = ids.map((id) => {
				const builtIn = providerModels[provider].find((item) => item.id === id);
				const model = registry?.find(provider, id) ?? builtIn;
				const api = mode === "preset" ? (builtIn?.api ?? definition.api) : (connection.api ?? definition.api);
				return {
					id,
					name: model?.name ?? id,
					api,
					baseUrl:
						mode === "preset"
							? (connection.presetBaseUrl ?? builtIn?.baseUrl ?? definition.baseUrl)
							: (connection.baseUrl ?? definition.baseUrl),
					reasoning: model?.reasoning ?? false,
					input: model?.input ?? ["text", "image"],
					inputLimits: model?.inputLimits,
					cost: model?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: model?.contextWindow ?? 128000,
					maxTokens: limitConnectionOutput ? Math.min(model?.maxTokens ?? 8192, 4096) : (model?.maxTokens ?? 8192),
					thinkingLevelMap: model?.thinkingLevelMap,
					promptCache: model?.promptCache,
					samplingParams: model?.samplingParams,
					samplingParamsByThinkingLevel: model?.samplingParamsByThinkingLevel,
					// Compatibility fields describe one wire protocol and cannot be carried across protocols.
					compat: model?.api === api ? model.compat : undefined,
				};
			});
			// A distinct provider prevents a stored OAuth credential from outranking the desktop key.
			pi.registerProvider(`desktop-${provider}`, {
				name: `${provider} (Desktop)`,
				baseUrl: definition.baseUrl,
				api: definition.api,
				// Pi runs a value starting with "!" as a shell command and caches the output.
				apiKey: connection.keyFile ? `!cat ${shellQuote(connection.keyFile)}` : `!${connection.keyCommand}`,
				...(connectionHeaders(connection) ? { headers: connectionHeaders(connection) } : {}),
				models,
			});
		} else if (connection.baseUrl) pi.registerProvider(provider, { baseUrl: connection.baseUrl });
	}
	for (const [provider, connection] of Object.entries(connections))
		registerConnection(provider as Provider, connection);
	const native = JSON.parse(secretEnv("PI_DESKTOP_CHATGPT") ?? "null");
	const subscription = subscriptionSettings(native);
	if (!connectionTest && subscription) {
		const registered = [...subscription.models, ...(subscription.retired ?? []).map(id => ({ id, efforts: [] }))];
		let ui: ExtensionContext["ui"] | undefined;
		pi.on("session_start", (_event, ctx) => { ui = ctx.ui; });
		const direct = subscription.transport === "direct";
		const session = new SubscriptionSession(update => ui?.setStatus(SUBSCRIPTION_LIMITS, JSON.stringify(update)));
		pi.on("session_shutdown", () => session.close());
		pi.registerProvider(CHATGPT_PROVIDER, subscriptionProvider(registered, async (_path, body, signal, report, hooks) => {
			if (!subscription.enabled || (!direct && !native.executable))
				throw new Error("ChatGPT 订阅未连接，请在设置中重新连接或手动选择其他模型。");
			const model = subscription.models.find(m => m.id === body.model);
			if (!hooks || !model) throw new Error("请重新选择订阅模型。");
			if (direct) return runPlanRequest(body, hooks, signal, report);
			if (typeof body.transcript !== "string") throw new Error("请重新选择订阅模型。");
			const effort = typeof body.effort === "string" && model.efforts.includes(body.effort) ? body.effort : undefined;
			const ref = { provider: CHATGPT_PROVIDER, id: model.id };
			let recorded = false;
			try {
				return await session.run({
					executable: native.executable, model: model.id, effort, transcript: body.transcript, env: process.env,
					signal: signal ?? new AbortController().signal, windowOverride: model.windowOverride, report, hooks,
					bindWait: extend => bindNativeWait(hooks.id,extend),
					record: async usage => { recorded = true; hooks.usage(usage); await subscriptionPermit({ ...ref, usage }); },
				});
			} catch (error) {
				if (!signal?.aborted) await subscriptionPermit(ref).catch(() => {});
				throw error;
			} finally {
				if (!recorded && hooks.unconfirmed) await subscriptionPermit({ ...ref,
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unconfirmed: true } });
			}
		}, sample => ui?.setStatus(SUBSCRIPTION_TRACE, JSON.stringify(sample)), direct));
	}
	registerOutputStyle(pi, process.env.PI_DESKTOP_OUTPUT_STYLE_FILE);
	const memoryRoot = process.env.PI_DESKTOP_MEMORY_ROOT;
	const canonicalMemoryRoot = memoryRoot ? realpath(memoryRoot).catch(() => memoryRoot) : undefined;
	const userMemoryFile = process.env.PI_DESKTOP_USER_MEMORY_FILE;
	const seenRules = new Set<string>();
	const rulesInRequest = new Set<string>();
	const ruleBlocks = new Map<string, string[]>();
	const deferredRuleReads = new Set<string>();
	const readRuleCalls = new Map<string, { path: string; text: string }>();
	let scopedBudget = memoryLimit;
	let scopedQueue = Promise.resolve();
	const canReadProjectPath = (policy: RuntimePermissionPolicy, path: string) => evaluatePermission(policy, {
		toolName: "read", input: { path },
	}).then(({ action }) => action === "allow", () => false);
	const scopedContext = (policy: RuntimePermissionPolicy, prompt: string, paths: string[] = [], beforeWrite = false) => {
		if (!canonicalMemoryRoot) return Promise.resolve({ text: "", unread: [] as string[] });
		const context = scopedQueue.then(async () => {
			const root = await canonicalMemoryRoot;
			const unread: string[] = [];
			const prior = new Set(seenRules);
			const text = await projectMemoryContext(root, prompt, undefined, paths, "", {
				mode: "scoped", seenRules, limit: scopedBudget, allowed: (path) => canReadProjectPath(policy, join(root, path)),
				...(beforeWrite ? { onRule: (path: string) => { if (!rulesInRequest.has(path)) unread.push(path); } } : {}),
			});
			if (text) ruleBlocks.set(text, [...seenRules].filter((path) => !prior.has(path)));
			scopedBudget -= Buffer.byteLength(text);
			for (const path of unread) if (!seenRules.has(path)) deferredRuleReads.add(path);
			return { text, unread };
		});
		scopedQueue = context.then(() => {}, () => {});
		return context;
	};
	const fileWriteRuleFeedback = async (policy: RuntimePermissionPolicy, tool: string, targets: string[] | undefined) => {
		if (!memoryRoot || !targets?.length || !["write", "edit", "NotebookEdit"].includes(tool)) return;
		const { text, unread } = await scopedContext(policy, "", targets, true);
		if (unread.length) return {
			block: true,
			reason: text
				? `写入尚未执行。先按以下项目规则检查这项改动，再重试。\n\n${text}`
				: `写入尚未执行。重试前请查看本批返回的项目规则，未随结果提供的规则请完整读取：${unread.join("、")}。若文件超出当前读取预算，请在新回合只处理此目录。`,
		};
	};
	if (memoryRoot || userMemoryFile) {
		pi.on("before_agent_start", async (event) => {
			seenRules.clear();
			rulesInRequest.clear();
			ruleBlocks.clear();
			deferredRuleReads.clear();
			readRuleCalls.clear();
			scopedBudget = memoryLimit;
			const [user, project] = await Promise.all([
				userMemoryFile ? userMemoryContext(userMemoryFile, event.systemPrompt) : "",
				memoryRoot
					? projectMemoryContext(memoryRoot, "", process.env.PI_DESKTOP_MEMORY_FILE, [], event.systemPrompt, { mode: "base" })
					: "",
			]);
			const context = [user, project].filter(Boolean).join("\n\n");
			const sections = event.systemPromptOptions?.sections;
			if (context && sections) sections.desktop_project_memory = context;
		});
	}
	if (memoryRoot) {
		// Track what is in the model's next request, not what another tool in the
		// same batch just discovered. Compaction can also remove old tool results.
		pi.on("context", ({ messages }) => {
			if (!ruleBlocks.size && !readRuleCalls.size) return;
			rulesInRequest.clear();
			const delivered = messages.flatMap((message) => {
				if (message.role !== "user" && message.role !== "toolResult") return [];
				const text = textFromBlocks(message.content);
				if (message.role === "toolResult") {
					const rule = readRuleCalls.get(message.toolCallId);
					if (rule && !message.isError && text.includes(rule.text)) rulesInRequest.add(rule.path);
				}
				return text.includes(projectMemoryHeading) ? [text] : [];
			});
			for (const [block, paths] of ruleBlocks) {
				if (delivered.some((text) => text.includes(block))) for (const path of paths) rulesInRequest.add(path);
			}
			seenRules.clear();
			for (const path of rulesInRequest) seenRules.add(path);
		});
		// Finalized native user messages include queued inputs and are persisted before the model call.
		pi.on("message_end", async ({ message }) => {
			if (message.role !== "user") return;
			const original = typeof message.content === "string"
				? [{ type: "text" as const, text: message.content }]
				: message.content;
			if (original.some((part) => part.type === "text" && isDesktopWorkspaceContext(part.text))) return;
			const prompt = textFromBlocks(original);
			if (!prompt.includes("@")) return;
			const policy = await loadRuntimePermissionPolicy().catch(() => undefined);
			if (!policy) return;
			const [references, { text: rules }] = await Promise.all([
				projectReferenceContext(memoryRoot, prompt, (path) => canReadProjectPath(policy, path)),
				scopedContext(policy, prompt),
			]);
			const context = [references, rules].filter(Boolean).join("\n\n");
			if (context) return { message: { ...message, content: [...original, { type: "text" as const, text: wrapDesktopWorkspaceContext(context) }] } };
		});
	}
	pi.on("session_start", async (_event, ctx) => {
		// The registry is bound after initial loading and can include user-defined model capabilities.
		for (const [provider, connection] of Object.entries(connections)) {
			if ((!connection.keyFile && !connection.keyCommand) || !connection.modelId) continue;
			registerConnection(provider as Provider, connection, ctx.modelRegistry);
			if (ctx.model?.provider === `desktop-${provider}`) {
				const refreshed = ctx.modelRegistry.find(`desktop-${provider}`, ctx.model.id);
				if (refreshed) await pi.setModel(refreshed);
			}
		}
	});
	const maxTurnsRaw = Number(process.env.PI_DESKTOP_MAX_TURNS);
	const maxTurns = Number.isSafeInteger(maxTurnsRaw) && maxTurnsRaw > 0 ? maxTurnsRaw : 0;
	let turnCount = 0;
	let stopHookActive = false;
	let maxTurnsStopped = false;
	// Rigor mode: what this run did, for the completion gate. Reset at every run start.
	let rigorOn = false;
	let rigorNudges = 0;
	let rigorRun: RigorRunState = { tools: [] };

	pi.on("before_agent_start", (event) => {
		turnCount = 0;
		stopHookActive = false;
		rigorNudges = 0;
		rigorRun = { tools: [] };
		maxTurnsStopped = false;
		const options = event?.systemPromptOptions;
		if (!testingConnection && options) {
			if (options.customPrompt) {
				// Pi omits its standard rules section when SYSTEM.md replaces the preamble.
				options.sections.desktop_coding_discipline = CODING_DISCIPLINE_GUIDELINES.map((rule) => `- ${rule}`).join("\n");
			} else {
				const list = options.promptGuidelines;
				for (const rule of CODING_DISCIPLINE_GUIDELINES) {
					if (!list.includes(rule)) list.push(rule);
				}
			}
		}
	});
	pi.on("turn_start", () => {
		turnCount++;
	});
	pi.on("turn_end", async (event, ctx) => {
		if (maxTurns > 0 && turnCount >= maxTurns) {
			// `continue:false` alone does not end a run that still has tool results to answer:
			// the loop would make one more model request. Abort the run instead, after the host
			// has recorded that this stop is the limit (a completed, partial result) rather than
			// a cancellation. SubagentStop hooks cannot extend the run past maxTurns.
			// The aborted request's own turn_end must not repeat the notice.
			if (maxTurnsStopped) return;
			const pendingWork = Boolean(event?.toolResults?.length) || Boolean(ctx?.hasPendingMessages?.());
			if (pendingWork) {
				maxTurnsStopped = true;
				await callHost("/hook", { phase: "max_turns", toolCallId: `max-turns-${Date.now()}` }).catch(() => undefined);
				ctx?.abort?.();
			}
			return {
				continue: false,
				entries: [
					{
						type: "custom_message",
						customType: "desktop_max_turns",
						content: `已达到子 Agent 最大轮次上限 (${maxTurns})。`,
						display: true,
					},
				],
			};
		}
	});
	const spending = registerSpendingGuard(pi, {
		child: isChild,
		ephemeral: testingConnection,
		connectionTest,
		target: provider => connections[provider as Provider]?.balance,
		physicalModel: turnRouter.physical,
	});
	if (!testingConnection) registerProviderMetrics(pi);
	const supportsEscalation = !testingConnection && !isChild;
	const escalationFile = supportsEscalation ? process.env.PI_DESKTOP_ESCALATION_FILE : undefined;
	const escalations = supportsEscalation ? escalationModels(process.env.PI_DESKTOP_ESCALATION_MODEL) : [];
	const fallback = testingConnection ? undefined : parseFallbackModel(process.env.PI_DESKTOP_FALLBACK_MODEL);
	const codingTierFile = process.env.PI_DESKTOP_CODING_TIER_FILE;
	type ActiveModel = NonNullable<ExtensionContext["model"]>;
	let temporaryModel: { origin: ActiveModel; target: ActiveModel; thinking: ReturnType<ExtensionAPI["getThinkingLevel"]> | undefined } | undefined;
	const sameModel = (a: { provider: string; id: string } | undefined, b: { provider: string; id: string }) =>
		a?.provider === b.provider && a.id === b.id;
	const switchTemporarily = async (current: ActiveModel, target: ActiveModel) => {
		const prior = temporaryModel ?? { origin: current, target, thinking: pi.getThinkingLevel?.() };
		if (!await pi.setModel(target).catch(() => false)) return false;
		temporaryModel = { ...prior, target };
		return true;
	};
	registerCodingTier(pi, codingTierFile, async (controller, ctx) => {
		const current = ctx.model;
		if (!current) return;
		const ref = controller.model;
		if (ref?.provider === CODEX_CONTROLLER)
			pi.registerProvider(CODEX_CONTROLLER, nativeControllerProvider(ref.id, controller.nativeEffort, callHost));
		if (ref && !sameModel(current, ref)) {
			const target = ctx.modelRegistry.find(ref.provider, ref.id);
			if (!target || !await switchTemporarily(current, target)) {
				ctx.ui.notify(`无法启动指定主控 ${ref.id}，本轮已停止。`, "error");
				ctx.abort();
				return;
			}
		}
		const level = controller.thinkingLevel;
		const thinking = pi.getThinkingLevel();
		if (level && level !== thinking) {
			temporaryModel ??= { origin: current, target: current, thinking };
			pi.setThinkingLevel(level);
			if (pi.getThinkingLevel() !== level) {
				ctx.ui.notify(`主控无法使用 ${level} 思考强度，本轮已停止。`, "error");
				ctx.abort();
			}
		}
	}, supportsEscalation ? (routes, prompt, images, ctx) =>
		turnRouter.activate(routes, prompt, images, ctx, switchTemporarily) : undefined, (enabled) => { rigorOn = enabled; });
	if (fallback || escalationFile || escalations.length || codingTierFile) {
		pi.on("agent_settled", async (_event, ctx) => {
			const prior = temporaryModel;
			temporaryModel = undefined;
			if (!prior || !sameModel(ctx.model, prior.target)) {
				turnRouter.clear();
				return;
			}
			const origin = ctx.modelRegistry.find(prior.origin.provider, prior.origin.id);
			if (origin && (sameModel(ctx.model, origin) || await pi.setModel(origin).catch(() => false))) {
				if (prior.thinking !== undefined) pi.setThinkingLevel(prior.thinking);
				if (prior.target.provider === CODEX_CONTROLLER && origin.provider !== CODEX_CONTROLLER) pi.unregisterProvider(CODEX_CONTROLLER);
				turnRouter.clear();
			}
		});
	}
	if (escalationFile || escalations.length) {
		let editedThisRun = false;
		let escalatedThisRun = false;
		let consecutiveVerifyFailures = 0;
		let lastVerifyFailureSummary = "";
		const verificationShells = new Set<string>();
		const recordVerification = (failed: boolean, summary = "") => {
			if (!editedThisRun) return;
			consecutiveVerifyFailures = failed ? consecutiveVerifyFailures + 1 : 0;
			lastVerifyFailureSummary = failed ? summary : "";
		};
		const completeShell = (details: unknown) => {
			if (!details || typeof details !== "object" || !("shell_id" in details) ||
				typeof details.shell_id !== "string" || !("status" in details) || details.status === "running" ||
				!verificationShells.delete(details.shell_id)) return;
			if (("exit_code" in details) && verificationExit(details.exit_code) &&
				(details.status === "completed" || details.status === "failed")) {
				// Only a confirmed verification may reset or advance escalation.
				if (!executionConflict(details, details.exit_code) && (details.status === "failed") === (details.exit_code !== 0))
					recordVerification(details.exit_code !== 0, `后台验证命令退出码 ${details.exit_code}`);
			}
			return true;
		};
		const tryEscalation = async (ctx: ExtensionContext) => {
			if (escalatedThisRun || !editedThisRun || consecutiveVerifyFailures < 2 ||
				(maxTurns > 0 && turnCount >= maxTurns) || ctx.signal?.aborted) return;
			const current = turnRouter.physical(ctx.model);
			if (!current || current.provider === CHATGPT_PROVIDER) return;
			const configured = escalationFile ? escalationModels(await readFile(escalationFile, "utf8").catch(() => "")) : escalations;
			if (ctx.signal?.aborted) return;
			for (const ref of configured) {
				if (sameModel(current, ref) || sameModel(temporaryModel?.origin, ref)) continue;
				const target = ctx.modelRegistry.find(ref.provider, ref.id);
				if (!target || !await switchTemporarily(current, target)) continue;
				escalatedThisRun = true;
				const notice = `连续 ${consecutiveVerifyFailures} 次代码验证未通过，已临时从 ${current.name || current.id} 升档至 ${target.name || target.id} 协助根因诊断与修复。`;
				ctx.ui?.notify?.(notice, "info");
				const detail = lastVerifyFailureSummary ? `\n最近一次验证摘要：${lastVerifyFailureSummary}` : "";
				consecutiveVerifyFailures = 0;
				lastVerifyFailureSummary = "";
				return {
					customType: ESCALATION_MESSAGE_TYPE,
					content: `${notice}${detail}\n请先审视根因与调用链（避免重复同一无效补丁），给出最小精确修复并重新运行验证。`,
					display: true,
				};
			}
		};
		pi.on("before_agent_start", async (event, ctx) => {
			escalatedThisRun = false;
			if (event.messageType === "custom" && event.message.customType === "desktop_shell_event" &&
				completeShell(event.message.details)) {
				// A managed command may finish after the run that started it. The existing
				// completion notification wakes the agent, so reuse that request.
				const message = await tryEscalation(ctx);
				if (message) return { message };
				return;
			}
			editedThisRun = false;
			consecutiveVerifyFailures = 0;
			lastVerifyFailureSummary = "";
			verificationShells.clear();
		});
		pi.on("tool_result", (event) => {
			if (event.toolName === "BashOutput" && !event.isError) {
				completeShell(event.details);
				return;
			}
			if (!editedThisRun || event.toolName !== "bash" || !isVerificationBashCommand(event.input.command)) return;
			const result = event.structuredContent;
			if (!result || typeof result !== "object") return;
			if ("background" in result && result.background === true &&
				"shell_id" in result && typeof result.shell_id === "string") {
				verificationShells.add(result.shell_id);
			} else if ("exit_code" in result && verificationExit(result.exit_code) && !executionConflict(event.details, result.exit_code)) {
				recordVerification(result.exit_code !== 0, textFromBlocks(event.content).trim().split("\n").slice(-3).join(" / ").slice(0, 260));
			}
		});
		pi.on("message_end", ({ message }) => {
			// All extension result handlers have run by this point, including the one
			// that appends write-time language diagnostics.
			if (message.role !== "toolResult" || message.isError || !verificationWrites.has(message.toolName)) return;
			editedThisRun = true;
			const result = (message.details as { desktopLspVerification?: { failed: boolean; summary?: string } } | undefined)?.desktopLspVerification;
			if (typeof result?.failed === "boolean") recordVerification(result.failed, result.summary);
		});
		pi.on("turn_end", async (event, ctx) => {
			if (event.outcome !== "completed") return;
			const message = await tryEscalation(ctx);
			if (!message) return;
			return { continue: true, entries: [...event.entries, { type: "custom_message", ...message }] };
		});
	}
	if (fallback) {
		let fallbackUsed = false;
		let lastError: string | undefined;
		// One automatic fallback per prompt (user message, wakeup or other run start).
		pi.on("before_agent_start", () => {
			fallbackUsed = false;
			lastError = undefined;
		});
		pi.on("message_end", (event) => {
			const message = event.message as { role?: string; stopReason?: string; errorMessage?: string };
			if (message.role !== "assistant") return;
			lastError = message.stopReason === "error" ? (message.errorMessage ?? "") : undefined;
		});
		// Pi reaches this boundary only after its own retries are exhausted and the run was not
		// aborted; cost-cap and balance-floor stops abort the run, so they never get here.
		pi.on("agent_before_settle", async (event, ctx) => {
			if (event.outcome !== "error" || fallbackUsed || lastError === undefined) return;
			if (maxTurns > 0 && turnCount >= maxTurns) return;
			const reason = fallbackReason(lastError);
			if (!reason) return;
			const current = turnRouter.physical(ctx.model);
			if (!current || current.provider === CHATGPT_PROVIDER || (current.provider === fallback.provider && current.id === fallback.id)) return;
			const recent = event.context.contextMessages.slice(-4) as Array<{ role?: string; customType?: string }>;
			if (recent.some((m) => m.role === "custom" && (m.customType === "desktop_max_cost" || m.customType === "desktop_min_balance")))
				return;
			fallbackUsed = true;
			const target = ctx.modelRegistry.find(fallback.provider, fallback.id);
			const switched = target ? await switchTemporarily(current, target) : false;
			const primary = current.name || current.id;
			if (!target || !switched) {
				ctx.ui.notify(`主模型 ${primary} 暂不可用（${reason}），但备用模型 ${fallback.id} 当前不可用，未自动切换。`, "warning");
				return;
			}
			const notice = `主模型 ${primary} 暂不可用（${reason}），已切换到备用模型 ${target.name || target.id} 继续。`;
			ctx.ui.notify(notice, "warning");
			lastError = undefined;
			return {
				continue: true,
				entries: [
					...event.entries,
					{
						type: "custom_message",
						customType: FALLBACK_MESSAGE_TYPE,
						content: `${notice}\n请从中断处继续完成上一个任务。`,
						display: true,
					},
				],
			};
		});
	}
	registerSummaryRequests(pi, spending, testingConnection, async event => {
		const hook = await callHost(
			"/hook",
			{
				phase: "compact",
				toolCallId: `compact-${Date.now()}`,
				trigger: event.reason === "manual" ? "manual" : "auto",
				...(event.customInstructions ? { customInstructions: event.customInstructions } : {}),
			},
			event.signal,
		).catch(() => undefined);
		return !hook?.blocked;
	});
	pi.on("agent_before_settle", async (event) => {
		if (testingConnection || event.outcome !== "completed") return;
		if (maxTurns > 0 && turnCount >= maxTurns) return;
		const lastAssistant = [...event.context.contextMessages].reverse().find((msg) => msg.role === "assistant");
		const lastAssistantMessage = lastAssistant ? textFromBlocks(lastAssistant.content).slice(0, 16384) : undefined;
		const hook = await callHost("/hook", {
			phase: "stop",
			toolCallId: `stop-${Date.now()}`,
			stopHookActive,
			...(lastAssistantMessage ? { lastAssistantMessage } : {}),
		}).catch(() => undefined);
		if (hook?.blocked && !stopHookActive && event.context.canContinue) {
			stopHookActive = true;
			const reason = typeof hook.reason === "string" && hook.reason.trim() ? hook.reason.trim() : "Stop Hook 要求补充完成后再结束。";
			return {
				continue: true,
				entries: [
					{
						type: "custom_message",
						customType: "hook_stop_feedback",
						content: `[Hook Stop Blocked] ${reason}`,
						display: true,
					},
				],
			};
		}
		// The note below is appended as a user turn, which is what lets the run continue; the
		// pre-append canContinue only describes the context before it.
		if (rigorOn && !isChild && rigorNudges < RIGOR_MAX_NUDGES) {
			const reason = rigorGate(rigorRun, lastAssistantMessage);
			if (reason) {
				rigorNudges++;
				return {
					continue: true,
					entries: [
						{
							type: "custom_message",
							customType: "desktop_rigor_gate",
							content: `[严谨模式] 结束前的验收未通过（第 ${rigorNudges}/${RIGOR_MAX_NUDGES} 次补充）：\n${reason}`,
							display: true,
						},
					],
				};
			}
		}
	});
	pi.on("tool_call", async (event, ctx) => {
		try {
			const worker = process.env.PI_DESKTOP_MODEL_WORKER;
			if (worker) {
				const allowed = worker === "write" ? piWorkerWriteTools : worker === "read" ? piWorkerReadTools : [];
				if (!allowed.includes(event.toolName)) return {block:true,reason:"此工具未向该角色开放。"};
				if (!await ctx.ui.confirm(event.toolName, JSON.stringify({toolName:event.toolName,input:event.input}), { signal: ctx.signal }) || ctx.signal?.aborted) return {block:true,reason:"宿主未批准此操作。"};
			}
			if (forkChild && (event.toolName === "Agent" || event.toolName === "SendMessage" || event.toolName === "AgentSend")) {
				return { block: true, reason: "Forked agents cannot fork or spawn agents" };
			}
			if (maxTurns > 0 && turnCount > maxTurns) {
				return { block: true, reason: `已达到子 Agent 最大轮次上限 (${maxTurns})，停止执行工具。`, terminate: true };
			}
			const policy = await loadRuntimePermissionPolicy();
			const hostRequest = () => event.toolName === "bash" ? (event.input as Record<string, unknown>).outside_sandbox_reason : undefined;
			const requestedReason = hostRequest();
			let decision = await evaluatePermission(policy, event);
			if (decision.action === "deny") return { block: true, reason: decision.reason };
			const statusOnlyTurn = () => {
				const lastUser = ctx.sessionManager?.getBranch?.().findLast((entry) => entry.type === "message" && entry.message.role === "user");
				if (lastUser?.type !== "message" || lastUser.message.role !== "user") return false;
				const content = lastUser.message.content;
				if (typeof content === "string") return isStatusOnlyRequest(content);
				return isStatusOnlyRequest(content.flatMap((item) =>
					item.type === "text" && !isDesktopWorkspaceContext(item.text) ? [item.text] : []).join("\n"));
			};
			const statusBlockReason = "本轮仅查询状态，不能执行远端写操作。";
			if (decision.remoteMutation && statusOnlyTurn()) return { block: true, reason: statusBlockReason };
			let effectiveAction = decision.action;
			let confirmReason = decision.reason;
			if (!testingConnection) {
				const hook = await callHost("/hook", {
					phase: "pre",
					toolName: event.toolName,
					toolCallId: event.toolCallId,
					toolInput: (event.input ?? {}) as Record<string, unknown>,
				}).catch(() => undefined);
				if (hook?.blocked || hook?.permissionDecision === "deny") {
					return { block: true, reason: typeof hook.reason === "string" ? hook.reason : "PreToolUse Hook 阻止了此工具执行。" };
				}
				if (hook?.updatedInput && typeof hook.updatedInput === "object" && !Array.isArray(hook.updatedInput)) {
					applyUpdatedInput(event.input as Record<string, unknown>, hook.updatedInput as Record<string, unknown>);
					decision = await evaluatePermission(policy, event);
					if (decision.action === "deny") return { block: true, reason: decision.reason };
					if (decision.remoteMutation && statusOnlyTurn()) return { block: true, reason: statusBlockReason };
					effectiveAction = decision.action;
					confirmReason = decision.reason;
				}
				if (hook?.permissionDecision === "allow" && effectiveAction === "ask" && !decision.ruleId && !decision.remoteMutation) {
					effectiveAction = "allow";
				} else if (hook?.permissionDecision === "ask" && effectiveAction === "allow") {
					effectiveAction = "ask";
					confirmReason = typeof hook.reason === "string" ? hook.reason : "PreToolUse Hook 要求人工确认。";
				}
			}
			if (effectiveAction === "ask") {
				if (!testingConnection) {
					const permHook = await callHost("/hook", {
						phase: "permission",
						toolName: event.toolName,
						toolCallId: event.toolCallId,
						toolInput: (event.input ?? {}) as Record<string, unknown>,
					}).catch(() => undefined);
					if (permHook?.blocked || permHook?.permissionDecision === "deny") {
						return { block: true, reason: typeof permHook.reason === "string" ? permHook.reason : "PermissionRequest Hook 拒绝了此操作。" };
					}
					if (permHook?.updatedInput && typeof permHook.updatedInput === "object" && !Array.isArray(permHook.updatedInput)) {
						applyUpdatedInput(event.input as Record<string, unknown>, permHook.updatedInput as Record<string, unknown>);
						decision = await evaluatePermission(await loadRuntimePermissionPolicy(), event);
						if (decision.action === "deny") return { block: true, reason: decision.reason };
						if (decision.remoteMutation && statusOnlyTurn()) return { block: true, reason: statusBlockReason };
						if (decision.remoteMutation) confirmReason = decision.reason;
					}
					if (permHook?.permissionDecision === "allow" && !decision.remoteMutation) {
						const recheck = await evaluatePermission(await loadRuntimePermissionPolicy(), event);
						if (recheck.action === "deny") return { block: true, reason: recheck.reason };
						if (recheck.remoteMutation) {
							if (statusOnlyTurn()) return { block: true, reason: statusBlockReason };
							decision = recheck;
							confirmReason = recheck.reason;
						} else effectiveAction = "allow";
					}
				}
			}
			// A hook or an allow rule can never grant host execution. Only an explicit
			// foreground request, followed by a fresh human decision, can omit Seatbelt.
			const sandboxProfile = process.env.PI_DESKTOP_SANDBOX_PROFILE;
			const outside = requestedReason !== undefined;
			let approvedOutside = false;
			if (hostRequest() !== requestedReason)
				return { block: true, reason: "Hook 不可更改命令的沙箱授权请求。" };
			const approvedCommand = event.toolName === "bash" ? event.input.command : undefined;
			const checkHostRequest = (current: RuntimePermissionPolicy) => {
				const background = (event.input as Record<string, unknown>).run_in_background;
				if (worker || testingConnection || isChild || forkChild || !current.sandbox || !sandboxProfile ||
					process.env.PI_DESKTOP_HOST_APPROVAL !== "1" || event.parentToolCallId || (background !== undefined && background !== false))
					return "仅已信任项目的主会话可申请前台单次授权，离线模式不允许在沙箱外执行。";
				if (current.dontAsk) return "dontAsk 模式禁止沙箱外执行。";
				const settings = pi.getSettings();
				if (settings.shellCommandPrefix || settings.shellPath)
					return "自定义 Shell 或命令前缀时不能申请沙箱外执行。";
				if (event.toolName !== "bash" || event.input.command !== approvedCommand || hostRequest() !== requestedReason)
					return "命令或权限已变更，请重新发起本次授权。";
				if (typeof requestedReason !== "string" || !requestedReason.trim() || requestedReason.length > 180 ||
					typeof approvedCommand !== "string" || approvedCommand.length > 4096 ||
					/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(requestedReason + approvedCommand) || !isDirectHostCommand(approvedCommand))
					return "沙箱外执行需要简短原因和一条使用绝对路径的前台命令，不接受包装器、重定向、管道或动态展开。";
			};
			if (outside) {
				const reason = checkHostRequest(policy);
				if (reason) return { block: true, reason };
				confirmReason = "此命令可读写项目外的文件并访问网络。模型申请理由为" + requestedReason +
					(decision.remoteMutation ? "。此命令还会修改远端状态。" : "");
				effectiveAction = "ask";
			}
			// dontAsk never opens an approval dialog, including prompts a hook asked for.
			if (effectiveAction === "ask" && policy.dontAsk)
				return { block: true, reason: `dontAsk 模式自动拒绝未预授权的操作：${confirmReason}` };
			const localRules = await fileWriteRuleFeedback(policy, event.toolName, decision.targets);
			if (localRules) return localRules;
			if (effectiveAction === "ask" && !worker) {
				const allowed = await ctx.ui.confirm(
					`允许执行 ${event.toolName}${outside ? "（沙箱外，仅本次）" : decision.remoteMutation ? "（远端写入，仅本次）" : ""}？`,
					`${confirmReason}\n\n${JSON.stringify(event.input, null, 2)}`,
					{ signal: ctx.signal },
				);
				if (ctx.signal?.aborted || allowed !== true) return { block: true, reason: "用户未批准此操作。" };
				// An approval dialog can stay open while the host revokes this tool or adds a deny rule.
				const latestPolicy = await loadRuntimePermissionPolicy();
				const latest = await evaluatePermission(latestPolicy, event);
				if (latest.action === "deny") return { block: true, reason: latest.reason };
				if (latest.remoteMutation && statusOnlyTurn()) return { block: true, reason: statusBlockReason };
				const latestRules = await fileWriteRuleFeedback(latestPolicy, event.toolName, latest.targets);
				if (latestRules) return latestRules;
				if (outside) {
					const reason = checkHostRequest(latestPolicy);
					if (reason) return { block: true, reason };
					approvedOutside = true;
				}
			}
			if (ctx?.signal?.aborted) return { block: true, reason: "任务已取消。" };
			// A Codemode script can dispatch billed models.* calls after a long approval.
			// Pi exposes one boundary per script and one aggregate model receipt at its end.
			if (event.toolName === "codemode") {
				const stop = await spending(ctx, "request");
				if (stop) return { block: true, reason: stop.content };
			}
			// Apply after PreToolUse / PermissionRequest have supplied their final inputs.
			preserveLiteralToolPath(event.toolName, event.input as Record<string, unknown>);
			if (sandboxProfile && !approvedOutside && event.toolName === "bash" && typeof (event.input as { command?: unknown })?.command === "string") {
				const bashInput = event.input as { command: string };
				bashInput.command = `/usr/bin/sandbox-exec -f ${shellQuote(sandboxProfile)} /bin/sh -c ${shellQuote(bashInput.command)}`;
			}
		} catch (error) {
			return { block: true, reason: `无法验证工具权限：${error instanceof Error ? error.message : String(error)}` };
		}
	});
	pi.on("tool_result", (event) => {
		if (!rigorOn) return;
		const input = (event.input ?? {}) as Record<string, unknown>;
		const structured = event.structuredContent as { exit_code?: unknown } | undefined;
		const exit = typeof structured?.exit_code === "number" ? structured.exit_code
			: typeof (event.details as { exitCode?: unknown } | undefined)?.exitCode === "number" ? (event.details as { exitCode: number }).exitCode : undefined;
		rigorRun.tools.push({
			toolName: event.toolName,
			isError: Boolean(event.isError),
			...(exit !== undefined ? { exitCode: exit } : event.toolName === "bash" && event.isError ? { exitCode: 1 } : event.toolName === "bash" && input.run_in_background !== true ? { exitCode: 0 } : {}),
			...(typeof input.command === "string" ? { command: input.command } : {}),
			...(input.run_in_background === true ? { background: true } : {}),
		});
		if (rigorRun.tools.length > 500) rigorRun.tools.splice(0, rigorRun.tools.length - 500);
		if (event.toolName === "TodoWrite" && !event.isError) {
			const todos = (event.details as { todos?: unknown } | undefined)?.todos;
			if (Array.isArray(todos)) rigorRun.todos = todos.filter((t): t is { content: string; status: string } =>
				Boolean(t) && typeof t.content === "string" && typeof t.status === "string");
		}
	});
	pi.on("tool_result", async (event) => {
		const bashExitCode = event.toolName === "bash" && event.structuredContent &&
			typeof event.structuredContent === "object" && "exit_code" in event.structuredContent
			? event.structuredContent.exit_code : undefined;
		let recorded: Pick<ToolResultEventResult, "details"> | undefined = typeof bashExitCode === "number" && Number.isInteger(bashExitCode)
			? { details: { ...(event.details && typeof event.details === "object" ? event.details : {}), exitCode: bashExitCode } }
			: undefined;
		if (process.env.PI_DESKTOP_READ_ONLY_CHILD === "1" && !event.isError && event.toolName === "read") {
			const path = observedWorkspaceReadPath(event.input.path, process.cwd());
			if (path) recorded = { details: { ...(event.details && typeof event.details === "object" ? event.details : {}), desktopReadPath: path } };
		}
		let pathRules = "";
		if (canonicalMemoryRoot && !event.isError && event.toolName === "read" && typeof event.input.path === "string") {
			const policy = await loadRuntimePermissionPolicy().catch(() => undefined);
			const decision = policy ? await evaluatePermission(policy, event).catch(() => undefined) : undefined;
			if (policy && decision && decision.action !== "deny" && decision.targets?.length) {
				const root = await canonicalMemoryRoot;
				const truncation = (event.details as { truncation?: unknown } | undefined)?.truncation;
				if ((event.input.offset === undefined || event.input.offset === 1) && event.input.limit === undefined && !truncation) {
					const path = observedWorkspaceReadPath(decision.targets[0], root);
					const text = textFromBlocks(event.content);
					if (path && text && deferredRuleReads.has(path)) readRuleCalls.set(event.toolCallId, { path, text });
				}
				pathRules = await scopedContext(policy, "", decision.targets).then(({ text }) => text, () => "");
			}
		}
		let redacted: typeof event.content | undefined;
		if (!event.isError && ["grep", "find", "ls"].includes(event.toolName)) {
			try {
				const policy = await loadRuntimePermissionPolicy();
				redacted = await redactSearchResult(policy, event.toolName, event.input, event.content);
				if ((policy.sandbox || redacted) && event.details && typeof event.details === "object" &&
					"truncation" in event.details && event.details.truncation && typeof event.details.truncation === "object") {
					const { content: _unfiltered, ...truncation } = event.details.truncation as Record<string, unknown>;
					recorded = { details: { ...event.details, truncation } };
				}
			} catch {
				return {
					content: [{ type: "text" as const, text: "无法确认搜索结果中的文件权限，已隐藏结果。" }],
					details: {},
					isError: true,
				};
			}
		}
		if (redacted) event = { ...event, content: redacted } as typeof event;
		if (!event.isError && ["TodoCreate", "TodoUpdate", "TodoGet", "TodoList"].includes(event.toolName)) {
			const details = event.details as { todo?: unknown; todos?: unknown } | undefined;
			if (event.toolName === "TodoList" && Array.isArray(details?.todos)) sharedTodoItems.clear();
			const items = Array.isArray(details?.todos) ? details.todos : [details?.todo];
			for (const item of items) {
				if (!item || typeof item !== "object") continue;
				const todo = item as { id?: unknown; subject?: unknown; status?: unknown };
				if (typeof todo.id === "string" && typeof todo.subject === "string" && typeof todo.status === "string")
					sharedTodoItems.set(todo.id, { content: todo.subject, status: todo.status });
			}
			checklist = "shared";
			callsSinceTodoUpdate = 0;
		} else if (event.toolName !== "TodoWrite" || event.isError) {
			callsSinceTodoUpdate++;
		}
		const postTodoReminder = !testingConnection && callsSinceTodoUpdate === 4
			? staleTodoReminder(checklist, checklist === "simple" ? activeTodoWriteItems : [...sharedTodoItems.values()])
			: undefined;
		const directoryHint = event.isError && event.toolName === "read" && /\bEISDIR\b/.test(textFromBlocks(event.content)) &&
			pi.getActiveTools().includes("ls") ? "Use ls with the same path to list this directory." : undefined;
		const additions = [pathRules, directoryHint, postTodoReminder].filter(Boolean).join("\n\n");
		const errorText = event.isError ? textFromBlocks(event.content).slice(0, 4000) : undefined;
		const hook = testingConnection ? undefined : await callHost("/hook", {
			phase: "post",
			toolName: event.toolName,
			toolCallId: event.toolCallId,
			toolInput: (event.input ?? {}) as Record<string, unknown>,
			toolResponse: { isError: event.isError, content: event.content },
			isError: event.isError,
			...(errorText !== undefined ? { error: errorText } : {}),
		}).catch(() => undefined);
		const blocked = Boolean(hook?.blocked && !event.isError);
		const hookText = blocked ? `\n\n[Hook Blocked] ${typeof hook?.reason === "string" ? hook.reason : "PostToolUse Hook 报告检查失败。"}` :
			!hook?.suppressOutput && typeof hook?.additionalContext === "string" && hook.additionalContext.trim()
				? `\n\n[Hook Context]\n${hook.additionalContext.trim()}` : undefined;
		// Nested code-mode results stay in the calling tool. Budget its final output instead.
		const archived = event.parentToolCallId || event.toolName === "ReadToolOutput" ? undefined :
			await outputBudget?.archive(event.toolName, event.content, event.details);
		if (!redacted && !additions && !hookText && !archived) return recorded;
		const content = [...(archived?.content ?? event.content)];
		if (additions) content.push({ type: "text", text: additions });
		if (hookText) content.push({ type: "text", text: hookText });
		const details = recorded?.details ?? event.details;
		return { ...recorded, content,
			...(archived?.reference ? { details: { ...(details && typeof details === "object" ? details : {}), desktopToolOutput: archived.reference } } : {}),
			...(blocked ? { isError: true } : {}),
		};
	});
}

async function redactSearchResult<T extends { type: string }>(
	policy: Awaited<ReturnType<typeof loadRuntimePermissionPolicy>> | undefined,
	toolName: string,
	input: unknown,
	blocks: T[],
): Promise<T[] | undefined> {
	if (!policy || !["grep", "find", "ls"].includes(toolName)) return;
	let removed = 0;
	const content: T[] = [];
	for (const block of blocks) {
		const text = (block as { text?: unknown }).text;
		if (block.type !== "text" || typeof text !== "string") {
			content.push(block);
			continue;
		}
		const result = await redactSearchOutput(policy, toolName, input, text);
		removed += result.removed;
		content.push({ ...block, text: result.text });
	}
	if (!removed) return;
	content.push({ type: "text", text: `\n[已按权限规则隐藏 ${removed} 条结果]` } as unknown as T);
	return content;
}

/**
 * Appends the desktop output style to the main conversation's system prompt.
 * The file is re-read every turn, so a style change applies on the next turn.
 * Delegated children never receive the file path.
 */
export const OUTPUT_STYLE_SECTION = "output_style";
/** The tier file is re-read each run, including a run started by an external task result. */
export function registerCodingTier(
	pi: Pick<ExtensionAPI, "on">,
	file: string | undefined,
	applyController?: (controller: NonNullable<CodingTierRuntimeConfig["controller"]>, ctx: ExtensionContext) => Promise<void>,
	applyRouter?: (routes: NonNullable<CodingTierRuntimeConfig["routes"]>, prompt: string, images: boolean, ctx: ExtensionContext) => Promise<void>,
	onRigor?: (enabled: boolean) => void,
): void {
	if (!file) return;
	pi.on("before_agent_start", async (event, ctx) => {
		const sections = event?.systemPromptOptions?.sections as Record<string, string> | undefined;
		const config = await readFile(file, "utf8")
			.then((text) => JSON.parse(text) as CodingTierRuntimeConfig)
			.catch(() => undefined);
		if (sections) {
			const text = typeof config?.prompt === "string" ? config.prompt.trim() : "";
			if (text) sections[CODING_TIER_SECTION] = text.slice(0, 16 * 1024);
			else delete sections[CODING_TIER_SECTION];
			if (config?.rigor === true) sections[RIGOR_SECTION] = RIGOR_PROMPT;
			else delete sections[RIGOR_SECTION];
		}
		onRigor?.(config?.rigor === true);
		if (config?.controller) await applyController?.(config.controller, ctx);
		else if (config?.routes && event.messageType === "user")
			await applyRouter?.(config.routes, event.prompt, Boolean(event.images?.length), ctx);
	});
}
export function registerOutputStyle(pi: Pick<ExtensionAPI, "on">, file: string | undefined): void {
	if (!file) return;
	pi.on("before_agent_start", async (event) => {
		// Write a named prompt section instead of returning `systemPrompt`: a returned prompt is
		// forced as opaque text for the whole run and drops sections added by later handlers.
		const sections = event?.systemPromptOptions?.sections as Record<string, string> | undefined;
		if (!sections) return;
		const style = (await readFile(file, "utf8").catch(() => "")).trim();
		if (style) sections[OUTPUT_STYLE_SECTION] = style.slice(0, 64 * 1024);
		else delete sections[OUTPUT_STYLE_SECTION];
	});
}
