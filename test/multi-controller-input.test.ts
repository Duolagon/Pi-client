import assert from "node:assert/strict";
import { test } from "node:test";
import { controllerArgumentsRetry, controllerInstructions, controllerMaxChars, controllerPrompt, controllerTranscript, parseControllerArguments, type ControllerBlock, type ControllerMessage } from "../src/multi-controller-input.ts";

const system = "Follow project instructions.";
const tools = [{ name: "read", parameters: { type: "object" } }];
const user = (content: string): ControllerMessage => ({ role: "user", content });
const toolCall = (id: string): ControllerBlock => ({ type: "toolCall", name: "read", id, arguments: { path: "demo.txt" } });
const call = (id: string): ControllerMessage => ({ role: "assistant", content: [toolCall(id)] });
const result = (id: string, text: string): ControllerMessage => ({ role: "toolResult", toolName: "read", toolCallId: id, isError: true, content: [{ type: "text", text }] });
const serialize = (messages: ControllerMessage[]) => controllerTranscript(system, tools, messages);

test("Codex counts the final instruction prefix, JSON escaping and Unicode code points at the native boundary", () => {
	const sample = '汉😀\n"\\';
	const original = { system, tools, messages: [user(sample)] };
	assert.equal(serialize(original.messages), JSON.stringify(original));
	const remaining = controllerMaxChars - Array.from(controllerPrompt(JSON.stringify(original))).length;
	const messages = [user(sample + "x".repeat(remaining))];
	const exact = serialize(messages);
	assert.equal(Array.from(controllerPrompt(exact)).length, controllerMaxChars);
	assert.deepEqual(JSON.parse(exact).messages, messages);
	assert.throws(() => controllerPrompt(exact + "a"), /1,048,576/);
	assert.throws(() => serialize([user(sample + "x".repeat(remaining + 1))]), /拆分当前请求/);
});

test("the reported 1,186,247-character prompt retains recent complete turns and the current user request", () => {
	const messages = [user(""), call("past"), result("past", "old"), user("recent"), call("new"), result("new", "keep"), user("continue")];
	const original = JSON.stringify({ system, tools, messages });
	messages[0] = user("x".repeat(1_186_247 - controllerInstructions.length - original.length));
	assert.equal(controllerInstructions.length + JSON.stringify({ system, tools, messages }).length, 1_186_247);
	const packed = JSON.parse(serialize(messages));
	assert.deepEqual(packed.messages, messages.slice(3));
	assert.ok(packed.historyNotice);
	assert.deepEqual(packed.tools, tools);
	assert.equal(packed.system, system);
});

test("oversized active tool results retain their call IDs, failure state and a marked head and tail", () => {
	const messages = [user("First instruction"), call("r"), result("r", "BEGIN" + "😀\n".repeat(400_000) + "END")];
	const copy = structuredClone(messages);
	const packed = JSON.parse(serialize(messages));
	assert.deepEqual(packed.messages.slice(0, 2), messages.slice(0, 2));
	assert.equal(packed.messages[2].toolCallId, "r");
	assert.equal(packed.messages[2].isError, true);
	assert.match(packed.messages[2].content[0].text, /^BEGIN[\s\S]*tool output omitted[\s\S]*END$/);
	assert.ok(packed.messages[2].content[0].text.isWellFormed());
	assert.deepEqual(messages, copy);
});

test("one long turn removes whole old tool exchanges and retains the user's request and the last parallel batch", () => {
	const messages: ControllerMessage[] = [
		user("current task"), { role: "assistant", content: [{ type: "text", text: "a".repeat(controllerMaxChars) }, toolCall("earlier")] },
		result("earlier", "old"), { role: "assistant", content: [toolCall("a"), toolCall("b")] }, result("a", "one"), result("b", "two"),
	];
	const packed = JSON.parse(serialize(messages));
	assert.deepEqual(packed.messages, [messages[0], ...messages.slice(3)]);
	assert.throws(() => controllerTranscript("s".repeat(controllerMaxChars), tools, [user("required")]), /系统提示/);
});

test("controller tool arguments repair lone backslashes and reject anything that is not a JSON object", () => {
	assert.deepEqual(parseControllerArguments('{"path":"a.txt"}'), { path: "a.txt" });
	assert.deepEqual(parseControllerArguments('{"pattern":"\\d+\\.ts"}'), { pattern: "\\d+\\.ts" });
	assert.deepEqual(parseControllerArguments('{"pattern":"\\\\d \\d","q":"say \\"hi\\" \\u00e9\\n"}'), { pattern: "\\d \\d", q: 'say "hi" \u00e9\n' });
	assert.deepEqual(parseControllerArguments('{"path":"C:\\Users\\x"}'), { path: "C:\\Users\\x" });
	for (const text of ["[1]", "null", "42", '"text"', "{", '{"a":1'])
		assert.equal(parseControllerArguments(text), undefined, text);
	assert.match(controllerArgumentsRetry(["grep", "bash"]), /grep, bash/);
});
