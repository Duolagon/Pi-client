import type { GrailState } from "./shared.ts";

export interface GrailWatchTarget {
	conversationId: string;
	project: string;
}

/** A new file can appear after Git enumerates paths but before the first state reply.
 * Subscribe first, and only let the most recent active read retire the subscription. */
export function createGrailStateReader(
	service: {
		grailWatchTarget(): GrailWatchTarget | undefined;
		grailState(id: string): Promise<GrailState>;
	},
	setTarget: (target?: GrailWatchTarget) => void,
) {
	let latest = 0;
	return async (id: string) => {
		const target = service.grailWatchTarget();
		if (target && target.conversationId !== id) return service.grailState(id);
		const revision = ++latest;
		setTarget(target);
		let keepWatching = false;
		try {
			const state = await service.grailState(id);
			keepWatching = state.readiness === "ready" || state.readiness === "clean" || state.readiness === "needs-trust";
			return state;
		} finally {
			if (target && revision === latest && !keepWatching) setTarget(undefined);
		}
	};
}
