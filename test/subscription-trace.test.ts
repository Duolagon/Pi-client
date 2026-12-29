import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { parseSubscriptionTrace, subscriptionReporter, type SubscriptionTrace } from "../src/subscription-trace.ts";
import { applyEvent, applyLiveEvent, transcript } from "../src/transcript.ts";
import { subscriptionWait } from "../src/renderer/run-status.ts";

test("stage reports are bounded, content-free and independently correlated", () => {
	const samples: SubscriptionTrace[] = [];
	const id = "sub:" + randomUUID();
	const report = subscriptionReporter(id, 1, sample => samples.push(sample));
	report("spawn");
	for (let i = 0; i < 4802; i++) report("item");
	report("retry");
	report("completed");
	assert.deepEqual(samples.map(sample => sample.stage), ["spawn", "item", "retry", "completed"]);
	const final = samples.at(-1)!;
	assert.equal(final.items, 4802);
	assert.equal(final.retries, 1);
	assert.deepEqual(parseSubscriptionTrace(JSON.stringify({...final, text:"secret", arguments:"secret"})), final);
	for (const bad of [{id:"secret"}, {stage:"secret"}, {items:1.2}, {lastItemMs:final.elapsedMs+1}, {attempt:3}, {retries:-1}])
		assert.equal(parseSubscriptionTrace(JSON.stringify({...final, ...bad})), undefined);
	const retry = subscriptionReporter(id, 2, sample => samples.push(sample));
	retry("spawn");
	assert.equal(samples.at(-1)?.items, 0);
	assert.equal(samples.at(-1)?.attempt, 2);
	assert.doesNotThrow(() => subscriptionReporter(id, 1, () => {throw new Error();})("exit"));
});

test("progress survives reload but cannot overwrite another live request or resurrect a stopped turn", () => {
	const id = "sub:" + randomUUID();
	const message = {...fauxAssistantMessage(""), content:[], provider:CHATGPT_PROVIDER, responseId:id};
	const sample: SubscriptionTrace = { id, attempt:1, stage:"item", items:1, elapsedMs:1, lastItemMs:1, retries:0 };
	const event = {type:"subscription_progress" as const, sample};
	const live = applyLiveEvent({assistant:message,tools:{}}, event);
	const restored = transcript([], live);
	assert.equal(restored.subscription, sample);
	assert.equal(subscriptionWait(1,31001,restored.subscription?.stage)?.label, "订阅已返回进展，可停止");
	assert.equal(subscriptionWait(1,1001,"completed")?.label, "正在确认订阅回复");
	const next = applyEvent(restored, {type:"message_start", message:{...message,responseId:"sub:"+randomUUID()}});
	assert.equal(applyEvent(next,event).subscription, undefined);
	const ended = applyLiveEvent(live, {type:"message_end",message:{...message,stopReason:"aborted"}});
	assert.equal(applyLiveEvent(ended,event).subscription, undefined);
});

test("stream progress is rate limited and a silent gap is measured from the last sample", () => {
	const samples: SubscriptionTrace[] = [];
	const report = subscriptionReporter("sub:" + randomUUID(), 1, sample => samples.push(sample));
	for (let i = 0; i < 5000; i++) report("nativeText");
	for (let i = 0; i < 5000; i++) report("nativeTool");
	assert.deepEqual(samples.map(x => x.stage), ["nativeText", "nativeTool"]);
	assert.match(subscriptionWait(1000, 27000, "nativeTool", 11000)!.label, /15 秒无新进展/);
	assert.match(subscriptionWait(1000, 27000, "nativeTool", 25000)!.label, /准备工具参数/);
});
