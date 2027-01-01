export interface FlowNode {
	id: string;
	label: string;
	shape: "rect" | "round" | "pill" | "diamond" | "terminal";
	group?: string;
	members?: string[];
}

export interface FlowEdge {
	from: string;
	to: string;
	label?: string;
	dashed?: boolean;
}

export interface FlowSubgraph {
	id: string;
	title: string;
	nodeIds: string[];
}

export interface SequenceMessage {
	from: string;
	to: string;
	label: string;
	dashed: boolean;
}

export type ParsedMermaid =
	| {
			kind: "flow";
			variant: "flow" | "state" | "class" | "er";
			direction: "LR" | "TD";
			nodes: FlowNode[];
			edges: FlowEdge[];
			subgraphs?: FlowSubgraph[];
	  }
	| { kind: "sequence"; actors: string[]; actorLabels: Record<string, string>; messages: SequenceMessage[] };

function stripQuotes(raw: string): string {
	const s = raw.trim();
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
		return s.slice(1, -1).trim();
	}
	return s;
}

function parseNodeToken(raw: string): FlowNode | null {
	const s = raw.trim();
	if (!s) return null;
	const m = /^([A-Za-z0-9_.-]+)\s*(?:\(\[([\s\S]+)\]\)|\[([\s\S]+)\]|\(([\s\S]+)\)|\{([\s\S]+)\})?$/.exec(s);
	if (!m) return null;
	const id = m[1];
	if (["subgraph", "end", "classDef", "class", "style", "linkStyle", "click", "direction"].includes(id)) return null;
	if (m[2] !== undefined) return { id, label: stripQuotes(m[2]), shape: "pill" };
	if (m[3] !== undefined) return { id, label: stripQuotes(m[3]), shape: "rect" };
	if (m[4] !== undefined) return { id, label: stripQuotes(m[4]), shape: "round" };
	if (m[5] !== undefined) return { id, label: stripQuotes(m[5]), shape: "diamond" };
	return { id, label: id, shape: "round" };
}

export function parseMermaidDiagram(source: string): ParsedMermaid | null {
	const lines = source
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("%%"));
	if (lines.length < 2) return null;

	const header = lines[0];

	// 1. Flowchart / Graph (with subgraph containers!)
	const flowHeader = /^(?:flowchart|graph)\s*(TB|TD|BT|LR|RL)?\b/i.exec(header);
	if (flowHeader) {
		const dirRaw = (flowHeader[1] ?? "TD").toUpperCase();
		const direction: "LR" | "TD" = dirRaw === "LR" || dirRaw === "RL" ? "LR" : "TD";
		const nodeMap = new Map<string, FlowNode>();
		const edges: FlowEdge[] = [];
		const subgraphs: FlowSubgraph[] = [];
		const groupStack: FlowSubgraph[] = [];

		const upsert = (node: FlowNode) => {
			const currentGroup = groupStack[groupStack.length - 1];
			if (currentGroup && !currentGroup.nodeIds.includes(node.id)) {
				currentGroup.nodeIds.push(node.id);
				node.group ??= currentGroup.id;
			}
			const prev = nodeMap.get(node.id);
			if (!prev) {
				nodeMap.set(node.id, node);
			} else {
				if (prev.label === prev.id && node.label !== node.id) {
					prev.label = node.label;
					prev.shape = node.shape;
				}
				if (!prev.group && node.group) prev.group = node.group;
			}
		};

		for (const rawLine of lines.slice(1)) {
			const subMatch = /^subgraph\s+(.+)$/i.exec(rawLine);
			if (subMatch) {
				const rest = subMatch[1].trim();
				const bracketTitle = /^([A-Za-z0-9_.-]+)\s*\[([\s\S]+)\]$/.exec(rest);
				const sg: FlowSubgraph = bracketTitle
					? { id: bracketTitle[1], title: stripQuotes(bracketTitle[2]), nodeIds: [] }
					: { id: `sg_${subgraphs.length}`, title: stripQuotes(rest), nodeIds: [] };
				subgraphs.push(sg);
				groupStack.push(sg);
				continue;
			}
			if (/^end\b/i.test(rawLine)) {
				groupStack.pop();
				continue;
			}
			if (/^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(rawLine)) continue;

			for (const stmt of rawLine.split(";")) {
				const line = stmt.trim();
				if (!line) continue;
				const edgeMatch =
					/^(.+?)\s*(?:--\s*([^->|]+?)\s*-->|-\.-\s*([^->|]+?)\s*\.->|(-\.->|==>|--+>|---+))\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(
						line,
					);
				if (edgeMatch) {
					const left = parseNodeToken(edgeMatch[1]);
					const right = parseNodeToken(edgeMatch[6]);
					if (left && right) {
						upsert(left);
						upsert(right);
						const label = (edgeMatch[2] ?? edgeMatch[3] ?? edgeMatch[5])?.trim();
						const arrow = edgeMatch[4] ?? "";
						edges.push({
							from: left.id,
							to: right.id,
							label: label ? stripQuotes(label) : undefined,
							dashed: arrow.includes(".") || edgeMatch[3] !== undefined,
						});
						continue;
					}
				}
				const solo = parseNodeToken(line);
				if (solo) upsert(solo);
			}
		}

		if (nodeMap.size === 0 || nodeMap.size > 32) return null;
		const validSubgraphs = subgraphs.filter((sg) => sg.nodeIds.length > 0);
		return {
			kind: "flow",
			variant: "flow",
			direction,
			nodes: [...nodeMap.values()],
			edges,
			subgraphs: validSubgraphs.length ? validSubgraphs : undefined,
		};
	}

	// 2. Sequence Diagram
	if (/^sequenceDiagram\b/i.test(header)) {
		const actors: string[] = [];
		const actorLabels: Record<string, string> = {};
		const messages: SequenceMessage[] = [];
		const ensureActor = (id: string, label?: string) => {
			const clean = stripQuotes(id);
			if (!actors.includes(clean)) actors.push(clean);
			if (label) actorLabels[clean] = stripQuotes(label);
			else actorLabels[clean] ??= clean;
			return clean;
		};

		const actorId = "[A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*";
		const partRe = new RegExp(`^(?:participant|actor)\\s+(${actorId})(?:\\s+as\\s+(.+))?$`, "i");
		const msgRe = new RegExp(`^(${actorId})\\s*(-->>|--\\)|--x|-->|->>|-\\)|-x|->)\\s*[+-]?(${actorId})\\s*:\\s*(.+)$`);
		for (const line of lines.slice(1)) {
			const part = partRe.exec(line);
			if (part) {
				ensureActor(part[1], part[2]);
				continue;
			}
			const msg = msgRe.exec(line);
			if (msg) {
				const from = ensureActor(msg[1]);
				const to = ensureActor(msg[3]);
				messages.push({
					from,
					to,
					label: msg[4].trim(),
					dashed: msg[2].startsWith("--"),
				});
			}
		}
		if (actors.length < 2 || messages.length === 0 || actors.length > 10) return null;
		return { kind: "sequence", actors, actorLabels, messages };
	}

	// 3. State Diagram (stateDiagram / stateDiagram-v2)
	if (/^stateDiagram(?:-v2)?\b/i.test(header)) {
		const nodeMap = new Map<string, FlowNode>();
		const edges: FlowEdge[] = [];
		let direction: "LR" | "TD" = "TD";
		let endCounter = 0;

		const ensureState = (raw: string, isTarget = false): string => {
			const t = raw.trim();
			if (t === "[*]") {
				const id = isTarget ? `__end_${++endCounter}` : "__start";
				nodeMap.set(id, { id, label: "●", shape: "terminal" });
				return id;
			}
			const clean = stripQuotes(t);
			if (!nodeMap.has(clean)) {
				nodeMap.set(clean, { id: clean, label: clean, shape: "round" });
			}
			return clean;
		};

		for (const line of lines.slice(1)) {
			const dirMatch = /^direction\s+(LR|RL|TB|TD|BT)$/i.exec(line);
			if (dirMatch) {
				const d = dirMatch[1].toUpperCase();
				direction = d === "LR" || d === "RL" ? "LR" : "TD";
				continue;
			}
			const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(line);
			if (aliasMatch) {
				nodeMap.set(aliasMatch[2], { id: aliasMatch[2], label: aliasMatch[1], shape: "round" });
				continue;
			}
			const tr = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line);
			if (tr) {
				const from = ensureState(tr[1], false);
				const to = ensureState(tr[2], true);
				edges.push({ from, to, label: tr[3]?.trim() });
			}
		}
		if (nodeMap.size === 0 || edges.length === 0) return null;
		return { kind: "flow", variant: "state", direction, nodes: [...nodeMap.values()], edges };
	}

	// 4. Class Diagram (classDiagram)
	if (/^classDiagram\b/i.test(header)) {
		const nodeMap = new Map<string, FlowNode>();
		const edges: FlowEdge[] = [];
		let activeClass: string | null = null;

		const ensureClass = (name: string): FlowNode => {
			const id = stripQuotes(name);
			let node = nodeMap.get(id);
			if (!node) {
				node = { id, label: id, shape: "rect", members: [] };
				nodeMap.set(id, node);
			}
			return node;
		};

		for (const line of lines.slice(1)) {
			if (activeClass) {
				if (line === "}") {
					activeClass = null;
					continue;
				}
				const cls = ensureClass(activeClass);
				if ((cls.members?.length ?? 0) < 5) cls.members!.push(line);
				continue;
			}
			const openBlock = /^class\s+([A-Za-z0-9_.-]+)\s*\{$/.exec(line);
			if (openBlock) {
				ensureClass(openBlock[1]);
				activeClass = openBlock[1];
				continue;
			}
			const soloClass = /^class\s+([A-Za-z0-9_.-]+)$/.exec(line);
			if (soloClass) {
				ensureClass(soloClass[1]);
				continue;
			}
			const memberInline = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
			if (memberInline && !line.includes("--") && !line.includes("..")) {
				const cls = ensureClass(memberInline[1]);
				if ((cls.members?.length ?? 0) < 5) cls.members!.push(memberInline[2].trim());
				continue;
			}
			const rel = /^([A-Za-z0-9_.-]+)\s*(?:<\|--|\*--|o--|-->|--\*|--o|--\|>|\.\.>|\.\.\|>|--)\s*([A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line);
			if (rel) {
				ensureClass(rel[1]);
				ensureClass(rel[2]);
				edges.push({
					from: rel[1],
					to: rel[2],
					label: rel[3]?.trim(),
					dashed: line.includes(".."),
				});
			}
		}
		if (nodeMap.size === 0) return null;
		return { kind: "flow", variant: "class", direction: "TD", nodes: [...nodeMap.values()], edges };
	}

	// 5. Entity-Relationship Diagram (erDiagram)
	if (/^erDiagram\b/i.test(header)) {
		const nodeMap = new Map<string, FlowNode>();
		const edges: FlowEdge[] = [];
		let activeEntity: string | null = null;

		const ensureEntity = (name: string): FlowNode => {
			const id = stripQuotes(name);
			let node = nodeMap.get(id);
			if (!node) {
				node = { id, label: id, shape: "rect", members: [] };
				nodeMap.set(id, node);
			}
			return node;
		};

		for (const line of lines.slice(1)) {
			if (activeEntity) {
				if (line === "}") {
					activeEntity = null;
					continue;
				}
				const ent = ensureEntity(activeEntity);
				if ((ent.members?.length ?? 0) < 5) ent.members!.push(line);
				continue;
			}
			const openEnt = /^([A-Za-z0-9_.-]+)\s*\{$/.exec(line);
			if (openEnt) {
				ensureEntity(openEnt[1]);
				activeEntity = openEnt[1];
				continue;
			}
			const erRel = /^([A-Za-z0-9_.-]+)\s+[|o}{]+(?:--|\.\.)[|o}{]+\s+([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
			if (erRel) {
				ensureEntity(erRel[1]);
				ensureEntity(erRel[2]);
				edges.push({
					from: erRel[1],
					to: erRel[2],
					label: stripQuotes(erRel[3]),
					dashed: line.includes(".."),
				});
			}
		}
		if (nodeMap.size === 0) return null;
		return { kind: "flow", variant: "er", direction: "LR", nodes: [...nodeMap.values()], edges };
	}

	return null;
}
