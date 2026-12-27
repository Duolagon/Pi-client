import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { reliabilityCases } from "./verify-reliability.mjs";

function table(markdown, header) {
	const rows = new Map();
	const lines = markdown.trim().split(/\r?\n/);
	const start = lines.findIndex(line => line.startsWith("|"));
	assert.equal(lines[start], header, "Missing or malformed quality table header");
	assert.match(lines[start + 1], /^\|(?:\s*-{3,}\s*\|){4}$/);
	for (const line of lines.slice(start + 2)) {
		const [left, id, a, b, detail, right, ...extra] = line.split("|").map(cell => cell.trim());
		assert.ok(left === "" && right === "" && !extra.length && /^PI-\d{3,}$/.test(id) && a && b && detail,
			"Malformed quality row: " + line);
		assert.ok(!rows.has(id), "Duplicate defect " + id);
		rows.set(id, [a, b]);
	}
	assert.ok(rows.size, "Empty quality table");
	return rows;
}

export function verifyQuality(issues, matrix, cases, unitTests = []) {
	const defects = table(issues, "| 编号 | 级别 | 状态 | 用户可见的故障 |");
	const coverage = table(matrix, "| 编号 | 用例 | 操作 | 通过条件 |");
	assert.deepEqual([...defects.keys()].sort(), [...coverage.keys()].sort(), "Unmatched defect and regression IDs");
	const tested = new Set();
	for (const [id, [severity, state]] of defects) {
		assert.match(severity, /^P[0-3]$/, id);
		assert.match(state, /^(open|verified)$/, id);
		assert.ok(state === "verified" || !["P0", "P1"].includes(severity), id + " blocks release");
		const [name] = coverage.get(id);
		if (name === "-" && state === "open") continue;
		if (name.startsWith("test/")) {
			assert.ok(unitTests.includes(name), id + " has no runnable test file");
			continue;
		}
		assert.ok(Object.hasOwn(cases, name) && typeof cases[name] === "function", id + " has no runnable regression");
		tested.add(name);
	}
	assert.deepEqual([...tested].sort(), Object.keys(cases).sort(), "Undocumented regression");
	return defects.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
	const tests = readdirSync(new URL("../test/", import.meta.url), { withFileTypes: true })
		.filter(file => file.isFile() && file.name.endsWith(".test.ts")).map(file => "test/" + file.name);
	const count = verifyQuality(read("KNOWN-ISSUES.md"), read("REGRESSION-MATRIX.md"), reliabilityCases().cases, tests);
	console.log("Quality records checked:", count, "· run verify:ui for packaged behavior");
}
