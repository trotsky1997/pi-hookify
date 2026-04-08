# pi-hookify

Hookify-style rule enforcement for pi using markdown rule files in `.claude/`.

## What it does

- Loads rules from `.claude/hookify.*.local.md`
- Enforces `bash` and `file` rules during `tool_call`
- Enforces `prompt` rules during `input`
- Supports `warn` and `block`
- Uses the shared Claude-style ask-user bridge when available for confirmed `/hookify` authoring
- Adds `/hookify` rule generation from short natural-language instructions
- Adds `/hookify:list` and `/hookify:configure`

## Rule format

The package keeps the Claude Code hookify markdown format where practical.

```md
---
name: block-dangerous-rm
enabled: true
event: bash
pattern: rm\s+-rf
action: block
---

Dangerous command detected.
```

Advanced rules can use `conditions` with fields like `command`, `file_path`, `new_text`, and `user_prompt`.

## Current scope

This first version supports `bash`, `file`, and `prompt` events. It does not yet implement strict Claude Code `stop`-event parity.

## Commands

- `/hookify` starts a guided authoring flow when no arguments are provided
- `/hookify Warn me before using rm -rf` opens a confirmed authoring flow, then creates a matching rule file in `.claude/`
- `/hookify:list` shows parsed rules from `.claude/`
- `/hookify:configure` toggles rule state interactively or via `/hookify:configure <name> on|off|toggle`

## Install

```bash
pi install git:github.com/trotsky1997/pi-hookify
```

For the richer Claude Code-style confirmation UI, also install:

```bash
pi install git:github.com/trotsky1997/pi-claude-code-ask-user
```

## Install locally

From a project that uses pi, load the package path in settings or install it as a pi package source.
