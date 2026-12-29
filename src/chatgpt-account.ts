import { createHash } from "node:crypto";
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

type Window = { usedPercent: number; windowDurationMins?: number; resetsAt?: number };
type Bucket = { limitId: string; limitName?: string; primary?: Window; secondary?: Window };
type Limits = { ordinaryUsageAllowed?: boolean | null; accountId?: string | null; rateLimits?: unknown; rateLimitsByLimitId?: unknown };
type Snapshot = { identity?: string; buckets: Map<string, Bucket>; allowed?: boolean };
// Keep identity, bucket IDs and window roles internal. No raw provider response is stored in application state.
const snapshots = new WeakMap<SubscriptionStatus, Snapshot>();

function windowValue(raw: unknown): Window | undefined {
	const w = raw as Partial<Window> | null;
	if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent) || w.usedPercent < 0) return;
	return {
		usedPercent: Math.min(100, w.usedPercent),
		...(Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins! > 0 && w.windowDurationMins! < 1e7
			? { windowDurationMins: w.windowDurationMins } : {}),
		...(Number.isSafeInteger(w.resetsAt) && w.resetsAt! > 0 && w.resetsAt! < 1e11 ? { resetsAt: w.resetsAt } : {}),
	};
}

function bucketValue(raw: unknown, key?: string): Bucket | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
	const data = raw as Partial<Bucket>;
	const id = data.limitId ?? key ?? "codex";
	if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(id) || (key !== undefined && id !== key)) return;
	const primary = windowValue(data.primary), secondary = windowValue(data.secondary);
	if (!primary && !secondary) return;
	const name = typeof data.limitName === "string" && /^[\p{L}\p{N} _.:()+-]{1,80}$/u.test(data.limitName) ? data.limitName.trim() : "";
	return { limitId: id, ...(name ? { limitName: name } : {}), ...(primary ? { primary } : {}), ...(secondary ? { secondary } : {}) };
}

/** Only this subset of account/rateLimits/updated is safe to forward from a worker. */
export function sanitizeRateLimitUpdate(params: unknown) {
	const rateLimits = bucketValue((params as Limits | undefined)?.rateLimits);
	if (rateLimits) return { rateLimits };
}

function mergeBucket(buckets: Map<string, Bucket>, next?: Bucket) {
	if (!next) return;
	const prev = buckets.get(next.limitId);
	if (!prev && buckets.size >= 32 && next.limitId !== "codex") return;
	// Rolling updates can omit one window or its duration/reset. A change of
	// duration identifies a different window, so don't carry its old reset over.
	const row = { ...prev, ...next };
	for (const key of ["primary", "secondary"] as const) {
		const before = prev?.[key], after = next[key];
		if (before && after && (!after.windowDurationMins || after.windowDurationMins === before.windowDurationMins))
			row[key] = { ...before, ...after };
	}
	buckets.set(next.limitId, row);
}

function usageWindows(buckets: Map<string, Bucket>): SubscriptionLimit[] {
	const rows: SubscriptionLimit[] = [];
	const main = buckets.get("codex");
	const append = (b: Bucket) => {
		const bucket = b.limitName ?? (b.limitId === "codex" ? undefined : b.limitId);
		for (const w of [b.primary, b.secondary]) if (w) rows.push({
			...(bucket ? { bucket } : {}), remaining: 100 - w.usedPercent, minutes: w.windowDurationMins,
			resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined,
		});
	};
	if (main) append(main);
	for (const b of buckets.values()) if (b !== main) append(b);
	return rows;
}

function quotaSnapshot(limits: Limits | undefined, account: { email?: string; workspaceName?: string }, updates: Map<string, Bucket>): Snapshot {
	const buckets = new Map<string, Bucket>();
	mergeBucket(buckets, bucketValue(limits?.rateLimits));
	const map = limits?.rateLimitsByLimitId;
	if (map && typeof map === "object" && !Array.isArray(map)) {
		for (const [key, raw] of Object.entries(map)) mergeBucket(buckets, bucketValue(raw, key));
	}
	for (const update of updates.values()) mergeBucket(buckets, update);
	const id = typeof limits?.accountId === "string" && limits.accountId ? ["account", limits.accountId] :
		typeof account.email === "string" && account.email ? ["login", account.email, account.workspaceName] : undefined;
	return { buckets, identity: id && createHash("sha256").update(JSON.stringify(id)).digest("hex"),
		allowed: typeof limits?.ordinaryUsageAllowed === "boolean" ? limits.ordinaryUsageAllowed : undefined };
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
	const updates = new Map<string, Bucket>();
	const abort = () => { void rpc?.close(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		if (login) await promisify(execFile)(executable, ["login"], { cwd, env, timeout: 180000, signal, maxBuffer: 65536 });
		signal?.throwIfAborted();
		rpc = new JsonLineProcess({ executable, cwd, env, args: ["app-server", "--listen", "stdio://"],
			onNotification(method, params) {
				if (method === "account/rateLimits/updated") mergeBucket(updates, sanitizeRateLimitUpdate(params)?.rateLimits);
			}, onRequest: async () => { throw new Error("仅查询订阅状态"); } });
		await rpc.request("initialize", { clientInfo: { name: "pi_desktop", version: "0.2.0" }, capabilities: {} }, 8000);
		await rpc.notify("initialized", {});
		const account = await rpc.request<{ account?: { type: string; email?: string; workspaceName?: string } | null }>("account/read", { refreshToken: false }, 5000);
		if (account.account?.type !== "chatgpt") return { state: account.account ? "apiKey" : "login", models: [] };
		const readLimits = () => rpc!.request<Limits>("account/rateLimits/read", {}, 5000).catch(() => undefined);
		const help = await promisify(execFile)(executable, ["exec", "--help"], { cwd, env, timeout: 5000 });
		if (!["--ignore-user-config", "--ignore-rules", "--ephemeral", "--output-schema"].every(flag => help.stdout.includes(flag)))
			return { state: "incompatible", models: [] };
		updates.clear();
		const [catalog, limits] = await Promise.all([codexModelList(rpc, "openai"),
			readLimits()]);
		const models = await resolveSubscriptionWindows(subscriptionModels(catalog.models), env);
		const preferred = catalog.models.find(m => m.isDefault && !m.hidden);
		const snapshot = quotaSnapshot(limits, account.account, updates);
		const status: SubscriptionStatus = { state: models.length ? "ready" : "unavailable", models,
			preferred: models.find(m => m.id === (preferred?.model ?? preferred?.id))?.id ?? models[0]?.id,
			limits: limits || snapshot.buckets.size ? usageWindows(snapshot.buckets) : undefined, blocked: snapshot.allowed === false };
		snapshots.set(status, snapshot);
		return status;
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
	private current?: { executable: string; expires: number; value: SubscriptionStatus; snapshot?: Snapshot };
	private pending?: { executable: string; task: Promise<SubscriptionStatus> };

	peek() {
		return this.current && this.current.expires > Date.now() ? this.current.value : undefined;
	}

	invalidate() {
		this.current = undefined;
		this.pending = undefined;
	}

	/** Sparse notifications are usage data only. They never grant permission,
	 * extend the five-minute account TTL or resurrect an invalidated session. */
	updateRateLimits(params: unknown, expected?: SubscriptionStatus) {
		const current = this.current;
		const update = sanitizeRateLimitUpdate(params);
		if (!current?.snapshot || !update || !this.peek() || current.value.state !== "ready" ||
			(expected && snapshots.get(expected) !== current.snapshot)) return;
		mergeBucket(current.snapshot.buckets, update.rateLimits);
		current.value = { ...current.value, limits: usageWindows(current.snapshot.buckets), checkedAt: Date.now() };
		snapshots.set(current.value, current.snapshot);
		return current.value;
	}

	read(executable: string, load: () => Promise<SubscriptionStatus>, refresh = false) {
		if (!refresh && this.current?.executable === executable && this.current.expires > Date.now())
			return Promise.resolve(this.current.value);
		if (this.pending?.executable === executable) return this.pending.task;
		const previous = this.current?.executable === executable ? this.current : undefined;
		this.current = undefined;
		const task = load().then(result => {
			const value = { ...result, checkedAt: Date.now() };
			const snapshot = snapshots.get(result);
			if (snapshot) {
				// Null is unknown, never evidence that the same blocked account recovered.
				if (snapshot.allowed === undefined && snapshot.identity && snapshot.identity === previous?.snapshot?.identity)
					value.blocked = previous.value.blocked;
				snapshots.set(value, snapshot);
			}
			if (this.pending?.task === task) {
				const ttl = value.state === "ready" ? 300000 : 15000;
				this.current = { executable, expires: Date.now() + ttl, value, snapshot };
			}
			return value;
		}).finally(() => { if (this.pending?.task === task) this.pending = undefined; });
		this.pending = { executable, task };
		return task;
	}
}
