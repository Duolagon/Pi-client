import { useEffect, useRef, useState } from "react";
import { ShieldAlert, ShieldCheck, WifiOff } from "lucide-react";
import { SurfacePresence } from "./Presence.tsx";
import type { SandboxStatus } from "../shared.ts";
import { BlackDomainMotif } from "./three-body-motifs.tsx";

export function SandboxControl({
	enabled,
	offline,
	status,
	projectPath,
	disabled,
	open,
	onOpenChange,
	onChange,
}: {
	enabled: boolean;
	offline: boolean;
	status: SandboxStatus | null;
	projectPath?: string;
	disabled?: boolean;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onChange: (next: { sandbox: boolean; sandboxOffline: boolean }) => Promise<void> | void;
}) {
	const [busy, setBusy] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onMouseDown = (event: MouseEvent) => {
			if (rootRef.current && !rootRef.current.contains(event.target as Node)) onOpenChange(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") onOpenChange(false);
		};
		window.addEventListener("mousedown", onMouseDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("mousedown", onMouseDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [open, onOpenChange]);

	const unsupported = status?.supported === false;
	const stateClass = enabled ? (offline ? "offline" : "on") : "off";
	const pillText = enabled ? (offline ? "离线沙箱" : "命令沙箱") : "无沙箱";

	const apply = async (next: { sandbox: boolean; sandboxOffline: boolean }) => {
		if (busy || disabled) return;
		setBusy(true);
		try {
			await onChange(next);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="cc-sandbox-wrap" ref={rootRef}>
			<button
				type="button"
				className={`cl-pill cc-sandbox-pill ${stateClass} ${open ? "open" : ""}`}
				aria-label="命令沙箱设置"
				aria-expanded={open}
				disabled={disabled}
				title={
					enabled
						? offline
								? "已开启命令沙箱与内置文件保护，Bash 无法联网"
								: "已开启命令沙箱与内置文件保护"
						: "当前未开启 OS 命令沙箱，点击配置"
				}
				onClick={() => onOpenChange(!open)}
			>
				{enabled ? (
					offline ? (
						<WifiOff size={12} />
					) : (
						<ShieldCheck size={13} />
					)
				) : (
					<ShieldAlert size={13} />
				)}
				<span>{pillText}</span>
			</button>
			<SurfacePresence show={open} direction="up">
				{(popRef) => (
				<div ref={popRef} className="cc-sandbox-popover" role="region" aria-label="命令沙箱控制">
					<div className="cc-sandbox-head">
						<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
							<BlackDomainMotif enabled={enabled && !unsupported} offline={offline} />
							<strong>macOS Seatbelt 命令沙箱</strong>
							<span className={`cc-sandbox-badge ${stateClass}`}>
								{unsupported ? "不可用" : enabled ? (offline ? "离线隔离" : "已保护") : "未开启"}
							</span>
						</div>
						<p>Seatbelt 仅隔离 Bash 与 Monitor（不代表模型或客户端整体离线）。开启沙箱时，内置文件工具也会限制写入范围并保护凭据。</p>
					</div>

					<label className={`cc-sandbox-toggle ${unsupported && !enabled ? "disabled" : ""}`}>
						<input
							type="checkbox"
							aria-label="快捷开启 macOS Seatbelt 命令沙箱"
							checked={enabled}
							disabled={busy || disabled || (!enabled && unsupported)}
							onChange={(event) => void apply({ sandbox: event.target.checked, sandboxOffline: event.target.checked ? offline : false })}
						/>
						<span>
							<strong>开启 OS 命令沙箱</strong>
							<small>命令可写工作区、附加目录与系统临时目录</small>
						</span>
					</label>

					<label className={`cc-sandbox-toggle ${!enabled ? "disabled" : ""}`}>
						<input
							type="checkbox"
							aria-label="快捷禁止 Bash 命令访问网络"
							checked={enabled && offline}
							disabled={busy || disabled || !enabled}
							onChange={(event) => void apply({ sandbox: true, sandboxOffline: event.target.checked })}
						/>
						<span>
							<strong>禁止 Bash 访问网络（离线沙箱）</strong>
							<small>阻止命令行工具发起外部网络请求</small>
						</span>
					</label>

					{unsupported && status?.reason && (
						<div className="cc-sandbox-warn">{status.reason}</div>
					)}

					<div className="cc-sandbox-scope">
						<div>
							<span>文件工具可写</span>
							<code>{projectPath || "当前项目目录"}及附加目录</code>
						</div>
						<div>
							<span>保护凭据</span>
							<code>~/.ssh · ~/.aws · ~/.gnupg · ~/.kube · ~/.netrc · Keychains</code>
						</div>
						<p>内置文件工具也会保护 .env 文件。交互终端、MCP 与 Hooks 使用各自的权限。</p>
					</div>
				</div>
				)}
			</SurfacePresence>
		</div>
	);
}
