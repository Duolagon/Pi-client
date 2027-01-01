import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import { prefersReducedMotion } from "./Presence.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { renderThreeBodyScene, THREE_BODY_CATALOG, type ThreeBodyDomain, type ThreeBodyOriginTier } from "./three-body-catalog.ts";
import { ThreeBodyConceptGlyph } from "./three-body-motifs.tsx";

type FilterKey = "all" | ThreeBodyDomain | "discarded";

const FILTERS: readonly { id: FilterKey; label: string }[] = [
	{ id: "all", label: "全部 (48)" },
	{ id: "execution", label: "执行与流式" },
	{ id: "workspace", label: "代码与工作区" },
	{ id: "session", label: "会话与分支" },
	{ id: "review", label: "审查与取证" },
	{ id: "delegation", label: "任务与协同" },
	{ id: "safety", label: "安全与边界" },
	{ id: "discarded", label: "原舍弃已融入 (17)" },
];

const TIER_LABEL: Record<ThreeBodyOriginTier, string> = {
	首批: "一期首批 · 已融入",
	详情: "二期详情 · 已融入",
	储备: "三期储备 · 已融入",
	舍弃: "原舍弃项 · 已重塑融入",
};

export function ThreeBodyAtlasDialog({ close }: { close: () => void }) {
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [filter, setFilter] = useState<FilterKey>("all");
	const [query, setQuery] = useState("");
	const [simulateReduced, setSimulateReduced] = useState(() => prefersReducedMotion());
	const [playing, setPlaying] = useState(() => !prefersReducedMotion());
	const [time, setTime] = useState(() => (prefersReducedMotion() ? THREE_BODY_CATALOG[0].thumbTime : 0));
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const rafRef = useRef<number>(0);
	const lastTsRef = useRef<number | null>(null);

	const concept = THREE_BODY_CATALOG[selectedIndex] ?? THREE_BODY_CATALOG[0];

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return THREE_BODY_CATALOG.filter((item) => {
			if (filter === "discarded" && item.originTier !== "舍弃") return false;
			if (filter !== "all" && filter !== "discarded" && item.domain !== filter) return false;
			if (!q) return true;
			return [item.id, item.title, item.subtitle, item.role, item.surface, item.lore, item.integration, item.chapter]
				.join(" ")
				.toLowerCase()
				.includes(q);
		});
	}, [filter, query]);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		renderThreeBodyScene(canvas, concept.index, time);
	}, [concept.index, time]);

	useEffect(() => {
		if (!playing || simulateReduced) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
			lastTsRef.current = null;
			return;
		}
		const tick = (ts: number) => {
			if (document.hidden) {
				lastTsRef.current = null;
				rafRef.current = requestAnimationFrame(tick);
				return;
			}
			const prev = lastTsRef.current;
			lastTsRef.current = ts;
			if (prev !== null) {
				const dt = Math.max(0, Math.min(0.08, (ts - prev) / 1000));
				setTime((cur) => {
					const next = cur + dt;
					return next >= 6 ? 0 : next;
				});
			}
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
			lastTsRef.current = null;
		};
	}, [playing, simulateReduced, concept.index]);

	const selectConcept = (index: number) => {
		setSelectedIndex(index);
		const target = THREE_BODY_CATALOG[index] ?? THREE_BODY_CATALOG[0];
		if (simulateReduced) {
			setPlaying(false);
			setTime(target.thumbTime);
		} else {
			setTime(0);
			setPlaying(true);
		}
	};

	const toggleReduced = () => {
		const next = !simulateReduced;
		setSimulateReduced(next);
		if (next) {
			setPlaying(false);
			setTime(concept.thumbTime);
		} else {
			setPlaying(true);
		}
	};

	return (
		<Modal title="三体交互动效系统 · 48 组全量接入图鉴" close={close} wide>
			<div className="simple-dialog cc-tb-atlas">
				<div className="cc-tb-atlas-hero">
					<div className="cc-tb-atlas-stage">
						<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
							<span>
								<strong>{concept.id} · {concept.title}</strong>
								<span style={{ opacity: 0.72 }}> ／ {concept.chapter}</span>
							</span>
							<button
								type="button"
								className="cc-mini-btn"
								aria-pressed={simulateReduced}
								onClick={toggleReduced}
								style={{ color: "#e5f5ff", borderColor: "#35507c", background: simulateReduced ? "#1f3a68" : "transparent" }}
							>
								{simulateReduced ? "已开启静态降级预览" : "预览减少动态效果"}
							</button>
						</div>
						<canvas
							ref={canvasRef}
							className="cc-tb-atlas-canvas"
							width={920}
							height={460}
							aria-label={`${concept.title} 深空概念原画`}
						/>
						<div className="cc-tb-atlas-controls">
							<button
								type="button"
								className="cc-mini-btn"
								disabled={simulateReduced}
								onClick={() => setPlaying((p) => !p)}
								style={{ color: "#e5f5ff", borderColor: "#35507c", background: "transparent" }}
							>
								{playing ? <Pause size={12} /> : <Play size={12} />} {playing ? "暂停" : "播放"}
							</button>
							<button
								type="button"
								className="cc-mini-btn"
								onClick={() => setTime(simulateReduced ? concept.thumbTime : 0)}
								style={{ color: "#e5f5ff", borderColor: "#35507c", background: "transparent" }}
								title="回到起始帧"
							>
								<RotateCcw size={12} />
							</button>
							<input
								type="range"
								aria-label="原画时间轴进度"
								min={0}
								max={6000}
								value={Math.round(time * 1000)}
								onChange={(e) => {
									setPlaying(false);
									setTime(Number(e.target.value) / 1000);
								}}
							/>
							<span>{time.toFixed(2)} / 6.00 s</span>
						</div>
					</div>

					<div className="cc-tb-atlas-meta">
						<div style={{ display: "grid", gap: 8 }}>
							<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
								<span className="cc-source-tag">{TIER_LABEL[concept.originTier]}</span>
								<span className="cc-source-tag muted">{concept.role}</span>
							</div>
							<h3>
								<ThreeBodyConceptGlyph id={concept.id} />
								<span>{concept.id}　{concept.title} · {concept.subtitle}</span>
							</h3>
							<p><strong>接入位置：</strong><code>{concept.surface}</code></p>
							<p><strong>原著设定：</strong>{concept.lore}</p>
							<p><strong>客户端交互实现：</strong>{concept.integration}</p>
							<p><strong>商业与可靠性边界：</strong>{concept.guardrail}</p>
						</div>
						<div className="cc-tb-atlas-stages" aria-label="交互三阶段">
							{concept.stages.map((st, idx) => (
								<span key={st} className="cc-source-tag">
									{idx + 1}. {st}
								</span>
							))}
						</div>
					</div>
				</div>

				<div className="cc-tb-atlas-toolbar">
					<SlidingTabList variant="pill" role="tablist" aria-label="动效领域筛选">
						{FILTERS.map((item) => (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={filter === item.id}
								className={`cc-scope-pill-btn ${filter === item.id ? "active" : ""}`}
								onClick={() => setFilter(item.id)}
							>
								{item.label}
							</button>
						))}
					</SlidingTabList>
					<input
						type="search"
						aria-label="搜索三体动效概念或组件"
						placeholder="搜索概念、原著章节或客户端组件…"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>

				<div className="cc-tb-atlas-grid" role="list" aria-label="48 组三体动效清单">
					{filtered.map((item) => (
						<button
							key={item.id}
							type="button"
							className="cc-tb-atlas-card"
							aria-pressed={item.index === concept.index}
							onClick={() => selectConcept(item.index)}
						>
							<div className="cc-tb-atlas-card-top">
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
									<ThreeBodyConceptGlyph id={item.id} />
									<span>{item.id} {item.title}</span>
								</span>
								<span className="cc-source-tag">{item.role}</span>
							</div>
							<small title={item.surface}>{item.surface}</small>
						</button>
					))}
					{!filtered.length && <p className="subtle-note">没有匹配的动效条目，请清空搜索词或切换分类。</p>}
				</div>

				<div className="dialog-actions">
					<span className="subtle-note">全部 48 组动效均遵循 prefers-reduced-motion 与深海高负载自动节流边界。</span>
					<button type="button" className="primary-button" onClick={close}>
						关闭
					</button>
				</div>
			</div>
		</Modal>
	);
}
