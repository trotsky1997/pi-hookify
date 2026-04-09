import { getCachedRegex, type Condition, type HookifyEvent, type Rule } from "./rules.js";

export interface MatchInput {
	event: HookifyEvent;
	toolName?: string;
	fields: Record<string, string>;
}

export interface MatchResult {
	matchedRules: Rule[];
}

export function evaluateRules(rules: Rule[], input: MatchInput): MatchResult {
	return {
		matchedRules: rules.filter((rule) => matchesRule(rule, input)),
	};
}

function matchesRule(rule: Rule, input: MatchInput): boolean {
	if (!matchesEvent(rule.event, input.event)) return false;
	if (rule.toolMatcher && !matchesTool(rule.toolMatcher, input.toolName ?? "")) return false;
	if (rule.conditions.length === 0) return false;
	return rule.conditions.every((condition) => matchesCondition(condition, input.fields));
}

function matchesEvent(ruleEvent: HookifyEvent, inputEvent: HookifyEvent): boolean {
	if (ruleEvent === "all" || ruleEvent === inputEvent) return true;
	if (ruleEvent === "tool") {
		return inputEvent === "tool" || inputEvent === "bash" || inputEvent === "file";
	}
	return false;
}

function matchesTool(toolMatcher: string, toolName: string): boolean {
	if (toolMatcher === "*") return true;
	return toolMatcher
		.split("|")
		.map((value) => value.trim().toLowerCase())
		.includes(toolName.toLowerCase());
}

function matchesCondition(condition: Condition, fields: Record<string, string>): boolean {
	const fieldValue = fields[condition.field];
	if (fieldValue == null) return false;

	switch (condition.operator) {
		case "contains":
			return fieldValue.includes(condition.pattern);
		case "equals":
			return fieldValue === condition.pattern;
		case "not_contains":
			return !fieldValue.includes(condition.pattern);
		case "starts_with":
			return fieldValue.startsWith(condition.pattern);
		case "ends_with":
			return fieldValue.endsWith(condition.pattern);
		case "regex_match":
		default:
			try {
				return getCachedRegex(condition.pattern).test(fieldValue);
			} catch {
				return false;
			}
	}
}
