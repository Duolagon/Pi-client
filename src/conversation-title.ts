// Only for navigation metadata and previews. Never change the prompt or the session transcript.
const hidden = "[已隐藏]";
const webLink = /https?:\/\/[^\s，。！？、）】」<>]+/giu;

// In Chinese text a URL is often immediately followed by the object of a verb.
// Treat query values conservatively: never put the value itself back in a title.
function splitLink(raw: string) {
	// Skip userinfo and any earlier path/query segment, even if it contains CJK.
	const boundary = Math.max(raw.lastIndexOf("@"), raw.lastIndexOf("?"), raw.lastIndexOf("#"), raw.lastIndexOf("&"));
	const suffix = /\p{Script=Han}/u.exec(raw.slice(boundary + 1));
	if (!suffix) return { url: raw, after: "" };
	const offset = boundary + 1 + suffix.index;
	const prefix = raw.slice(0, offset);
	const after = raw.slice(offset);
	if (!URL.canParse(prefix) || /[=&#?]/u.test(after)) return { url: raw, after: "" };
	if (/[?#]/u.test(prefix)) {
		const secretParam = /[?&#][^=&?#]*(?:token|secret|pass|auth|key|code|signature)[^=&?#]*=/iu;
		const prose = secretParam.test(prefix)
			? /^(?:的|我的)(?:访问权限|权限|计费明细|账单|配额|额度|状态|设置|配置|用量)$/u
			: /^(?:的|我|这个|该|中|上|里|是否|能否|查看|检查|分析|帮我)/u;
		if (/[=&#?]$/u.test(prefix) || !prose.test(after))
			return { url: raw, after: "" };
	}
	return { url: prefix, after };
}

// Hide the rest of a credential field, including quoted values with spaces and
// additional login fields. Work before cropping so a partial secret cannot escape.
const credential = /(密码|口令|密钥|秘钥|令牌|验证码|助记词|私钥|账号|帐号|用户名|\b(?:[\w-]{1,64}[_-])?(?:password|passwd|passphrase|secret|api[ _-]?key|access[ _-]?key|authorization|bearer|token|pwd|otp)\b)["']?(?:\s*([:：=]|为|是|\bis\b)\s*|\s+|(?=[a-z0-9]))/giu;
const topic = /^(?:用量|消耗|统计|数量|价格|计算|换算|设置|配置|管理|预算|计费|上限|限制|不生效|输入框|usage\b|settings\b|budget\b|limit\b|count\b)/iu;
const credentialValue = /\b(?:sk-|pk-|rk-|gh[pousr]_|github_pat_|xox[abpr]-|AIza)[a-zA-Z0-9_-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----/gu;
const login = /(?:登[录陆](?:到|至)?|\b(?:login|ssh)\b)\s*(?:(?:服务器|主机)\s*)?(?:https?:\/\/|·\s*)?(?:[\w.-]+@|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\]|[\w-]+\.[a-z]{2,}\b|[\w-]+\s+(?=[\w-]*\d)[\w-]+)/iu;

function maskFields(text: string) {
	const match = login.exec(text);
	if (match) text = text.slice(0, match.index) + "登录 " + hidden;
	text = text.replace(credentialValue, hidden);
	for (const field of text.matchAll(credential)) {
		const value = text.slice(field.index + field[0].length);
		if (!value || (!field[2] && topic.test(value))) continue;
		return text.slice(0, field.index) + field[1] + " " + hidden;
	}
	return text;
}

/** Preserve ordinary user-supplied names. Hide URL userinfo and secret parameters as well. */
export function safeConversationTitle(text: string) {
	const clean = text.replace(webLink, raw => {
		const { url, after } = splitLink(raw);
		try {
			const parsed = new URL(url);
			if (parsed.username || parsed.password || parsed.search || parsed.hash)
				return parsed.origin + after;
		} catch { return "网页链接" + after; }
		return raw;
	});
	return maskFields(clean);
}

// Local only. Use the user's words rather than inventing context for short follow-ups.
export function suggestConversationTitle(message: string) {
	const first = message.trim().split(/\r?\n/, 1)[0].trim();
	if (!first) return "";
	const references = new Set<string>();
	const body = first.replace(webLink, raw => {
		const { url, after } = splitLink(raw);
		try {
			const parsed = new URL(url);
			const host = parsed.hostname.replace(/^www\./, "");
			const parts = parsed.pathname.split("/").filter(Boolean);
			const competition = parts[0] === "competitions" && parts[1];
			references.add(competition || host);
		} catch { /* Do not expose credentials from a partial URL. */ }
		return " " + after;
	}).replace(/\s+/gu, " ").trim();
	const plain = maskFields(body);
	const action = plain.replace(/^(?:麻烦你|请你|请|麻烦)?(?:帮我|给我)?(?=(?:检查|排查|查看|调研|修复|分析|完成|优化|整理|对比|编写|实现|开发|修改|设计|测试|重构|增加|添加|解决|总结|更新|查找|翻译|解释|生成|创建|写|看))/u, "")
		.replace(/^(检查|查看|调研|分析|排查|对比|整理|测试|优化)一下(?=.)/u, "$1")
		.replace(/^(检查|查看|调研|分析|排查|对比|整理|测试|优化) +的?(?=[\p{Script=Han}])/u, "$1")
		.replace(/^(完成|参加)这个比赛$/u, "$1比赛")
		.replace(/[。！？]+$/u, "").trim();
	const text = maskFields([action || plain, ...references].filter(Boolean).join(" · ")) || "网页链接";
	// Prefer a complete leading clause. Count code points to avoid splitting surrogate pairs.
	const chars = Array.from(text);
	if (chars.length <= 23 || (text.endsWith(hidden) && chars.length <= 23 + hidden.length)) return text;
	if (references.size && action && Array.from(action).length <= 23) return maskFields(action);
	const clause = text.split(/[，。；！？]|,\s|[：:]\s/u, 1)[0].trim();
	if (Array.from(clause).length >= 8 && Array.from(clause).length <= 23) return clause;
	const limit = /[\u3400-\u9fff]/u.test(text) ? 23 : 44;
	return chars.length > limit ? chars.slice(0, limit - 1).join("").trimEnd() + "…" : text;
}
