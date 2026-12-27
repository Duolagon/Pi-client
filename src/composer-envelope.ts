import { createHmac, timingSafeEqual } from "node:crypto";
import { composerDraftLayout, type ComposerDraft, type ComposerDraftLayout } from "./composer-draft.ts";

/** Authenticate private delivery metadata over the text-only Pi RPC. Keep the legacy attachment-only encoding for older callers. */
export function tagComposerPrompt(text: string, draft: ComposerDraft, token: string, deliveryId?: string): string {
	if (deliveryId !== undefined) {
		const data = Buffer.from(JSON.stringify({
			desktopDeliveryId: deliveryId,
			...(draft.attachments.length ? { desktopDraft: composerDraftLayout(draft) } : {}),
		})).toString("base64url");
		const signature = createHmac("sha256", token).update(data).update("\n").update(text).digest("hex");
		return `${text}\n\n[pi-desktop-delivery:${signature}:${data}]`;
	}
	const layout = Buffer.from(JSON.stringify(composerDraftLayout(draft))).toString("base64url");
	const signature = createHmac("sha256", token).update(layout).digest("hex");
	return `${text}\n\n[pi-desktop-draft:${signature}:${layout}]`;
}

export function readDeliveryTag(text: string, token: string) {
	const tag = /\n\n\[pi-desktop-delivery:([a-f0-9]{64}):([A-Za-z0-9_-]+)\]$/.exec(text);
	if (!tag) return;
	const clean = text.slice(0, tag.index);
	const signature = createHmac("sha256", token).update(tag[2]).update("\n").update(clean).digest("hex");
	if (!timingSafeEqual(Buffer.from(signature), Buffer.from(tag[1]))) throw new Error("Invalid desktop delivery signature");
	const delivery = JSON.parse(Buffer.from(tag[2], "base64url").toString("utf8"));
	return { text: clean, delivery };
}

export function readComposerTag(text: string, token: string): { text: string; layout: ComposerDraftLayout } | undefined {
	for (const match of text.matchAll(/\n\n\[pi-desktop-draft:([a-f0-9]{64}):([A-Za-z0-9_-]+)\]/g)) {
		const signature = createHmac("sha256", token).update(match[2]).digest("hex");
		if (!timingSafeEqual(Buffer.from(signature), Buffer.from(match[1]))) continue;
		return {
			text: text.slice(0, match.index) + text.slice(match.index + match[0].length),
			layout: JSON.parse(Buffer.from(match[2], "base64url").toString("utf8")) as ComposerDraftLayout,
		};
	}
}
