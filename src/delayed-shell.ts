// Scheduling hint only. The original command still goes through validation,
// permission hooks and sandboxing. Never evaluate shell syntax here.
const directory = /^cd[ \t]+(?:--[ \t]+)?(?:"[^"$\x60\\\r\n]+"|'[^'\r\n]+'|[\w./~+-]+)[ \t]*(?:&&|;|\r?\n)\s*/;
const delay = /^(?:(?:\/usr)?\/bin\/)?sleep[ \t]+(\d+(?:\.\d+)?)([smhd]?)[ \t]*(?:$|&&|;|\r?\n)/;
const probe = /^(?:date|pwd|wc|ls|head|tail|stat|du|ps)(?=[ \t;\r\n]|&&|$)/;

export function delayedShell(command: string) {
	const start = command.trimStart();
	let body = start.replace(directory, "");
	// A generated script can be followed by a status check. Only match a
	// literal, closed here-document. Never inspect its contents as commands.
	const script = /^cat[ \t]+>[ \t]*[\w./-]+[ \t]+<<[ \t]*'([A-Za-z_]\w*)'[ \t]*\r?\n/.exec(body);
	if (script) {
		const lines = body.slice(script[0].length).split(/\r?\n/);
		const end = lines.indexOf(script[1]);
		if (end < 0) return;
		body = lines.slice(end + 1).join("\n").trimStart();
	}
	const match = delay.exec(body);
	if (!match) return;
	const seconds = Number(match[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 }[match[2] || "s"] ?? 1);
	const suffix = body.slice(match[0].length).trimStart().replace(directory, "");
	const checking = probe.test(suffix);
	// Short file polls are common just before a job completes.
	if (seconds < 30 && !(seconds >= 10 && /^(?:wc|ls|stat|tail|head)[ \t]/.test(suffix))) return;
	if (!checking && body !== start) return;
	// Only simple observations can be replaced by an existing job's completion
	// notice. Exclude scripts, redirections other than 2>/dev/null, and pipelines.
	const simple = !script && checking && suffix.split(/&&|;|\r?\n/).every(part => {
		const step = part.trim();
		return !step || (probe.test(step) && /^[\w./*? +:=,@%-]+$/.test(step.replace(/[ \t]+2>\/dev\/null$/, "")));
	});
	return { checking, simple };
}
