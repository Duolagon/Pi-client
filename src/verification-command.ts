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

/**
 * Shared freshness policy for the transcript and host evidence. A script
 * can change files even on failure. Without per-command file snapshots we
 * only preserve a previous run across recognized checks and simple reads.
 * This is not a permission check or an instruction to execute anything.
 */
export function shellMayWrite(command: string): boolean {
	if (/\x60|\$\(/.test(command)) return true;
	const text = command
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, literal => literal.replace(/[<>;&|]/g, " "))
		.replace(/(?:[12]?>&[12]|[12]?>>?\s*(?:\/dev\/null|\/(?:private\/)?tmp\/[\w.-]+)|2>>?\s*[\w.-]+\.log)(?=\s|$|[;&|])/g, " ");
	if (/[<>]|(?<!&)&(?!&)/.test(text)) return true;
	return text.split(/&&|\|\||[;|\n]/).some(segment => {
		const part = segment.trim();
		if (!part || isVerifyCommand(part)) return false;
		if (/^(?:tee|git\s+(?:checkout\s+-b|switch\s+-c)\s+[\w./-]+)$/.test(part)) return false;
		return !READ_ONLY_COMMAND.test(part) || WRITING_OPTION.test(part);
	});
}
