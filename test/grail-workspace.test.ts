import assert from "node:assert/strict";
import { test } from "node:test";
import type { GrailState } from "../src/shared.ts";
import { createGrailStateReader, type GrailWatchTarget } from "../src/grail-workspace.ts";

const first = { conversationId: "a", project: "/demo" };
const second = { conversationId: "b", project: "/other" };
function state(conversationId: string, readiness: GrailState["readiness"]): GrailState {
	return { conversationId, readiness, wish: 0, verdicts: [], hasDiff: readiness === "ready" };
}

test("an external edit during the first Git scan can trigger a refresh without focus or polling", async () => {
	const scanned = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let edited = false;
	let subscribed: GrailWatchTarget | undefined;
	const read = createGrailStateReader({
		grailWatchTarget: () => first,
		async grailState(id) {
			const result = state(id, edited ? "needs-trust" : "clean");
			scanned.resolve();
			await release.promise;
			return result;
		},
	}, target => { subscribed = target; });
	const initial = read(first.conversationId);
	await scanned.promise;
	edited = true;
	assert.deepEqual(subscribed, first);
	const refresh = read(subscribed.conversationId);
	release.resolve();
	assert.equal((await initial).readiness, "clean");
	assert.equal((await refresh).readiness, "needs-trust");
	assert.deepEqual(subscribed, first);
});

test("late or inactive reads cannot retire a newer workspace watch, including within the same conversation", async () => {
	let active = first;
	const targets: (GrailWatchTarget | undefined)[] = [];
	const delayed = Promise.withResolvers<GrailState>();
	let slow = true;
	const read = createGrailStateReader({
		grailWatchTarget: () => active,
		grailState: async id => slow ? delayed.promise : state(id, "clean"),
	}, target => targets.push(target));
	const pending = read("a");
	slow = false;
	await read("a");
	delayed.resolve(state("a", "no-checkpoint"));
	await pending;
	assert.deepEqual(targets, [first, first]);
	active = second;
	await read("b");
	await read("a");
	assert.deepEqual(targets, [first, first, second]);
});

test("opting out never starts a watch and no-checkpoint only watches during the read", async () => {
	let enabled = false;
	const targets: (GrailWatchTarget | undefined)[] = [];
	const read = createGrailStateReader({
		grailWatchTarget: () => enabled ? first : undefined,
		grailState: async id => state(id, enabled ? "no-checkpoint" : "disabled"),
	}, target => targets.push(target));
	await read("a");
	assert.deepEqual(targets, [undefined]);
	enabled = true;
	await read("a");
	assert.deepEqual(targets, [undefined, first, undefined]);
});

test("a failed state read releases its watch, propagates the error and permits retry", async () => {
	for (const synchronous of [true, false]) {
		const targets: (GrailWatchTarget | undefined)[] = [];
		const error = new Error("state unavailable");
		let retry = false;
		const read = createGrailStateReader({
			grailWatchTarget: () => first,
			grailState(id) {
				if (retry) return Promise.resolve(state(id, "ready"));
				if (synchronous) throw error;
				return Promise.reject(error);
			},
		}, target => targets.push(target));
		await assert.rejects(read("a"), e => e === error);
		assert.deepEqual(targets, [first, undefined]);
		retry = true;
		assert.equal((await read("a")).readiness, "ready");
		assert.deepEqual(targets, [first, undefined, first]);
	}
});

test("late failures cannot cancel a newer watch for the same or a different conversation", async () => {
	for (const next of [first, second]) {
		let active = first;
		const targets: (GrailWatchTarget | undefined)[] = [];
		const delayed = Promise.withResolvers<GrailState>();
		let initial = true;
		const read = createGrailStateReader({
			grailWatchTarget: () => active,
			grailState: async id => initial ? delayed.promise : state(id, "clean"),
		}, target => targets.push(target));
		const pending = read("a");
		initial = false;
		active = next;
		await read(next.conversationId);
		delayed.reject(new Error("stale read"));
		await assert.rejects(pending, /stale read/);
		assert.deepEqual(targets, [first, next]);
	}
});
