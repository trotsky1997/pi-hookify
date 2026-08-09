import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { HookifyEventName, HookifyEventRuntime, HookifyNormalizedMessage, HookifyNormalizedMessageRole } from "./schema.js";
import { getByPath } from "./matcher.js";

export function normalizeInputEvent(event: { text: string; source?: string; images?: unknown[] }): HookifyEventRuntime {
	const images = Array.isArray(event.images) ? event.images : [];
	const state = {
		eventName: "input" as const,
		meta: {},
		input: {
			text: event.text,
			source: event.source,
			hasImages: images.length > 0,
			imageCount: images.length,
		},
	};
	return createRuntime(event, state);
}

export function normalizeToolCallEvent(event: { toolName: string; toolCallId: string; input: Record<string, unknown> }): HookifyEventRuntime {
	const state = {
		eventName: "tool_call" as const,
		meta: {},
		tool: {
			name: event.toolName,
			callId: event.toolCallId,
			input: clone(event.input),
		},
	};
	return createRuntime(event, state);
}

export function normalizeToolResultEvent(event: {
	toolName: string;
	toolCallId: string;
	input: Record<string, unknown>;
	content: unknown[];
	isError: boolean;
	details?: unknown;
}): HookifyEventRuntime {
	const state = {
		eventName: "tool_result" as const,
		meta: {},
		tool: {
			name: event.toolName,
			callId: event.toolCallId,
			input: clone(event.input),
		},
		result: {
			content: contentToText(event.content),
			isError: event.isError,
			details: clone(event.details),
		},
	};
	return createRuntime(event, state);
}

export function normalizeBeforeAgentStartEvent(event: { prompt: string; systemPrompt: string }): HookifyEventRuntime {
	const state = {
		eventName: "before_agent_start" as const,
		meta: {},
		agent: {
			prompt: event.prompt,
			systemPrompt: event.systemPrompt,
		},
	};
	return createRuntime(event, state);
}

export function normalizeContextEvent(event: { messages: AgentMessage[] }): HookifyEventRuntime {
	const state = {
		eventName: "context" as const,
		meta: {},
		context: {
			messages: event.messages.map((message) => normalizeMessage(message)),
		},
	};
	return createRuntime(event, state);
}

export function normalizeUserBashEvent(event: { command: string; excludeFromContext: boolean; cwd: string }): HookifyEventRuntime {
	const state = {
		eventName: "user_bash" as const,
		meta: {},
		userBash: {
			command: event.command,
			excludeFromContext: event.excludeFromContext,
			cwd: event.cwd,
		},
	};
	return createRuntime(event, state);
}

export function normalizeSimpleEvent(eventName: Exclude<HookifyEventName, "input" | "tool_call" | "tool_result" | "before_agent_start" | "context" | "user_bash">, rawEvent: unknown): HookifyEventRuntime {
	const state = {
		eventName,
		meta: normalizeMeta(rawEvent),
	};
	return createRuntime(rawEvent, state);
}

export function renderTemplate(template: string | undefined, runtime: HookifyEventRuntime): string {
	if (!template) return "";
	return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, fieldPath) => {
		const value = getByPath(runtime.state, fieldPath);
		if (value == null) return "";
		return typeof value === "string" ? value : JSON.stringify(value);
	});
}

function normalizeMessage(message: AgentMessage): HookifyNormalizedMessage {
	const messageRecord = message as Record<string, unknown>;
	if (messageRecord.role === "custom") {
		return {
			role: "custom",
			customType: typeof messageRecord.customType === "string" ? messageRecord.customType : undefined,
			text: contentToText(messageRecord.content),
			raw: clone(message),
		};
	}
	if (messageRecord.role === "toolResult") {
		return {
			role: "toolResult",
			text: contentToText(messageRecord.content),
			raw: clone(message),
		};
	}
	if (messageRecord.role === "assistant" || messageRecord.role === "user") {
		return {
			role: messageRecord.role as HookifyNormalizedMessageRole,
			text: contentToText(messageRecord.content),
			raw: clone(message),
		};
	}
	return {
		role: "unknown",
		text: contentToText(messageRecord.content),
		raw: clone(message),
	};
}

function contentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((block) => {
			if (!block || typeof block !== "object") return [];
			const candidate = block as { type?: unknown; text?: unknown };
			return candidate.type === "text" && typeof candidate.text === "string"
				? [candidate.text]
				: [];
		})
		.join("\n");
}

function normalizeMeta(rawEvent: unknown): Record<string, unknown> {
	if (!rawEvent || typeof rawEvent !== "object" || Array.isArray(rawEvent)) return {};
	const meta = clone(rawEvent as Record<string, unknown>);
	delete meta.type;
	return meta;
}

function createRuntime(rawEvent: unknown, state: HookifyEventRuntime["state"]): HookifyEventRuntime {
	return {
		rawEvent,
		state,
		originalState: clone(state),
	};
}

function clone<T>(value: T): T {
	return value == null ? value : JSON.parse(JSON.stringify(value)) as T;
}
