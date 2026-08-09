import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
	getHookifyResponseSchema,
	HookifyRuleConfigSchema,
	type HookifyEventName,
	type HookifyResponse,
	type HookifyRule,
	type ParsedRuleFile,
} from "./schema.js";

const RULES_DIR = ".pi";
const RULE_GLOB = /^hookify\..*\.local\.ya?ml$/i;
const GLOBAL_RULES_DIR = path.join(
	process.env.HOME || process.env.USERPROFILE || "",
	".pi",
	"agent",
	"hookify",
);

export class HookifyRuleRepository {
	constructor(private readonly cwd: string) {}

	getPrimaryRulesDir(): string {
		return path.join(this.cwd, RULES_DIR);
	}

	getGlobalRulesDir(): string {
		return GLOBAL_RULES_DIR;
	}

	/**
	 * Rule files from both global (~/.pi/agent/hookify/) and project (<cwd>/.pi/)
	 * dirs. Global rules are loaded first; project rules override by name
	 * (a project rule with the same `name` wins — last parsed, last matched).
	 */
	getRuleFiles(): string[] {
		const dirs = [this.getGlobalRulesDir(), this.getPrimaryRulesDir()];
		const files: string[] = [];
		for (const dir of dirs) {
			if (!fs.existsSync(dir)) continue;
			const found = fs
				.readdirSync(dir, { withFileTypes: true })
				.filter((entry: fs.Dirent) => entry.isFile() && RULE_GLOB.test(entry.name))
				.map((entry: fs.Dirent) => path.join(dir, entry.name));
			files.push(...found);
		}
		return files.sort((a: string, b: string) => a.localeCompare(b));
	}

	loadRules(event?: HookifyEventName): HookifyRule[] {
		return this.getRuleFiles()
			.map((filePath) => this.parseRuleFile(filePath))
			.flatMap((parsed) => {
				if (!parsed.rule) return [];
				if (!parsed.rule.enabled) return [];
				if (parsed.rule.on.watch) {
					// Watch rules match synthetic watch_* events, not pi events.
					if (!event) return [];
					const watchKind = parsed.rule.on.watch.file ? "file" : parsed.rule.on.watch.process ? "process" : "web";
					return event === `watch_${watchKind}` ? [parsed.rule] : [];
				}
				if (event && parsed.rule.on.event !== event) return [];
				return [parsed.rule];
			});
	}

	loadWatchRules(): HookifyRule[] {
		return this.getRuleFiles()
			.map((filePath) => this.parseRuleFile(filePath))
			.flatMap((parsed) => {
				if (!parsed.rule || !parsed.rule.enabled) return [];
				return parsed.rule.on.watch ? [parsed.rule] : [];
			});
	}

	parseRuleFile(filePath: string): ParsedRuleFile {
		try {
			const raw = fs.readFileSync(filePath, "utf8");
			const parsedYaml = parseYaml(raw);
			const parsedRule = this.parseRuleConfig(parsedYaml, filePath);
			return { rule: parsedRule };
		} catch (error) {
			return {
				rule: null,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	setRuleEnabled(filePath: string, enabled: boolean): void {
		const raw = fs.readFileSync(filePath, "utf8");
		const doc = parseYaml(raw) as Record<string, unknown>;
		doc.enabled = enabled;
		fs.writeFileSync(filePath, stringifyYaml(doc), "utf8");
	}

	private parseRuleConfig(value: unknown, filePath: string): HookifyRule {
		const base = HookifyRuleConfigSchema.parse(value);
		// Watch rules (on.watch) have no respond — skip response parsing.
		if (base.on.watch) {
			return { ...base, filePath };
		}
		const response = this.parseResponse(base.on.event!, base.respond);
		return response === undefined
			? { ...base, filePath }
			: { ...base, respond: response, filePath };
	}

	private parseResponse(eventName: HookifyEventName, value: unknown): HookifyResponse | undefined {
		if (value === undefined) return undefined;
		const schema = getHookifyResponseSchema(eventName);
		if (!schema) {
			throw new Error(`Event '${eventName}' does not support 'respond' yet`);
		}
		return schema.parse(value) as HookifyResponse;
	}
}

export function getPrimaryRulesDir(cwd: string): string {
	return path.join(cwd, RULES_DIR);
}
