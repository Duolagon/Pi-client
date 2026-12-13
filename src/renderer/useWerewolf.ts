import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopWerewolfAPI, WerewolfState } from "../werewolf-types.ts";

export function useWerewolf(api: DesktopWerewolfAPI | undefined, conversationId: string | undefined, enabled: boolean) {
	const [lastState, setState] = useState<WerewolfState>();
	const [toggling, setToggling] = useState(false);
	const toggleInFlight = useRef(false);
	const activeId = useRef(conversationId);
	const revision = useRef(0);
	activeId.current = conversationId;
	const state = lastState?.conversationId === conversationId ? lastState : undefined;

	useEffect(() => {
		if (!api || !conversationId) return;
		let disposed = false;
		const requestedRevision = ++revision.current;
		const unsubscribe = api.onEvent((next) => {
			if (disposed || next.conversationId !== activeId.current) return;
			revision.current++;
			setState(next);
		});
		void api.state(conversationId).then((next) => {
			if (!disposed && activeId.current === conversationId && revision.current === requestedRevision) setState(next);
		}).catch(() => {});
		return () => {
			disposed = true;
			unsubscribe();
		};
	}, [api, conversationId, enabled]);

	const toggle = useCallback(async () => {
		if (!api || !state || toggleInFlight.current) return;
		toggleInFlight.current = true;
		setToggling(true);
		const requestedRevision = revision.current;
		try {
			const next = await api.setEnabled(state.conversationId, !state.enabled);
			if (activeId.current !== state.conversationId) return;
			if (revision.current === requestedRevision) setState(next);
			return next;
		} finally {
			toggleInFlight.current = false;
			setToggling(false);
		}
	}, [api, state]);

	const configure = useCallback(async (options: Parameters<DesktopWerewolfAPI["configure"]>[1]) => {
		if (!api || !state || toggleInFlight.current) return;
		toggleInFlight.current = true;
		setToggling(true);
		try {
			const requestedRevision = revision.current;
			const next = await api.configure(state.conversationId, options);
			if (activeId.current === state.conversationId && revision.current === requestedRevision) setState(next);
		} finally {
			toggleInFlight.current = false;
			setToggling(false);
		}
	}, [api, state]);

	const setDisputed = useCallback(async (reviewId: string, claimId: string, disputed: boolean) => {
		if (!api?.setDisputed || !conversationId || activeId.current !== conversationId) return;
		const requestedRevision = revision.current;
		const next = await api.setDisputed(conversationId, reviewId, claimId, disputed);
		if (activeId.current === conversationId && revision.current === requestedRevision) setState(next);
	}, [api, conversationId]);

	return { state, toggle, toggling, configure, setDisputed: api?.setDisputed ? setDisputed : undefined };
}
