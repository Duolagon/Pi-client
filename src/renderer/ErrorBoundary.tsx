import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, FolderOpen, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
	children: ReactNode;
	variant?: "shell" | "panel" | "inline";
	label?: string;
	resetKey?: string | number;
	onOpenLogs?: () => void;
}

interface ErrorBoundaryState {
	error: Error | null;
}

/**
 * Commercial-grade React ErrorBoundary with shell, panel, and inline card variants.
 * Prevents malformed tool/MCP payloads, diff crashes, or Markdown edge cases from
 * taking down the entire Electron renderer window.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
	override state: ErrorBoundaryState = { error: null };

	static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
		return { error: error instanceof Error ? error : new Error(String(error)) };
	}

	override componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error(`[Pi Desktop ErrorBoundary${this.props.label ? ` · ${this.props.label}` : ""}]`, error, info.componentStack);
	}

	override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
		if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
			this.setState({ error: null });
		}
	}

	private reset = () => {
		this.setState({ error: null });
	};

	override render(): ReactNode {
		const { error } = this.state;
		if (!error) return this.props.children;

		const variant = this.props.variant ?? "inline";
		const title = this.props.label ? `${this.props.label}渲染异常` : "界面组件渲染异常";

		if (variant === "shell") {
			return (
				<div className="cc-error-boundary-shell" role="alert">
					<div className="cc-error-boundary-card">
						<div className="cc-error-boundary-head">
							<AlertTriangle size={20} aria-hidden="true" />
							<h2>{title}</h2>
						</div>
						<p>当前视图遇到了未预期的渲染错误，后台会话与本地文件未受影响。</p>
						<pre className="cc-bash-out">{error.stack || error.message}</pre>
						<div className="dialog-actions">
							{this.props.onOpenLogs && (
								<button type="button" className="secondary-button" onClick={this.props.onOpenLogs}>
									<FolderOpen size={14} /> 打开日志目录
								</button>
							)}
							<button type="button" className="secondary-button" onClick={() => window.location.reload()}>
								重新加载窗口
							</button>
							<button type="button" className="primary-button" onClick={this.reset}>
								<RotateCcw size={14} /> 重试渲染
							</button>
						</div>
					</div>
				</div>
			);
		}

		return (
			<div className={`cc-error-boundary-inline is-${variant}`} role="alert">
				<div className="cc-error-boundary-row">
					<span className="cc-error-boundary-title">
						<AlertTriangle size={14} aria-hidden="true" />
						<strong>{title}</strong>
						<span>{error.message}</span>
					</span>
					<button type="button" className="cc-mini-btn" onClick={this.reset}>
						<RotateCcw size={12} /> 重试
					</button>
				</div>
			</div>
		);
	}
}
