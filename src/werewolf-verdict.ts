import type { WerewolfClaim, WerewolfClaimStatus } from "./werewolf-types.ts";

/** This rule also applies to older or incomplete reviews loaded from disk.
 * A status flag alone cannot implicate a reply or request a repair. */
export function directlyRefuted(claim: WerewolfClaim): boolean {
	const proof = claim.evidence;
	return claim.status === "contradicted" && Boolean(claim.quote?.trim() &&
		proof?.expected?.trim() && proof.actual?.trim() && (proof.source?.trim() || proof.reproduction?.trim()));
}

export function werewolfVerdict(claims: readonly WerewolfClaim[]): WerewolfClaimStatus {
	if (claims.some(directlyRefuted)) return "contradicted";
	if (claims.length && claims.every(claim => claim.status === "verified")) return "verified";
	return "unverified";
}
