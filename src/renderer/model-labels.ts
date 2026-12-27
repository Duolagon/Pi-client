import type { PermissionMode } from "../shared.ts";

export const PERMISSION_SHORT_LABEL: Record<PermissionMode, string> = {
	ask: "手动确认",
	acceptEdits: "接受编辑",
	plan: "计划模式",
	auto: "全部放行",
	dontAsk: "默认拒绝",
	read: "只读",
};

export const PERMISSION_LABEL: Record<PermissionMode, string> = {
	...PERMISSION_SHORT_LABEL,
	dontAsk: `${PERMISSION_SHORT_LABEL.dontAsk}（未放行即拒绝）`,
	read: "只读模式",
};

export const THINKING_HINT: Record<string, string> = {
	off: "关闭",
	minimal: "极简",
	low: "低",
	medium: "中",
	high: "高",
	xhigh: "极高",
};
