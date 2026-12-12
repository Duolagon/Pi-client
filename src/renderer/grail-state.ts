import type { GrailEvent, GrailState, GrailStep } from "../shared.ts";

const sequence: GrailStep[] = ["diff", "objective", "distortion", "blind", "comparison"];

/** Apply live updates between snapshots without reviving a finished judgement or charging it twice. */
export function applyGrailEvent(state: GrailState | null, event: GrailEvent, now: number): GrailState | null {
	if (!state || event.conversationId !== state.conversationId) return state;
	const { running, verdicts } = state;
	switch (event.type) {
		case "grail_progress":
			if (verdicts.some(item => item.id === event.id)) return state;
			if (running?.id === event.id && sequence.indexOf(event.step) <= sequence.indexOf(running.step)) return state;
			if (running && running.id !== event.id && event.step !== "diff") return state;
			return { ...state, running: { id: event.id, step: event.step, startedAt: running?.id === event.id ? running.startedAt : now } };
		case "grail_failed":
			return running?.id === event.id ? { ...state, running: undefined } : state;
		case "grail_verdict": {
			const { verdict } = event;
			if (verdict.wish !== state.wish || (running && running.id !== verdict.id)) return state;
			if (verdicts.some(item => item.id === verdict.id)) return state;
			return {
				...state,
				running: undefined,
				verdicts: [...verdicts, verdict],
				spentUsd: state.spentUsd === undefined ? undefined : state.spentUsd + (verdict.usage?.cost ?? verdict.costUsd),
			};
		}
		case "grail_sealed":
			return event.wish <= state.wish ? state : {
				...state, wish: event.wish, running: undefined, stale: false, hasDiff: false,
				readiness: "no-checkpoint", readinessReason: undefined,
			};
		case "grail_workspace_changed":
			return state;
	}
}
