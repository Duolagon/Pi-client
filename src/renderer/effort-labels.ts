const EFFORT_LABELS: Record<string, string> = {
	off: "关闭 (off)",
	on: "开启 (on)",
	minimal: "极简 (minimal)",
	low: "低 (low)",
	medium: "中 (medium)",
	high: "高 (high)",
	xhigh: "极高 (xhigh)",
	max: "最大 (max)",
	ultra: "超强 (ultra)",
};
export function formatEffort(effort?: string): string {
	return effort ? (EFFORT_LABELS[effort] ?? effort) : "通道默认";
}
