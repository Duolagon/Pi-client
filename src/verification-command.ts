const RUNNER_WRAPPER = /^(?:(?:npx(?:\s+--(?:yes|no-install))?|npm\s+exec(?:\s+--)?|uv\s+run|bundle\s+exec|pnpm\s+exec|bunx)\s+|\.\/node_modules\/\.bin\/)/i;
const VERIFY_RUNNER = /^(?:vitest|jest|mocha|ava|pytest|py\.test|tsc|tsd|eslint|flake8|mypy|pyright|rspec|phpunit|ctest)(?:\s|$)/i;
const VERIFY_TASK = /^(?:(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?|(?:cargo|go|make|gradle|mvn)\s+)(?:tests?|check|typecheck|type-check|lint|build|clippy|verify)(?:[:_-][\w:-]+)?(?:\s|$)|^(?:npm|pnpm|yarn|bun|deno)\s+run\s+ci(?:[:_-][\w:-]+)?(?:\s|$)/i;
// Once a script path is present, --test is its argument, not Node's test mode.
const VERIFY_MODE = /^(?:node\s+(?:(?:--[\w-]+(?:=\S+)?|(?:--import|--require|--(?:experimental-)?loader|-r)\s+[^\s-]\S*)\s+)*--test(?:\s|$)|python3?\s+-m\s+(?:pytest|unittest)(?:\s|$))/i;
const VERIFY_FORMAT = /^(?:biome\s+(?:ci|check|lint)|ruff\s+check)(?:\s|$)|^(?:prettier|ruff\s+format|biome\s+format)\s+.*(?:\s|^)--check(?:\s|$)|^prettier\s+--check(?:\s|$)/i;
const ASSIGNMENTS = /^(?:[a-z_][a-z_0-9]*=[^\s]+\s+)+/i;
const SHELL_CONTROL = /[\n\r;&|<>!`]|\$\(/;
const MUTATING_OPTIONS = /(?:^|\s)["']?--(?:fix|fix-only|write|apply|update-?snapshots?)["']?(?:[=\s]|$)|\b(?:jest|vitest)\b.*\s-u\b/i;
const INFO_OPTIONS = /(?:^|\s)["']?(?:--(?:version|help|showconfig|show-config|print-config|listtests|listfilesonly|collect-only)|-h)["']?(?:\s|$)/i;
const SHORT_VERSION_RUNNER = /^(?:tsc|eslint|vitest|jest)(?:\s|$)/i;

/** Classify a single verification command whose exit can be attributed to the check. */
export function isVerifyCommand(command: string): boolean {
	const text = command.trim().replace(ASSIGNMENTS, "");
	const runner = text.replace(RUNNER_WRAPPER, "");
	if (INFO_OPTIONS.test(runner) || /\s["']?-V["']?(?:\s|$)/.test(runner) ||
		(SHORT_VERSION_RUNNER.test(runner) && /\s["']?-v["']?(?:\s|$)/.test(runner))) return false;
	return !SHELL_CONTROL.test(command) && !MUTATING_OPTIONS.test(text) &&
		(VERIFY_RUNNER.test(runner) || VERIFY_FORMAT.test(runner) || VERIFY_TASK.test(text) || VERIFY_MODE.test(text));
}

const READ_ONLY_COMMAND = /^(?:pwd|cd|ls|cat|head|tail|wc|rg|grep|find|echo|printf|true|false|git\s+(?:status|diff|log|show|ls-files|rev-parse|stash\s+list))(?:\s|$)/;
const WRITING_OPTION = /(?:^|\s)["']?(?:-exec(?:dir)?|-ok(?:dir)?|-delete|-fprint\w*|--pre|--ext-diff|--output)["']?(?:\s|$|=)/;

function shellWrites(command: string, inScript: boolean): boolean {
	if (/\x60|\$\(/.test(command)) return true;
	const text = command
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, literal => literal.replace(/[<>;&|]/g, " "))
		.replace(/(?:[12]?>&[12]|[12]?>>?\s*(?:\/dev\/null|\/(?:private\/)?tmp\/[\w.-]+)|2>>?\s*[\w.-]+\.log)(?=\s|$|[;&|])/g, " ");
	if (/[<>]|(?<!&)&(?!&)/.test(text)) return true;
	return text.split(/&&|\|\||[;|\n]/).some(segment => {
		const part = segment.trim();
		if (!part) return false;
		// Nested package tasks and builds can in turn launch arbitrary scripts.
		const runner = part.replace(ASSIGNMENTS, "");
		if (/^node\s+(?:--check|-c)\s+[^\s-]\S*$/.test(runner)) return false;
		if (inScript && packageCommand.test(runner) && VERIFY_TASK.test(runner)) return true;
		if (inScript && /^tsc(?:\s|$)/i.test(runner.replace(RUNNER_WRAPPER, "")) && !/\s--noEmit(?:\s|$)/i.test(runner)) return true;
		if (isVerifyCommand(part)) return false;
		if (/^(?:tee|git\s+(?:checkout\s+-b|switch\s+-c)\s+[\w./-]+)$/.test(part)) return false;
		return !READ_ONLY_COMMAND.test(part) || WRITING_OPTION.test(part);
	});
}

/** A lookup that only reads (ls, cat, rg, grep, git status...). When it fails, nothing changed,
 * so a later successful step in the same turn means the agent already worked around it. */
export function isReadOnlyProbe(command: string): boolean {
	if (shellWrites(command, false)) return false;
	const text = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, literal => literal.replace(/[<>;&|]/g, " "))
		.replace(/\s*[12]?>&[12]|\s*[12]?>>?\s*\/dev\/null/g, " ");
	const parts = text.split(/&&|\|\||[;|\n]/).map(part => part.trim()).filter(Boolean);
	return parts.length > 0 && parts.every(part => READ_ONLY_COMMAND.test(part) && !WRITING_OPTION.test(part));
}

const packageCommand = /^(npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?([\w:-]+)(?:\s|$)/i;
const printedScript = /^>[ \t]+(?:\S+@\S*[ \t]+)?([\w:-]+)(?:[ \t]+[^\r\n]*)?\r?\n>[ \t]+([^\r\n]+)/gm;

/**
 * A task name is not a description of its side effects or coverage. Inspect
 * npm/pnpm lifecycle banners from this receipt only, never the current
 * package.json or a command supplied in the reply. Output can only downgrade
 * trust. A pre-hook can invalidate older runs, a post-hook also affects this one.
 */
export function packageObservation(command: string, output: string, options: { truncated?: boolean; frozenBody?: string } = {}) {
	const match = packageCommand.exec(command.trim().replace(ASSIGNMENTS, ""));
	if (!match) return;
	const [, manager, task] = match;
	const text = output.replace(/\x1b\[[0-9;]*m/g, "");
	const scripts = [...text.matchAll(printedScript)];
	const main = scripts.filter(([, name]) => name === task);
	const body = main.length === 1 ? main[0][2].trim() : undefined;
	// A silent npm configuration can hide both filters and hooks. Totals
	// still describe this invocation, but cannot prove project-wide coverage.
	const hiddenTest = !body && /^(?:npm|pnpm)$/i.test(manager) && /^tests?(?:$|[:_-])/i.test(task);
	const incomplete = (scripts.length > 0 && !body) || (text.match(/^>[ \t]+/gm)?.length ?? 0) !== scripts.length * 2;
	const writers = scripts.filter(([, , script]) => shellWrites(script, true));
	const mayWrite = options.truncated || incomplete || (hiddenTest && Boolean(output.trim())) ||
		/^build\b/i.test(task) || writers.length > 0 ||
		(!body && /^check(?:$|[:_-])/i.test(task));
	const postWrite = writers.some(([, name]) => name === "post" + task);
	// Grail explicitly runs the declared script on its frozen snapshot.
	// A matching body is the check it requested, including custom lint
	// scripts. Hooks and nested tasks still have independent effects.
	const frozen = options.frozenBody?.trim();
	const opaque = writers.some(([, name, script]) => name !== "pre" + task && (name !== task || script.trim() !== frozen));
	const uncertainty = postWrite ? "检查结束后的脚本可能改写文件，需重新核对当前结果。" :
		frozen && body && frozen !== body ? "实际执行的脚本与冻结的检查脚本不一致。" :
		incomplete || opaque ? "脚本内容无法对应到单一检查，无法确认当前结果。" : undefined;
	return { mayWrite, body, hiddenTest, uncertainty };
}

/** Shared freshness policy for the transcript and host evidence. A script
 * can change files even on failure. This is not an execution permission. */
export function shellMayWrite(command: string, output = "", truncated = false): boolean {
	return shellWrites(command, false) || Boolean(packageObservation(command, output, { truncated })?.mayWrite);
}
