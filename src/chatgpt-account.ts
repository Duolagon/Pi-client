import { execFile } from "node:child_process";
import { lstat, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { JsonLineProcess } from "./external-rpc.ts";
import { codexModelList } from "./external-codex.ts";
import { subscriptionCapabilities, subscriptionModels, type SubscriptionModel, type SubscriptionLimit, type SubscriptionStatus } from "./chatgpt-types.ts";

/** Pass only process essentials, Codex's configuration directory and network settings. */
export function subscriptionEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const allowed = /^(HOME|USER|LOGNAME|USERPROFILE|APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|COMSPEC|SHELL|TEMP|TMP|TMPDIR|LANG|LC_\w+|TZ|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|XDG_(CONFIG|DATA|RUNTIME)_HOME|XDG_RUNTIME_DIR)$/i;
	return Object.fromEntries(Object.entries(env).filter(([key]) => allowed.test(key)));
}

type Window = { usedPercent?: number; windowDurationMins?: number; resetsAt?: number };
type Limits = { ordinaryUsageAllowed?: boolean; rateLimits?: { primary?: Window; secondary?: Window } };

function usageWindows(limits: Limits): SubscriptionLimit[] {
	return [limits.rateLimits?.primary, limits.rateLimits?.secondary].flatMap(w => {
		if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent) || w.usedPercent < 0) return [];
		return [{ remaining: Math.max(0, 100 - w.usedPercent),
			minutes: Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins! > 0 ? w.windowDurationMins : undefined,
			resetsAt: Number.isSafeInteger(w.resetsAt) && w.resetsAt! > 0 && w.resetsAt! < 1e11 ? w.resetsAt! * 1000 : undefined }];
	});
}

// Codex versions that omit window sizes from model/list keep this information in
// their own catalog. Read only matching capacity fields, never add a cached model.
export async function resolveSubscriptionWindows(models: SubscriptionModel[], env: NodeJS.ProcessEnv) {
	if (!models.some(m => m.contextSource !== "catalog")) return models;
	const home = env.HOME || env.USERPROFILE;
	const dir = env.CODEX_HOME || (home && join(home, ".codex"));
	if (!dir || !isAbsolute(dir)) return models;
	const path = join(dir, "models_cache.json");
	const info = await lstat(path).catch(() => undefined);
	if (!info?.isFile() || info.size > 8 * 1024 * 1024) return models;
	const file = await open(path, "r").catch(() => undefined);
	if (!file) return models;
	try {
		const stat = await file.stat();
		if (stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size) return models;
		const data = JSON.parse(await file.readFile("utf8"));
		if (!Array.isArray(data?.models)) return models;
		const byId = new Map<string, Record<string, unknown>>();
		for (const row of data.models) {
			if (typeof row?.slug === "string" && !row.hidden) byId.set(row.slug, row);
		}
		return models.map(m => {
			const row = byId.get(m.id);
			if (!row || m.contextSource === "catalog") return m;
			const caps = subscriptionCapabilities(row, "cache");
			return caps.contextWindow ? { id: m.id, efforts: m.efforts, ...caps } : m;
		});
	} catch {
		return models;
	} finally {
		await file.close();
	}
}

// Codex owns authentication. Never return login URLs, emails, workspace IDs or raw provider errors to the renderer.
export async function subscriptionAccount(executable: string, environment: NodeJS.ProcessEnv,
	{ login, signal }: { login?: boolean; signal?: AbortSignal } = {}): Promise<SubscriptionStatus> {
	const env = subscriptionEnvironment(environment);
	const cwd = await mkdtemp(join(tmpdir(), "pi-chatgpt-"));
	let rpc: JsonLineProcess | undefined;
	const abort = () => { void rpc?.close(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		if (login) await promisify(execFile)(executable, ["login"], { cwd, env, timeout: 180000, signal, maxBuffer: 65536 });
		signal?.throwIfAborted();
		rpc = new JsonLineProcess({ executable, cwd, env, args: ["app-server", "--listen", "stdio://"],
			onNotification() {}, onRequest: async () => { throw new Error("仅查询订阅状态"); } });
		await rpc.request("initialize", { clientInfo: { name: "pi_desktop", version: "0.2.0" }, capabilities: {} }, 8000);
		await rpc.notify("initialized", {});
		const account = await rpc.request<{ account?: { type: string } | null }>("account/read", { refreshToken: false }, 5000);
		if (account.account?.type !== "chatgpt") return { state: account.account ? "apiKey" : "login", models: [] };
		const readLimits = () => rpc!.request<Limits>("account/rateLimits/read", {}, 5000).catch(() => undefined);
		const help = await promisify(execFile)(executable, ["exec", "--help"], { cwd, env, timeout: 5000 });
		if (!["--ignore-user-config", "--ignore-rules", "--ephemeral", "--output-schema"].every(flag => help.stdout.includes(flag)))
			return { state: "incompatible", models: [] };
		const [catalog, limits] = await Promise.all([codexModelList(rpc, "openai"),
			readLimits()]);
		const models = await resolveSubscriptionWindows(subscriptionModels(catalog.models), env);
		const preferred = catalog.models.find(m => m.isDefault && !m.hidden);
		return { state: models.length ? "ready" : "unavailable", models,
			preferred: models.find(m => m.id === (preferred?.model ?? preferred?.id))?.id ?? models[0]?.id,
			limits: limits && usageWindows(limits), blocked: limits?.ordinaryUsageAllowed === false };
	} catch {
		return { state: "unavailable", models: [] };
	} finally {
		signal?.removeEventListener("abort", abort);
		await rpc?.close().catch(() => {});
		await rm(cwd, { recursive: true, force: true });
	}
}

/** One on-demand account snapshot per desktop, shared by all sessions and workers. */
export class SubscriptionCache {
	private current?: { executable: string; expires: number; value: SubscriptionStatus };
	private pending?: { executable: string; task: Promise<SubscriptionStatus> };

	peek() {
		return this.current && this.current.expires > Date.now() ? this.current.value : undefined;
	}

	invalidate() {
		this.current = undefined;
		this.pending = undefined;
	}

	read(executable: string, load: () => Promise<SubscriptionStatus>, refresh = false) {
		if (!refresh && this.current?.executable === executable && this.current.expires > Date.now())
			return Promise.resolve(this.current.value);
		if (this.pending?.executable === executable) return this.pending.task;
		this.current = undefined;
		const task = load().then(result => {
			const value = { ...result, checkedAt: Date.now() };
			if (this.pending?.task === task) {
				const ttl = value.state === "ready" ? 300000 : 15000;
				this.current = { executable, expires: Date.now() + ttl, value };
			}
			return value;
		}).finally(() => { if (this.pending?.task === task) this.pending = undefined; });
		this.pending = { executable, task };
		return task;
	}
}
