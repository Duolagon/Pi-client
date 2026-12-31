/**
 * Resolves a tool or workspace path against the project for "在编辑器中打开".
 * Dependency-free so the renderer can use it; the main process re-validates the
 * result (absolute, existing, inside a known project or worktree).
 */
export function resolveEditorPath(project: string | undefined, path: string): string | undefined {
	const value = path.trim();
	if (!value || value.includes("\0") || value.startsWith("~")) return undefined;
	let joined: string;
	if (value.startsWith("/")) joined = value;
	else if (project && project.startsWith("/")) joined = `${project.replace(/\/+$/, "")}/${value}`;
	else return undefined;
	const parts: string[] = [];
	for (const segment of joined.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") parts.pop();
		else parts.push(segment);
	}
	return `/${parts.join("/")}`;
}

/** Only send a file inside the selected project to its read-only workspace. */
export function workspaceLineTarget(project: string | undefined, path: string, line?: number) {
	if (!project || !line || line < 1 || !Number.isSafeInteger(line)) return;
	const root = resolveEditorPath(undefined, project);
	const full = resolveEditorPath(project, path);
	if (!root || !full) return;
	const prefix = root === "/" ? "/" : root + "/";
	if (!full.startsWith(prefix) || full.length === prefix.length) return;
	return { path: full.slice(prefix.length), line };
}
