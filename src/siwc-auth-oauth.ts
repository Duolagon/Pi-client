import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalJWKSet, jwtVerify } from "jose";
import type { SiwcAuthOptions, SiwcModel } from "./siwc-auth.ts";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const dynamic = "dynamic_agent_client";
const direct = "chatgpt.tokens.use.direct";
const scope = "openid profile email offline_access resource.invoke " + direct;
const random = () => randomBytes(32).toString("base64url");

export type TokenSet = {
	access: string; refresh?: string; idToken: string; expiresAt: number; scopes: string[];
};
export type Registration = {
	id: string; clientId: string; subject: string; email?: string; tokens?: TokenSet; models: SiwcModel[];
};
export class AuthError extends Error { override name = "AuthError"; }
export class InvalidGrant extends AuthError {}
export const canInvoke = (tokens: TokenSet) => tokens.scopes.includes(direct) && tokens.scopes.includes("resource.invoke");

export function checkSignal(signal: AbortSignal) {
	if (signal.aborted) throw new AuthError(signal.reason?.name === "TimeoutError" ? "ChatGPT 授权操作超时，请重试。" : "已取消 ChatGPT 授权操作。");
}

type Grant = { code: string; clientId: string; redirect: string; nonce: string; verifier: string };

// Never accept callback URLs, token endpoints, or browser destinations from IPC.
async function authorize(open: SiwcAuthOptions["openExternal"], host: string, account: Pick<Registration, "clientId" | "tokens"> | undefined,
	signal: AbortSignal): Promise<Grant> {
	checkSignal(signal);
	const state = random(), nonce = random(), verifier = random();
	const server = createServer({ maxHeaderSize: 32 * 1024 });
	let redirect = "";
	let finished = false;
	let resolve!: (grant: Grant) => void, reject!: (error: Error) => void;
	const result = new Promise<Grant>((ok, fail) => { resolve = ok; reject = fail; });
	const cancel = () => reject(new AuthError("已取消 ChatGPT 登录。"));
	signal.addEventListener("abort", cancel, { once: true });
	server.on("error", () => reject(new AuthError("无法启动本机 ChatGPT 登录回调。")));
	server.on("request", (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("Content-Type", "text/plain; charset=utf-8");
		res.setHeader("Connection", "close");
		const params = new URLSearchParams(req.url?.split("?").slice(1).join("?"));
		if (finished || req.method !== "GET" || req.url?.split("?")[0] !== "/auth/callback" ||
			req.headers.host !== new URL(redirect).host || params.getAll("state").length !== 1 || params.get("state") !== state) {
			res.writeHead(400).end("无效登录回调。");
			return;
		}
		finished = true;
		const clientId = params.get("client_id") ?? account?.clientId;
		const code = params.get("code");
		if (params.has("error") || !code || !clientId || clientId === dynamic ||
			(account && account.clientId !== clientId) || (params.has("iss") && params.get("iss") !== issuer) ||
			["client_id", "code", "iss"].some(key => params.getAll(key).length > 1)) {
			res.writeHead(400).end("未完成登录。请返回 Pi Desktop。");
			reject(new AuthError(params.get("error") === "access_denied" ? "未同意 ChatGPT 授权。" : "ChatGPT 登录回调校验失败，请重新登录。"));
			return;
		}
		res.writeHead(200).end("已收到登录回调。请返回 Pi Desktop 查看授权结果。");
		resolve({ code, clientId, redirect, nonce, verifier });
	});
	try {
		server.listen({ host: "127.0.0.1", port: 0, signal }, () => {
			const address = server.address();
			if (!address || typeof address === "string" || signal.aborted) return cancel();
			redirect = "http://127.0.0.1:" + address.port + "/auth/callback";
			const url = new URL(issuer + "/api/accounts/authorize");
			url.search = new URLSearchParams({
				client_id: account?.clientId ?? dynamic, ext_agent_host_id: host,
				response_type: "code", redirect_uri: redirect, scope, resource, state, nonce,
				code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			}).toString();
			if (!account) url.searchParams.set("agent_name_hint", "Pi Desktop");
			if (account?.tokens) {
				url.searchParams.set("id_token_hint", account.tokens.idToken);
				if (!canInvoke(account.tokens)) url.searchParams.set("prompt", "consent");
			}
			void Promise.resolve().then(() => open(url.href)).catch(() => reject(new AuthError("无法打开系统浏览器进行 ChatGPT 登录。")));
		});
		return await result;
	} finally {
		signal.removeEventListener("abort", cancel);
		server.close();
		server.closeAllConnections();
	}
}

type Data = Record<string, unknown>;
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const windowSize = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

function catalog(raw: unknown): SiwcModel[] {
	const models: SiwcModel[] = [];
	const seen = new Set<string>();
	for (const item of Array.isArray(raw) ? raw : []) {
		if (item?.visibility !== "list" || !string(item.slug) || !/^[A-Za-z0-9._:-]{1,128}$/.test(item.slug) ||
			!string(item.display_name) || item.display_name.length > 200 || seen.has(item.slug)) continue;
		seen.add(item.slug);
		const levels = item.supported_reasoning_levels ?? item.supportedReasoningEfforts ?? item.supportReasoningEfforts;
		const efforts: string[] = Array.isArray(levels) ? levels.map(v => v?.effort ?? v?.reasoningEffort ?? v)
			.filter(v => string(v) && /^[a-z0-9_-]{1,30}$/.test(v)) : [];
		models.push({ slug: item.slug, displayName: item.display_name,
			contextWindow: windowSize(item.context_window), maxContextWindow: windowSize(item.max_context_window),
			efforts: efforts.length ? [...new Set(efforts)] : undefined });
	}
	if (!models.length) throw new AuthError("当前 ChatGPT 授权未返回可选模型，请检查账户与工作区权限。");
	return models;
}

export class HttpError extends AuthError {
	status: number;
	constructor(status: number) {
		super("ChatGPT 请求失败（HTTP " + status + "）。" + (status === 403 ? "请检查账户、地区和工作区权限。" : "请稍后重试。"));
		this.status = status;
	}
}

const invalid = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
	"refresh_token_invalidated", "refresh_token_reused"]);

export class SiwcOAuth {
	#options: SiwcAuthOptions;
	constructor(options: SiwcAuthOptions) { this.#options = options; }
	now() { return this.#options.now?.() ?? Date.now(); }

	async #request(url: string, signal: AbortSignal, init: RequestInit = {}, revoke = false): Promise<Data> {
		checkSignal(signal);
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(revoke ? 3000 : 12000)]);
		try {
			const response = await (this.#options.fetch ?? fetch)(url, { ...init, redirect: "error", credentials: "omit", signal: deadline });
			if (response.status === 200 && revoke) {
				await response.body?.cancel();
				return {};
			}
			const data = await response.json().catch(() => null);
			checkSignal(deadline);
			if (response.status !== 200) {
				const code = data?.error?.code ?? data?.error;
				if (response.status < 500 && invalid.has(code)) throw new InvalidGrant("ChatGPT 授权已失效，请重新登录。");
				throw new HttpError(response.status);
			}
			if (!data || typeof data !== "object") throw new AuthError("ChatGPT 服务返回的数据格式无效。");
			return data;
		} catch (err) {
			checkSignal(deadline);
			if (err instanceof AuthError) throw err;
			throw new AuthError("无法连接 ChatGPT 授权服务，请检查网络后重试。");
		}
	}

	async #identity(token: string, clientId: string, signal: AbortSignal, nonce?: string) {
		const keys = await this.#request(issuer + "/.well-known/jwks.json", signal);
		try {
			if (!Array.isArray(keys.keys)) throw new Error();
			const { payload } = await jwtVerify(token, createLocalJWKSet({ keys: keys.keys }), {
				algorithms: ["RS256"], issuer, audience: clientId, currentDate: new Date(this.now()),
				requiredClaims: ["exp", "iat", "sub"],
			});
			if (!string(payload.sub) || !Number.isSafeInteger(payload.iat) || payload.iat! > this.now() / 1000 + 60 ||
				(nonce && payload.nonce !== nonce) ||
				((Array.isArray(payload.aud) && payload.aud.length > 1 || payload.azp !== undefined) && payload.azp !== clientId)) throw new Error();
			return { subject: payload.sub, email: string(payload.email) ? payload.email : undefined };
		} catch {
			throw new AuthError("ChatGPT 身份校验失败，请重新登录。");
		}
	}

	async #exchange(params: Record<string, string>, signal: AbortSignal, prior?: TokenSet): Promise<TokenSet> {
		const data = await this.#request(issuer + "/api/accounts/oauth/token", signal, {
			method: "POST", body: new URLSearchParams({ ...params, resource }),
		});
		// Reauthorization hints must come from a verified sign-in. A refresh
		// only rotates the access/refresh pair, never the verified identity.
		const idToken = prior?.idToken ?? data.id_token;
		const scopes = data.scope === undefined ? prior?.scopes : string(data.scope) ? data.scope.split(/\s+/) : [];
		const refresh = string(data.refresh_token) ? data.refresh_token : undefined;
		// An identity-only sign-in may omit offline_access. Keep the verified
		// registration for a subsequent consent flow, but never infer with it.
		if (!string(idToken) || !string(data.access_token) || !scopes || (!refresh && (prior || scopes.includes(direct))) ||
			typeof data.expires_in !== "number" || data.expires_in <= 0 || data.expires_in > 86400 ||
			!string(data.token_type) || data.token_type.toLowerCase() !== "bearer") throw new AuthError("ChatGPT 授权凭据不完整，请重新登录。");
		return { access: data.access_token, refresh, expiresAt: this.now() + data.expires_in * 1000, scopes, idToken };
	}

	async login(host: string, selected: Registration | undefined, signal: AbortSignal) {
		const exchange = (grant: Grant) => this.#exchange({ grant_type: "authorization_code", client_id: grant.clientId,
			code: grant.code, redirect_uri: grant.redirect, code_verifier: grant.verifier }, signal);
		let grant = await authorize(this.#options.openExternal, host, selected, signal);
		let tokens: TokenSet;
		try {
			tokens = await exchange(grant);
		} catch (err) {
			if (!(err instanceof InvalidGrant)) throw err;
			// Never replay a spent code. Retain its issued registration for one fresh attempt.
			grant = await authorize(this.#options.openExternal, host, selected ?? { clientId: grant.clientId }, signal);
			tokens = await exchange(grant);
		}
		const identity = await this.#identity(tokens.idToken, grant.clientId, signal, grant.nonce);
		return { clientId: grant.clientId, ...identity, tokens };
	}

	async renew(clientId: string, prior: TokenSet, signal: AbortSignal) {
		if (!prior.refresh) throw new InvalidGrant("ChatGPT 授权已失效，请重新登录。");
		return this.#exchange({ grant_type: "refresh_token", client_id: clientId, refresh_token: prior.refresh }, signal, prior);
	}

	async models(token: string, signal: AbortSignal) {
		const data = await this.#request(resource + "/models", signal, { headers: { Authorization: "Bearer " + token } });
		return catalog(data.models);
	}

	async revoke(clientId: string, token: string, signal: AbortSignal) {
		for (let i = 0; i < 2; i++) {
			try {
				const metadata = await this.#request(issuer + "/.well-known/openid-configuration", AbortSignal.any([signal, AbortSignal.timeout(3000)]));
				if (metadata.issuer !== issuer || metadata.revocation_endpoint !== issuer + "/api/accounts/oauth/revoke") return false;
				await this.#request(metadata.revocation_endpoint, signal, { method: "POST",
					body: new URLSearchParams({ client_id: clientId, token, token_type_hint: "refresh_token" }) }, true);
				return true;
			} catch (err) {
				if (signal.aborted || (err instanceof HttpError && err.status < 500)) return false;
				if (!i) await delay(250);
			}
		}
		return false;
	}
}
