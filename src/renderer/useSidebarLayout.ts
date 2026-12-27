import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { orderedPaths, parseSidebarLayout, reorderProject } from "./sidebar-navigation.ts";

const key = "pi.sidebar.layout.v1";
function readLayout() {
	try { return parseSidebarLayout(localStorage.getItem(key)); }
	catch { return parseSidebarLayout(null); }
}

export function useSidebarLayout(projects: { path: string }[]) {
	const [layout, setLayout] = useState(readLayout);
	const paths = useMemo(() => orderedPaths(projects.map(p => p.path), layout.order), [projects, layout.order]);
	const folded = useMemo(() => new Set(layout.collapsed), [layout.collapsed]);
	const drag = useRef<string | null>(null);
	const [target, setTarget] = useState<string>();
	const [announcement, announce] = useState("");
	useEffect(() => {
		try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Session-only storage. */ }
	}, [layout]);
	function fold(path: string, value: boolean) {
		setLayout(current => {
			const collapsed = new Set(current.collapsed);
			if (collapsed.has(path) === value) return current;
			if (value) collapsed.add(path);
			else collapsed.delete(path);
			return { ...current, collapsed: [...collapsed] };
		});
	}
	function move(from: string, to: string, visible: string[]) {
		if (!visible.includes(from) || !visible.includes(to)) return;
		setLayout(current => ({ ...current, order: reorderProject(paths, from, to) }));
		announce("项目已移至第 " + (visible.indexOf(to) + 1) + " 位");
	}
	function sortProps(path: string, visible: string[]): HTMLAttributes<HTMLButtonElement> {
		if (visible.length < 2 || !paths.includes(path)) return {};
		return {
			draggable: true,
			"aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
			onKeyDown(event) {
				if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
				event.preventDefault();
				event.stopPropagation();
				const button = event.currentTarget;
				move(path, visible[visible.indexOf(path) + (event.key === "ArrowUp" ? -1 : 1)], visible);
				requestAnimationFrame(() => button.focus());
			},
			onDragStart(event) {
				event.dataTransfer.effectAllowed = "move";
				drag.current = path;
				event.dataTransfer.setData("application/x-pi-sidebar-project", "move");
			},
			onDragOver(event) {
				if (!drag.current) return;
				event.preventDefault();
				setTarget(path);
			},
			onDragLeave() { setTarget(undefined); },
			onDrop(event) {
				if (!drag.current) return;
				event.preventDefault();
				move(drag.current, path, visible);
				drag.current = null;
				setTarget(undefined);
			},
			onDragEnd() { drag.current = null; setTarget(undefined); },
		};
	}
	return { paths, folded, fold, target, sortProps, announcement };
}
