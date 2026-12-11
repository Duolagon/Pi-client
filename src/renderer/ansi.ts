// Matches CSI sequences (\x1b[...m, cursor moves, etc.) and OSC sequences (\x1b]...BEL or \x1b]...\x1b\\).
const ANSI_ESCAPE_RE =
	// eslint-disable-next-line no-control-regex
	/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

/**
 * Strips terminal ANSI/OSC escape sequences and resolves `\r` carriage-return
 * line overwrites (e.g. CLI progress bars) into clean readable plain text.
 */
export function stripAnsi(input: string): string {
	if (!input) return input;
	let cleaned = input.replace(/\r\n/g, "\n");
	if (cleaned.includes("\x1b")) {
		cleaned = cleaned.replace(ANSI_ESCAPE_RE, "");
	}
	if (cleaned.includes("\r")) {
		cleaned = cleaned
			.split("\n")
			.map((line) => {
				if (!line.includes("\r")) return line;
				const parts = line.split("\r");
				// Keep the last non-empty overwrite segment, just like a terminal row.
				for (let i = parts.length - 1; i >= 0; i--) {
					if (parts[i].length > 0) return parts[i];
				}
				return "";
			})
			.join("\n");
	}
	return cleaned;
}
