/**
 * Watcher runtime — starts fs.watch / process poll / web poll for rules with
 * `on.watch`, and on trigger emits a synthetic watch event into the engine.
 *
 * Lifecycle: started on session_start, stopped on session_shutdown. Uses
 * file-trigger.ts pattern (pi's official example) — long-lived watchers that
 * fire effects (notify/send_message/set_status) via the engine.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { HookifyRuleRepository, type HookifyRule } from "./rules.js";
import { HookifyEngine } from "./engine.js";
import type { HookifyEventRuntime, HookifyNormalizedEventState } from "./schema.js";

interface WatcherHandle {
	stop(): void;
}

export class HookifyWatcher {
	private handles: WatcherHandle[] = [];
	private readonly pi: ExtensionAPI;
	private readonly engine: HookifyEngine;
	private ctxFactory: ((cwd: string) => any) | null = null;

	constructor(pi: ExtensionAPI, engine: HookifyEngine) {
		this.pi = pi;
		this.engine = engine;
	}

	/** Override the ctx factory (for testing). In production, session_start's ctx is used. */
	setCtxFactory(factory: (cwd: string) => any): void {
		this.ctxFactory = factory;
	}

	start(cwd: string, ctx?: any): void {
		if (ctx) this.ctxFactory = (_cwd: string) => ctx;
		const repo = new HookifyRuleRepository(cwd);
		const rules = repo.loadWatchRules();
		for (const rule of rules) {
			if (rule.on.watch?.file) {
				const h = this.watchFile(rule, rule.on.watch.file, cwd);
				if (h) this.handles.push(h);
			}
			if (rule.on.watch?.process) {
				this.handles.push(this.watchProcess(rule, rule.on.watch.process, cwd));
			}
			if (rule.on.watch?.web) {
				this.handles.push(this.watchWeb(rule, rule.on.watch.web));
			}
		}
	}

	stop(): void {
		for (const h of this.handles) h.stop();
		this.handles = [];
	}

	private async emit(rule: HookifyRule, eventName: string, watchState: NonNullable<HookifyNormalizedEventState["watch"]>, ctx: any): Promise<void> {
		const state: HookifyNormalizedEventState = {
			eventName: eventName as any,
			meta: {},
			watch: watchState,
		};
		const runtime: HookifyEventRuntime = { rawEvent: watchState, state, originalState: state };
		await this.engine.runEvent(eventName as any, runtime, ctx);
	}

	private getCtx(cwd: string): any {
		if (this.ctxFactory) return this.ctxFactory(cwd);
		return { cwd, hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, sessionManager: { getEntries: () => [] } };
	}

	private watchFile(rule: HookifyRule, cfg: any, cwd: string): WatcherHandle | null {
		const filePath = path.isAbsolute(cfg.path) ? cfg.path : path.resolve(cwd, cfg.path);
		let debounce: ReturnType<typeof setTimeout> | null = null;
		let watcher: fs.FSWatcher | null = null;
		try {
			watcher = fs.watch(filePath, (eventType) => {
				const want = cfg.event ?? "any";
				if (want !== "any" && want !== (eventType === "change" ? "change" : "rename")) return;
				if (debounce) clearTimeout(debounce);
				debounce = setTimeout(async () => {
					await this.emit(rule, "watch_file", {
						kind: "file",
						path: filePath,
						fsEvent: eventType,
					}, this.getCtx(cwd));
				}, cfg.debounceMs ?? 100);
			});
		} catch {
			// File may not exist yet — fs.watch will throw. Retry on session_start only.
		}
		return {
			stop: () => {
				if (debounce) clearTimeout(debounce);
				watcher?.close();
			},
		};
	}

	private watchProcess(rule: HookifyRule, cfg: any, cwd: string): WatcherHandle {
		const interval = setInterval(async () => {
			const isWindows = process.platform === "win32";
			let alive = false;
			if (cfg.pid) {
				try {
					process.kill(cfg.pid, 0);
					alive = true;
				} catch {
					alive = false;
				}
			} else if (cfg.name) {
				const cmd = isWindows ? "tasklist" : "pgrep";
				const args = isWindows ? ["/FI", `IMAGENAME eq ${cfg.name}`] : ["-f", cfg.name];
				const result = await this.pi.exec(cmd, args, { cwd, timeout: 5000 });
				alive = result.code === 0 && result.stdout.trim().length > 0;
			}
			const want = cfg.event ?? "any";
			const procEvent = alive ? "started" : "ended";
			if (want !== "any" && want !== procEvent) return;
			await this.emit(rule, "watch_process", {
				kind: "process",
				pid: cfg.pid,
				name: cfg.name,
				procEvent,
			}, this.getCtx(cwd));
		}, cfg.pollMs ?? 2000);
		return { stop: () => clearInterval(interval) };
	}

	private watchWeb(rule: HookifyRule, cfg: any): WatcherHandle {
		let lastHash = "";
		let lastStatus = 0;
		const interval = setInterval(async () => {
			try {
				const result = await this.pi.exec("curl", ["-sL", "-o", "-", "-w", "\\n%{http_code}", "--max-time", String((cfg.timeoutMs ?? 10000) / 1000), cfg.url], { timeout: cfg.timeoutMs ?? 10000 });
				const lines = result.stdout.trimEnd().split("\n");
				const status = parseInt(lines[lines.length - 1], 10) || 0;
				const body = lines.slice(0, -1).join("\n");
				let contentHash = "";
				try {
					contentHash = require("node:crypto").createHash("sha256").update(body).digest("hex").slice(0, 16);
				} catch {}
				const want = cfg.event ?? "any";
				const changed = (want === "status" || want === "any") && status !== lastStatus
					|| (want === "content" || want === "any") && contentHash !== lastHash;
				if (!changed) return;
				lastHash = contentHash;
				lastStatus = status;
				await this.emit(rule, "watch_web", {
					kind: "web",
					url: cfg.url,
					status,
					contentHash,
				}, this.getCtx(""));
			} catch {
				// curl failed — skip this poll
			}
		}, cfg.pollMs ?? 60000);
		return { stop: () => clearInterval(interval) };
	}
}
