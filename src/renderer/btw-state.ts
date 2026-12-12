import type { BtwResult } from "../shared.ts";

interface BtwRequest {
	conversationId: string;
	question: string;
}

interface BtwCard {
	request: BtwRequest;
	loading: boolean;
	answer?: string;
	model?: string;
	notice?: string;
	error?: string;
}

export type BtwCards = ReadonlyMap<string, BtwCard>;
type BtwAction =
	| { type: "ask" | "close"; request: BtwRequest }
	| { type: "answer"; request: BtwRequest; result: BtwResult }
	| { type: "error"; request: BtwRequest; message: string };

/** Keep only the latest side question per conversation, in memory. Each submission
 * has a distinct request object, even if the same question is asked twice. */
export function updateBtwCards(cards: BtwCards, action: BtwAction): BtwCards {
	const { request } = action;
	const id = request.conversationId;
	if (action.type !== "ask" && cards.get(id)?.request !== request) return cards;
	const next = new Map(cards);
	switch (action.type) {
		case "ask":
			return next.set(id, { request, loading: true });
		case "close":
			next.delete(id);
			return next;
		case "error":
			return next.set(id, { request, loading: false, error: action.message || "侧问失败，请重试。" });
		case "answer": {
			const { model, truncated } = action.result;
			const answer = action.result.answer.trim();
			const notice = truncated ? (answer ? "已达到输出上限，回复不完整。" : "已达到输出上限，尚未生成正文。") : undefined;
			const error = !answer && !notice ? "模型未返回正文，请重新侧问。" : undefined;
			return next.set(id, { request, loading: false, model, answer, notice, error });
		}
	}
}
