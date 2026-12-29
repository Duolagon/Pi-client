// Self-contained so Electron tests may install this in the isolated main process.
// Only the loopback callback uses a socket. All OpenAI endpoints are simulated.
export function createSiwcMock() {
	const crypto = process.getBuiltinModule("node:crypto");
	const http = process.getBuiltinModule("node:http");
	const issuer = "https://auth.openai.com";
	const api = "https://api.openai.com/v1";
	const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
	const key = { ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
	const encode = (object: unknown) => Buffer.from(JSON.stringify(object)).toString("base64url");
	const grants: URLSearchParams[] = [];
	const revocations: URLSearchParams[] = [];
	const logins: URL[] = [];
	const settings = {
		subject: "test-user", clientId: "oaiapp_fixture", now: Date.now(), refreshError: "",
		claims: {} as Record<string, unknown>, scope: "openid email profile offline_access resource.invoke chatgpt.tokens.use.direct",
		models: [
			{ slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list", context_window: 872000,
				max_context_window: 872000, supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }] },
			{ slug: "hidden", display_name: "Hidden", visibility: "hide" },
			{ slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list", context_window: 128000 },
		],
	};
	const openExternal = async (href: string) => {
		const url = new URL(href);
		if (url.origin !== issuer || url.pathname !== "/api/accounts/authorize") throw new Error("Unexpected sign-in URL");
		logins.push(url);
		const target = new URL(url.searchParams.get("redirect_uri")!);
		if (target.hostname !== "127.0.0.1" || target.protocol !== "http:") throw new Error("Unexpected callback");
		target.searchParams.set("state", url.searchParams.get("state")!);
		target.searchParams.set("code", "offline-code");
		if (url.searchParams.get("client_id") === "dynamic_agent_client") target.searchParams.set("client_id", settings.clientId);
		await new Promise<void>((resolve, reject) => {
			http.get(target, response => {
				response.resume();
				response.on("end", () => resolve());
			}).on("error", reject);
		});
	};
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		const body = new URLSearchParams(init?.body?.toString());
		if (url === issuer + "/.well-known/openid-configuration") {
			return Response.json({ issuer, revocation_endpoint: issuer + "/api/accounts/oauth/revoke", jwks_uri: issuer + "/.well-known/jwks.json" });
		}
		if (url === issuer + "/.well-known/jwks.json") return Response.json({ keys: [key] });
		if (url === issuer + "/api/accounts/oauth/revoke") {
			revocations.push(body);
			return new Response(null, { status: 200 });
		}
		if (url === issuer + "/api/accounts/oauth/token") {
			grants.push(body);
			const count = grants.length;
			const refresh = body.get("grant_type") === "refresh_token";
			if (refresh && settings.refreshError) return Response.json({ error: settings.refreshError }, { status: 400 });
			const now = Math.floor(settings.now / 1000);
			const payload = { iss: issuer, sub: settings.subject, aud: body.get("client_id"), iat: now, exp: now + 3600,
				nonce: logins.at(-1)?.searchParams.get("nonce"), email: "offline@example.test", ...settings.claims };
			const unsigned = encode({ alg: "RS256", kid: key.kid }) + "." + encode(payload);
			const id = unsigned + "." + crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
			return Response.json({ token_type: "Bearer", scope: settings.scope, access_token: "mock-access-" + count,
				refresh_token: settings.scope.includes("offline_access") ? "mock-refresh-" + count : undefined, expires_in: 3600, id_token: refresh ? undefined : id });
		}
		if (url === api + "/models" && /^Bearer mock-access-\d+$/.test(new Headers(init?.headers).get("authorization") ?? "")) {
			return Response.json({ models: settings.models });
		}
		throw new Error("Unexpected offline request");
	};
	return { openExternal, fetch, grants, revocations, logins, settings };
}
