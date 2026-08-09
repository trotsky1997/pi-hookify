import type {
	HookifyEventName,
	HookifyEventRuntime,
	HookifyExecutableRule,
	HookifyLeafPredicate,
	HookifyPredicate,
	HookifyPredicateGroup,
	HookifyRule,
} from "./schema.js";

export interface MatchResult {
	matches: HookifyExecutableRule[];
}

export function evaluateRules(rules: HookifyRule[], runtime: HookifyEventRuntime): MatchResult {
	return {
		matches: rules
			.filter((rule) => matchesRule(rule, runtime))
			.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
			.map((rule) => ({ rule, runtime })),
	};
}

export function matchesRule(rule: HookifyRule, runtime: HookifyEventRuntime): boolean {
	// Watch rules (on.watch) don't have on.event — match by eventName being a
	// watch_* event. Non-watch rules require on.event to match eventName.
	if (rule.on.watch) {
		const watchKind = rule.on.watch.file ? "file" : rule.on.watch.process ? "process" : "web";
		const expectedEvent = `watch_${watchKind}` as HookifyEventName;
		if (expectedEvent !== runtime.state.eventName) return false;
	} else {
		if (rule.on.event !== runtime.state.eventName) return false;
	}
	if (rule.on.tool && !matchesTool(rule.on.tool, runtime.state.tool?.name)) return false;
	if (!rule.when) return true;
	return matchesPredicate(rule.when, runtime);
}

function matchesTool(expected: string | string[], actual: string | undefined): boolean {
	if (!actual) return false;
	const normalizedActual = actual.toLowerCase();
	if (typeof expected === "string") return expected.toLowerCase() === normalizedActual;
	return expected.some((item) => item.toLowerCase() === normalizedActual);
}

export function matchesPredicate(predicate: HookifyPredicate, runtime: HookifyEventRuntime): boolean {
	if ("field" in predicate) return matchesLeaf(predicate, runtime);
	return matchesGroup(predicate, runtime);
}

function matchesGroup(group: HookifyPredicateGroup, runtime: HookifyEventRuntime): boolean {
	if (group.all && !group.all.every((item) => matchesPredicate(item, runtime))) return false;
	if (group.any && !group.any.some((item) => matchesPredicate(item, runtime))) return false;
	if (group.not && matchesPredicate(group.not, runtime)) return false;
	return true;
}

function matchesLeaf(predicate: HookifyLeafPredicate, runtime: HookifyEventRuntime): boolean {
	const value = getByPath(runtime.state, predicate.field);
	switch (predicate.op) {
		case "exists":
			return value !== undefined && value !== null;
		case "eq":
			return compareValues(value, predicate.value, predicate.ignoreCase);
		case "neq":
			return !compareValues(value, predicate.value, predicate.ignoreCase);
		case "contains":
			return toComparableString(value, predicate.ignoreCase).includes(toComparableString(predicate.value, predicate.ignoreCase));
		case "not_contains":
			return !toComparableString(value, predicate.ignoreCase).includes(toComparableString(predicate.value, predicate.ignoreCase));
		case "starts_with":
			return toComparableString(value, predicate.ignoreCase).startsWith(toComparableString(predicate.value, predicate.ignoreCase));
		case "ends_with":
			return toComparableString(value, predicate.ignoreCase).endsWith(toComparableString(predicate.value, predicate.ignoreCase));
		case "regex":
			try {
				return new RegExp(String(predicate.value ?? ""), predicate.ignoreCase ? "i" : undefined).test(String(value ?? ""));
			} catch {
				return false;
			}
		case "in":
			return Array.isArray(predicate.value) && predicate.value.some((item) => compareValues(value, item, predicate.ignoreCase));
		case "gt":
			return toNumber(value) > toNumber(predicate.value);
		case "gte":
			return toNumber(value) >= toNumber(predicate.value);
		case "lt":
			return toNumber(value) < toNumber(predicate.value);
		case "lte":
			return toNumber(value) <= toNumber(predicate.value);
		default:
			return false;
	}
}

function compareValues(left: unknown, right: unknown, ignoreCase?: boolean): boolean {
	if (typeof left === "string" || typeof right === "string") {
		return toComparableString(left, ignoreCase) === toComparableString(right, ignoreCase);
	}
	return left === right;
}

function toComparableString(value: unknown, ignoreCase?: boolean): string {
	const text = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
	return ignoreCase ? text.toLowerCase() : text;
}

function toNumber(value: unknown): number {
	if (typeof value === "number") return value;
	if (typeof value === "string") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : Number.NaN;
	}
	return Number.NaN;
}

export function getByPath(value: unknown, fieldPath: string): unknown {
	const segments = fieldPath.split(".").filter(Boolean);
	let current = value as unknown;
	for (const segment of segments) {
		if (Array.isArray(current)) {
			const index = Number(segment);
			current = Number.isInteger(index) ? current[index] : undefined;
			continue;
		}
		if (!current || typeof current !== "object") return undefined;
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}
