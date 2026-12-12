interface TriggerRect {
	left: number;
	right: number;
	top: number;
	bottom: number;
	width: number;
}

/** A portalled select is constrained by the viewport, even inside a scrolling dialog. */
export function selectPlacement(
	trigger: TriggerRect, viewport: { width: number; height: number },
	preference: { direction: "up" | "down"; align: "left" | "right"; field: boolean; count: number; searchable: boolean },
) {
	const { width, height } = viewport;
	const { direction, align, field, count, searchable } = preference;
	const margin = 12;
	const gap = 6;
	const above = trigger.top - margin - gap;
	const below = height - trigger.bottom - margin - gap;
	// Use the complete list so filtering never moves the search field across the trigger.
	const desired = Math.min(300, count * 34 + (searchable ? 48 : 10));
	const dir = direction === "up"
		? (above < desired && below > above ? "down" : "up")
		: (below < desired && above > below ? "up" : "down");
	const maxHeight = Math.max(0, Math.floor(Math.min(300, dir === "up" ? above : below)));
	const available = Math.max(0, width - 2 * margin);
	const minWidth = Math.min(available, Math.max(searchable ? 252 : 188, Math.ceil(trigger.width)));
	const maxWidth = Math.min(available, Math.max(field ? 420 : 360, minWidth));
	// Prefer the opposite edge if the requested alignment would squeeze long labels.
	const preferLeft = align === "left";
	const leftRoom = width - trigger.left - margin;
	const rightRoom = trigger.right - margin;
	const anchorLeft = preferLeft
		? leftRoom >= maxWidth || leftRoom >= rightRoom
		: rightRoom < maxWidth && leftRoom > rightRoom;
	const offset = Math.max(margin, Math.min(width - minWidth - margin, Math.round(anchorLeft ? trigger.left : width - trigger.right)));
	return {
		dir,
		style: {
			top: dir === "down" ? Math.round(trigger.bottom + gap) : "auto",
			bottom: dir === "up" ? Math.round(height - trigger.top + gap) : "auto",
			left: anchorLeft ? offset : "auto",
			right: anchorLeft ? "auto" : offset,
			minWidth,
			maxWidth: Math.min(maxWidth, width - offset - margin),
			maxHeight,
			height: searchable ? maxHeight : "auto",
		},
	} as const;
}
