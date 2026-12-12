import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { SurfacePresence } from "./Presence.tsx";
import { selectPlacement } from "./select-placement.ts";
import "./select-popover.css";

export interface SelectPopoverOption {
	value: string;
	label: string;
	shortLabel?: string;
	hint?: string;
	dotClass?: string;
	disabled?: boolean;
}

interface MenuPlacement {
	dir: "up" | "down";
	style: CSSProperties;
}

/** Select-only combobox with Portal top-layer positioning, viewport collision flip, and typeahead/search. */
export function SelectPopover({
	ariaLabel,
	value,
	options,
	placeholder = "未选择",
	icon,
	dotClass,
	disabled = false,
	align = "left",
	direction = "up",
	field = false,
	className = "",
	pillClassName = "",
	title,
	onChange,
}: {
	ariaLabel: string;
	value: string;
	options: SelectPopoverOption[];
	placeholder?: string;
	icon?: ReactNode;
	dotClass?: string;
	disabled?: boolean;
	align?: "left" | "right";
	direction?: "up" | "down";
	field?: boolean;
	className?: string;
	pillClassName?: string;
	title?: string;
	onChange: (value: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [activeValue, setActiveValue] = useState<string>();
	const [filterQuery, setFilterQuery] = useState("");
	const [placement, setPlacement] = useState<MenuPlacement | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const menuNodeRef = useRef<HTMLDivElement | null>(null);
	const typeaheadRef = useRef<{ buffer: string; timer?: number }>({ buffer: "" });
	const listboxId = useId();
	const displayId = `${listboxId}-value`;

	const searchable = options.length >= 12;
	const cleanFilter = filterQuery.trim().toLowerCase();
	const visibleOptions = searchable && cleanFilter
		? options.filter((opt) => `${opt.label} ${opt.shortLabel ?? ""} ${opt.hint ?? ""} ${opt.value}`.toLowerCase().includes(cleanFilter))
		: options;

	const selectedOption = options.find((opt) => opt.value === value);
	const displayLabel = selectedOption ? (selectedOption.shortLabel ?? selectedOption.label) : placeholder;
	const allEnabledOptions = options.filter((opt) => !opt.disabled);
	const enabledOptions = visibleOptions.filter((opt) => !opt.disabled);
	const activeOption = enabledOptions.find((opt) => opt.value === activeValue)
		?? enabledOptions.find((opt) => opt.value === value)
		?? enabledOptions[0];
	const activeIndex = activeOption ? visibleOptions.indexOf(activeOption) : -1;
	const activeId = activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined;
	const unavailable = disabled || !allEnabledOptions.length;

	const updatePlacement = useCallback(() => {
		const trigger = triggerRef.current;
		if (!trigger) return;
		setPlacement(selectPlacement(
			trigger.getBoundingClientRect(),
			{ width: window.innerWidth, height: window.innerHeight },
			{ direction, align, field, count: options.length, searchable },
		));
	}, [align, direction, field, searchable, options.length]);

	useEffect(() => {
		if (unavailable && open) setOpen(false);
	}, [unavailable, open]);

	useLayoutEffect(() => {
		if (!open) {
			setFilterQuery("");
			typeaheadRef.current.buffer = "";
			return;
		}
		const trigger = triggerRef.current;
		if (!trigger) return;
		updatePlacement();
		const onScroll = (event: Event) => {
			// Scrolling the option list or a streaming transcript should not relayout the menu.
			if (event.target instanceof Node && event.target.contains(trigger)) updatePlacement();
		};
		const resize = new ResizeObserver(updatePlacement);
		resize.observe(trigger);
		const visibility = new IntersectionObserver(([entry]) => {
			// This also detects clipping inside a dialog's scrollable form.
			if (entry && !entry.isIntersecting) setOpen(false);
		});
		visibility.observe(trigger);
		window.addEventListener("resize", updatePlacement);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			visibility.disconnect();
			resize.disconnect();
			window.removeEventListener("resize", updatePlacement);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [open, updatePlacement]);

	useLayoutEffect(() => {
		if (open && searchable) searchRef.current?.focus({ preventScroll: true });
	}, [open, searchable]);

	useLayoutEffect(() => {
		if (!open || !activeId) return;
		const node = document.getElementById(activeId);
		const scroller = menuNodeRef.current?.querySelector<HTMLElement>(".cc-select-options-scroll");
		if (!node || !scroller) return;
		// Avoid scrolling the document and ignore the opening animation's scale.
		const top = node.offsetTop;
		const bottom = top + node.offsetHeight;
		if (top < scroller.scrollTop) scroller.scrollTop = top;
		else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
	}, [open, activeId, filterQuery, placement]);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (!rootRef.current?.contains(target) && !menuNodeRef.current?.contains(target)) {
				setOpen(false);
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	useEffect(() => () => {
		if (typeaheadRef.current.timer) window.clearTimeout(typeaheadRef.current.timer);
	}, []);

	const reveal = () => {
		setActiveValue(undefined);
		setFilterQuery("");
		setOpen(true);
	};

	const dismiss = () => {
		triggerRef.current?.focus({ preventScroll: true });
		setOpen(false);
	};

	const choose = (nextValue: string) => {
		dismiss();
		if (nextValue !== value) onChange(nextValue);
	};

	const navigateOptions = (key: string) => {
		if (!enabledOptions.length) return;
		if (key === "Home" || key === "End") {
			setActiveValue(enabledOptions[key === "Home" ? 0 : enabledOptions.length - 1].value);
			return;
		}
		const pos = activeOption ? enabledOptions.indexOf(activeOption) : 0;
		const delta = key === "ArrowDown" ? 1 : -1;
		const nextPos = (pos + delta + enabledOptions.length) % enabledOptions.length;
		setActiveValue(enabledOptions[nextPos].value);
	};

	const portalTarget = typeof document !== "undefined"
		? (triggerRef.current?.closest("dialog[open]") ?? document.body)
		: null;
	const effectiveDir = placement?.dir ?? direction;

	return (
		<div
			ref={rootRef}
			className={`cc-select-popover ${field ? "is-field" : ""} ${open ? "is-open" : ""} ${className}`.trim()}
			onBlur={(event) => {
				const next = event.relatedTarget as Node | null;
				if (next && !rootRef.current?.contains(next) && !menuNodeRef.current?.contains(next)) {
					setOpen(false);
				}
			}}
		>
			<button
				ref={triggerRef}
				type="button"
				role="combobox"
				data-value={value}
				disabled={unavailable}
				title={title ?? ariaLabel}
				aria-label={ariaLabel}
				aria-describedby={displayId}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? listboxId : undefined}
				aria-activedescendant={open ? activeId : undefined}
				className={`cc-select-trigger ${pillClassName}`.trim()}
				onClick={() => {
					if (open) setOpen(false);
					else reveal();
				}}
				onKeyDown={(event) => {
					if (unavailable || event.nativeEvent.isComposing) return;
					if (open && event.key === "Tab") {
						setOpen(false);
						return;
					}
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						if (!open) {
							reveal();
							return;
						}
						navigateOptions(event.key);
					} else if (open && (event.key === "Home" || event.key === "End")) {
						event.preventDefault();
						navigateOptions(event.key);
					} else if (open && (event.key === "Enter" || (event.key === " " && !filterQuery))) {
						event.preventDefault();
						if (activeOption) choose(activeOption.value);
					} else if (open && event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						setOpen(false);
					} else if (open && searchable && event.key === "Backspace" && filterQuery) {
						event.preventDefault();
						setFilterQuery((q) => q.slice(0, -1));
					} else if (
						event.key.length === 1 &&
						!event.metaKey &&
						!event.ctrlKey &&
						!event.altKey &&
						(event.key !== " " || Boolean(filterQuery))
					) {
						if (searchable) {
							event.preventDefault();
							if (!open) reveal();
							setFilterQuery((q) => q + event.key);
							setActiveValue(undefined);
						} else if (open) {
							event.preventDefault();
							const nextBuf = (typeaheadRef.current.buffer + event.key).toLowerCase();
							typeaheadRef.current.buffer = nextBuf;
							if (typeaheadRef.current.timer) window.clearTimeout(typeaheadRef.current.timer);
							typeaheadRef.current.timer = window.setTimeout(() => {
								typeaheadRef.current.buffer = "";
							}, 500);
							const hit = enabledOptions.find((opt) => opt.label.toLowerCase().startsWith(nextBuf))
								?? enabledOptions.find((opt) => opt.label.toLowerCase().includes(nextBuf));
							if (hit) setActiveValue(hit.value);
						}
					}
				}}
			>
				{dotClass && <span className={`cc-perm-dot ${dotClass}`} aria-hidden="true" />}
				{icon && <span className="cc-select-icon" aria-hidden="true">{icon}</span>}
				<span className="cc-select-label" id={displayId}>{displayLabel}</span>
				<ChevronDown size={12} className="cc-select-chevron" aria-hidden="true" />
			</button>

			{portalTarget && createPortal(
				<SurfacePresence show={open} direction={effectiveDir}>
					{(presenceRef) => (
						<div
							ref={(node) => {
								presenceRef.current = node;
								menuNodeRef.current = node;
							}}
							style={{ position: "fixed", zIndex: 90, ...placement?.style }}
							className={`cc-select-menu is-portal align-${align} dir-${effectiveDir}`}
						>
							{searchable && (
								<div className="cc-select-search">
									<Search size={12} aria-hidden="true" />
									<input
										ref={searchRef}
										type="search"
										tabIndex={-1}
										autoComplete="off"
										spellCheck={false}
										aria-controls={listboxId}
										aria-activedescendant={activeId}
										value={filterQuery}
										aria-label={`筛选 ${ariaLabel}`}
										placeholder="输入关键词筛选…"
										onChange={(e) => {
											setFilterQuery(e.target.value);
											setActiveValue(undefined);
										}}
										onKeyDown={(e) => {
											if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
											if (e.key === "Tab") {
												// Use the trigger's position in the tab order, not the portal at the end of the dialog.
												dismiss();
											} else if (e.key === "ArrowDown" || e.key === "ArrowUp" || (!filterQuery && (e.key === "Home" || e.key === "End"))) {
												e.preventDefault();
												navigateOptions(e.key);
											} else if (e.key === "Enter") {
												e.preventDefault();
												if (activeOption) choose(activeOption.value);
											} else if (e.key === "Escape") {
												e.preventDefault();
												e.stopPropagation();
												dismiss();
											}
										}}
									/>
								</div>
							)}
							<div id={listboxId} className="cc-select-options-scroll" role="listbox" aria-label={`${ariaLabel} 选项`}>
								{visibleOptions.map((opt, idx) => {
									const isSelected = opt.value === value;
									const isActive = idx === activeIndex;
									return (
										<button
											key={opt.value}
											id={`${listboxId}-${idx}`}
											type="button"
											value={opt.value}
											role="option"
											tabIndex={-1}
											disabled={opt.disabled}
											aria-selected={isSelected}
											className={`cc-select-option ${isSelected ? "selected" : ""} ${isActive ? "active" : ""}`.trim()}
											title={opt.hint ? `${opt.label} · ${opt.hint}` : opt.label}
											onMouseMove={() => {
												if (!opt.disabled && !isActive) setActiveValue(opt.value);
											}}
											onMouseDown={(event) => event.preventDefault()}
											onClick={() => choose(opt.value)}
										>
											<span className="cc-select-option-main">
												{opt.dotClass && <span className={`cc-perm-dot ${opt.dotClass}`} aria-hidden="true" />}
												<span className="cc-select-option-title">{opt.label}</span>
												{opt.hint && <span className="cc-select-option-hint">{opt.hint}</span>}
											</span>
											<Check size={13} className={`cc-select-check ${isSelected ? "visible" : ""}`} aria-hidden="true" />
										</button>
									);
								})}
							</div>
							{visibleOptions.length === 0 && (
								<div className="cc-select-empty" role="status">
									没有匹配的选项
									<button type="button" tabIndex={-1} className="cc-mini-btn"
										onMouseDown={event => event.preventDefault()}
										onClick={() => {
											setFilterQuery("");
											searchRef.current?.focus({ preventScroll: true });
										}}>清空筛选</button>
								</div>
							)}
						</div>
					)}
				</SurfacePresence>,
				portalTarget,
			)}
		</div>
	);
}
