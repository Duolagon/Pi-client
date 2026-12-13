import type { ReviewUsage, SessionStats } from "./shared.ts";

export type WerewolfClaimStatus = "verified" | "contradicted" | "unverified";

export interface WerewolfEvidence {
	summary: string;
	expected?: string;
	actual?: string;
	reproduction?: string;
	source?: string;
}

export interface WerewolfRecheck {
	reviewId: string;
	revision?: string;
	createdAt: number;
	status: WerewolfClaimStatus;
	evidence: WerewolfEvidence;
}

export interface WerewolfClaim {
	/** Local user annotation. The original verdict and evidence remain immutable. */
	disputedAt?: number;
	/** UTF-16 offsets within the recorded reply, separate from the surrounding Markdown labels. */
	anchor?: { start: number; end: number };
	context?: string[];
	recheck?: WerewolfRecheck;
	id: string;
	quote?: string;
	requirements?: string;
	description: string;
	status: WerewolfClaimStatus;
	evidence?: WerewolfEvidence;
}

/** A projection of one host-observed call, never a sum of separate invocations. */
export interface WerewolfFact {
	id: string;
	kind: "test" | "check" | "lint";
	scope: "full" | "subset";
	file?: string;
	batch: number;
	exitCode: number;
	stale: boolean;
	uncertainty?: string;
	tests?: { total: number; passed?: number; failed?: number; cancelled?: number; skipped?: number; todo?: number };
}

export interface WerewolfReview {
	/** Original request excerpts, independently retained even when the planner found no matching quote. */
	requests?: string[];
	scopeIncomplete?: boolean;
	ruleVersion?: number;
	facts?: WerewolfFact[];
	omittedFacts?: number;
	usage?: ReviewUsage;
	id: string;
	replyTimestamp: number;
	turn?: number;
	authorModel?: string;
	reviewerModel?: string;
	costUsd?: number;
	replyEntryId?: string;
	checkpointId?: string;
	createdAt: number;
	revision?: string;
	status: "pending" | WerewolfClaimStatus;
	claims: WerewolfClaim[];
	error?: string;
}

export interface WerewolfState {
	tokens?: SessionStats["tokens"];
	conversationId: string;
	enabled: boolean;
	projectDefault?: boolean;
	inherited?: boolean;
	spentUsd?: number;
	budgetUsd?: number;
	reviews: WerewolfReview[];
}

export interface DesktopWerewolfAPI {
	state(conversationId: string): Promise<WerewolfState>;
	configure(conversationId: string, options: { projectDefault?: boolean; budgetUsd?: number | null }): Promise<WerewolfState>;
	setEnabled(conversationId: string, enabled: boolean): Promise<WerewolfState>;
	setDisputed(conversationId: string, reviewId: string, claimId: string, disputed: boolean): Promise<WerewolfState>;
	replay(conversationId: string, reviewId: string, claimId: string): Promise<{ status: WerewolfClaimStatus; evidence: WerewolfEvidence }>;
	onEvent(listener: (state: WerewolfState) => void): () => void;
}
