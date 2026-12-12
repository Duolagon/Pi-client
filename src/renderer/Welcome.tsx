import { useId } from "react";
import { ArrowUpRight, Braces, CodeXml, GitBranch, GitCompareArrows, Layers3, SquareTerminal, Terminal } from "lucide-react";

export function PiLogo({ size = 22 }: { size?: number }) {
	const id = useId();
	return (
		<svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
			<defs>
				<linearGradient id={id} x1="3" y1="40" x2="58" y2="8" gradientUnits="userSpaceOnUse">
					<stop stopColor="#218AFB"/><stop offset=".54" stopColor="#465DF6"/><stop offset="1" stopColor="#9275FF"/>
				</linearGradient>
				<linearGradient id={id + "-fold"} x2="0" y2="1">
					<stop stopColor="#292CA8"/><stop offset=".46" stopColor="#4F63F9"/><stop offset="1" stopColor="#318CFF"/>
				</linearGradient>
			</defs>
			<path d="M18 17H31L24 46Q21 56 11 56H2L7 45H9Q12 45 13 41Z" fill={"url(#" + id + "-fold)"}/>
			<path d="M38 17H51L47 39Q46 45 51 45H61L56 56H47Q31 56 34 40Z" fill={"url(#" + id + "-fold)"}/>
			<path d="M2 22L6 14Q9 8 18 8H63L59 16Q56 22 47 22Z" fill={"url(#" + id + ")"}/>
			<path d="M17 22H30L15 31ZM37 22H50L35 31Z" opacity=".24" fill="#141772"/>
		</svg>
	);
}

export function WelcomeArt() {
	return (
		<div className="pi-welcome-art" aria-hidden="true">
			<svg viewBox="0 0 460 100" fill="none" stroke="currentColor" className="pi-circuit">
				<g opacity=".38">
					<path d="M20 28h90q9 0 15 7l10 11q5 5 13 5h46m72 0h44q9 0 16-8l10-11q6-7 17-7h87"/>
					<path d="M46 78h98q10 0 16-7l13-13q6-7 17-7m80 0q12 0 20 9l10 11q7 7 18 7h95"/>
					<path d="M145 16h11q9 0 16 8l11 12q7 7 16 7m63 0q7 0 14-7l13-14q6-6 14-6h9" strokeDasharray="3 4"/>
				</g>
				{[[112,28],[144,78],[324,45],[353,25],[176,55],[315,78]].map(([cx,cy]) =>
					<circle key={cx} cx={cx} cy={cy} r="2.5" fill="var(--cl-bg)" strokeWidth="1.5" />
				)}
				{[CodeXml, GitBranch, Braces, Terminal].map((Icon, i) => (
					<g key={i} transform={["translate(77 28)", "translate(113 78)", "translate(384 25)", "translate(349 78)"][i]}>
						<rect x="-15" y="-15" width="30" height="30" rx="9" fill="var(--cl-surface)" strokeOpacity=".36"/>
						<Icon x="-8" y="-8" size={16} strokeWidth={1.8}/>
					</g>
				))}
			</svg>
			<PiLogo size={66} />
		</div>
	);
}

const starters = [
	{ icon: Layers3, name: "梳理项目架构", detail: "了解模块和运行方式", prompt: "请先梳理当前项目的目录结构、核心模块与运行方式。" },
	{ icon: GitCompareArrows, name: "检查代码变更", detail: "排查改动带来的风险", prompt: "请检查当前工作区的 Git 改动并总结潜在风险。" },
	{ icon: SquareTerminal, name: "运行测试", detail: "汇总失败项和修复建议", prompt: "请运行当前项目的测试或类型检查，汇报结果并给出修复建议。" },
];

export function StarterActions({ onChoose }: { onChoose: (prompt: string) => void }) {
	return (
		<div className="pi-starters" role="group" aria-label="任务建议">
			{starters.map(({ icon: Icon, name, detail, prompt }) => (
				<button key={name} type="button" className="cc-starter-card" onClick={() => onChoose(prompt)} title={prompt}>
					<span className="pi-starter-icon"><Icon size={19} /></span>
					<strong>{name}</strong>
					<small>{detail}</small>
					<ArrowUpRight size={15} aria-hidden="true" />
				</button>
			))}
		</div>
	);
}
