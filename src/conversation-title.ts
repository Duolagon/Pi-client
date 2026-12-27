// Local only. Use the user's words rather than inventing context for short follow-ups.
export function suggestConversationTitle(message: string) {
	const first = message.trim().split(/\r?\n/, 1)[0].trim();
	if (!first) return "";
	const references = new Set<string>();
	const plain = first.replace(/https?:\/\/[^\s，。！？、）】」<>]+/giu, raw => {
		try {
			const url = new URL(raw);
			const host = url.hostname.replace(/^www\./, "");
			const parts = url.pathname.split("/").filter(Boolean);
			const competition = parts[0] === "competitions" && parts[1];
			references.add(competition || host);
		} catch { /* Do not expose credentials from a partial URL. */ }
		return " ";
	}).replace(/\s+/gu, " ").trim();
	const action = plain.replace(/^(?:麻烦你|请你|请|麻烦)?(?:帮我|给我)?(?=(?:检查|排查|查看|调研|修复|分析|完成|优化|整理|对比|编写|实现|开发|修改|设计|测试|重构|增加|添加|解决|总结|更新|查找|翻译|解释|生成|创建|写|看))/u, "")
		.replace(/^(检查|查看|调研|分析|排查|对比|整理|测试|优化)一下(?=.)/u, "$1")
		.replace(/^(完成|参加)这个比赛$/u, "$1比赛")
		.replace(/[。！？]+$/u, "").trim();
	const text = [action || plain, ...references].filter(Boolean).join(" · ") || "网页链接";
	// Prefer a complete leading clause. Count code points to avoid splitting surrogate pairs.
	const chars = Array.from(text);
	if (chars.length <= 23) return text;
	const clause = text.split(/[，。；！？]|,\s|[：:]\s/u, 1)[0].trim();
	if (Array.from(clause).length >= 8 && Array.from(clause).length <= 23) return clause;
	const limit = /[\u3400-\u9fff]/u.test(text) ? 23 : 44;
	return chars.length > limit ? chars.slice(0, limit - 1).join("").trimEnd() + "…" : text;
}
