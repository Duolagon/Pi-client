import assert from "node:assert/strict";

export async function verifySidebarPinned({ page, ids, side, button, headings, row, shot, openMore }) {
	const pinned = id => side().locator('.history-pinned [data-conv-id="' + id + '"]');
	const activate = async id => {
		await row(id).click();
		await side().locator('[aria-current="page"][data-conv-id="' + id + '"]').waitFor();
	};
	const togglePin = async (id, action) => {
		await row(id).click({ button: "right" });
		await page.getByRole("menuitem", { name: action, exact: true }).click();
	};
	const stable = async () => {
		assert.deepEqual(await headings(), ["website", "pi-client-demo"]);
		assert.equal(await side().locator(".history-other").count(), 0);
		assert.equal(await row(ids.pinned).count(), 1);
		assert.equal(await row(ids.original).count(), 1);
		assert.equal(await row(ids.audit).count(), 0);
	};

	await togglePin(ids.original, "置顶");
	await pinned(ids.original).waitFor();
	await stable();
	await shot("pin-only-before");
	await activate(ids.parent);
	await stable();
	await shot("pin-only-after");
	await button("收起 pi-client-demo").click();
	await pinned(ids.original).waitFor();
	await activate(ids.pinned);
	await button("收起 pi-client-demo").waitFor();
	await stable();

	// The last non-archived chat remains pinned while the user changes projects.
	await activate(ids.parent);
	await page.evaluate(async ({ original, audit }) => {
		await window.pi.updateConversationMeta(original, { archived: true });
		await window.pi.updateConversationMeta(audit, { pinned: true });
	}, ids);
	await openMore("刷新会话");
	await pinned(ids.original).waitFor({ state: "hidden" });
	assert.deepEqual(await headings(), ["website", "pi-client-demo"]);
	assert.equal(await pinned(ids.pinned).count(), 1);
	assert.equal(await row(ids.audit).count(), 0);
	await button("临时验收项目 (1)").click();
	await row(ids.audit).waitFor();
	assert.equal(await row(ids.audit).count(), 1);
	assert.equal(await pinned(ids.audit).count(), 0);
	await button("临时验收项目 (1)").click();
	await page.evaluate(async ({ original, audit }) => {
		await window.pi.updateConversationMeta(audit, { pinned: false });
		await window.pi.updateConversationMeta(original, { archived: false });
	}, ids);
	await openMore("刷新会话");
	await pinned(ids.original).waitFor();
	await stable();
	await togglePin(ids.original, "取消置顶");
	await pinned(ids.original).waitFor({ state: "hidden" });
	await activate(ids.original);
	await stable();
	console.log("✓ All-pinned projects survive switching, folding, archiving and audit pinning without duplicate rows");
}
