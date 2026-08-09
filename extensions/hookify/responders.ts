import { createLocalBashOperations, type BashOperations } from "@mariozechner/pi-coding-agent";
import type {
	HookifyAssistantContentBlock,
	HookifyAssistantMessageSpec,
	HookifyBeforeAgentStartResponse,
	HookifyBeforeProviderRequestResponse,
	HookifyContextResponse,
	HookifyCustomMessageSpec,
	HookifyEventRuntime,
	HookifyImageContentBlock,
	HookifyInputResponse,
	HookifyMessageSpec,
	HookifyNormalizedMessage,
	HookifyResourcesDiscoverResponse,
	HookifyRule,
	HookifySessionBeforeCompactResponse,
	HookifySessionBeforeForkResponse,
	HookifySessionBeforeSwitchResponse,
	HookifySessionBeforeTreeResponse,
	HookifyTextContentBlock,
	HookifyTextOrImageContentBlock,
	HookifyToolCallContentBlock,
	HookifyToolCallResponse,
	HookifyToolResultMessageSpec,
	HookifyToolResultResponse,
	HookifyUserBashOperations,
	HookifyUserBashResponse,
	HookifyUserMessageSpec,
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
				return this.buildSessionBeforeCompactResponse(rule.respond as HookifySessionBeforeCompactResponse, runtime);
			case "session_before_tree":
				return this.buildSessionBeforeTreeResponse(rule.respond as HookifySessionBeforeTreeResponse, runtime);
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
				// Pass through replacement images (pi InputEventResult.transform.images).
				const images = response.images ? this.renderTextOrImageBlocks(response.images, runtime) : undefined;
				return { action: "transform" as const, text, ...(images && images.length > 0 ? { images } : {}) };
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
		let content = response.replaceContent
			? this.renderTextOrImageBlocks(response.replaceContent, runtime)
			: this.renderTextContentFallback(response.replaceTextTemplate ? renderTemplate(response.replaceTextTemplate, runtime) : response.replaceText ?? runtime.state.result?.content ?? "");

		if (response.appendContent) {
			content = [...content, ...this.renderTextOrImageBlocks(response.appendContent, runtime)];
		}
		if (response.appendText || response.appendTextTemplate) {
			content = [...content, ...this.renderTextContentFallback(response.appendTextTemplate ? renderTemplate(response.appendTextTemplate, runtime) : response.appendText ?? "")];
		}

		return {
			content,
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
		let messages = response.replaceMessages
			? response.replaceMessages.map((message) => this.buildMessageSpec(message, runtime))
			: (runtime.state.context?.messages ?? []).filter((message) => {
				if (message.customType && response.dropCustomTypes?.includes(message.customType)) return false;
				if (response.dropRoles?.includes(message.role)) return false;
				if (response.dropMessagesWhere && response.dropMessagesWhere.some((predicate) => this.matchesMessagePredicate(message, predicate))) return false;
				return true;
			}).map((message) => message.raw);

		if (!response.replaceMessages && typeof response.keepLastMessages === "number" && response.keepLastMessages >= 0) {
			messages = messages.slice(-response.keepLastMessages);
		}
		if (response.prependMessages) {
			messages = [
				...response.prependMessages.map((message) => this.buildMessageSpec(message, runtime)),
				...messages,
			];
		}
		if (response.appendMessages) {
			messages = [
				...messages,
				...response.appendMessages.map((message) => this.buildMessageSpec(message, runtime)),
			];
		}
		return { messages };
	}

	private buildUserBashResponse(response: HookifyUserBashResponse, runtime: HookifyEventRuntime) {
		if (response.result) {
			return {
				result: {
					output: response.result.outputTemplate ? renderTemplate(response.result.outputTemplate, runtime) : response.result.output ?? "",
					exitCode: response.result.exitCode ?? 0,
					cancelled: response.result.cancelled ?? false,
					truncated: response.result.truncated ?? false,
				},
			};
		}
		if (response.operations) {
			return { operations: this.buildUserBashOperations(response.operations, runtime) };
		}
		return undefined;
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

	private buildSessionBeforeCompactResponse(response: HookifySessionBeforeCompactResponse, runtime: HookifyEventRuntime) {
		const compaction = response.compaction
			? {
				summary: response.compaction.summaryTemplate ? renderTemplate(response.compaction.summaryTemplate, runtime) : response.compaction.summary ?? "",
				firstKeptEntryId: response.compaction.firstKeptEntryIdTemplate
					? renderTemplate(response.compaction.firstKeptEntryIdTemplate, runtime)
					: response.compaction.firstKeptEntryId ?? this.resolveStringPath(runtime, "meta.preparation.firstKeptEntryId"),
				tokensBefore: response.compaction.tokensBefore ?? this.resolveNumberPath(runtime, response.compaction.tokensBeforePath ?? "meta.preparation.tokensBefore"),
				...(response.compaction.details !== undefined ? { details: response.compaction.details } : {}),
			}
			: undefined;
		return {
			...(typeof response.cancel === "boolean" ? { cancel: response.cancel } : {}),
			...(compaction ? { compaction } : {}),
		};
	}

	private buildSessionBeforeTreeResponse(response: HookifySessionBeforeTreeResponse, runtime: HookifyEventRuntime) {
		const summary = response.summary
			? {
				summary: response.summary.summaryTemplate ? renderTemplate(response.summary.summaryTemplate, runtime) : response.summary.summary ?? "",
				...(response.summary.details !== undefined ? { details: response.summary.details } : {}),
			}
			: undefined;
		return {
			...(typeof response.cancel === "boolean" ? { cancel: response.cancel } : {}),
			...(summary ? { summary } : {}),
			...(response.customInstructions || response.customInstructionsTemplate ? { customInstructions: response.customInstructionsTemplate ? renderTemplate(response.customInstructionsTemplate, runtime) : response.customInstructions } : {}),
			...(typeof response.replaceInstructions === "boolean" ? { replaceInstructions: response.replaceInstructions } : {}),
			...(response.label || response.labelTemplate ? { label: response.labelTemplate ? renderTemplate(response.labelTemplate, runtime) : response.label } : {}),
		};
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

	private buildUserBashOperations(response: HookifyUserBashOperations, runtime: HookifyEventRuntime): BashOperations {
		const local = createLocalBashOperations();
		return {
			exec: async (command, cwd, options) => {
				const rewritten = this.rewriteUserBashCommand(response, runtime, command);
				return local.exec(rewritten, cwd, options);
			},
		};
	}

	private rewriteUserBashCommand(response: HookifyUserBashOperations, runtime: HookifyEventRuntime, command: string): string {
		const replaced = response.replaceCommandTemplate
			? renderTemplate(response.replaceCommandTemplate, runtime)
			: response.replaceCommand;
		const prepend = response.prependCommandTemplate
			? renderTemplate(response.prependCommandTemplate, runtime)
			: response.prependCommand;
		const append = response.appendCommandTemplate
			? renderTemplate(response.appendCommandTemplate, runtime)
			: response.appendCommand;
		let next = replaced ?? command;
		if (prepend) next = `${prepend}\n${next}`;
		if (append) next = `${next}\n${append}`;
		return next;
	}

	private renderTextOrImageBlocks(blocks: HookifyTextOrImageContentBlock[], runtime: HookifyEventRuntime) {
		return blocks.map((block) => this.renderTextOrImageBlock(block, runtime));
	}

	private renderTextOrImageBlock(block: HookifyTextOrImageContentBlock, runtime: HookifyEventRuntime) {
		if (block.type === "text") {
			return {
				type: "text" as const,
				text: block.textTemplate ? renderTemplate(block.textTemplate, runtime) : block.text ?? "",
				...(block.textSignature ? { textSignature: block.textSignature } : {}),
			};
		}
		return {
			type: "image" as const,
			data: block.dataTemplate ? renderTemplate(block.dataTemplate, runtime) : block.data ?? "",
			mimeType: block.mimeTypeTemplate ? renderTemplate(block.mimeTypeTemplate, runtime) : block.mimeType ?? "image/png",
		};
	}

	private renderAssistantBlock(block: HookifyAssistantContentBlock, runtime: HookifyEventRuntime) {
		switch (block.type) {
			case "text":
				return {
					type: "text" as const,
					text: block.textTemplate ? renderTemplate(block.textTemplate, runtime) : block.text ?? "",
					...(block.textSignature ? { textSignature: block.textSignature } : {}),
				};
			case "thinking":
				return {
					type: "thinking" as const,
					thinking: block.thinkingTemplate ? renderTemplate(block.thinkingTemplate, runtime) : block.thinking ?? "",
					...(block.thinkingSignature ? { thinkingSignature: block.thinkingSignature } : {}),
					...(typeof block.redacted === "boolean" ? { redacted: block.redacted } : {}),
				};
			case "toolCall":
				return {
					type: "toolCall" as const,
					id: block.id,
					name: block.name,
					arguments: block.arguments,
					...(block.thoughtSignature ? { thoughtSignature: block.thoughtSignature } : {}),
				};
		}
	}

	private buildMessageSpec(message: HookifyMessageSpec, runtime: HookifyEventRuntime): unknown {
		switch (message.role) {
			case "user":
				return this.buildUserMessageSpec(message, runtime);
			case "assistant":
				return this.buildAssistantMessageSpec(message, runtime);
			case "toolResult":
				return this.buildToolResultMessageSpec(message, runtime);
			case "custom":
				return this.buildCustomMessageSpec(message, runtime);
		}
	}

	private buildUserMessageSpec(message: HookifyUserMessageSpec, runtime: HookifyEventRuntime) {
		const content = message.contentBlocks
			? this.renderTextOrImageBlocks(message.contentBlocks, runtime)
			: message.contentTextTemplate
				? renderTemplate(message.contentTextTemplate, runtime)
				: message.contentText ?? "";
		return {
			role: "user" as const,
			content,
			timestamp: message.timestamp ?? Date.now(),
		};
	}

	private buildAssistantMessageSpec(message: HookifyAssistantMessageSpec, runtime: HookifyEventRuntime) {
		return {
			role: "assistant" as const,
			content: message.contentBlocks.map((block) => this.renderAssistantBlock(block, runtime)),
			api: message.api ?? "openai-responses",
			provider: message.provider ?? "hookify",
			model: message.model ?? "hookify",
			usage: message.usage ?? {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: message.stopReason ?? "stop",
			...(message.responseId ? { responseId: message.responseId } : {}),
			...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
			timestamp: message.timestamp ?? Date.now(),
		};
	}

	private buildToolResultMessageSpec(message: HookifyToolResultMessageSpec, runtime: HookifyEventRuntime) {
		return {
			role: "toolResult" as const,
			toolCallId: message.toolCallId,
			toolName: message.toolName,
			content: this.renderTextOrImageBlocks(message.contentBlocks, runtime),
			...(message.details !== undefined ? { details: message.details } : {}),
			isError: message.isError,
			timestamp: message.timestamp ?? Date.now(),
		};
	}

	private buildCustomMessageSpec(message: HookifyCustomMessageSpec, runtime: HookifyEventRuntime) {
		const content = message.contentBlocks
			? this.renderTextOrImageBlocks(message.contentBlocks, runtime)
			: message.contentTextTemplate
				? renderTemplate(message.contentTextTemplate, runtime)
				: message.contentText ?? "";
		return {
			role: "custom" as const,
			customType: message.customType,
			content,
			display: message.display,
			...(message.details ? { details: message.details } : {}),
			timestamp: message.timestamp ?? Date.now(),
		};
	}

	private renderTextContentFallback(text: string) {
		return text ? [{ type: "text" as const, text }] : [];
	}

	private resolveStringPath(runtime: HookifyEventRuntime, fieldPath: string): string {
		const value = getByPath(runtime.state, fieldPath);
		return typeof value === "string" ? value : "";
	}

	private resolveNumberPath(runtime: HookifyEventRuntime, fieldPath: string): number {
		const value = getByPath(runtime.state, fieldPath);
		return typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0;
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
