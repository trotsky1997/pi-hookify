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
export const HOOKIFY_STOP_REASONS = ["stop", "length", "toolUse", "error", "aborted"] as const;

export const HookifyEventNameSchema = z.enum(HOOKIFY_EVENT_NAMES);
export const HookifyOperatorSchema = z.enum(HOOKIFY_OPERATORS);
export const HookifyMessageDeliverySchema = z.enum(HOOKIFY_MESSAGE_DELIVERIES);
export const HookifyApprovalMemorySchema = z.enum(HOOKIFY_APPROVAL_MEMORY);
export const HookifyNormalizedMessageRoleSchema = z.enum(HOOKIFY_NORMALIZED_MESSAGE_ROLES);
export const HookifyStopReasonSchema = z.enum(HOOKIFY_STOP_REASONS);

export type HookifyEventName = z.infer<typeof HookifyEventNameSchema>;
export type HookifyOperator = z.infer<typeof HookifyOperatorSchema>;
export type HookifyMessageDelivery = z.infer<typeof HookifyMessageDeliverySchema>;
export type HookifyApprovalMemory = z.infer<typeof HookifyApprovalMemorySchema>;
export type HookifyNormalizedMessageRole = z.infer<typeof HookifyNormalizedMessageRoleSchema>;
export type HookifyStopReason = z.infer<typeof HookifyStopReasonSchema>;

const HookifyTemplateStringSchema = z.string().min(1);
const HookifyNonEmptyStringSchema = z.string().min(1);
const HookifyRecordSchema = z.record(z.string(), z.unknown());

function requireOneOf(fields: string[], label: string) {
	return (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
		if (!fields.some((field) => value[field] !== undefined && value[field] !== null)) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: `${label} requires one of: ${fields.join(", ")}`,
			});
		}
	};
}

export const HookifyTextContentBlockSchema = z.object({
	type: z.literal("text"),
	text: HookifyNonEmptyStringSchema.optional(),
	textTemplate: HookifyTemplateStringSchema.optional(),
	textSignature: z.string().optional(),
}).strict().superRefine(requireOneOf(["text", "textTemplate"], "text block"));

export const HookifyImageContentBlockSchema = z.object({
	type: z.literal("image"),
	data: HookifyNonEmptyStringSchema.optional(),
	dataTemplate: HookifyTemplateStringSchema.optional(),
	mimeType: HookifyNonEmptyStringSchema.optional(),
	mimeTypeTemplate: HookifyTemplateStringSchema.optional(),
}).strict()
	.superRefine(requireOneOf(["data", "dataTemplate"], "image block"))
	.superRefine(requireOneOf(["mimeType", "mimeTypeTemplate"], "image block"));

export const HookifyThinkingContentBlockSchema = z.object({
	type: z.literal("thinking"),
	thinking: HookifyNonEmptyStringSchema.optional(),
	thinkingTemplate: HookifyTemplateStringSchema.optional(),
	thinkingSignature: z.string().optional(),
	redacted: z.boolean().optional(),
}).strict().superRefine(requireOneOf(["thinking", "thinkingTemplate"], "thinking block"));

export const HookifyToolCallContentBlockSchema = z.object({
	type: z.literal("toolCall"),
	id: HookifyNonEmptyStringSchema,
	name: HookifyNonEmptyStringSchema,
	arguments: HookifyRecordSchema.default({}),
	thoughtSignature: z.string().optional(),
}).strict();

export const HookifyTextOrImageContentBlockSchema = z.discriminatedUnion("type", [
	HookifyTextContentBlockSchema,
	HookifyImageContentBlockSchema,
]);

export const HookifyAssistantContentBlockSchema = z.discriminatedUnion("type", [
	HookifyTextContentBlockSchema,
	HookifyThinkingContentBlockSchema,
	HookifyToolCallContentBlockSchema,
]);

export type HookifyTextContentBlock = z.infer<typeof HookifyTextContentBlockSchema>;
export type HookifyImageContentBlock = z.infer<typeof HookifyImageContentBlockSchema>;
export type HookifyThinkingContentBlock = z.infer<typeof HookifyThinkingContentBlockSchema>;
export type HookifyToolCallContentBlock = z.infer<typeof HookifyToolCallContentBlockSchema>;
export type HookifyTextOrImageContentBlock = z.infer<typeof HookifyTextOrImageContentBlockSchema>;
export type HookifyAssistantContentBlock = z.infer<typeof HookifyAssistantContentBlockSchema>;

export const HookifyAskOptionSchema = z.object({
	label: HookifyNonEmptyStringSchema,
	description: HookifyNonEmptyStringSchema,
	preview: z.string().optional(),
}).strict();

export const HookifyAskQuestionSchema = z.object({
	question: HookifyNonEmptyStringSchema,
	header: HookifyNonEmptyStringSchema,
	options: z.array(HookifyAskOptionSchema).min(2),
	multiSelect: z.boolean().optional(),
}).strict();

export type HookifyAskQuestion = z.infer<typeof HookifyAskQuestionSchema>;

export const HookifyLeafPredicateSchema = z.object({
	field: HookifyNonEmptyStringSchema,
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

export const HOOKIFY_WATCH_EVENT_NAMES = ["watch_file", "watch_process", "watch_web"] as const;
export type HookifyWatchEventName = (typeof HOOKIFY_WATCH_EVENT_NAMES)[number];

export const HookifyFileWatchSchema = z.object({
	/** Absolute path, or relative to cwd. */
	path: HookifyNonEmptyStringSchema,
	/** What change to emit on: "change" (content modified), "rename" (created/deleted/moved), or "any" (default). */
	event: z.enum(["change", "rename", "any"]).default("any"),
	/** Debounce ms (fs.watch can fire rapidly; default 100). */
	debounceMs: z.number().int().positive().default(100),
}).strict();

export const HookifyProcessWatchSchema = z.object({
	/** PID to monitor (number), or a name pattern for pgrep/tasklist. */
	pid: z.number().int().positive().optional(),
	name: HookifyNonEmptyStringSchema.optional(),
	/** Emit when: "started" (pid appears), "ended" (pid disappears), or "any" (default). */
	event: z.enum(["started", "ended", "any"]).default("any"),
	/** Poll interval ms (default 2000). */
	pollMs: z.number().int().positive().default(2000),
}).strict().superRefine((v, ctx) => {
	if (!v.pid && !v.name) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "process watch requires pid or name" });
});

export const HookifyWebWatchSchema = z.object({
	/** URL to fetch. */
	url: HookifyNonEmptyStringSchema,
	/** Emit when: "status" (HTTP status changes), "content" (body hash changes), or "any" (default). */
	event: z.enum(["status", "content", "any"]).default("any"),
	/** Poll interval ms (default 60000). */
	pollMs: z.number().int().positive().default(60000),
	/** Request timeout ms (default 10000). */
	timeoutMs: z.number().int().positive().default(10000),
}).strict();

export const HookifyWatchSchema = z.object({
	file: HookifyFileWatchSchema.optional(),
	process: HookifyProcessWatchSchema.optional(),
	web: HookifyWebWatchSchema.optional(),
}).strict().superRefine((v, ctx) => {
	if (!v.file && !v.process && !v.web) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "watch requires one of file/process/web" });
});

export const HookifyOnSpecSchema = z.object({
	event: HookifyEventNameSchema.optional(),
	tool: z.union([
		HookifyNonEmptyStringSchema,
		z.array(HookifyNonEmptyStringSchema).min(1),
	]).optional(),
	watch: HookifyWatchSchema.optional(),
}).strict().superRefine((v, ctx) => {
	if (v.event && v.watch) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "on: specify event OR watch, not both" });
	if (!v.event && !v.watch) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "on: requires event or watch" });
});

export type HookifyOnSpec = z.infer<typeof HookifyOnSpecSchema>;

export const HookifyNotifyEffectSchema = z.object({
	kind: z.literal("notify"),
	level: z.enum(["info", "warning", "error"]).optional(),
	text: z.string().optional(),
	template: z.string().optional(),
}).strict().superRefine(requireOneOf(["text", "template"], "notify effect"));

export const HookifySetStatusEffectSchema = z.object({
	kind: z.literal("set_status"),
	/** Footer status key (ctx.ui.setStatus first arg). */
	key: z.string(),
	/** Status text, or a template rendered against the event runtime. */
	text: z.string().optional(),
	template: z.string().optional(),
	/** Clear the status (ctx.ui.setStatus(key, undefined)). */
	clear: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.clear) return;
	requireOneOf(["text", "template"], "set_status effect")(value, ctx);
});

export const HookifySendMessageEffectSchema = z.object({
	kind: z.literal("send_message"),
	customType: HookifyNonEmptyStringSchema.optional(),
	content: z.string().optional(),
	template: z.string().optional(),
	display: z.boolean().optional(),
	deliverAs: HookifyMessageDeliverySchema.optional(),
	triggerTurn: z.boolean().optional(),
	details: HookifyRecordSchema.optional(),
}).strict().superRefine(requireOneOf(["content", "template"], "send_message effect"));

export const HookifySendUserMessageEffectSchema = z.object({
	kind: z.literal("send_user_message"),
	content: z.string().optional(),
	template: z.string().optional(),
	deliverAs: z.enum(["steer", "followUp"]).optional(),
}).strict().superRefine(requireOneOf(["content", "template"], "send_user_message effect"));

export const HookifyRunShellEffectSchema = z.object({
	kind: z.literal("run_shell"),
	command: z.string().optional(),
	template: z.string().optional(),
	cwd: z.string().optional(),
	timeoutMs: z.number().int().positive().optional(),
	blockOnFailure: z.boolean().optional(),
}).strict().superRefine(requireOneOf(["command", "template"], "run_shell effect"));

export const HookifyAskEffectSchema = z.object({
	kind: z.literal("ask"),
	questions: z.array(HookifyAskQuestionSchema).min(1),
	messageOnAnswer: z.string().optional(),
	answerMessageType: HookifyNonEmptyStringSchema.optional(),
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
	HookifySetStatusEffectSchema,
]);

export type HookifyNotifyEffect = z.infer<typeof HookifyNotifyEffectSchema>;
export type HookifySendMessageEffect = z.infer<typeof HookifySendMessageEffectSchema>;
export type HookifySendUserMessageEffect = z.infer<typeof HookifySendUserMessageEffectSchema>;
export type HookifyRunShellEffect = z.infer<typeof HookifyRunShellEffectSchema>;
export type HookifyAskEffect = z.infer<typeof HookifyAskEffectSchema>;
export type HookifyApprovalEffect = z.infer<typeof HookifyApprovalEffectSchema>;
export type HookifySetStatusEffect = z.infer<typeof HookifySetStatusEffectSchema>;
export type HookifyEffect = z.infer<typeof HookifyEffectSchema>;

export const HookifyTransformInputResponseSchema = z.object({
	action: z.literal("transform"),
	text: z.string().optional(),
	textTemplate: z.string().optional(),
	/** Replacement images for the input (pi InputEventResult.transform.images). */
	images: z.array(HookifyImageContentBlockSchema).optional(),
}).strict().superRefine(requireOneOf(["text", "textTemplate"], "transform response"));

export const HookifyHandledInputResponseSchema = z.object({ action: z.literal("handled") }).strict();
export const HookifyContinueInputResponseSchema = z.object({ action: z.literal("continue") }).strict();
export const HookifyInputResponseSchema = z.discriminatedUnion("action", [
	HookifyTransformInputResponseSchema,
	HookifyHandledInputResponseSchema,
	HookifyContinueInputResponseSchema,
]);

export const HookifyToolCallPatchSchema = z.object({
	path: HookifyNonEmptyStringSchema,
	value: z.unknown().optional(),
	template: z.string().optional(),
}).strict().superRefine(requireOneOf(["value", "template"], "patchInput entry"));

export const HookifyToolCallResponseSchema = z.object({
	patchInput: z.array(HookifyToolCallPatchSchema).min(1).optional(),
	block: z.boolean().optional(),
	reason: z.string().optional(),
	reasonTemplate: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.block && !value.reason && !value.reasonTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "block response requires reason or reasonTemplate" });
	}
	if (!value.patchInput && value.block === undefined) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "tool_call respond must define patchInput or block" });
	}
});

export const HookifyToolResultResponseSchema = z.object({
	replaceText: z.string().optional(),
	replaceTextTemplate: z.string().optional(),
	appendText: z.string().optional(),
	appendTextTemplate: z.string().optional(),
	replaceContent: z.array(HookifyTextOrImageContentBlockSchema).min(1).optional(),
	appendContent: z.array(HookifyTextOrImageContentBlockSchema).min(1).optional(),
	isError: z.boolean().optional(),
	details: z.unknown().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.replaceText && !value.replaceTextTemplate && !value.appendText && !value.appendTextTemplate && !value.replaceContent && !value.appendContent && value.isError === undefined && value.details === undefined) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "tool_result respond must define at least one field" });
	}
});

export const HookifyInjectedMessageSchema = z.object({
	customType: HookifyNonEmptyStringSchema,
	content: z.string().optional(),
	contentTemplate: z.string().optional(),
	display: z.boolean().optional(),
	details: HookifyRecordSchema.optional(),
}).strict().superRefine(requireOneOf(["content", "contentTemplate"], "injectMessage"));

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

export const HookifyUserMessageSpecSchema = z.object({
	role: z.literal("user"),
	contentText: z.string().optional(),
	contentTextTemplate: z.string().optional(),
	contentBlocks: z.array(HookifyTextOrImageContentBlockSchema).min(1).optional(),
	timestamp: z.number().int().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.contentText && !value.contentTextTemplate && !value.contentBlocks) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "user message requires contentText, contentTextTemplate, or contentBlocks" });
	}
});

export const HookifyAssistantUsageSchema = z.object({
	input: z.number().nonnegative().default(0),
	output: z.number().nonnegative().default(0),
	cacheRead: z.number().nonnegative().default(0),
	cacheWrite: z.number().nonnegative().default(0),
	totalTokens: z.number().nonnegative().default(0),
	cost: z.object({
		input: z.number().nonnegative().default(0),
		output: z.number().nonnegative().default(0),
		cacheRead: z.number().nonnegative().default(0),
		cacheWrite: z.number().nonnegative().default(0),
		total: z.number().nonnegative().default(0),
	}).default({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
}).strict();

export const HookifyAssistantMessageSpecSchema = z.object({
	role: z.literal("assistant"),
	contentBlocks: z.array(HookifyAssistantContentBlockSchema).min(1),
	api: HookifyNonEmptyStringSchema.optional(),
	provider: HookifyNonEmptyStringSchema.optional(),
	model: HookifyNonEmptyStringSchema.optional(),
	responseId: z.string().optional(),
	usage: HookifyAssistantUsageSchema.optional(),
	stopReason: HookifyStopReasonSchema.optional(),
	errorMessage: z.string().optional(),
	timestamp: z.number().int().optional(),
}).strict();

export const HookifyToolResultMessageSpecSchema = z.object({
	role: z.literal("toolResult"),
	toolCallId: HookifyNonEmptyStringSchema,
	toolName: HookifyNonEmptyStringSchema,
	contentBlocks: z.array(HookifyTextOrImageContentBlockSchema).min(1),
	details: z.unknown().optional(),
	isError: z.boolean().default(false),
	timestamp: z.number().int().optional(),
}).strict();

export const HookifyCustomMessageSpecSchema = z.object({
	role: z.literal("custom"),
	customType: HookifyNonEmptyStringSchema,
	contentText: z.string().optional(),
	contentTextTemplate: z.string().optional(),
	contentBlocks: z.array(HookifyTextOrImageContentBlockSchema).min(1).optional(),
	display: z.boolean().default(true),
	details: HookifyRecordSchema.optional(),
	timestamp: z.number().int().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.contentText && !value.contentTextTemplate && !value.contentBlocks) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "custom message requires contentText, contentTextTemplate, or contentBlocks" });
	}
});

export const HookifyMessageSpecSchema = z.discriminatedUnion("role", [
	HookifyUserMessageSpecSchema,
	HookifyAssistantMessageSpecSchema,
	HookifyToolResultMessageSpecSchema,
	HookifyCustomMessageSpecSchema,
]);

export type HookifyUserMessageSpec = z.infer<typeof HookifyUserMessageSpecSchema>;
export type HookifyAssistantMessageSpec = z.infer<typeof HookifyAssistantMessageSpecSchema>;
export type HookifyToolResultMessageSpec = z.infer<typeof HookifyToolResultMessageSpecSchema>;
export type HookifyCustomMessageSpec = z.infer<typeof HookifyCustomMessageSpecSchema>;
export type HookifyMessageSpec = z.infer<typeof HookifyMessageSpecSchema>;

export const HookifyContextResponseSchema = z.object({
	dropCustomTypes: z.array(HookifyNonEmptyStringSchema).min(1).optional(),
	dropRoles: z.array(HookifyNormalizedMessageRoleSchema).min(1).optional(),
	dropMessagesWhere: z.array(HookifyContextDropWhereSchema).min(1).optional(),
	keepLastMessages: z.number().int().nonnegative().optional(),
	replaceMessages: z.array(HookifyMessageSpecSchema).optional(),
	prependMessages: z.array(HookifyMessageSpecSchema).optional(),
	appendMessages: z.array(HookifyMessageSpecSchema).optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.dropCustomTypes && !value.dropRoles && !value.dropMessagesWhere && value.keepLastMessages === undefined && !value.replaceMessages && !value.prependMessages && !value.appendMessages) {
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

export const HookifyUserBashOperationsSchema = z.object({
	kind: z.literal("local_shell"),
	replaceCommand: z.string().optional(),
	replaceCommandTemplate: z.string().optional(),
	prependCommand: z.string().optional(),
	prependCommandTemplate: z.string().optional(),
	appendCommand: z.string().optional(),
	appendCommandTemplate: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.replaceCommand && !value.replaceCommandTemplate && !value.prependCommand && !value.prependCommandTemplate && !value.appendCommand && !value.appendCommandTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "user_bash operations require at least one command rewrite field" });
	}
});

export const HookifyUserBashResponseSchema = z.object({
	result: HookifyUserBashResultResponseSchema.optional(),
	operations: HookifyUserBashOperationsSchema.optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.result && !value.operations) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "user_bash respond must define result or operations" });
		return;
	}
	if (value.result && value.operations) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "user_bash respond cannot define both result and operations" });
	}
});

export const HookifySessionBeforeSwitchResponseSchema = z.object({ cancel: z.boolean().optional() }).strict().superRefine(requireOneOf(["cancel"], "session_before_switch respond"));
export const HookifySessionBeforeForkResponseSchema = z.object({
	cancel: z.boolean().optional(),
	skipConversationRestore: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.cancel === undefined && value.skipConversationRestore === undefined) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "session_before_fork respond must define cancel or skipConversationRestore" });
	}
});

export const HookifyCompactionResultSchema = z.object({
	summary: z.string().optional(),
	summaryTemplate: z.string().optional(),
	firstKeptEntryId: z.string().optional(),
	firstKeptEntryIdTemplate: z.string().optional(),
	tokensBefore: z.number().nonnegative().optional(),
	tokensBeforePath: z.string().optional(),
	details: z.unknown().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.summary && !value.summaryTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "compaction summary requires summary or summaryTemplate" });
	}
	if (!value.firstKeptEntryId && !value.firstKeptEntryIdTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "compaction result requires firstKeptEntryId or firstKeptEntryIdTemplate" });
	}
	if (value.tokensBefore === undefined && !value.tokensBeforePath) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "compaction result requires tokensBefore or tokensBeforePath" });
	}
});

export const HookifySessionBeforeCompactResponseSchema = z.object({
	cancel: z.boolean().optional(),
	compaction: HookifyCompactionResultSchema.optional(),
}).strict().superRefine((value, ctx) => {
	if (value.cancel === undefined && !value.compaction) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "session_before_compact respond must define cancel or compaction" });
	}
});

export const HookifyTreeSummaryResultSchema = z.object({
	summary: z.string().optional(),
	summaryTemplate: z.string().optional(),
	details: z.unknown().optional(),
}).strict().superRefine((value, ctx) => {
	if (!value.summary && !value.summaryTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "tree summary requires summary or summaryTemplate" });
	}
});

export const HookifySessionBeforeTreeResponseSchema = z.object({
	cancel: z.boolean().optional(),
	summary: HookifyTreeSummaryResultSchema.optional(),
	customInstructions: z.string().optional(),
	customInstructionsTemplate: z.string().optional(),
	replaceInstructions: z.boolean().optional(),
	label: z.string().optional(),
	labelTemplate: z.string().optional(),
}).strict().superRefine((value, ctx) => {
	if (value.cancel === undefined && !value.summary && !value.customInstructions && !value.customInstructionsTemplate && value.replaceInstructions === undefined && !value.label && !value.labelTemplate) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "session_before_tree respond must define at least one field" });
	}
});

export const HookifyResourcesDiscoverResponseSchema = z.object({
	skillPaths: z.array(HookifyNonEmptyStringSchema).min(1).optional(),
	promptPaths: z.array(HookifyNonEmptyStringSchema).min(1).optional(),
	themePaths: z.array(HookifyNonEmptyStringSchema).min(1).optional(),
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
export type HookifyUserBashOperations = z.infer<typeof HookifyUserBashOperationsSchema>;
export type HookifyUserBashResponse = z.infer<typeof HookifyUserBashResponseSchema>;
export type HookifySessionBeforeSwitchResponse = z.infer<typeof HookifySessionBeforeSwitchResponseSchema>;
export type HookifySessionBeforeForkResponse = z.infer<typeof HookifySessionBeforeForkResponseSchema>;
export type HookifyCompactionResult = z.infer<typeof HookifyCompactionResultSchema>;
export type HookifySessionBeforeCompactResponse = z.infer<typeof HookifySessionBeforeCompactResponseSchema>;
export type HookifyTreeSummaryResult = z.infer<typeof HookifyTreeSummaryResultSchema>;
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
	name: HookifyNonEmptyStringSchema,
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
	watch?: {
		kind: "file" | "process" | "web";
		path?: string;
		fsEvent?: string;
		pid?: number;
		name?: string;
		procEvent?: string;
		url?: string;
		status?: number;
		contentHash?: string;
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
