import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";
import type { ExtensionAPI, ExtensionContext, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type { ModelRouting, ModelRoutingRole } from "./agent-types.ts";
import { promptRole, ROUTER_MODEL, ROUTER_PROVIDER } from "./model-routing.ts";

type Model = NonNullable<ExtensionContext["model"]>;
type RouteState = { role: ModelRoutingRole; provider: string; id: string };
const labels = { explore: "简短问答或检索", plan: "方案规划", review: "代码审查" };

/** Session-scoped virtual selection. The user-selected model stays the default outside this run. */
export function createTurnRouter(pi: ExtensionAPI) {
	let target: Model | undefined;
	const virtual = (model?: Model) => model?.provider === ROUTER_PROVIDER && model.id === ROUTER_MODEL;
	const physical = (model?: Model) => virtual(model) && target ? target : model;
	const clear = () => {
		if (!target) return;
		pi.unregisterVirtualModel(ROUTER_PROVIDER, ROUTER_MODEL);
		target = undefined;
	};
	return {
		physical,
		clear,
		async activate(
			routes: ModelRouting, prompt: string, images: boolean, ctx: ExtensionContext,
			switchModel: (current: Model, target: Model) => Promise<boolean>,
		) {
			const current = ctx.model;
			const role = promptRole(prompt);
			const ref = role && routes[role];
			if (!current || current.provider === CHATGPT_PROVIDER || current.api === "pi-virtual" || !role || !ref || ctx.signal?.aborted ||
				(current.provider === ref.provider && current.id === ref.id)) return;
			const model = ctx.modelRegistry.find(ref.provider, ref.id);
			if (!model || model.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(model) ||
				(images && !model.input.includes("image"))) {
				ctx.ui.notify("智能路由的目标模型不可用或无法处理图片，本轮沿用主模型。", "warning");
				return;
			}
			// A virtual model can shadow a physical model. Never claim another extension's registration.
			if (ctx.modelRegistry.find(ROUTER_PROVIDER, ROUTER_MODEL)) return;
			const level = pi.getThinkingLevel();
			const state: RouteState = { role, provider: model.provider, id: model.id };
			pi.registerVirtualModel<RouteState>({
				provider: ROUTER_PROVIDER, id: ROUTER_MODEL, name: "智能路由",
				input: [...model.input], contextWindow: model.contextWindow, maxTokens: model.maxTokens,
				thinkingLevels: [level],
				route(request: ModelRouteRequest<RouteState>) {
					// A direct summary must neither inspect nor change branch routing state.
					if (request.reason === "direct") return { model, thinkingLevel: request.thinkingLevel };
					const previous = request.reason === "retry" ? request.failed
						: request.reason === "continuation" ? request.previous : undefined;
					const same = request.state?.role === role && request.state.provider === model.provider && request.state.id === model.id;
					const keep = previous?.model.provider === model.provider && previous.model.id === model.id;
					return {
						model: keep ? previous.model : model,
						thinkingLevel: (keep ? previous.thinkingLevel : undefined) ?? request.thinkingLevel,
						state: same ? request.state : state,
					};
				},
			});
			target = model;
			const selected = ctx.modelRegistry.find(ROUTER_PROVIDER, ROUTER_MODEL);
			if (!selected || !await switchModel(current, selected)) {
				clear();
				ctx.ui.notify("智能路由未启用，本轮沿用主模型。", "warning");
				return;
			}
			ctx.ui.notify(`智能路由 · ${labels[role]} · ${model.provider}/${model.id}`, "info");
		},
	};
}
