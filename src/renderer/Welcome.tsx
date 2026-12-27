import { useId } from "react";
import { GitCompareArrows, Layers3, SquareTerminal } from "lucide-react";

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
	return <div className="pi-welcome-art" aria-hidden="true"><PiLogo size={44} /></div>;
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
				<button key={name} type="button" className="cc-starter-card" onClick={() => onChoose(prompt)} title={detail}>
					<Icon size={15} aria-hidden />
					<strong>{name}</strong>
				</button>
			))}
		</div>
	);
}
