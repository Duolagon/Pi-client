import { useId, useMemo } from "react";
import { parseMermaidDiagram, type FlowNode, type ParsedMermaid } from "./mermaid-parser.ts";

export { parseMermaidDiagram, type ParsedMermaid };

function estimateTextWidth(label: string): number {
	let units = 0;
	for (const ch of label) {
		units += ch.charCodeAt(0) > 255 ? 1.85 : 1;
	}
	return Math.min(240, Math.max(84, Math.round(units * 7.4 + 30)));
}

function estimateNodeSize(node: FlowNode): { w: number; h: number } {
	if (node.shape === "terminal") return { w: 24, h: 24 };
	const members = node.members ?? [];
	if (members.length > 0) {
		const maxW = Math.max(estimateTextWidth(node.label), ...members.map((m) => estimateTextWidth(m)));
		return { w: maxW, h: 32 + members.length * 17 + 8 };
	}
	return { w: estimateTextWidth(node.label), h: 36 };
}

export function MermaidDiagram({ chart }: { chart: ParsedMermaid }) {
	const rawMarkerId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const markerId = `pi-mmd-arrow-${rawMarkerId}`;

	const rendered = useMemo(() => {
		if (chart.kind === "sequence") {
			const colGap = 156;
			const padX = 28;
			const topY = 20;
			const boxH = 32;
			const rowGap = 44;
			const actorW = 116;
			const width = padX * 2 + (chart.actors.length - 1) * colGap + actorW;
			const height = topY + boxH + chart.messages.length * rowGap + 36;
			const centerOf = (actor: string) => padX + actorW / 2 + chart.actors.indexOf(actor) * colGap;

			return (
				<svg
					className="cc-mermaid-svg"
					viewBox={`0 0 ${width} ${height}`}
					style={{ maxWidth: `${width}px` }}
					role="img"
					aria-label="Mermaid 时序图预览"
				>
					<defs>
						<marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
							<path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" />
						</marker>
					</defs>
					{chart.actors.map((actor) => {
						const cx = centerOf(actor);
						return (
							<g key={actor}>
								<line x1={cx} y1={topY + boxH} x2={cx} y2={height - 16} className="cc-mermaid-lifeline" />
								<rect x={cx - actorW / 2} y={topY} width={actorW} height={boxH} rx={8} className="cc-mermaid-node" />
								<text x={cx} y={topY + boxH / 2 + 4} textAnchor="middle" className="cc-mermaid-label">
									{chart.actorLabels[actor]?.slice(0, 16)}
								</text>
							</g>
						);
					})}
					{chart.messages.map((m, idx) => {
						const x1 = centerOf(m.from);
						const x2 = centerOf(m.to);
						const y = topY + boxH + 30 + idx * rowGap;
						if (x1 === x2) {
							return (
								<g key={idx} className="cc-mermaid-edge-group">
									<path
										d={`M ${x1} ${y - 6} C ${x1 + 38} ${y - 6}, ${x1 + 38} ${y + 12}, ${x1 + 4} ${y + 12}`}
										fill="none"
										strokeDasharray={m.dashed ? "4 3" : undefined}
										markerEnd={`url(#${markerId})`}
										className="cc-mermaid-edge"
									/>
									<text x={x1 + 44} y={y + 6} className="cc-mermaid-edge-label">
										{m.label.slice(0, 28)}
									</text>
								</g>
							);
						}
						const dir = x2 > x1 ? 1 : -1;
						return (
							<g key={idx} className="cc-mermaid-edge-group">
								<line
									x1={x1}
									y1={y}
									x2={x2 - dir * 4}
									y2={y}
									strokeDasharray={m.dashed ? "4 3" : undefined}
									markerEnd={`url(#${markerId})`}
									className="cc-mermaid-edge"
								/>
								<text x={(x1 + x2) / 2} y={y - 7} textAnchor="middle" className="cc-mermaid-edge-label">
									{m.label.slice(0, 32)}
								</text>
							</g>
						);
					})}
				</svg>
			);
		}

		// Layered DAG Sugiyama-lite layout for flow / state / class / er diagrams
		const ranks = new Map<string, number>();
		for (const n of chart.nodes) ranks.set(n.id, 0);
		for (let pass = 0; pass < chart.nodes.length; pass++) {
			let changed = false;
			for (const e of chart.edges) {
				if (e.from === e.to) continue;
				const rFrom = ranks.get(e.from) ?? 0;
				const rTo = ranks.get(e.to) ?? 0;
				if (rTo <= rFrom && rFrom < 14) {
					ranks.set(e.to, rFrom + 1);
					changed = true;
				}
			}
			if (!changed) break;
		}

		const layers = new Map<number, FlowNode[]>();
		let maxRank = 0;
		for (const n of chart.nodes) {
			const r = ranks.get(n.id) ?? 0;
			maxRank = Math.max(maxRank, r);
			const list = layers.get(r) ?? [];
			list.push(n);
			layers.set(r, list);
		}

		const coords = new Map<string, { x: number; y: number; w: number; h: number; node: FlowNode }>();
		const isLR = chart.direction === "LR";
		const pad = chart.subgraphs?.length ? 34 : 24;
		let totalW = 0;
		let totalH = 0;

		if (isLR) {
			let cursorX = pad;
			let maxColH = 0;
			for (let r = 0; r <= maxRank; r++) {
				const group = layers.get(r) ?? [];
				const sizes = group.map(estimateNodeSize);
				const colW = Math.max(40, ...sizes.map((s) => s.w));
				const colH = sizes.reduce((acc, s) => acc + s.h, 0) + Math.max(0, group.length - 1) * 24;
				maxColH = Math.max(maxColH, colH);
				let yCursor = 0;
				group.forEach((n, idx) => {
					const { w, h } = sizes[idx];
					coords.set(n.id, { x: cursorX + (colW - w) / 2, y: yCursor, w, h, node: n });
					yCursor += h + 24;
				});
				cursorX += colW + 64;
			}
			totalW = Math.max(220, cursorX - 64 + pad);
			totalH = Math.max(88, maxColH + pad * 2);
			for (let r = 0; r <= maxRank; r++) {
				const group = layers.get(r) ?? [];
				const colH = group.reduce((acc, n) => acc + (coords.get(n.id)?.h ?? 36), 0) + Math.max(0, group.length - 1) * 24;
				const offsetY = pad + (maxColH - colH) / 2;
				for (const n of group) {
					const c = coords.get(n.id)!;
					c.y += offsetY;
				}
			}
		} else {
			let cursorY = pad;
			let maxRowW = 0;
			const rowMetrics = new Map<number, { rowW: number; rowH: number; sizes: { w: number; h: number }[] }>();
			for (let r = 0; r <= maxRank; r++) {
				const group = layers.get(r) ?? [];
				const sizes = group.map(estimateNodeSize);
				const rowW = sizes.reduce((acc, s) => acc + s.w, 0) + Math.max(0, group.length - 1) * 26;
				const rowH = Math.max(36, ...sizes.map((s) => s.h));
				rowMetrics.set(r, { rowW, rowH, sizes });
				maxRowW = Math.max(maxRowW, rowW);
			}
			for (let r = 0; r <= maxRank; r++) {
				const group = layers.get(r) ?? [];
				const { rowW, rowH, sizes } = rowMetrics.get(r)!;
				let cursorX = pad + (maxRowW - rowW) / 2;
				group.forEach((n, idx) => {
					const { w, h } = sizes[idx];
					coords.set(n.id, { x: cursorX, y: cursorY + (rowH - h) / 2, w, h, node: n });
					cursorX += w + 26;
				});
				cursorY += rowH + 50;
			}
			totalW = Math.max(220, maxRowW + pad * 2);
			totalH = Math.max(88, cursorY - 50 + pad);
		}

		const subgraphBoxes = (chart.subgraphs ?? [])
			.map((sg) => {
				const members = sg.nodeIds.map((id) => coords.get(id)).filter(Boolean) as { x: number; y: number; w: number; h: number }[];
				if (!members.length) return null;
				const minX = Math.max(4, Math.min(...members.map((m) => m.x)) - 12);
				const minY = Math.max(4, Math.min(...members.map((m) => m.y)) - 22);
				const maxX = Math.min(totalW - 4, Math.max(...members.map((m) => m.x + m.w)) + 12);
				const maxY = Math.min(totalH - 4, Math.max(...members.map((m) => m.y + m.h)) + 10);
				return { id: sg.id, title: sg.title, x: minX, y: minY, w: maxX - minX, h: maxY - minY };
			})
			.filter(Boolean) as { id: string; title: string; x: number; y: number; w: number; h: number }[];

		const ariaMap = {
			flow: "Mermaid 流程图预览",
			state: "Mermaid 状态图预览",
			class: "Mermaid 类图预览",
			er: "Mermaid 实体关系图预览",
		};

		return (
			<svg
				className="cc-mermaid-svg"
				viewBox={`0 0 ${totalW} ${totalH}`}
				style={{ maxWidth: `${totalW}px` }}
				role="img"
				aria-label={ariaMap[chart.variant]}
			>
				<defs>
					<marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
						<path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" />
					</marker>
				</defs>
				{subgraphBoxes.map((box) => (
					<g key={box.id} className="cc-mermaid-subgraph">
						<rect x={box.x} y={box.y} width={box.w} height={box.h} rx={10} className="cc-mermaid-subgraph-box" />
						<text x={box.x + 10} y={box.y + 14} className="cc-mermaid-subgraph-title">
							{box.title.slice(0, 28)}
						</text>
					</g>
				))}
				{chart.edges.map((e, idx) => {
					const from = coords.get(e.from);
					const to = coords.get(e.to);
					if (!from || !to) return null;
					let x1: number, y1: number, x2: number, y2: number, pathD: string;
					if (isLR) {
						const forward = to.x >= from.x;
						x1 = forward ? from.x + from.w : from.x;
						y1 = from.y + from.h / 2;
						x2 = forward ? to.x - 3 : to.x + to.w + 3;
						y2 = to.y + to.h / 2;
						const mx = (x1 + x2) / 2;
						pathD = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
					} else {
						const forward = to.y >= from.y;
						x1 = from.x + from.w / 2;
						y1 = forward ? from.y + from.h : from.y;
						x2 = to.x + to.w / 2;
						y2 = forward ? to.y - 3 : to.y + to.h + 3;
						const my = (y1 + y2) / 2;
						pathD = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
					}
					return (
						<g key={idx} className="cc-mermaid-edge-group">
							<path
								d={pathD}
								fill="none"
								strokeDasharray={e.dashed ? "4 3" : undefined}
								markerEnd={`url(#${markerId})`}
								className="cc-mermaid-edge"
							/>
							{e.label && (
								<text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 5} textAnchor="middle" className="cc-mermaid-edge-label">
									{e.label.slice(0, 24)}
								</text>
							)}
						</g>
					);
				})}
				{chart.nodes.map((n) => {
					const c = coords.get(n.id);
					if (!c) return null;
					const cx = c.x + c.w / 2;
					const cy = c.y + c.h / 2;
					if (n.shape === "terminal") {
						const isEnd = n.id.startsWith("__end");
						return (
							<g key={n.id}>
								{isEnd && <circle cx={cx} cy={cy} r={10} className="cc-mermaid-node" />}
								<circle cx={cx} cy={cy} r={isEnd ? 5.5 : 7} fill="var(--cl-clay)" />
							</g>
						);
					}
					const members = n.members ?? [];
					if (members.length > 0) {
						return (
							<g key={n.id}>
								<rect x={c.x} y={c.y} width={c.w} height={c.h} rx={7} className="cc-mermaid-node" />
								<line x1={c.x} y1={c.y + 28} x2={c.x + c.w} y2={c.y + 28} stroke="var(--cl-line)" strokeWidth="1" />
								<text x={cx} y={c.y + 19} textAnchor="middle" className="cc-mermaid-label">
									{n.label.slice(0, 26)}
								</text>
								{members.map((mem, mIdx) => (
									<text key={mIdx} x={c.x + 10} y={c.y + 44 + mIdx * 17} className="cc-mermaid-member">
										{mem.slice(0, 30)}
									</text>
								))}
							</g>
						);
					}
					return (
						<g key={n.id}>
							{n.shape === "diamond" ? (
								<polygon
									points={`${cx},${c.y - 3} ${c.x + c.w + 6},${cy} ${cx},${c.y + c.h + 3} ${c.x - 6},${cy}`}
									className="cc-mermaid-node is-diamond"
								/>
							) : (
								<rect
									x={c.x}
									y={c.y}
									width={c.w}
									height={c.h}
									rx={n.shape === "pill" ? c.h / 2 : n.shape === "round" ? 9 : 5}
									className="cc-mermaid-node"
								/>
							)}
							<text x={cx} y={cy + 4} textAnchor="middle" className="cc-mermaid-label">
								{n.label.slice(0, 26)}
							</text>
						</g>
					);
				})}
			</svg>
		);
	}, [chart, markerId]);

	return <div className="cc-mermaid-stage">{rendered}</div>;
}
