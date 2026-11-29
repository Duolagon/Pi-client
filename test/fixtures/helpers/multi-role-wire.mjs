// Used on the model/CLI side of the packaged replay. No access to the parent's task store.
export function messageText(message) {
	return typeof message.content === "string" ? message.content : message.content.filter(b => b.type === "text").map(b => b.text).join("\n");
}

export function controllerStep(prompt, results, controller) {
	const [, action, token] = prompt.split(" ");
	if (!results.length) {
		const args = { description: "Multi role smoke", prompt: "ROLE_WRITE " + token, run_in_background: false };
		if (action === "review") args.review_of = token;
		return { args };
	}
	const result = JSON.parse(messageText(results.at(-1)));
	return { text: [controller, result.status, result.output || result.error].join(" | ") };
}

export function patchToken(prompt) {
	const original = /Original requirement \(JSON string\)\n\n"ROLE_WRITE ([a-z0-9-]+)"/.exec(prompt);
	if (!original || !prompt.includes("Patch (JSON string)") || !prompt.includes("+role-patch-" + original[1])) {
		throw new Error("Reviewer did not receive the original requirement and matching patch");
	}
	return original[1];
}
