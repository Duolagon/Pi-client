import assert from "node:assert/strict";
import { test } from "node:test";
import { selectPlacement } from "../src/renderer/select-placement.ts";

const viewport = { width: 780, height: 520 };
const trigger = { left: 386, right: 750, top: 450, bottom: 486, width: 364 };
const menu = { direction: "down", align: "left", field: true, count: 18, searchable: true } as const;

test("searchable selects open on the roomier side with a stable search field", () => {
	const placement = selectPlacement(trigger, viewport, menu);
	assert.equal(placement.dir, "up");
	assert.equal(placement.style.right, 30);
	assert.equal(placement.style.height, 300);
	assert.equal(placement.style.bottom, viewport.height - trigger.top + 6);
	const centered = selectPlacement({ ...trigger, top: 240, bottom: 276 }, viewport, { ...menu, direction: "up" });
	assert.equal(centered.dir, "down");
	assert.equal(centered.style.top, 282);
	assert.equal(centered.style.maxHeight, viewport.height - 282 - 12);
});

test("small menus retain their intended direction and oversized fields fit the window", () => {
	const short = selectPlacement({ ...trigger, top: 340, bottom: 376 }, viewport, { ...menu, searchable: false, count: 3 });
	assert.equal(short.dir, "down");
	assert.equal(short.style.height, "auto");
	for (const align of ["left", "right"] as const) {
		for (const width of [360, 780, 1440]) {
			for (const left of [-20, 0, width / 2, width - 60]) {
				for (const fieldWidth of [80, 215, 415, 900]) {
					const { style } = selectPlacement({ ...trigger, left, right: left + fieldWidth, width: fieldWidth }, { ...viewport, width }, { ...menu, align });
					const inset = Number(style.left === "auto" ? style.right : style.left);
					assert.ok(inset >= 12);
					assert.ok(style.minWidth <= style.maxWidth);
					assert.ok(inset + style.maxWidth <= width - 12);
				}
			}
		}
	}
});
