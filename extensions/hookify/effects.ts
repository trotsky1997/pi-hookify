import * as path from "node:path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { getSharedAskUserQuestionBridge } from "pi-claude-runtime-core/runtime-bridge";
import type {
	HookifyApprovalMemory,
	HookifyEffect,
	HookifyEffectResult,
	HookifyEventRuntime,
	HookifyRule,
} from "./schema.js";
import { renderTemplate } from "./normalizers.js";

const APPROVAL_STATE_TYPE = "hookify-v2-approval-state";

type ApprovalState = Record<string, HookifyApprovalMemory>;

export class HookifyEffectExecutor {
	constructor(private readonly pi: ExtensionAPI) {}

	async run(rule: HookifyRule, runtime: HookifyEventRuntime, ctx: any): Promise<HookifyEffectResult> {
		for (const effect of rule.do) {
			const result = await this.runEffect(rule, effect, runtime, ctx);
			if (result.blocked) return result;
		}
		return {};
	}

	private async runEffect(
		rule: HookifyRule,
		effect: HookifyEffect,
		runtime: HookifyEventRuntime,
		ctx: any,
	): Promise<HookifyEffectResult> {
		switch (effect.kind) {
			case "notify": {
				const text = renderTemplate(effect.template ?? effect.text ?? rule.name, runtime);
				this.notify(ctx, text, effect.level ?? "info");
				return {};
			}
			case "set_status": {
				if (!ctx?.hasUI || typeof ctx.ui?.setStatus !== "function") return {};
				if (effect.clear) {
					ctx.ui.setStatus(effect.key, undefined);
				} else {
					const text = renderTemplate(effect.template ?? effect.text ?? "", runtime);
					ctx.ui.setStatus(effect.key, text);
				}
				return {};
			}
			case "send_message": {
				const content = renderTemplate(effect.template ?? effect.content ?? rule.name, runtime);
				this.pi.sendMessage({
					customType: effect.customType ?? "hookify-v2",
					content,
					display: effect.display ?? true,
					details: {
						rule: rule.name,
						event: runtime.state.eventName,
						...(effect.details ?? {}),
					},
				}, this.buildCustomMessageOptions(runtime, {
					deliverAs: effect.deliverAs ?? "nextTurn",
					triggerTurn: effect.triggerTurn,
				}));
				return {};
			}
			case "send_user_message": {
				const content = renderTemplate(effect.template ?? effect.content ?? "", runtime);
				if (!content.trim()) return {};
				this.pi.sendUserMessage(content, this.buildUserMessageOptions({ deliverAs: effect.deliverAs }));
				return {};
			}
			case "run_shell": {
				const command = renderTemplate(effect.template ?? effect.command ?? "", runtime);
				if (!command.trim()) return {};
				const cwd = effect.cwd ? path.resolve(ctx.cwd, effect.cwd) : ctx.cwd;
				const result = await this.pi.exec("bash", ["-lc", command], {
					cwd,
					timeout: effect.timeoutMs,
				});
				if (result.code !== 0 && effect.blockOnFailure) {
					return {
						blocked: true,
						reason: `Hookify shell effect failed in ${rule.name}: ${(result.stderr || result.stdout).trim() || `exit code ${result.code}`}`,
					};
				}
				if (result.code !== 0) {
					this.notify(ctx, `Hookify shell effect failed in ${rule.name}: ${(result.stderr || result.stdout).trim() || `exit code ${result.code}`}`, "warning");
				}
				return {};
			}
			case "ask": {
				const bridge = getSharedAskUserQuestionBridge();
				if (!bridge) {
					return {
						blocked: true,
						reason: `Hookify rule ${rule.name} requires the shared AskUserQuestion bridge, but it is unavailable.`,
					};
				}
				const outcome = await bridge.ask(ctx, {
					questions: effect.questions,
					metadata: { source: "pi-hookify-v2" },
				});
				if (outcome.action !== "answered") {
					return {
						blocked: true,
						reason: `Hookify question flow for ${rule.name} was not completed.`,
					};
				}
				const summary = Object.entries(outcome.answers).map(([question, answer]) => `${question}: ${answer}`).join("\n");
				this.pi.sendMessage({
					customType: effect.answerMessageType ?? "hookify-v2-ask-answer",
					content: [`Hookify collected follow-up answers for rule \`${rule.name}\`.`, summary ? `Answers:\n${summary}` : "No answers were captured."].join("\n\n"),
					display: true,
					details: {
						rule: rule.name,
						event: runtime.state.eventName,
						answers: outcome.answers,
						...(outcome.annotations ? { annotations: outcome.annotations } : {}),
					},
				}, this.buildCustomMessageOptions(runtime, { deliverAs: effect.deliverAs ?? "steer" }));
				if (effect.messageOnAnswer) this.notify(ctx, renderTemplate(effect.messageOnAnswer, runtime), "info");
				return {};
			}
			case "request_approval": {
				const title = renderTemplate(effect.title ?? `Approve ${rule.name}?`, runtime);
				const message = renderTemplate(effect.message ?? `Rule ${rule.name} matched.`, runtime);
				const approvals = this.getApprovalState(ctx);
				const key = this.approvalKey(rule);
				const remembered = approvals[key];
				if (remembered === "always_approve") return {};
				if (remembered === "always_deny") return { blocked: true, reason: message };
				if (!ctx.hasUI) {
					return {
						blocked: true,
						reason: `${message}\nApproval required, but no interactive UI is available.`,
					};
				}
				this.notify(ctx, message, "warning");
				const choice = await ctx.ui.select(title, ["Yes", "No", "Always approve", "Always deny", "Cancel"]);
				if (!choice || choice === "Cancel" || choice === "No") return { blocked: true, reason: message };
				if (effect.remember !== false && (choice === "Always approve" || choice === "Always deny")) {
					const nextState: ApprovalState = {
						...approvals,
						[key]: choice === "Always approve" ? "always_approve" : "always_deny",
					};
					this.pi.appendEntry(APPROVAL_STATE_TYPE, nextState);
				}
				if (choice === "Always deny") return { blocked: true, reason: message };
				return {};
			}
		}
	}

	private approvalKey(rule: HookifyRule): string {
		return `${rule.filePath}::${rule.name}`;
	}

	private getApprovalState(ctx: any): ApprovalState {
		const entries = typeof ctx?.sessionManager?.getEntries === "function" ? ctx.sessionManager.getEntries() : [];
		const matches = entries.filter((entry: any) => entry?.type === "custom" && entry.customType === APPROVAL_STATE_TYPE);
		const latest = matches.at(-1);
		if (!latest || typeof latest.data !== "object" || !latest.data) return {};
		return latest.data as ApprovalState;
	}

	private buildCustomMessageOptions(
		runtime: HookifyEventRuntime,
		options: { deliverAs: "steer" | "followUp" | "nextTurn"; triggerTurn?: boolean },
	): { deliverAs?: "steer" | "followUp" | "nextTurn"; triggerTurn?: boolean } {
		if (runtime.state.eventName === "input") {
			return options.deliverAs === "nextTurn"
				? { deliverAs: "nextTurn" }
				: { deliverAs: options.deliverAs };
		}
		return options.triggerTurn ? options : { deliverAs: options.deliverAs };
	}

	private buildUserMessageOptions(
		options: { deliverAs?: "steer" | "followUp" },
	): { deliverAs?: "steer" | "followUp" } | undefined {
		return options.deliverAs ? { deliverAs: options.deliverAs } : undefined;
	}

	private notify(ctx: any, message: string, type: "info" | "warning" | "error"): void {
		if (!message) return;
		if (ctx.hasUI) ctx.ui.notify(message, type);
		else console.log(message);
	}
}

export async function runEffects(
	pi: ExtensionAPI,
	rule: HookifyRule,
	runtime: HookifyEventRuntime,
	ctx: any,
): Promise<HookifyEffectResult> {
	return new HookifyEffectExecutor(pi).run(rule, runtime, ctx);
}
