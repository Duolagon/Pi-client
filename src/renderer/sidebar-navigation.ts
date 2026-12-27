export interface SidebarLayout {
	order: string[];
	collapsed: string[];
}

export function parseSidebarLayout(raw: string | null): SidebarLayout {
	const paths = (value: unknown) => Array.isArray(value)
		? [...new Set(value.filter((p): p is string => typeof p === "string" && p.length > 0))]
		: [];
	try {
		const data = JSON.parse(raw ?? "{}");
		return { order: paths(data?.order), collapsed: paths(data?.collapsed) };
	} catch { return { order: [], collapsed: [] }; }
}

export function orderedPaths(paths: string[], order: string[]) {
	const remaining = new Set(paths);
	return [...order.filter(p => remaining.delete(p)), ...remaining];
}

export function reorderProject(paths: string[], source: string, target: string) {
	const from = paths.indexOf(source);
	const to = paths.indexOf(target);
	if (from < 0 || to < 0 || from === to) return paths;
	const result = paths.slice();
	result.splice(from, 1);
	result.splice(to, 0, source);
	return result;
}

// Only recognize disposable Pi verification folders. Never hide arbitrary user
// repositories based on a name like "test" or a parent directory named "tmp".
export function isVerificationProject(path: string) {
	return /^\/(?:private\/)?(?:tmp|var\/folders\/[^/]+\/[^/]+\/T)\/(?:pi360-work[.-]|pi-desktop-audit-|pi-audit-)[\w.-]+(?:\/|$)/.test(path);
}

export function historyTime(timestamp: number, now: number) {
	const age = Math.max(0, now - timestamp);
	if (age < 60_000) return "刚刚";
	if (age < 3600_000) return Math.floor(age / 60_000) + " 分";
	if (age < 86400_000) return Math.floor(age / 3600_000) + " 小时";
	if (age < 86400_000 * 30) return Math.floor(age / 86400_000) + " 天";
	const date = new Date(timestamp);
	return date.getFullYear() === new Date(now).getFullYear()
		? (date.getMonth() + 1) + "/" + date.getDate()
		: date.getFullYear() + "/" + (date.getMonth() + 1);
}
