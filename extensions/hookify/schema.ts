import type { TextContent } from "@mariozechner/pi-ai";
import type { SharedAskUserQuestion } from "pi-claude-runtime-core/ask-user-bridge";
import { z } from "zod";

export const HOOKIFY_EVENT_NAMES = [
	"input",
	"tool_call",
	"tool_result",
	"before_agent_start",
	"context",
	"user_bash",
	"session_before_switch",
	"session_before_fork",
	"session_before_compact",
	"session_before_tree",
	"resources_discover",
	"session_start",
	"session_shutdown",
	"session_compact",
	"session_tree",
	"agent_start",
	"agent_end",
	"turn_start",
	"turn_end",
	"message_start",
	"message_update",
	"message_end",
	"tool_execution_start",
	"tool_execution_update",
	"tool_execution_end",
	"model_select",
	"before_provider_request",
] as const;

export const HOOKIFY_OPERATORS = [
	"eq",
	"neq",
	"contains",
	"not_contains",
	"starts_with",
	"ends_with",
	"regex",
	"exists",
	"in",
	"gt",
	"gte",
	"lt",
	"lte",
] as const;

export const HOOKIFY_MESSAGE_DELIVERIES = ["steer", "followUp", "nextTurn"] as const;
export const HOOKIFY_APPROVAL_MEMORY = ["always_approve", "always_deny"] as const;
export const HOOKIFY_NORMALIZED_MESSAGE_ROLES = ["user", "assistant", "toolResult", "custom", "unknown"] as const;

export const HookifyEventNameSchema = z.enum(HOOKIFY_EVENT_NAMES);
export const HookifyOperatorSchema = z.enum(HOOKIFY_OPERATORS);
export const HookifyMessageDeliverySchema = z.enum(HOOKIFY_MESSAGE_DELIVERIES);
export const HookifyApprovalMemorySchema = z.enum(HOOKIFY_APPROVAL_MEMORY);
export const HookifyNormalizedMessageRoleSchema = z.enum(HOOKIFY_NORMALIZED_MESSAGE_ROLES);

export type HookifyEventName = z.infer<typeof HookifyEventNameSchema>;
export type HookifyOperator = z.infer<typeof HookifyOperatorSchema>;
export type HookifyMessageDelivery = z.infer<typeof HookifyMessageDeliverySchema>;
export type HookifyApprovalMemory = z.infer<typeof HookifyApprovalMemorySchema>;
export type HookifyNormalizedMessageRole = z.infer<typeof HookifyNormalizedMessageRoleSchema>;

const HookifyAskOptionSchema = z.object({
	label: z.string().min(1),
	description: z.string().min(1),
	preview: z.string().optional(),
}).strict();

export const HookifyAskQuestionSchema = z.object({
	question: z.string().min(1),
	header: z.string().min(1),
	options: z.array(HookifyAskOptionSchema).min(2),
	multiSelect: z.boolean().optional(),
}).strict();

export type HookifyAskQuestion = z.infer<typeof HookifyAskQuestionSchema>;

export const HookifyLeafPredicateSchema = z.object({
	field: z.string().min(1),
	op: HookifyOperatorSchema,
	value: z.unknown().optional(),
	ignoreCase: z.boolean().optional(),
}).strict();

export type HookifyLeafPredicate = z.infer<typeof HookifyLeafPredicateSchema>;

export interface HookifyPredicateGroup {
	all?: HookifyPredicate[];
	any?: HookifyPredicate[];
	not?: HookifyPredicate;
}

export type HookifyPredicate = HookifyLeafPredicate | HookifyPredicateGroup;

export const HookifyPredicateSchema: z.ZodType<HookifyPredicate> = z.lazy(() => z.union([
	HookifyLeafPredicateSchema,
	z.object({
		all: z.array(HookifyPredicateSchema).min(1).optional(),
		any: z.array(HookifyPredicateSchema).min(1).optional(),
		not: HookifyPredicateSchema.optional(),
	}).strict().superRefine((value, ctx) => {
		if (!value.all && !value.any && !value.not) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Predicate group must include at least one of all/any/not",
			});
		}
	}),
]));

export const HookifyOnSpecSchema = z.object({
	event: HookifyEventNameSchema,
	tool: z.union([
		z.string().min(1),
		z.array(z.string().min(1)).min(1),
	]).optional(),
}).strict();

export type HookifyOnSpec = z.infer<typeof HookifyOnSpecSchema>;

export const HookifyNotifyEffectSchema = z.object({
	kind: z.literal("notify"),
	level: z.enum(["info", "warning", "error"]).optional(),
	text: z.string().optional(),
	template: z.string().optional(),
}).strict();

export const HookifySendMessageEffectSchema = z.object({
	kind: z.literal("send_message"),
	customType: z.string().min(1).optional(),
	content: z.string().optional(),
	template: z.string().optional(),
	display: z.boolean().optional(),
	deliverAs: HookifyMessageDeliverySchema.optional(),
	triggerTurn: z.boolean().optional(),
	details: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const HookifySendUserMessageEffectSchema = z.object({
	kind: z.literal("send_user_message"),
	content: z.string().optional(),
	template: z.string().optional(),
	deliverAs: z.enum(["steer", "followUp"]).optional(),
}).strict();

export const HookifyRunShellEffectSchema = z.object({
	kind: z.literal("run_shell"),
	command: z.string().optional(),
	template: z.string().optional(),
	cwd: z.string().optional(),
	timeoutMs: z.number().int().positive().optional(),
	blockOnFailure: z.boolean().optional(),
}).strict();

export const HookifyAskEffectSchema = z.object({
	kind: z.literal("ask"),
	questions: z.array(HookifyAskQuestionSchema).min(1),
	messageOnAnswer: z.string().optional(),
	answerMessageType: z.string().min(1).optional(),
	deliverAs: z.enum(["steer", "followUp"]).optional(),
}).strict();

export const HookifyApprovalEffectSchema = z.object({
	kind: z.literal("request_approval"),
	title: z.string().optional(),
	message: z.string().optional(),
	remember: z.boolean().optional(),
}).strict();

export const HookifyEffectSchema = z.discriminatedUnion("kind", [
	HookifyNotifyEffectSchema,
	HookifySendMessageEffectSchema,
	HookifySendUserMessageEffectSchema,
	HookifyRunShellEffectSchema,
	HookifyAskEffectSchema,
	HookifyApprovalEffectSchema,
]);

export type HookifyNotifyEffect = z.infer<typeof HookifyNotifyEffectSchema>;
export type HookifySendMessageEffect = z.infer<typeof HookifySendMessageEffectSchema>;
export type HookifySendUserMessageEffect = z.infer<typeof HookifySendUserMessageEffectSchema>;
export type HookifyRunShellEffect = z.infer<typeof HookifyRunShellEffectSchema>;
export type HookifyAskEffect = z.infer<typeof HookifyAskEffectSchema>;
export type HookifyApprovalEffect = z.infer<typeof HookifyApprovalEffectSchema>;
export type HookifyEffect = z.infer<typeof HookifyEffectSchema>;

export const HookifyTransformInputResponseSchema = z.object({
	action: z.literal("transform"),
	text: z.string().optional(),
	textTemplate: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.text && !value.textTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "transform response requires text or textTemplate" });
	}
});

export const HookifyHandledInputResponseSchema = z.object({ action: z.literal("handled") }).strict();
export const HookifyContinueInputResponseSchema = z.object({ action: z.literal("continue") }).strict();
export const HookifyInputResponseSchema = z.discriminatedUnion("action", [
	HookifyTransformInputResponseSchema,
	HookifyHandledInputResponseSchema,
	HookifyContinueInputResponseSchema,
]);

export const HookifyToolCallPatchSchema = z.object({
	path: z.string().min(1),
	value: z.unknown().optional(),
	template: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.value === undefined && !value.template) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "patchInput entry requires value or template" });
	}
});

export const HookifyToolCallResponseSchema = z.object({
	patchInput: z.array(HookifyToolCallPatchSchema).min(1).optional(),
	block: z.boolean().optional(),
	reason: z.string().optional(),
	reasonTemplate: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.block && !value.reason && !value.reasonTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "block response requires reason or reasonTemplate" });
	}
});

export const HookifyToolResultResponseSchema = z.object({
	replaceText: z.string().optional(),
	replaceTextTemplate: z.string().optional(),
	appendText: z.string().optional(),
	appendTextTemplate: z.string().optional(),
	isError: z.boolean().optional(),
	details: z.unknown().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.replaceText && !value.replaceTextTemplate && !value.appendText && !value.appendTextTemplate && value.isError === undefined && value.details === undefined) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "tool_result respond must define at least one field" });
	}
});

export const HookifyInjectedMessageSchema = z.object({
	customType: z.string().min(1),
	content: z.string().optional(),
	contentTemplate: z.string().optional(),
	display: z.boolean().optional(),
	details: z.record(z.string(), z.unknown()).optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.content && !value.contentTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "injectMessage requires content or contentTemplate" });
	}
});

export const HookifyBeforeAgentStartResponseSchema = z.object({
	appendSystemPrompt: z.string().optional(),
	appendSystemPromptTemplate: z.string().optional(),
	replaceSystemPrompt: z.string().optional(),
	replaceSystemPromptTemplate: z.string().optional(),
	injectMessage: HookifyInjectedMessageSchema.optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.appendSystemPrompt && !value.appendSystemPromptTemplate && !value.replaceSystemPrompt && !value.replaceSystemPromptTemplate && !value.injectMessage) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "before_agent_start respond must define at least one field" });
	}
});

export const HookifyContextDropWhereSchema = HookifyLeafPredicateSchema;
export const HookifyContextResponseSchema = z.object({
	dropCustomTypes: z.array(z.string().min(1)).min(1).optional(),
	dropRoles: z.array(HookifyNormalizedMessageRoleSchema).min(1).optional(),
	dropMessagesWhere: z.array(HookifyContextDropWhereSchema).min(1).optional(),
	keepLastMessages: z.number().int().nonnegative().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.dropCustomTypes && !value.dropRoles && !value.dropMessagesWhere && value.keepLastMessages === undefined) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "context respond must define at least one field" });
	}
});

export const HookifyUserBashResultResponseSchema = z.object({
	output: z.string().optional(),
	outputTemplate: z.string().optional(),
	exitCode: z.number().int().optional(),
	cancelled: z.boolean().optional(),
	truncated: z.boolean().optional(),
}).strict();

export const HookifyUserBashResponseSchema = z.object({
	result: HookifyUserBashResultResponseSchema,
}).strict();

export const HookifySessionBeforeSwitchResponseSchema = z.object({ cancel: z.boolean().optional() }).strict();
export const HookifySessionBeforeForkResponseSchema = z.object({
	cancel: z.boolean().optional(),
	skipConversationRestore: z.boolean().optional(),
}).strict();
export const HookifySessionBeforeCompactResponseSchema = z.object({ cancel: z.boolean().optional() }).strict();
export const HookifySessionBeforeTreeResponseSchema = z.object({ cancel: z.boolean().optional() }).strict();
export const HookifyResourcesDiscoverResponseSchema = z.object({
	skillPaths: z.array(z.string().min(1)).min(1).optional(),
	promptPaths: z.array(z.string().min(1)).min(1).optional(),
	themePaths: z.array(z.string().min(1)).min(1).optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.skillPaths && !value.promptPaths && !value.themePaths) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "resources_discover respond must define at least one field" });
	}
});
export const HookifyBeforeProviderRequestResponseSchema = z.object({ replacePayload: z.unknown() }).strict();

export type HookifyTransformInputResponse = z.infer<typeof HookifyTransformInputResponseSchema>;
export type HookifyHandledInputResponse = z.infer<typeof HookifyHandledInputResponseSchema>;
export type HookifyContinueInputResponse = z.infer<typeof HookifyContinueInputResponseSchema>;
export type HookifyInputResponse = z.infer<typeof HookifyInputResponseSchema>;
export type HookifyToolCallPatch = z.infer<typeof HookifyToolCallPatchSchema>;
export type HookifyToolCallResponse = z.infer<typeof HookifyToolCallResponseSchema>;
export type HookifyToolResultResponse = z.infer<typeof HookifyToolResultResponseSchema>;
export type HookifyInjectedMessage = z.infer<typeof HookifyInjectedMessageSchema>;
export type HookifyBeforeAgentStartResponse = z.infer<typeof HookifyBeforeAgentStartResponseSchema>;
export type HookifyContextDropWhere = z.infer<typeof HookifyContextDropWhereSchema>;
export type HookifyContextResponse = z.infer<typeof HookifyContextResponseSchema>;
export type HookifyUserBashResultResponse = z.infer<typeof HookifyUserBashResultResponseSchema>;
export type HookifyUserBashResponse = z.infer<typeof HookifyUserBashResponseSchema>;
export type HookifySessionBeforeSwitchResponse = z.infer<typeof HookifySessionBeforeSwitchResponseSchema>;
export type HookifySessionBeforeForkResponse = z.infer<typeof HookifySessionBeforeForkResponseSchema>;
export type HookifySessionBeforeCompactResponse = z.infer<typeof HookifySessionBeforeCompactResponseSchema>;
export type HookifySessionBeforeTreeResponse = z.infer<typeof HookifySessionBeforeTreeResponseSchema>;
export type HookifyResourcesDiscoverResponse = z.infer<typeof HookifyResourcesDiscoverResponseSchema>;
export type HookifyBeforeProviderRequestResponse = z.infer<typeof HookifyBeforeProviderRequestResponseSchema>;

export type HookifyResponse =
	| HookifyInputResponse
	| HookifyToolCallResponse
	| HookifyToolResultResponse
	| HookifyBeforeAgentStartResponse
	| HookifyContextResponse
	| HookifyUserBashResponse
	| HookifySessionBeforeSwitchResponse
	| HookifySessionBeforeForkResponse
	| HookifySessionBeforeCompactResponse
	| HookifySessionBeforeTreeResponse
	| HookifyResourcesDiscoverResponse
	| HookifyBeforeProviderRequestResponse;

export const HookifyRuleConfigSchema = z.object({
	name: z.string().min(1),
	enabled: z.boolean().default(true),
	priority: z.number().int().default(0),
	stopAfterMatch: z.boolean().default(false),
	on: HookifyOnSpecSchema,
	when: HookifyPredicateSchema.optional(),
	do: z.array(HookifyEffectSchema).min(1),
	respond: z.unknown().optional(),
}).strict();

export type HookifyRuleConfig = z.infer<typeof HookifyRuleConfigSchema>;
export type HookifyRule = HookifyRuleConfig & { filePath: string; respond?: HookifyResponse };

export interface ParsedRuleFile {
	rule: HookifyRule | null;
	error?: string;
}

export const HOOKIFY_RESPONSE_SCHEMA_BY_EVENT = {
	input: HookifyInputResponseSchema,
	tool_call: HookifyToolCallResponseSchema,
	tool_result: HookifyToolResultResponseSchema,
	before_agent_start: HookifyBeforeAgentStartResponseSchema,
	context: HookifyContextResponseSchema,
	user_bash: HookifyUserBashResponseSchema,
	session_before_switch: HookifySessionBeforeSwitchResponseSchema,
	session_before_fork: HookifySessionBeforeForkResponseSchema,
	session_before_compact: HookifySessionBeforeCompactResponseSchema,
	session_before_tree: HookifySessionBeforeTreeResponseSchema,
	resources_discover: HookifyResourcesDiscoverResponseSchema,
	before_provider_request: HookifyBeforeProviderRequestResponseSchema,
} as const;

export type HookifyRespondableEventName = keyof typeof HOOKIFY_RESPONSE_SCHEMA_BY_EVENT;

export function getHookifyResponseSchema(eventName: HookifyEventName) {
	return (HOOKIFY_RESPONSE_SCHEMA_BY_EVENT as Record<string, z.ZodTypeAny | undefined>)[eventName] ?? null;
}

export interface HookifyNormalizedMessage {
	role: HookifyNormalizedMessageRole;
	customType?: string;
	text: string;
	raw: unknown;
}

export interface HookifyNormalizedContextState {
	messages: HookifyNormalizedMessage[];
}

export interface HookifyNormalizedEventState {
	eventName: HookifyEventName;
	meta: Record<string, unknown>;
	input?: {
		text: string;
		source?: string;
	};
	tool?: {
		name?: string;
		callId?: string;
		input?: Record<string, unknown>;
	};
	result?: {
		content: string;
		isError: boolean;
		details?: unknown;
	};
	agent?: {
		prompt?: string;
		systemPrompt?: string;
	};
	context?: HookifyNormalizedContextState;
	userBash?: {
		command?: string;
		excludeFromContext?: boolean;
		cwd?: string;
	};
	provider?: {
		payload?: unknown;
	};
}

export interface HookifyEventRuntime {
	rawEvent: unknown;
	state: HookifyNormalizedEventState;
	originalState: HookifyNormalizedEventState;
}

export interface HookifyEffectResult {
	blocked?: boolean;
	reason?: string;
	approvalRemember?: HookifyApprovalMemory;
}

export interface HookifyExecutableRule {
	rule: HookifyRule;
	runtime: HookifyEventRuntime;
}
