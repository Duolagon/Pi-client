import assert from "node:assert/strict";
import test from "node:test";
import { verifyQuality } from "../scripts/verify-quality.mjs";

const issues = `| 编号 | 级别 | 状态 | 用户可见的故障 |
| --- | --- | --- | --- |
| PI-001 | P1 | verified | lost draft |`;
const matrix = `| 编号 | 用例 | 操作 | 通过条件 |
| --- | --- | --- | --- |
| PI-001 | queue | stop | recover |`;
const cases = { queue() {} };

test("release blocks unresolved high severity issues, even with a mapped test", () => {
	assert.equal(verifyQuality(issues, matrix, cases), 1);
	for (const severity of ["P0", "P1"]) {
		assert.throws(() => verifyQuality(issues.replace("P1 | verified", severity + " | open"), matrix, cases), /blocks release/);
	}
	assert.equal(verifyQuality(issues.replace("P1 | verified", "P2 | open"), matrix, cases), 1);
});

test("malformed records, duplicates, orphan IDs and missing tests fail closed", () => {
	for (const bad of [issues.replace("verified", "fixed"), issues.replace("P1", "P9"), issues + "\n" + issues.split("\n")[2],
		issues.replace("PI-001", "PI-002"), issues.replace("lost draft", ""), ""]) {
		assert.throws(() => verifyQuality(bad, matrix, cases));
	}
	assert.throws(() => verifyQuality(issues, matrix, {}));
	assert.throws(() => verifyQuality(issues, matrix, { ...cases, another() {} }));
	const unit = matrix.replace("queue", "test/example.test.ts");
	assert.throws(() => verifyQuality(issues, unit, {}));
	assert.equal(verifyQuality(issues, unit, {}, ["test/example.test.ts"]), 1);
});
