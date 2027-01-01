import { useEffect, useState } from "react";
import { Clock3, Folder, GitBranch, Gauge } from "lucide-react";
import type { Change } from "../shared.ts";

function elapsedLabel(ms: number) {
	const s = Math.max(0, Math.floor(ms / 1000));
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fileName(path: string) {
	return path.split("/").pop() || path;
}

const changeLabel: Record<string, string> = { A: "新增", M: "修改", D: "删除", R: "重命名", "??": "未跟踪" };

/**
 * Surface E right rail: changed files and the session's environment.
 * Shown only in the light theme when no inspector pane is open; every action opens the existing panes.
 */
export function ContextRail({
	changes,
	projectName,
	branch,
	contextPercent,
	runStartedAt,
	running,
	onOpenChanges,
}: {
	changes: readonly Change[] | undefined;
	projectName?: string;
	branch?: string;
	contextPercent?: number;
	runStartedAt?: number;
	running: boolean;
	onOpenChanges: () => void;
}) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!running || !runStartedAt) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [running, runStartedAt]);
	const visibleChanges = changes?.slice(0, 8) ?? [];
	const ctx = contextPercent === undefined ? undefined : Math.max(0, Math.min(100, Math.round(contextPercent)));
	return (
		<aside className="cc-e-rail" aria-label="本轮概况">
			{changes && changes.length > 0 && (
				<section className="cc-e-card" aria-label="改动">
					<h2 className="cc-e-card-h">
						改动
						<button type="button" className="cc-e-card-link" onClick={onOpenChanges}>{changes.length} 个文件</button>
					</h2>
					<div className="cc-e-files">
						{visibleChanges.map((change) => (
							<button type="button" key={change.path} className="cc-e-file" title={change.path} onClick={onOpenChanges}>
								<span className="n">{fileName(change.path)}</span>
								<span className={`s s-${change.status.replace("??", "u")}`}>{changeLabel[change.status] ?? change.status}</span>
							</button>
						))}
						{changes.length > visibleChanges.length && (
							<button type="button" className="cc-e-file more" onClick={onOpenChanges}>还有 {changes.length - visibleChanges.length} 个文件</button>
						)}
					</div>
				</section>
			)}
			<section className="cc-e-card" aria-label="环境">
				<h2 className="cc-e-card-h">环境</h2>
				<dl className="cc-e-kv">
					{projectName && <div><dt><Folder size={14} aria-hidden="true" />项目</dt><dd title={projectName}>{projectName}</dd></div>}
					{branch && <div><dt><GitBranch size={14} aria-hidden="true" />分支</dt><dd className="mono" title={branch}>{branch}</dd></div>}
					<div>
						<dt><Gauge size={14} aria-hidden="true" />上下文</dt>
						<dd>
							{ctx === undefined ? "待更新" : `${ctx}%`}
							{ctx !== undefined && <span className="meter" aria-hidden="true"><i style={{ width: `${ctx}%` }} /></span>}
						</dd>
					</div>
					{running && runStartedAt && (
						<div><dt><Clock3 size={14} aria-hidden="true" />本轮</dt><dd className="mono">{elapsedLabel(now - runStartedAt)}</dd></div>
					)}
				</dl>
			</section>
		</aside>
	);
}
