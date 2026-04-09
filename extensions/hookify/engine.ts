import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { evaluateRules } from "./matcher.js";
import { HookifyEffectExecutor } from "./effects.js";
import { HookifyResponseBuilder } from "./responders.js";
import { HookifyRuleRepository } from "./rules.js";
import type { HookifyEventName, HookifyEventRuntime, HookifyExecutableRule } from "./schema.js";

export class HookifyEngine {
	private readonly effects: HookifyEffectExecutor;
	private readonly responses: HookifyResponseBuilder;

	constructor(
		private readonly pi: ExtensionAPI,
		private readonly repositoryFactory: (cwd: string) => HookifyRuleRepository = (cwd) => new HookifyRuleRepository(cwd),
	) {
		this.effects = new HookifyEffectExecutor(pi);
		this.responses = new HookifyResponseBuilder();
	}

	async runEvent(eventName: HookifyEventName, runtime: HookifyEventRuntime, ctx: any): Promise<unknown> {
		const repository = this.repositoryFactory(ctx.cwd);
		const rules = repository.loadRules(eventName);
		const match = evaluateRules(rules, runtime);
		if (match.matches.length === 0) return undefined;
		return this.applyMatches(match.matches, ctx);
	}

	private async applyMatches(matches: HookifyExecutableRule[], ctx: any): Promise<unknown> {
		let response: unknown;
		for (const match of matches) {
			const { rule, runtime } = match;
			const effectResult = await this.effects.run(rule, runtime, ctx);
			if (effectResult.blocked) {
				if (effectResult.reason) this.notify(ctx, effectResult.reason, "warning");
				return this.buildBlockedResult(runtime, effectResult.reason ?? `Hookify blocked ${rule.name}`);
			}
			const nextResponse = this.responses.build(rule, runtime);
			if (response === undefined && nextResponse !== undefined) {
				response = nextResponse;
			}
			if (rule.stopAfterMatch) break;
		}
		return response;
	}

	private buildBlockedResult(runtime: HookifyEventRuntime, reason: string): unknown {
		switch (runtime.state.eventName) {
			case "input":
				return { action: "handled" as const };
			case "tool_call":
				return { block: true, reason };
			case "user_bash":
				return {
					result: {
						output: reason,
						exitCode: 1,
						cancelled: false,
						truncated: false,
					},
				};
			default:
				return undefined;
		}
	}

	private notify(ctx: any, message: string, type: "info" | "warning" | "error"): void {
		if (!message) return;
		if (ctx.hasUI) ctx.ui.notify(message, type);
		else console.log(message);
	}
}
