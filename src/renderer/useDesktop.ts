import { executionNotice } from "./execution-notice.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Command, DesktopAPI, DesktopEvent, DesktopPromptResult, Snapshot, RpcExtensionUIRequest, BashResult, SessionActivity } from "../shared.ts";
import { emptyDraft, mergeDrafts, type ComposerAttachment, type ComposerDraft, type Prompt } from "../composer-draft.ts";
import { temporaryModelNotice } from "../model-routing.ts";
import { commandLogNotice } from "../command-log.ts";
import { clearWithdrawal, pendingWithdrawals, readDraft, writeDraft } from "./draft-storage.ts";
import { desktopErrorMessage, phaseFromEvent, phaseFromSnapshot, type RunPhase } from "./run-status.ts";
import { applyEvent, settleTranscript, transcript, type Transcript } from "./messages.ts";
import { useReadingTrail } from "./useReadingTrail.ts";

type CompactionEnd = Extract<DesktopEvent["event"], { type: "compaction_end" }>;
type CompactionCompletion = Pick<CompactionEnd, "reason"> & Pick<NonNullable<CompactionEnd["result"]>, "tokensBefore" | "estimatedTokensAfter">;

const snapshotWarnings = {
	metadata: "部分会话信息暂时无法刷新，仍可继续对话。",
	messages: "部分消息暂时无法同步，重新打开会话可重试。",
} satisfies Record<NonNullable<Snapshot["snapshotWarning"]>, string>;

function estimatePacketBytes(packet: DesktopEvent): number {
	const ev = packet.event;
	if (ev.type === "message_update") {
		let chars = 256;
		const ame = ev.assistantMessageEvent as {
			delta?: string;
			partial?: { content?: Array<{ text?: string; thinking?: string; partialJson?: string }> };
		} | undefined;
		if (Array.isArray(ame?.partial?.content)) {
			for (const b of ame.partial.content) {
				chars += (b.text?.length ?? 0) + (b.thinking?.length ?? 0) + (b.partialJson?.length ?? 0) + 64;
			}
		}
		chars += ame?.delta?.length ?? 0;
		return chars * 2;
	}
	if (ev.type === "tool_execution_update") {
		const res = ev.partialResult as { content?: Array<{ text?: string }> } | undefined;
		let chars = 256;
		if (Array.isArray(res?.content)) {
			for (const b of res.content) chars += (b.text?.length ?? 0) + 32;
		}
		return chars * 2;
	}
	if (ev.type === "bash_execution_update") {
		return (128 + ev.delta.length) * 2;
	}
	return JSON.stringify(packet).length * 2;
}

export function useDesktop(api: DesktopAPI) {
	const reading = useReadingTrail();
	const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
	const [history, setHistory] = useState<Transcript>(() => transcript([]));
	const [running, setRunning] = useState(false);
	const [changing, setChanging] = useState(false);
	const [bashBusy, setBashBusy] = useState(false);
	const [terminalOutput, setTerminalOutput] = useState<Record<string, string>>({});
	const pendingTerminal = useRef(new Map<string, string>());
	const terminalRaf = useRef<number | null>(null);
	const flushTerminal = useCallback(() => {
		if (terminalRaf.current !== null) {
			cancelAnimationFrame(terminalRaf.current);
			terminalRaf.current = null;
		}
		if (!pendingTerminal.current.size) return;
		const entries = Array.from(pendingTerminal.current.entries());
		pendingTerminal.current.clear();
		setTerminalOutput((output) => {
			const next = { ...output };
			for (const [id, delta] of entries) {
				next[id] = ((next[id] ?? "") + delta).slice(-200000);
			}
			return next;
		});
	}, []);
	const appendTerminal = (id: string, delta: string, immediate = false) => {
		pendingTerminal.current.set(id, (pendingTerminal.current.get(id) ?? "") + delta);
		if (immediate) {
			flushTerminal();
			return;
		}
		if (terminalRaf.current === null) {
			terminalRaf.current = requestAnimationFrame(flushTerminal);
		}
	};
	const pendingHistoryEvents = useRef<DesktopEvent["event"][]>([]);
	const historyRaf = useRef<number | null>(null);
	const flushPendingHistory = useCallback(() => {
		if (historyRaf.current !== null) {
			cancelAnimationFrame(historyRaf.current);
			historyRaf.current = null;
		}
		if (!pendingHistoryEvents.current.length) return;
		const batch = pendingHistoryEvents.current;
		pendingHistoryEvents.current = [];
		setHistory((state) => {
			let next = state;
			for (const ev of batch) next = applyEvent(next, ev);
			return next;
		});
	}, []);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	// A rejected command and the corresponding extension warning can arrive in either order.
	// Consume the duplicate so dismissing the error can't reveal an old notification.
	useEffect(() => {
		if (error && error === notice) setNotice(current => current === error ? "" : current);
	}, [error, notice]);
	const previousSnapshotWarning = useRef("");
	const [compactionCompletions, setCompactionCompletions] = useState<Record<string, CompactionCompletion>>({});
	const dismissCompaction = (id: string) => setCompactionCompletions((previous) => {
		if (!previous[id]) return previous;
		const next = { ...previous };
		delete next[id];
		return next;
	});
	const [draft, putDraft] = useState(emptyDraft);
	const [draftLoading, setDraftLoading] = useState(false);
	const [activity, setActivity] = useState<Record<string, SessionActivity>>({});
	const [runPhases, setRunPhases] = useState<Record<string, RunPhase>>({});
	const drafts = useRef(new Map<string, Partial<ComposerDraft>>());
	const submitted = useRef(new Map<string, string>());
	const sending = useRef(new Map<string, { textEdited: boolean }>());
	const loadedDrafts = useRef(new Set<string>());
	const restoring = useRef(new Set<string>());
	const withdrawing = useRef(new Set<string>());
	const getDraft = (id: string) => ({ ...emptyDraft, ...drafts.current.get(id) });
	const showDraft = (id: string, patch: Partial<ComposerDraft>) => {
		submitted.current.delete(id);
		const next = { ...drafts.current.get(id), ...patch };
		drafts.current.set(id, next);
		if (activeId.current === id) putDraft({ ...emptyDraft, ...next });
	};
	const updateDraft = (id: string, patch: Partial<ComposerDraft>) => {
		const inFlight = sending.current.get(id);
		if (inFlight && patch.text !== undefined) inFlight.textEdited = true;
		showDraft(id, patch);
		// The textarea can still change while IndexedDB commits a withdrawal.
		// Rebase these edits on the transferred draft before persisting them.
		if (restoring.current.has(id)) return;
		void writeDraft(id, patch).catch(() => {
			if (activeId.current === id) fail(new Error("无法保存草稿，内容暂时保留在当前窗口。"));
		});
	};
	const setDraft = (text: string) => {
		if (activeId.current) updateDraft(activeId.current, { text });
	};
	const updateAttachments = (id: string, update: (items: ComposerAttachment[]) => ComposerAttachment[]) => {
		updateDraft(id, { attachments: update(getDraft(id).attachments) });
	};
	const forgetDraft = (id: string) => {
		submitted.current.delete(id);
		drafts.current.delete(id);
		loadedDrafts.current.delete(id);
		void writeDraft(id, emptyDraft).catch(fail);
	};
	const [requests, setRequests] = useState<RpcExtensionUIRequest[]>([]);
	const [revision, setRevision] = useState(0);
	const activeId = useRef<string | undefined>(undefined);
	const generation = useRef(0);
	const selecting = useRef(false);
	const appliedSequence = useRef(0);
	const buffered = useRef<{ packet: DesktopEvent; bytes: number }[]>([]);
	const bufferedBytes = useRef(0);
	const droppedThrough = useRef(new Map<string, number>());
	const refreshLatest = useRef<() => Promise<void>>(async () => {});
	const listener = useRef<(packet: DesktopEvent, replay?: boolean) => void>(() => {});
	const fail = useCallback((cause: unknown) => {
		setError(desktopErrorMessage(cause));
	}, []);
	const acknowledge = useCallback(async (id: string, transferId: string) => {
		try {
			const result = await api.actOnQueue(id, { action: "ack-withdraw", id: transferId });
			if (result.error) throw new Error(result.error);
			await clearWithdrawal(id, transferId);
		} catch (cause) {
			throw new Error("草稿已保存，排队状态尚未同步。重新打开窗口后会重试。", { cause });
		}
	}, [api]);
	const retryWithdrawals = useCallback(async (id: string) => {
		for (const token of await pendingWithdrawals(id)) await acknowledge(id, token);
	}, [acknowledge]);
	const loadDraft = useCallback(async (id: string) => {
		try {
			const { requestId, ...saved } = await readDraft(id);
			if (loadedDrafts.current.has(id)) return;
			let restored = saved;
			if (requestId && !drafts.current.has(id)) {
				const status = await api.promptStatus(id, requestId).catch(() => "unknown");
				if (loadedDrafts.current.has(id)) return;
				if (!drafts.current.has(id)) {
					if (status === "unknown") {
						submitted.current.set(id, requestId);
						if (activeId.current === id) setNotice("上次发送未确认。请先核对会话和队列，编辑草稿后可作为新指令提交。");
					} else if (status !== "absent") {
						restored = emptyDraft;
						void writeDraft(id, emptyDraft).catch(fail);
					}
				}
			}
			const next = { ...restored, ...drafts.current.get(id) };
			drafts.current.set(id, next);
			loadedDrafts.current.add(id);
			if (activeId.current === id) putDraft(next);
			await retryWithdrawals(id).catch(cause => { if (activeId.current === id) fail(cause); });
		} catch {
			if (activeId.current === id) fail(new Error("无法读取保存的草稿。"));
		} finally {
			if (activeId.current === id) setDraftLoading(false);
		}
	}, [api, fail, retryWithdrawals]);
	const prepareWithdrawal = async (id: string) => {
		if (sending.current.has(id)) throw new Error("请等待当前草稿发送完成再撤回。");
		withdrawing.current.add(id);
		if (!loadedDrafts.current.has(id)) await loadDraft(id);
		if (!loadedDrafts.current.has(id)) throw new Error("无法加载当前草稿，指令仍在队列中。");
		// If the first status check failed with the RPC, resolve ownership
		// again before merging the returned draft into the editor.
		const requestId = submitted.current.get(id);
		if (requestId) {
			const status = await api.promptStatus(id, requestId);
			if (status !== "unknown" && status !== "absent" && submitted.current.get(id) === requestId)
				updateDraft(id, emptyDraft);
		}
		// A lost reply must not cause a second click to prepend the same text.
		await retryWithdrawals(id);
	};
	const prependDrafts = async (id: string, restored: ComposerDraft[], transferId?: string) => {
		if (!loadedDrafts.current.has(id)) await loadDraft(id);
		const combined = () => mergeDrafts([...restored, getDraft(id)]);
		if (!transferId) {
			updateDraft(id, combined());
			return activeId.current === id;
		}
		const before = drafts.current.get(id);
		const merged = combined();
		restoring.current.add(id);
		try {
			await writeDraft(id, merged, undefined, transferId);
		} catch (cause) {
			restoring.current.delete(id);
			if (drafts.current.get(id) !== before) updateDraft(id, getDraft(id));
			throw new Error("无法保存撤回的草稿。原输入内容未替换，指令仍在队列中。", { cause });
		}
		restoring.current.delete(id);
		if (drafts.current.get(id) === before) showDraft(id, merged);
		else updateDraft(id, combined());
		await acknowledge(id, transferId);
		return activeId.current === id;
	};
	const latestSnapshot = useRef<Snapshot | undefined>(undefined);
	const apply = useCallback((next: Snapshot) => {
		const id = next.active?.id;
		const sequence = next.eventSequence ?? 0;
		if (id && next.eventSequence !== undefined && (droppedThrough.current.get(id) ?? 0) > sequence) {
			// A long IPC pause exceeded the bounded replay window. Fetch a new full projection.
			void refreshLatest.current();
			return;
		}
		const changed = activeId.current !== next.active?.id;
		// An incomplete refresh must not erase messages already delivered to this conversation.
		const keepHistory = !changed && id && (next.snapshotWarning === "messages" ||
			(next.engineStatus === "error" && !next.messages.length));
		activeId.current = next.active?.id;
		latestSnapshot.current = next;
		appliedSequence.current = keepHistory ? Math.max(sequence, appliedSequence.current) : sequence;
		setSnapshot(next);
		setActivity(next.activity ?? {});
		const currentPhase = next.pendingUI.length ? "approval"
			: next.engineStatus === "error" ? "failed"
			: next.state?.isCompacting ? "compacting"
			: next.retryWait ? "retrying"
			: phaseFromSnapshot(next.messages, next.liveTranscript?.tools ?? {}, Boolean(next.state?.isStreaming));
		if (id && currentPhase) setRunPhases((previous) => ({
			...previous,
			[id]: currentPhase === "running" && previous[id] === "retrying" ? "retrying" : currentPhase,
		}));
		if (keepHistory) {
			flushPendingHistory();
			setHistory((current) => {
				if (!current.messages.length) return transcript(next.messages, next.liveTranscript);
				return next.engineStatus === "error" ? settleTranscript(current) : current;
			});
		} else {
			if (historyRaf.current !== null) {
				cancelAnimationFrame(historyRaf.current);
				historyRaf.current = null;
			}
			pendingHistoryEvents.current = [];
			setHistory(transcript(next.messages, next.liveTranscript));
		}
		flushTerminal();
		setBashBusy(Boolean(next.bashBusy));
		setRunning(Boolean(next.state?.isStreaming || next.state?.isCompacting));
		setRequests(next.pendingUI.filter((request) => ["confirm", "select", "input", "editor"].includes(request.method)));
		const warning = next.snapshotWarning ? snapshotWarnings[next.snapshotWarning] : "";
		const previousWarning = previousSnapshotWarning.current;
		previousSnapshotWarning.current = warning;
		if (changed) {
			putDraft(id ? { ...emptyDraft, ...drafts.current.get(id) } : emptyDraft);
			setDraftLoading(Boolean(id && !loadedDrafts.current.has(id)));
			if (id && !loadedDrafts.current.has(id)) void loadDraft(id);
			setNotice(warning);
		} else if (previousWarning !== warning) {
			// Clear only our own warning after recovery; never replace an unrelated message.
			setNotice(current => !current || current === previousWarning ? warning : current);
		}
		if (id && next.eventSequence !== undefined) {
			for (const { packet } of buffered.current) {
				if (packet.conversationId === id && packet.sequence !== undefined && packet.sequence > sequence)
					listener.current(packet, true);
			}
			droppedThrough.current.delete(id);
		}
		// A snapshot only carries a replay cursor for its active session. While selecting,
		// retain events from other sessions that arrived after the snapshot was formed.
		if (id && next.eventSequence !== undefined) {
			for (const { packet } of buffered.current) {
				if (packet.conversationId !== id && packet.sequence !== undefined && packet.sequence > (next.activitySequence ?? Infinity))
					listener.current(packet, true);
			}
		}
		setRevision((value) => value + 1);
	}, [loadDraft, flushPendingHistory, flushTerminal]);
	const refresh = useCallback(async () => {
		if (selecting.current) return;
		const token = ++generation.current;
		try {
			const next = await api.snapshot();
			if (token === generation.current) apply(next);
		} catch (cause) {
			if (token === generation.current) fail(cause);
		}
	}, [api, apply, fail]);
	refreshLatest.current = refresh;
	useEffect(() => {
		// Retry once per incident. A persistent warning must not create a polling loop.
		if (!snapshot?.snapshotWarning) return;
		const timer = window.setTimeout(() => void refresh(), 1500);
		return () => window.clearTimeout(timer);
	}, [snapshot?.active?.id, Boolean(snapshot?.snapshotWarning), refresh]);
	listener.current = (packet, replay = false) => {
		const { conversationId, event, sequence, queuedPromptGroups, turn } = packet;
		if (!replay && sequence !== undefined) {
			const bytes = estimatePacketBytes(packet);
			buffered.current.push({ packet, bytes });
			bufferedBytes.current += bytes;
			while (buffered.current.length > 512 || bufferedBytes.current > 4 * 1024 * 1024) {
				const removed = buffered.current.shift()!;
				bufferedBytes.current -= removed.bytes;
				droppedThrough.current.set(
					removed.packet.conversationId,
					Math.max(droppedThrough.current.get(removed.packet.conversationId) ?? 0, removed.packet.sequence!),
				);
				if (droppedThrough.current.size > 32)
					droppedThrough.current.delete(droppedThrough.current.keys().next().value!);
			}
		}
		const interactive = event.type === "extension_ui_request" && ["confirm", "select", "input", "editor"].includes(event.method);
		const ended = event.type === "agent_settled" || event.type === "desktop_error" ||
			(event.type === "compaction_end" && !event.willRetry);
		if (interactive || ended || event.type === "agent_start" || event.type === "compaction_start") {
			setActivity((previous) => {
				const next = { ...previous };
				if (ended) delete next[conversationId];
				else next[conversationId] = interactive ? "approval" : "running";
				return next;
			});
		}
		if (event.type !== "message_update" && event.type !== "tool_execution_update") {
			setRunPhases((previous) => {
				const phase = phaseFromEvent(previous[conversationId], event);
				return phase && phase !== previous[conversationId] ? { ...previous, [conversationId]: phase } : previous;
			});
		}
		if (!replay && event.type === "bash_execution_update") appendTerminal(conversationId, event.delta);
		if (!replay && event.type === "message_end") reading.receive(conversationId, event.message);
		if (!replay && event.type === "compaction_start") dismissCompaction(conversationId);
		if (!replay && event.type === "compaction_end" && event.result && !event.aborted && !event.errorMessage) {
			const { tokensBefore, estimatedTokensAfter } = event.result;
			setCompactionCompletions((previous) => ({ ...previous, [conversationId]: { reason: event.reason, tokensBefore, estimatedTokensAfter } }));
		}
		if (conversationId !== activeId.current) return;
		if (sequence !== undefined) {
			if (sequence <= appliedSequence.current) return;
			appliedSequence.current = sequence;
		}
		if (turn) setSnapshot((previous) => previous?.active?.id === conversationId ? { ...previous, turn } : previous);
		if (event.type === "goal_stopped") {
			// A blocked continuation can stop before Pi emits any native lifecycle events.
			setNotice(event.notice || event.goal.stopReason || "目标模式已停止。");
			void refresh();
			return;
		}
		if (event.type === "desktop_error") {
			setSnapshot(prev => prev?.retryWait ? { ...prev, retryWait: undefined } : prev);
			flushPendingHistory();
			setHistory(settleTranscript);
			fail(event.message);
			setRunning(false);
			setBashBusy(false);
			setRequests([]);
			return;
		}
		if (event.type === "extension_ui_request") {
			flushPendingHistory();
			if (interactive) {
				setRequests((items) => (items.some((item) => item.id === event.id) ? items : [...items, event]));
				// The triggering model receipt has settled. Refresh while the user is deciding.
				if (!replay) void refresh();
			} else if (event.method === "notify") {
				if (event.notifyType === "error") fail(event.message);
				else setNotice(event.message);
			} else if (event.method === "setStatus") setNotice(event.statusText ?? "");
			else if (event.method === "set_editor_text") updateDraft(conversationId, { text: event.text });
			return;
		}
		if (event.type === "agent_start" || event.type === "compaction_start") setRunning(true);
		if (event.type === "agent_settled") {
			flushPendingHistory();
			setRunning(false);
			setRequests([]);
			void refresh();
		}
		if (event.type === "compaction_end") {
			flushPendingHistory();
			if (event.errorMessage) fail(event.errorMessage);
			if (!event.willRetry) {
				setRunning(false);
				void refresh();
			}
		}
		if (event.type === "auto_retry_start" || event.type === "auto_retry_end" || event.type === "agent_start" ||
			event.type === "agent_settled")
			setSnapshot(prev => prev?.active?.id === conversationId && prev.retryWait !== packet.retryWait
				? { ...prev, retryWait: packet.retryWait } : prev);
		if (event.type === "auto_retry_end") {
			if (event.finalError === "Retry cancelled") setNotice("已取消本轮自动重试。");
			else if (!event.success) fail(event.finalError ?? "重试失败");
		}
		if (event.type === "extension_error") fail(event.error);
		if (event.type === "session_info_changed")
			setSnapshot((previous) =>
				previous
					? {
							...previous,
							active: previous.active ? { ...previous.active, title: event.name ?? previous.active.title } : undefined,
							conversations: previous.conversations.map((session) =>
								session.id === conversationId ? { ...session, title: event.name ?? session.title } : session,
							),
							state: previous.state ? { ...previous.state, sessionName: event.name } : undefined,
						}
					: previous,
			);
		if (event.type === "thinking_level_changed")
			setSnapshot((previous) =>
				previous?.state ? { ...previous, state: { ...previous.state, thinkingLevel: event.level } } : previous,
			);
		if (event.type === "queue_update")
			setSnapshot((previous) =>
				previous?.state
					? {
							...previous,
							state: { ...previous.state, pendingMessageCount: event.steering.length + event.followUp.length },
							queuedMessages: [...event.steering, ...event.followUp],
							queuedPromptGroups: queuedPromptGroups ?? { steering: [...event.steering], followUp: [...event.followUp] },
						}
					: previous,
			);
		if (event.type === "tool_execution_end") setRevision((value) => value + 1);
		if (temporaryModelNotice(event)) void refresh();
		if (replay) {
			setHistory((state) => applyEvent(state, event));
			return;
		}
		pendingHistoryEvents.current.push(event);
		if (event.type === "message_update" || event.type === "tool_execution_update") {
			if (historyRaf.current === null) {
				historyRaf.current = requestAnimationFrame(flushPendingHistory);
			}
		} else {
			flushPendingHistory();
		}
	};
	useEffect(() => {
		const unsubscribe = api.onEvent((packet) => listener.current(packet));
		void refresh();
		return () => {
			unsubscribe();
			if (historyRaf.current !== null) {
				cancelAnimationFrame(historyRaf.current);
				historyRaf.current = null;
			}
			if (terminalRaf.current !== null) {
				cancelAnimationFrame(terminalRaf.current);
				terminalRaf.current = null;
			}
		};
	}, [api, refresh]);
	useEffect(() => {
		if (!snapshot) return;
		const media = matchMedia("(prefers-color-scheme: dark)");
		const applyTheme = () => {
			document.documentElement.dataset.theme =
				snapshot.settings.theme === "system" ? (media.matches ? "dark" : "light") : snapshot.settings.theme;
			document.documentElement.dataset.skin = snapshot.settings.skin ?? "default";
		};
		applyTheme();
		media.addEventListener("change", applyTheme);
		return () => media.removeEventListener("change", applyTheme);
	}, [snapshot?.settings.theme, snapshot?.settings.skin]);
	const switchTo = async (operation: () => Promise<Snapshot | null>, afterApply?: (next: Snapshot) => void) => {
		if (selecting.current) return;
		selecting.current = true;
		setChanging(true);
		setError("");
		const token = ++generation.current;
		try {
			const next = await operation();
			if (next && token === generation.current) {
				apply(next);
				afterApply?.(next);
			}
		} catch (cause) {
			if (token === generation.current) fail(cause);
		} finally {
			if (token === generation.current) {
				selecting.current = false;
				setChanging(false);
				if (droppedThrough.current.size && activeId.current && droppedThrough.current.has(activeId.current)) void refresh();
			}
		}
	};
	const command = async (value: Command) => {
		const owner = activeId.current;
		setError("");
		try {
			const result = await api.command(value, owner);
			await refresh();
			if (value.type === "set_model" && owner) {
				// The click must visibly land. Compare what the backend reports and what the window now shows.
				const landed = (item?: { provider?: string; id?: string }) => item?.provider === value.provider && item?.id === value.modelId;
				const reported = result as { provider?: string; id?: string } | undefined;
				const shown = latestSnapshot.current;
				if (shown?.active?.id !== owner) {
					// The window followed the backend to another conversation that still uses its old model.
					if (shown?.active && !landed(shown.state?.model)) setError("模型没有切换：窗口显示的会话已变化，请重新选择模型。");
					return;
				}
				const model = shown.state?.model;
				if (!landed(reported) || !landed(model))
					setError("模型没有切换，当前仍是" + (model?.name || model?.id || "原来的模型") + "。请重试，或刷新窗口后再选。");
			}
		} catch (cause) {
			if (owner !== activeId.current) return;
			fail(cause);
		}
	};
	const send = async (value: Prompt, input?: ComposerDraft, delivery?: Prompt["streamingBehavior"]) => {
		const id = activeId.current;
		if (!id || sending.current.has(id)) return;
		if (withdrawing.current.has(id)) throw new Error("正在撤回指令，请稍后发送。");
		const inFlight = { textEdited: false };
		sending.current.set(id, inFlight);
		const previous = running;
		let requestId = input && submitted.current.get(id);
		// Edits made during a send belong to the next intent, including a
		// retyped identical message. Remove only the original attachment objects.
		const releaseDraft = () => {
			const patch: Partial<ComposerDraft> = {};
			if (!inFlight.textEdited) patch.text = "";
			if (input?.attachments.length) {
				const sent = new Set(input.attachments);
				patch.attachments = getDraft(id).attachments.filter(item => !sent.has(item));
			}
			if (Object.keys(patch).length) updateDraft(id, patch);
		};
		setError("");
		setNotice("");
		setRunning(true);
		try {
			const streamingBehavior = delivery ?? (previous ? "steer" : undefined);
			let result: DesktopPromptResult | undefined;
			if (requestId) {
				const status = await api.promptStatus(id, requestId);
				if (status === "unknown") throw new Error("上次发送未确认。请先核对会话和队列，编辑草稿后可作为新指令提交。");
				if (status !== "absent") result = { disposition: status };
			}
			if (!result && input) {
				requestId = crypto.randomUUID();
				submitted.current.set(id, requestId);
				await writeDraft(id, input, requestId);
				result = await api.sendPrompt(id, input, streamingBehavior, requestId);
			}
			if (!result) result = await api.command({ ...value, streamingBehavior }, id) as DesktopPromptResult;
			releaseDraft();
			if (activeId.current === id && (result.disposition === "handled" || result.disposition === "forked_skill")) {
				setRunning(previous);
				await refresh();
			}
			return result;
		} catch (cause) {
			if (requestId) {
				const status = await api.promptStatus(id, requestId).catch(() => "unknown");
				if (status !== "unknown" && status !== "absent") releaseDraft();
			}
			if (activeId.current === id) {
				fail(cause);
				setRunning(previous);
			}
			throw cause;
		} finally {
			sending.current.delete(id);
		}
	};
	const respond: DesktopAPI["respond"] = async (response) => {
		const id = activeId.current;
		await api.respond(response, id);
		if (activeId.current !== id) return;
		setRequests((items) => items.filter((item) => item.id !== response.id));
		await refresh();
	};
	const bash = async (value: string) => {
		const id = activeId.current;
		if (!id) return;
		setBashBusy(true);
		setError("");
		appendTerminal(id, `\n$ ${value}\n`, true);
		try {
			const result = (await api.command({ type: "bash", command: value }, id)) as BashResult;
			const issue = result.cancelled ? undefined : executionNotice(result, result.exitCode, value, result.output);
			if (issue) appendTerminal(id, `\n[${issue.reason}]\n`, true);
			const logNotice = commandLogNotice(result);
			if (logNotice) appendTerminal(id, `\n[${logNotice}]\n`, true);
			appendTerminal(id, `\n[退出码 ${result.exitCode ?? "—"}${result.cancelled ? "，已取消" : ""}]\n`, true);
			if (activeId.current === id) await refresh();
		} catch (cause) {
			if (activeId.current === id) fail(cause);
		} finally {
			if (activeId.current === id) setBashBusy(false);
		}
	};
	return {
		prepareWithdrawal,
		finishWithdrawal: (id: string) => withdrawing.current.delete(id),
		prependDrafts,
		replaceDraft: (id: string, next: ComposerDraft) => updateDraft(id, next),
		updateAttachments,
		forgetDraft,
		reading,
		snapshot,
		activity,
		runPhases,
		history,
		running,
		changing,
		bashBusy,
		terminal: snapshot?.active?.id ? terminalOutput[snapshot.active.id] ?? "" : "",
		error,
		notice: notice === error ? "" : notice,
		compactionCompletion: snapshot?.active ? compactionCompletions[snapshot.active.id] : undefined,
		dismissCompaction,
		draft: draft.text,
		attachments: draft.attachments,
		draftLoading,
		requests,
		revision,
		fail,
		setError,
		setNotice,
		setDraft,
		apply,
		refresh,
		switchTo,
		command,
		send,
		respond,
		bash,
	};
}
