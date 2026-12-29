import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AuthError, canInvoke, checkSignal, HttpError, InvalidGrant, SiwcOAuth, type Registration, type TokenSet } from "./siwc-auth-oauth.ts";

export type SiwcAuthOptions = {
	dataDir: string;
	encrypt: (plain: string) => Buffer;
	decrypt: (blob: Buffer) => string;
	openExternal: (url: string) => Promise<void>;
	fetch?: typeof fetch;
	now?: () => number;
};
export type SiwcModel = {
	slug: string; displayName: string; contextWindow?: number; maxContextWindow?: number; efforts?: string[];
};
export type SiwcStatus = {
	connected: boolean;
	accountId?: string;
	accounts: { id: string; label: string }[];
	models: SiwcModel[];
	warning?: string;
};
type Vault = { version: 1; host: string; accounts: Registration[]; active?: string };
const storageError = () => new AuthError("无法安全读取或保存 ChatGPT 登录信息，请检查系统钥匙串与本机存储。");
const offline = () => new AuthError("当前未连接 ChatGPT 订阅，请先登录。");
const denied = "尚未授权使用 ChatGPT 套餐，请选择该账户重新授权。";

// A cancelled chat stops waiting immediately. An already-issued refresh must
// finish and commit its replacement even if its original caller has left.
function waitFor<T>(work: Promise<T>, signal: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		const cancel = () => reject(signal.reason instanceof AuthError ? signal.reason : new AuthError("已取消 ChatGPT 授权操作。"));
		if (signal.aborted) cancel();
		else signal.addEventListener("abort", cancel, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
	});
}

// The main process owns this vault. Electron takes a single-instance lock on
// userData before creating it. UI status never exposes client IDs or tokens.
export class SiwcAuth {
	#oauth: SiwcOAuth;
	#options: SiwcAuthOptions;
	#file: string;
	#vault?: Vault;
	#life = new AbortController();
	#session = new AbortController();
	#login?: AbortController;
	#refresh?: Promise<TokenSet>;
	#logout?: Promise<SiwcStatus>;

	constructor(options: SiwcAuthOptions) {
		this.#options = options;
		this.#oauth = new SiwcOAuth(options);
		this.#file = join(options.dataDir, "chatgpt-siwc.bin");
	}

	#load(): Vault {
		if (this.#vault) return this.#vault;
		let encrypted: Buffer;
		try { encrypted = readFileSync(this.#file); }
		catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw storageError();
			return { version: 1, host: "urn:uuid:" + randomUUID(), accounts: [] };
		}
		try {
			const vault = JSON.parse(this.#options.decrypt(encrypted)) as Vault;
			if (vault.version !== 1 || !/^urn:uuid:[a-f0-9-]{36}$/.test(vault.host) || !Array.isArray(vault.accounts) ||
				vault.accounts.some(a => !a.id || !a.subject || !a.clientId || !Array.isArray(a.models) ||
					(a.tokens && (!a.tokens.access || !a.tokens.idToken ||
						!Number.isFinite(a.tokens.expiresAt) || !Array.isArray(a.tokens.scopes))))) throw storageError();
			return this.#vault = vault;
		} catch { throw storageError(); }
	}

	#save(vault: Vault) {
		const temp = this.#file + "." + randomUUID();
		try {
			const encrypted = this.#options.encrypt(JSON.stringify(vault));
			if (!Buffer.isBuffer(encrypted) || !encrypted.length) throw storageError();
			mkdirSync(this.#options.dataDir, { mode: 0o700, recursive: true });
			writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx", flush: true });
			renameSync(temp, this.#file);
			this.#vault = vault;
		} catch {
			try { rmSync(temp, { force: true }); } catch { /* Ciphertext only. */ }
			throw storageError();
		}
	}

	#replace(account: Registration, active?: string) {
		const vault = this.#load();
		const accounts = [...vault.accounts];
		const i = accounts.findIndex(a => a.id === account.id);
		accounts[i < 0 ? accounts.length : i] = account;
		this.#save({ ...vault, accounts, active });
	}

	#active() {
		const vault = this.#load();
		return vault.accounts.find(a => a.id === vault.active);
	}

	async status(): Promise<SiwcStatus> {
		checkSignal(this.#life.signal);
		const vault = this.#load();
		const active = vault.accounts.find(a => a.id === vault.active);
		const connected = !!(active?.tokens && canInvoke(active.tokens) && active.models.length && !this.#logout);
		return {
			connected, accountId: active?.id,
			accounts: vault.accounts.map(a => ({ id: a.id, label: (a.email || "ChatGPT") + " · " + a.id.slice(0, 8) })),
			models: connected ? structuredClone(active!.models) : [],
			...(active?.tokens && !canInvoke(active.tokens) ? { warning: denied } : {}),
		};
	}

	async connect(accountId?: string, signal?: AbortSignal): Promise<SiwcStatus> {
		if (this.#login || this.#logout) throw new AuthError("正在处理另一项 ChatGPT 登录操作，请稍后重试。");
		const login = new AbortController();
		const pending = AbortSignal.any([login.signal, this.#life.signal, AbortSignal.timeout(5 * 60_000), ...(signal ? [signal] : [])]);
		checkSignal(pending);
		this.#login = login;
		try {
			const vault = this.#load();
			const selected = vault.accounts.find(a => a.id === accountId);
			if (accountId !== undefined && !selected) throw new AuthError("所选 ChatGPT 账户不存在。");
			if (!this.#vault) this.#save(vault); // Host must survive even a cancelled first sign-in.
			const grant = await this.#oauth.login(vault.host, selected, pending);
			checkSignal(pending);
			const known = selected ?? this.#load().accounts.find(a => a.clientId === grant.clientId);
			if (known && grant.subject !== known.subject) throw new AuthError("ChatGPT 登录身份与所选账户不一致。");
			const id = known?.id ?? randomUUID();
			let models: SiwcModel[] = [];
			if (canInvoke(grant.tokens)) {
				try { models = await this.#oauth.models(grant.tokens.access, pending); }
				catch (err) {
					checkSignal(pending);
					// A first catalog outage must not register a new client next time.
					// Keep the verified grant disabled and never replace a working login.
					if (!known) this.#replace({ ...grant, id, models }, this.#active()?.id ?? id);
					throw err;
				}
			}
			checkSignal(pending);
			const previous = this.#active();
			const activate = !!models.length || !previous || previous.id === id;
			this.#replace({ ...grant, id, models }, activate ? id : previous?.id);
			if (activate) this.#resetSession();
			const status = await this.status();
			return models.length ? status : { ...status, warning: denied };
		} catch (err) {
			checkSignal(pending);
			if (err instanceof AuthError) throw err;
			throw new AuthError("ChatGPT 登录失败，请重试。");
		} finally {
			this.#login = undefined;
		}
	}

	#resetSession(reason?: AuthError) {
		this.#session.abort(reason);
		this.#session = new AbortController();
		this.#refresh = undefined;
	}

	async #renew(account: Registration, prior: TokenSet) {
		try {
			const tokens = await this.#oauth.renew(account.clientId, prior, this.#life.signal);
			const current = this.#active();
			if (current?.tokens !== prior) throw offline();
			this.#replace({ ...current, tokens }, account.id);
			if (!canInvoke(tokens)) {
				const error = new AuthError(denied);
				this.#resetSession(error);
				throw error;
			}
			return tokens;
		} catch (err) {
			if (err instanceof InvalidGrant && this.#active()?.tokens === prior) {
				this.#resetSession(err);
				this.#replace({ ...account, tokens: undefined, models: [] });
			}
			throw err;
		}
	}

	access(signal?: AbortSignal, rejectedToken?: string, expectedAccountId?: string) {
		return this.#access(false, signal, rejectedToken, expectedAccountId);
	}

	// Catalog recovery may use a validated grant without any advertised model.
	// Only access() above can hand a credential to the inference gateway.
	async #access(catalogOnly: boolean, signal?: AbortSignal, rejectedToken?: string, expectedAccountId?: string) {
		const request = AbortSignal.any([this.#session.signal, this.#life.signal, ...(signal ? [signal] : [])]);
		checkSignal(request);
		const account = this.#active();
		if (this.#logout || !account?.tokens || (expectedAccountId !== undefined && expectedAccountId !== account.id)) throw offline();
		const prior = account.tokens;
		if (!canInvoke(prior)) throw new AuthError(denied);
		if (!catalogOnly && !account.models.length) throw offline();
		if (this.#refresh || prior.expiresAt <= this.#oauth.now() + 60_000 || prior.access === rejectedToken) {
			if (!this.#refresh) {
				const renewal = this.#renew(account, prior).finally(() => {
					if (this.#refresh === renewal) this.#refresh = undefined;
				});
				this.#refresh = renewal;
			}
			await waitFor(this.#refresh, request);
		}
		checkSignal(request);
		const current = this.#active();
		if (current?.id !== account.id || !current.tokens || !canInvoke(current.tokens)) throw offline();
		return { token: current.tokens.access, signal: request, models: structuredClone(current.models), accountId: current.id };
	}

	async refreshModels(signal?: AbortSignal): Promise<SiwcStatus> {
		let access = await this.#access(true, signal);
		let models: SiwcModel[];
		try {
			models = await this.#oauth.models(access.token, access.signal);
		} catch (err) {
			if (!(err instanceof HttpError) || err.status !== 401) throw err;
			access = await this.#access(true, access.signal, access.token, access.accountId);
			models = await this.#oauth.models(access.token, access.signal);
		}
		checkSignal(access.signal);
		const current = this.#active();
		if (!current || current.id !== access.accountId) throw offline();
		this.#replace({ ...current, models }, current.id);
		return this.status();
	}

	disconnect(): Promise<SiwcStatus> {
		if (this.#logout) return this.#logout;
		this.#login?.abort();
		this.#session.abort();
		this.#logout = this.#disconnect().finally(() => {
			this.#resetSession();
			this.#logout = undefined;
		});
		return this.#logout;
	}

	async #disconnect(): Promise<SiwcStatus> {
		await this.#refresh?.catch(() => undefined);
		const account = this.#active();
		if (!account) return this.status();
		const confirmed = !account.tokens?.refresh || await this.#oauth.revoke(account.clientId, account.tokens.refresh, this.#life.signal);
		this.#replace({ ...account, tokens: undefined, models: [] });
		const status = await this.status();
		return confirmed ? status : { ...status, warning: "已在本机退出，未能确认远程撤销。请在 ChatGPT 设置中断开应用。" };
	}

	close() {
		this.#life.abort();
		this.#session.abort();
		this.#login?.abort();
	}
}
