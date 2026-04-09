import type {
	HookifyBeforeAgentStartResponse,
	HookifyBeforeProviderRequestResponse,
	HookifyContextResponse,
	HookifyEventRuntime,
	HookifyInputResponse,
	HookifyNormalizedMessage,
	HookifyResourcesDiscoverResponse,
	HookifyRule,
	HookifySessionBeforeCompactResponse,
	HookifySessionBeforeForkResponse,
	HookifySessionBeforeSwitchResponse,
	HookifySessionBeforeTreeResponse,
	HookifyToolCallResponse,
	HookifyToolResultResponse,
	HookifyUserBashResponse,
} from "./schema.js";
import { getByPath } from "./matcher.js";
import { renderTemplate } from "./normalizers.js";

export class HookifyResponseBuilder {
	build(rule: HookifyRule, runtime: HookifyEventRuntime): unknown {
		if (!rule.respond) return undefined;
		switch (runtime.state.eventName) {
			case "input":
				return this.buildInputResponse(rule.respond as HookifyInputResponse, runtime);
			case "tool_call":
				return this.buildToolCallResponse(rule.respond as HookifyToolCallResponse, runtime);
			case "tool_result":
				return this.buildToolResultResponse(rule.respond as HookifyToolResultResponse, runtime);
			case "before_agent_start":
				return this.buildBeforeAgentStartResponse(rule.respond as HookifyBeforeAgentStartResponse, runtime);
			case "context":
				return this.buildContextResponse(rule.respond as HookifyContextResponse, runtime);
			case "user_bash":
				return this.buildUserBashResponse(rule.respond as HookifyUserBashResponse, runtime);
			case "session_before_switch":
				return this.buildSessionBeforeSwitchResponse(rule.respond as HookifySessionBeforeSwitchResponse);
			case "session_before_fork":
				return this.buildSessionBeforeForkResponse(rule.respond as HookifySessionBeforeForkResponse);
			case "session_before_compact":
				return this.buildSessionBeforeCompactResponse(rule.respond as HookifySessionBeforeCompactResponse);
			case "session_before_tree":
				return this.buildSessionBeforeTreeResponse(rule.respond as HookifySessionBeforeTreeResponse);
			case "resources_discover":
				return this.buildResourcesDiscoverResponse(rule.respond as HookifyResourcesDiscoverResponse);
			case "before_provider_request":
				return this.buildBeforeProviderRequestResponse(rule.respond as HookifyBeforeProviderRequestResponse);
			default:
				return undefined;
		}
	}

	private buildInputResponse(response: HookifyInputResponse, runtime: HookifyEventRuntime) {
		switch (response.action) {
			case "continue":
				return { action: "continue" as const };
			case "handled":
				return { action: "handled" as const };
			case "transform": {
				const text = response.textTemplate ? renderTemplate(response.textTemplate, runtime) : response.text ?? runtime.state.input?.text ?? "";
				return { action: "transform" as const, text };
			}
		}
	}

	private buildToolCallResponse(response: HookifyToolCallResponse, runtime: HookifyEventRuntime) {
		const rawEvent = runtime.rawEvent as { input: Record<string, unknown> };
		for (const patch of response.patchInput ?? []) {
			this.setByPath(rawEvent.input, patch.path, patch.template ? renderTemplate(patch.template, runtime) : patch.value);
		}
		if (response.block) {
			return {
				block: true,
				reason: response.reasonTemplate ? renderTemplate(response.reasonTemplate, runtime) : response.reason,
			};
		}
		return undefined;
	}

	private buildToolResultResponse(response: HookifyToolResultResponse, runtime: HookifyEventRuntime) {
		const baseText = response.replaceTextTemplate
			? renderTemplate(response.replaceTextTemplate, runtime)
			: response.replaceText ?? runtime.state.result?.content ?? "";
		const appendText = response.appendTextTemplate
			? renderTemplate(response.appendTextTemplate, runtime)
			: response.appendText;
		const content = appendText ? `${baseText}${appendText}` : baseText;
		return {
			content: [{ type: "text", text: content }],
			...(response.details !== undefined ? { details: response.details } : {}),
			...(typeof response.isError === "boolean" ? { isError: response.isError } : {}),
		};
	}

	private buildBeforeAgentStartResponse(response: HookifyBeforeAgentStartResponse, runtime: HookifyEventRuntime) {
		const currentSystemPrompt = runtime.state.agent?.systemPrompt ?? "";
		const replaceSystemPrompt = response.replaceSystemPromptTemplate
			? renderTemplate(response.replaceSystemPromptTemplate, runtime)
			: response.replaceSystemPrompt;
		const appendSystemPrompt = response.appendSystemPromptTemplate
			? renderTemplate(response.appendSystemPromptTemplate, runtime)
			: response.appendSystemPrompt;
		const systemPrompt = replaceSystemPrompt
			?? (appendSystemPrompt ? `${currentSystemPrompt}${appendSystemPrompt}` : undefined);
		const message = response.injectMessage
			? {
				customType: response.injectMessage.customType,
				content: response.injectMessage.contentTemplate
					? renderTemplate(response.injectMessage.contentTemplate, runtime)
					: response.injectMessage.content ?? "",
				display: response.injectMessage.display ?? true,
				details: response.injectMessage.details,
			}
			: undefined;
		return {
			...(message ? { message } : {}),
			...(systemPrompt !== undefined ? { systemPrompt } : {}),
		};
	}

	private buildContextResponse(response: HookifyContextResponse, runtime: HookifyEventRuntime) {
		const messages = (runtime.state.context?.messages ?? []).filter((message) => {
			if (message.customType && response.dropCustomTypes?.includes(message.customType)) return false;
			if (response.dropRoles?.includes(message.role)) return false;
			if (response.dropMessagesWhere && response.dropMessagesWhere.some((predicate) => this.matchesMessagePredicate(message, predicate))) return false;
			return true;
		});
		const limited = typeof response.keepLastMessages === "number" && response.keepLastMessages >= 0
			? messages.slice(-response.keepLastMessages)
			: messages;
		return {
			messages: limited.map((message) => message.raw),
		};
	}

	private buildUserBashResponse(response: HookifyUserBashResponse, runtime: HookifyEventRuntime) {
		if (!response.result) return undefined;
		return {
			result: {
				output: response.result.outputTemplate ? renderTemplate(response.result.outputTemplate, runtime) : response.result.output ?? "",
				exitCode: response.result.exitCode ?? 0,
				cancelled: response.result.cancelled ?? false,
				truncated: response.result.truncated ?? false,
			},
		};
	}

	private buildSessionBeforeSwitchResponse(response: HookifySessionBeforeSwitchResponse) {
		return typeof response.cancel === "boolean" ? { cancel: response.cancel } : undefined;
	}

	private buildSessionBeforeForkResponse(response: HookifySessionBeforeForkResponse) {
		return {
			...(typeof response.cancel === "boolean" ? { cancel: response.cancel } : {}),
			...(typeof response.skipConversationRestore === "boolean" ? { skipConversationRestore: response.skipConversationRestore } : {}),
		};
	}

	private buildSessionBeforeCompactResponse(response: HookifySessionBeforeCompactResponse) {
		return typeof response.cancel === "boolean" ? { cancel: response.cancel } : undefined;
	}

	private buildSessionBeforeTreeResponse(response: HookifySessionBeforeTreeResponse) {
		return typeof response.cancel === "boolean" ? { cancel: response.cancel } : undefined;
	}

	private buildResourcesDiscoverResponse(response: HookifyResourcesDiscoverResponse) {
		return {
			...(response.skillPaths ? { skillPaths: response.skillPaths } : {}),
			...(response.promptPaths ? { promptPaths: response.promptPaths } : {}),
			...(response.themePaths ? { themePaths: response.themePaths } : {}),
		};
	}

	private buildBeforeProviderRequestResponse(response: HookifyBeforeProviderRequestResponse) {
		return response.replacePayload;
	}

	private matchesMessagePredicate(message: HookifyNormalizedMessage, predicate: { field: string; op: string; value?: unknown; ignoreCase?: boolean }): boolean {
		const value = getByPath(message, predicate.field);
		const left = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
		const right = predicate.value == null ? "" : typeof predicate.value === "string" ? predicate.value : JSON.stringify(predicate.value);
		const normalizedLeft = predicate.ignoreCase ? left.toLowerCase() : left;
		const normalizedRight = predicate.ignoreCase ? right.toLowerCase() : right;
		switch (predicate.op) {
			case "eq":
				return normalizedLeft === normalizedRight;
			case "contains":
				return normalizedLeft.includes(normalizedRight);
			case "regex":
				try {
					return new RegExp(right, predicate.ignoreCase ? "i" : undefined).test(left);
				} catch {
					return false;
				}
			default:
				return false;
		}
	}

	private setByPath(target: Record<string, unknown>, fieldPath: string, value: unknown): void {
		const segments = fieldPath.split(".").filter(Boolean);
		if (segments.length === 0) return;
		let current: Record<string, unknown> = target;
		for (const segment of segments.slice(0, -1)) {
			const next = current[segment];
			if (!next || typeof next !== "object" || Array.isArray(next)) {
				current[segment] = {};
			}
			current = current[segment] as Record<string, unknown>;
		}
		current[segments[segments.length - 1] as string] = value;
	}
}

export function buildResponse(rule: HookifyRule, runtime: HookifyEventRuntime): unknown {
	return new HookifyResponseBuilder().build(rule, runtime);
}
