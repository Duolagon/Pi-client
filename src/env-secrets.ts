// Captures secrets the desktop host injects into a Pi subprocess environment and
// deletes them from process.env, so model-run shell commands cannot read them
// with `env` or `printenv`. The stash lives on globalThis: every bundled
// extension carries its own copy of this module, and all copies share one stash
// per process — whichever bundle initializes first does the capture.
const secretNames = new Set([
	"PI_DESKTOP_CONNECTIONS",
	"PI_DESKTOP_CHATGPT",
	"PI_DESKTOP_HOST_URL",
	"PI_DESKTOP_HOST_TOKEN",
	"PI_DESKTOP_PERMIT_URL",
	"PI_DESKTOP_PERMIT_TOKEN",
	"PI_DESKTOP_WEB_SEARCH_KEY",
]);
const secretPrefix = "PI_DESKTOP_KEY_";

const isSecret = (name: string): boolean => secretNames.has(name) || name.startsWith(secretPrefix);

const stashKey = Symbol.for("pi-desktop.env-secrets");
const globals = globalThis as Record<symbol, unknown>;
const stash = (globals[stashKey] ??= new Map<string, string>()) as Map<string, string>;
for (const name of Object.keys(process.env)) {
	if (!isSecret(name)) continue;
	const value = process.env[name];
	if (value !== undefined && !stash.has(name)) stash.set(name, value);
	delete process.env[name];
}

/** Read a desktop-injected secret captured before it was removed from process.env. */
export function secretEnv(name: string): string | undefined {
	return stash.get(name) ?? process.env[name];
}

/** Drop the same secret set from an env object handed to model-run shell children. */
export function scrubAgentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	for (const name of Object.keys(env)) if (isSecret(name)) delete env[name];
	return env;
}
