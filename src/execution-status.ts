/** A tool-free answer can be useful. Require explicit execution intent before flagging it. */
export function expectsToolUse(request: string): boolean {
	const text = request.replace(/(?:不要|不必|无需|禁止)调用其他工具/g, "").replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, "").trim();
	if (/(?:不要|无需|不必|禁止|不能|勿|不允许|先不)(?:实际)?(?:操作|动手|调用|使用|执行|运行|读取|改动|修改)|仅(?:分析|解释)|只(?:需|要)?(?:分析|解释)|\b(?:do not|don't|without) (?:run|use|call|edit|read)\b/i.test(text)) return false;
	return /^(?:请|麻烦)?(?:你)?(?:实际|直接|先|仅|只|帮我)?(?:读取|编辑|修改|打开|检查)\s*\x60?[\w./-]+\.\w+\b/iu.test(text) ||
		/(?:^|[：:，,。！;；\n]\s*)(?:请|麻烦)?(?:你)?(?:实际|直接|先|仅|只|务必)?(?:调用|用|使用)\s*(?:内置\s*)?\x60?(?:read|edit|write|bash)\b/iu.test(text) ||
		/^(?:请)?(?:实际|直接|仅|只)?(?:执行|运行)\s*\x60?(?:node --test|npm (?:run|test)|pnpm test|pytest)\b/iu.test(text) ||
		/^(?:please )?(?:use|call) (?:the )?\x60?(?:read|edit|write|bash)\b/i.test(text);
}

/** A narrow allowlist. Unknown clauses, measured values and success claims still go to review. */
export function isNonExecutionNotice(reply: string): boolean {
	if (reply.length > 1200 || !/(?:未|没有|无法|不可用)/u.test(reply)) return false;
	const text = reply.replace(/\*\*/g, "").replace(/\x60(?:[\w./-]+|node --test [\w./-]+|\w+\([\d, -]+\))\x60/g, "@");
	const parts = text.split(/[。！!，,；;\n]+/).map(s => s.replace(/^[-•\s]+/, "").trim()).filter(Boolean);
	const notices = [
		/^(?:本次会话|当前会话|我)?(?:未提供|没有|无法使用)\s*(?:@\s*、?\s*)*(?:本地)?工具$/,
		/^仅(?:有|提供)(?:网页检索|网页搜索|搜索|只读)类?工具$/, /^因此[：:]?$/,
		/^(?:未|没有|无法)(?:读取|修改|运行|执行|实测)\s*(?:任何文件|文件|命令|测试|@(?:\s*和\s*@)?)?$/,
		/^无法确认(?:原实现|当前实现|文件内容|实际结果)$/, /^[\p{L}\d@ -]{1,40}的修复未进行$/u,
		/^(?:因此)?没有(?:实际)?(?:通过数|测试结果|执行结果)可报告$/, /^无法给出(?:实际)?(?:返回值|结果)$/,
		/^按需求语义应返回\s*-?\d+$/, /^但这是推断而非实测结果$/,
		/^如需继续$/, /^请在(?:具备|支持)(?:本地)?(?:文件读写|工具调用|命令执行)(?:与命令执行)?(?:能力)?的会话中重试(?:此任务)?$/,
	];
	if (/通过了|全部通过|已(?:成功|完成|修改|修复|执行)|实测为/.test(text)) return false;
	return parts.some(s => /^(?:未|没有|无法)(?:读取|修改|运行|执行|实测)/.test(s)) &&
		parts.every(s => notices.some(pattern => pattern.test(s)));
}
