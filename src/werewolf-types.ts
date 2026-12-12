import type { ReviewUsage } from "./shared.ts";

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
	recheck?: WerewolfRecheck;
	id: string;
	quote?: string;
	requirements?: string;
	description: string;
	status: WerewolfClaimStatus;
	evidence?: WerewolfEvidence;
}

export interface WerewolfReview {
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
	replay(conversationId: string, reviewId: string, claimId: string): Promise<{ status: WerewolfClaimStatus; evidence: WerewolfEvidence }>;
	onEvent(listener: (state: WerewolfState) => void): () => void;
}
