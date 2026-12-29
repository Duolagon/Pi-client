import { execFileSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SiwcAuth, type SiwcAuthOptions } from "../src/siwc-auth.ts";
import { createSiwcMock } from "./fixtures/siwc-auth-mock.ts";

function fixture(t: TestContext) {
	const dataDir = mkdtempSync(join(tmpdir(), "pi-siwc-"));
	const mock = createSiwcMock();
	const key = randomBytes(32);
	const options: SiwcAuthOptions = {
		dataDir,
		encrypt(plain) {
			const iv = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", key, iv);
			return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
		},
		decrypt(blob) {
			const cipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
			cipher.setAuthTag(blob.subarray(-16));
			return Buffer.concat([cipher.update(blob.subarray(12, -16)), cipher.final()]).toString();
		},
		fetch: mock.fetch, openExternal: mock.openExternal, now: () => mock.settings.now,
	};
	const sessions: SiwcAuth[] = [];
	const launch = () => {
		const session = new SiwcAuth(options);
		sessions.push(session);
		return session;
	};
	t.after(() => {
		for (const session of sessions) session.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	const readFresh = () => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
		import { SiwcAuth } from ${JSON.stringify(new URL("../src/siwc-auth.ts", import.meta.url).href)};
		import { createDecipheriv } from "node:crypto";
		import { readFileSync } from "node:fs";
		const key = readFileSync(0);
		const auth = new SiwcAuth({ dataDir: ${JSON.stringify(dataDir)},
			decrypt: function ${options.decrypt}, fetch: () => { throw new Error("unexpected request"); }
		});
		const status = await auth.status();
		console.log(JSON.stringify({ ...status, access: status.connected ? (await auth.access()).token : undefined }));
	`], { input: key, encoding: "utf8" }));
	return { ...mock, auth: launch(), launch, options, dataDir, readFresh, file: join(dataDir, "chatgpt-siwc.bin") };
}

test("SIWC uses loopback + PKCE, stores only encrypted account data and lists this registration's visible models", async t => {
	const { auth, logins, grants, settings, dataDir, file, launch } = fixture(t);
	assert.deepEqual((await auth.status()).accounts, []);
	assert.deepEqual(readdirSync(dataDir), []);
	const status = await auth.connect();
	const query = logins[0].searchParams;
	assert.match(status.accountId!, /^[0-9a-f-]{36}$/);
	assert.equal(query.get("client_id"), "dynamic_agent_client");
	assert.equal(query.get("agent_name_hint"), "Pi Desktop");
	assert.match(query.get("ext_agent_host_id")!, /^urn:uuid:[0-9a-f-]{36}$/);
	assert.equal(query.get("resource"), "https://api.openai.com/v1");
	assert.equal(query.get("code_challenge_method"), "S256");
	assert.deepEqual(query.get("scope")!.split(" ").sort(), settings.scope.split(" ").sort());
	assert.match(query.get("redirect_uri")!, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
	assert.equal(grants[0].get("grant_type"), "authorization_code");
	assert.equal(grants[0].get("redirect_uri"), query.get("redirect_uri"));
	assert.equal(grants[0].get("client_id"), settings.clientId);
	assert.equal(grants[0].get("resource"), query.get("resource"));
	assert.equal(createHash("sha256").update(grants[0].get("code_verifier")!).digest("base64url"), query.get("code_challenge"));
	assert.equal(status.connected, true);
	assert.deepEqual(status.models.map(m => m.slug), ["gpt-6.3-astra", "gpt-6.1-sol"]);
	assert.equal(status.models[0].contextWindow, 872000);
	assert.deepEqual(status.models[0].efforts, ["medium", "high"]);
	assert.doesNotMatch(JSON.stringify(status), /mock-access|mock-refresh|oaiapp_|test-user|id_token/);
	assert.deepEqual(readdirSync(dataDir), ["chatgpt-siwc.bin"]);
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.doesNotMatch(readFileSync(file).toString(), /offline@example|mock-access|mock-refresh|oaiapp_|test-user|id_token/);
	status.models[0].slug = "corrupt";
	assert.equal((await auth.access()).models[0].slug, "gpt-6.3-astra");
	auth.close();
	const reopened = launch();
	assert.equal((await reopened.access()).token, "mock-access-1");
	assert.equal((await reopened.connect(status.accountId)).accountId, status.accountId);
	const again = logins[1].searchParams;
	assert.equal(again.get("ext_agent_host_id"), query.get("ext_agent_host_id"));
	assert.equal(again.get("client_id"), settings.clientId);
	assert.equal(again.has("agent_name_hint"), false);
	assert.ok(again.has("id_token_hint"));
	for (const key of ["state", "nonce", "code_challenge"]) assert.notEqual(again.get(key), query.get(key));
});

test("SIWC keeps identities separate even for identical emails and refuses cross-account retries", async t => {
	const { auth, settings, logins } = fixture(t);
	const first = await auth.connect();
	const prior = await auth.access();
	settings.subject = "different";
	await assert.rejects(auth.connect(first.accountId), /身份/);
	assert.equal((await auth.access()).token, prior.token);
	assert.equal(prior.signal.aborted, false);
	settings.clientId = "oaiapp_second";
	settings.models = settings.models.slice(-1);
	const second = await auth.connect();
	assert.equal(second.accounts.length, 2);
	assert.notEqual(second.accounts[0].label, second.accounts[1].label);
	assert.equal(second.models.length, 1);
	assert.equal(prior.signal.aborted, true);
	await assert.rejects(auth.access(undefined, prior.token, first.accountId), /未连接/);
	assert.equal((await auth.access(undefined, undefined, second.accountId)).accountId, second.accountId);
	settings.subject = "test-user";
	assert.equal((await auth.connect(first.accountId)).accountId, first.accountId);
	assert.equal(logins.at(-1)!.searchParams.get("client_id"), "oaiapp_fixture");
});

test("SIWC ignores bogus state and paths, rejects callbacks with OAuth errors, wrong client, duplicates, or issuer", async t => {
	const { options, auth, grants } = fixture(t);
	for (const invalid of ["error=access_denied", "client_id=dynamic_agent_client", "", "client_id=abc&client_id=def", "client_id=abc&iss=test"]) {
		options.openExternal = async href => {
			const login = new URL(href).searchParams;
			const target = login.get("redirect_uri")!;
			const state = login.get("state")!;
			assert.equal((await fetch(target + "?state=invalid")).status, 400);
			assert.equal((await fetch(target + "/bad?state=" + state)).status, 400);
			const response = await fetch(target + "?code=offline-code&state=" + state + "&" + invalid);
			assert.equal(response.status, 400);
			assert.doesNotMatch(await response.text(), /offline-code/);
		};
		await assert.rejects(auth.connect(), /未同意|回调校验失败/);
	}
	assert.equal(grants.length, 0);
});

test("SIWC caller cancellation, parallel connect and shutdown close the pending listener", async t => {
	const { auth, options, grants } = fixture(t);
	for (const close of [false, true]) {
		const first = Promise.withResolvers<string>();
		options.openExternal = async href => first.resolve(href);
		const abort = new AbortController();
		const pending = auth.connect(undefined, abort.signal);
		const url = new URL(await first.promise);
		await assert.rejects(auth.connect(), /另一项/);
		if (close) auth.close();
		else abort.abort();
		await assert.rejects(pending, /取消/);
		await assert.rejects(fetch(url.searchParams.get("redirect_uri")!));
	}
	assert.equal(grants.length, 0);
});

test("SIWC rejects wrong issuer, audience, nonce, expiry or signing key before listing models", async t => {
	const { auth, settings, options, fetch } = fixture(t);
	const other = createSiwcMock();
	let models = 0;
	let badSignature = false;
	options.fetch = async (url, init) => {
		if (String(url).endsWith("/models")) models++;
		if (badSignature && String(url).endsWith("/jwks.json")) return other.fetch(url, init);
		return fetch(url, init);
	};
	for (const claims of [{ iss: "other" }, { aud: "other" }, { nonce: "other" }, { exp: 1 }, { azp: "other" }, { sub: "" }]) {
		settings.claims = claims;
		await assert.rejects(auth.connect(), /身份校验失败/);
	}
	settings.claims = {};
	badSignature = true;
	await assert.rejects(auth.connect(), /身份校验失败/);
	assert.deepEqual((await auth.status()).accounts, []);
	assert.equal(models, 0);
});

test("SIWC keeps identity when permission is missing but never runs inference or models until reauthorized", async t => {
	const { auth, settings, logins } = fixture(t);
	const full = settings.scope;
	settings.scope = "openid email profile";
	const status = await auth.connect();
	assert.equal(status.connected, false);
	assert.match(status.warning!, /套餐/);
	assert.equal(status.accounts.length, 1);
	await assert.rejects(auth.access(), /套餐/);
	settings.scope = full;
	assert.equal((await auth.connect(status.accountId)).connected, true);
	assert.equal(logins.at(-1)!.searchParams.get("prompt"), "consent");
});

test("SIWC rotates once for concurrent expiry, ignores stale 401, and commits the next token before restart", async t => {
	const { auth, settings, launch, grants, readFresh } = fixture(t);
	await auth.connect();
	settings.now += 3550_000;
	const sessions = await Promise.all(Array.from({ length: 16 }, () => auth.access()));
	assert.equal(grants.length, 2);
	assert.equal(grants[1].get("grant_type"), "refresh_token");
	assert.equal(grants[1].get("refresh_token"), "mock-refresh-1");
	assert.ok(!grants[1].has("scope"));
	assert.ok(sessions.every(s => s.token === "mock-access-2"));
	assert.equal((await auth.access(undefined, "mock-access-1")).token, "mock-access-2");
	auth.close();
	assert.equal(readFresh().access, "mock-access-2");
	const fresh = launch();
	assert.equal((await fresh.access(undefined, "mock-access-2")).token, "mock-access-3");
	assert.equal(grants[2].get("refresh_token"), "mock-refresh-2");
});

test("SIWC transport failures preserve the session, confirmed invalid grants erase it across restart", async t => {
	const { auth, settings, launch, options, fetch } = fixture(t);
	const signed = await auth.connect();
	const prior = await auth.access();
	options.fetch = async () => { throw new Error("https://private.invalid/?token=mock-access-1"); };
	await assert.rejects(auth.access(undefined, prior.token), err => !/private|mock-access/.test(String(err)));
	assert.equal((await auth.status()).connected, true);
	options.fetch = fetch;
	settings.refreshError = "refresh_token_reused";
	await assert.rejects(auth.access(undefined, prior.token), /失效/);
	assert.ok(prior.signal.aborted);
	auth.close();
	const reopened = launch();
	await assert.rejects(reopened.access());
	assert.equal((await reopened.status()).accounts[0].id, signed.accountId);
});

test("SIWC disconnect waits for rotation, revokes the latest token once, then keeps only the account mapping", async t => {
	const { auth, options, fetch, revocations, launch, logins, file, readFresh } = fixture(t);
	const signed = await auth.connect();
	const prior = await auth.access();
	const refresh = Promise.withResolvers<void>();
	options.fetch = async (url, init) => {
		if (String(url).endsWith("/oauth/token")) await refresh.promise;
		return fetch(url, init);
	};
	const abort = new AbortController();
	const renewal = auth.access(abort.signal, prior.token);
	abort.abort();
	await assert.rejects(renewal, /取消/);
	const logout = Promise.all([auth.disconnect(), auth.disconnect()]);
	assert.equal(prior.signal.aborted, true);
	await assert.rejects(auth.access());
	refresh.resolve();
	const [done] = await logout;
	assert.equal(done.warning, undefined);
	assert.equal(done.connected, false);
	assert.equal(revocations.length, 1);
	assert.equal(revocations[0].get("token"), "mock-refresh-2");
	assert.equal(revocations[0].get("token_type_hint"), "refresh_token");
	assert.doesNotMatch(options.decrypt(readFileSync(file)), /mock-refresh|mock-access|idToken/);
	assert.equal(readFresh().connected, false);
	auth.close();
	const reopened = launch();
	assert.equal((await reopened.connect(signed.accountId)).accountId, signed.accountId);
	assert.equal(logins.at(-1)!.searchParams.has("id_token_hint"), false);
});

test("SIWC unconfirmed revocation backs off, stays on the pinned endpoint and logs out locally", async t => {
	const { auth, options, fetch, launch } = fixture(t);
	await auth.connect();
	let attempts = 0;
	options.fetch = async (url, init) => {
		if (String(url).endsWith("/revoke")) {
			attempts++;
			return new Response("PRIVATE", { status: 503 });
		}
		return fetch(url, init);
	};
	const status = await auth.disconnect();
	assert.equal(attempts, 2);
	assert.match(status.warning!, /未能确认远程撤销/);
	assert.doesNotMatch(status.warning!, /PRIVATE/);
	await assert.rejects(launch().access());
});

test("SIWC rejects local encryption failures before browser launch and never leaks errors or writes plaintext", async t => {
	const { auth, options, dataDir, logins } = fixture(t);
	options.encrypt = () => { throw new Error("PRIVATE"); };
	await assert.rejects(auth.connect(), err => /钥匙串/.test(String(err)) && !/PRIVATE/.test(String(err)));
	assert.deepEqual(logins, []);
	assert.deepEqual(readdirSync(dataDir), []);
});

test("SIWC retries a spent code once with a fresh PKCE challenge and the originally issued client", async t => {
	const { auth, options, fetch, logins, settings } = fixture(t);
	let called = 0;
	options.fetch = async (url, init) => {
		if (String(url).endsWith("/oauth/token") && called++ === 0) return Response.json({ error: "invalid_grant" }, { status: 400 });
		return fetch(url, init);
	};
	assert.ok((await auth.connect()).connected);
	assert.equal(called, 2);
	assert.equal(logins[1].searchParams.get("client_id"), settings.clientId);
	for (const key of ["state", "nonce", "code_challenge"]) assert.notEqual(logins[0].searchParams.get(key), logins[1].searchParams.get(key));
});

test("SIWC refreshes the catalog on 401 once, preserving the active registration on temporary failures", async t => {
	const { auth, options, fetch, grants, settings } = fixture(t);
	const status = await auth.connect();
	const attempts: string[] = [];
	settings.models = settings.models.slice(-1);
	options.fetch = async (url, init) => {
		assert.equal(init?.redirect, "error");
		if (String(url).endsWith("/models")) {
			attempts.push(new Headers(init?.headers).get("authorization")!);
			if (attempts.length === 1) return Response.json({ detail: "private" }, { status: 401 });
			if (attempts.length > 2) return Response.json({ detail: "private" }, { status: 503 });
		}
		return fetch(url, init);
	};
	const updated = await auth.refreshModels();
	assert.deepEqual(updated.models.map(m => m.slug), ["gpt-6.1-sol"]);
	assert.deepEqual(attempts, ["Bearer mock-access-1", "Bearer mock-access-2"]);
	assert.equal(grants.length, 2);
	await assert.rejects(auth.refreshModels(), error => error instanceof Error &&
		error.name === "AuthError" && error.message.includes("503") && !error.message.includes("private"));
	assert.deepEqual(await auth.status(), updated);
	settings.clientId = "oaiapp_away";
	await assert.rejects(auth.connect(), /503/);
	assert.equal((await auth.status()).accountId, status.accountId);
	assert.equal((await auth.access()).token, "mock-access-2");
});

test("SIWC never sends refresh credentials to a different revocation origin or a redirected service", async t => {
	const { auth, options, revocations } = fixture(t);
	await auth.connect();
	const calls: string[] = [];
	options.fetch = async (url, init) => {
		calls.push(String(url));
		assert.equal(init?.redirect, "error");
		return Response.json({ issuer: "https://auth.openai.com", revocation_endpoint: "https://wrong.invalid/revoke" });
	};
	const result = await auth.disconnect();
	assert.deepEqual(calls, ["https://auth.openai.com/.well-known/openid-configuration"]);
	assert.equal(revocations.length, 0);
	assert.match(result.warning!, /未能确认/);
	assert.equal(result.connected, false);
});

test("SIWC rejects stale catalog updates and no longer advertises a previous account's models after switching", async t => {
	const { auth, options, settings, fetch } = fixture(t);
	await auth.connect();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	options.fetch = async (url, init) => {
		const result = await fetch(url, init);
		if (String(url).endsWith("/models") && new Headers(init?.headers).get("authorization") === "Bearer mock-access-1") {
			started.resolve();
			await release.promise;
		}
		return result;
	};
	const refresh = auth.refreshModels();
	await started.promise;
	settings.clientId = "oaiapp_away";
	settings.models = settings.models.slice(-1);
	const current = await auth.connect();
	release.resolve();
	await assert.rejects(refresh, /取消/);
	assert.deepEqual(await auth.status(), current);
	assert.equal((await auth.access()).models.length, 1);
});

test("SIWC first catalog outage retains the verified registration without enabling an unvalidated model", async t => {
	const { auth, launch, options, settings, logins, fetch } = fixture(t);
	options.fetch = async (url, init) => String(url).endsWith("/models")
		? new Response(null, { status: 503 }) : fetch(url, init);
	await assert.rejects(auth.connect(), /503/);
	auth.close();
	const resumed = launch();
	const state = await resumed.status();
	assert.equal(state.connected, false);
	assert.equal(state.accounts.length, 1);
	await assert.rejects(resumed.access());
	options.fetch = fetch;
	assert.ok((await resumed.connect(state.accounts[0].id)).connected);
	assert.equal(logins.at(-1)?.searchParams.get("client_id"), settings.clientId);
});

test("a first catalog outage can be recovered with refresh without repeating consent", async t => {
	const { auth, launch, options, logins, fetch } = fixture(t);
	options.fetch = async (url, init) => String(url).endsWith("/models")
		? new Response(null, { status: 503 }) : fetch(url, init);
	await assert.rejects(auth.connect(), /503/);
	auth.close();
	const resumed = launch();
	await assert.rejects(resumed.access());
	options.fetch = fetch;
	assert.equal((await resumed.refreshModels()).connected, true);
	assert.equal(logins.length, 1);
	assert.equal((await resumed.access()).models[0].slug, "gpt-6.3-astra");
});
