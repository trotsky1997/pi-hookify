# pi-hookify

Hookify-style rule enforcement for Pi using markdown rule files in `.pi/`.

## What it does

- Loads rules from `.pi/hookify.*.local.md`
- Enforces `tool`, `bash`, and `file` rules during `tool_call`
- Enforces `prompt` rules during `input`
- Supports `warn`, `block`, `request_approval`, `ask`, `act`, and `msg`
- Uses the shared Claude-style ask-user bridge when available for confirmed `/hookify` authoring
- Adds `/hookify` rule generation from short natural-language instructions
- Adds `/hookify:list` and `/hookify:configure`

## Rule format

The package keeps the Claude Code hookify markdown format where practical, but stores project rules under `.pi/`. Legacy `.claude/` rule files are still read for compatibility.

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

Advanced rules can use `conditions` with fields like `command`, `file_path`, `new_text`, `user_prompt`, `tool_name`, and `tool_input_json`. Generic `tool` rules also get top-level tool arguments as fields when they are scalar values, plus `<field>_json` for object or array inputs.

Example `tool` rule:

```md
---
name: warn-on-read-package-json
enabled: true
event: tool
tool_matcher: read
pattern: package\.json
action: warn
---

Reading package.json - double-check that this is the file you want.
```

## Actions

### `warn`

Shows a notification and lets the original action continue.

### `block`

Stops the original action immediately.

### `request_approval`

Prompts the user with `Yes`, `No`, `Always approve`, and `Always deny`.
Remembered choices are stored per rule file in session state.

Supported frontmatter:

- `approval_title`
- `approval_message`
- `approval_remember` default `true`

Example:

```md
---
name: approve-rm
enabled: true
event: bash
pattern: rm\s+-rf
action: request_approval
approval_title: Approve dangerous delete?
approval_message: You are about to run `{{command}}`.
---

Dangerous command detected.
```

### `ask`

Uses the shared AskUser bridge from `pi-claude-runtime-core` and `pi-claude-code-ask-user`.
After the user answers, the original action continues and a structured custom message with the answers is sent into the session.

You can now write ask questionnaires in natural nested YAML. `questions_json` still works as a fallback for complex generated rules.

Supported frontmatter:

- `questions` nested YAML list of AskUser questions
- `questions_json` optional JSON fallback
- `message_on_answer`

Example:

```md
---
name: ask-before-release
enabled: true
event: prompt
pattern: release
action: ask
questions:
  - question: Which release type is this?
    header: Release
    options:
      - label: Patch
        description: Bug fixes only
      - label: Minor
        description: Backward-compatible features
      - label: Major
        description: Breaking changes
  - question: Should I draft release notes too?
    header: Notes
    options:
      - label: Yes
        description: Prepare release notes in the same pass
      - label: No
        description: Only capture the release choice for now
message_on_answer: Thanks, I captured the release details.
---

Collect release details before continuing.
```

### `act`

Runs a shell command and/or sends an agent-mediated follow-up tool request.
Direct execution of arbitrary built-in Pi tools is not exposed by the current public extension API, so tool-style actions are currently delegated by custom message.

Supported frontmatter:

- `run`
- `cwd`
- `timeout_ms`
- `tool_request`
- `act_when` default `before`
- `block_on_failure` default `false`

Example:

```md
---
name: format-after-ts-edit
enabled: true
event: file
pattern: \.(ts|tsx)$
action: act
conditions:
  - field: file_path
    operator: regex_match
    pattern: \.(ts|tsx)$
run: npm run lint -- --fix
tool_request: Re-read changed TypeScript files and verify the lint fix stuck.
block_on_failure: false
---

Run a follow-up action after TypeScript edits.
```

### `msg`

Sends a custom session message to the agent or other extensions without impersonating the user.

Supported frontmatter:

- `send`
- `custom_type` default `hookify-msg`
- `details_json`
- `display` default `true`
- `trigger_turn` default `false`
- `deliver_as` default `nextTurn`

Example:

```md
---
name: note-secret-edit
enabled: true
event: file
pattern: secret|token|api[_-]?key
action: msg
send: Secret-like content matched in `{{file_path}}`.
custom_type: hookify-secret-alert
display: true
deliver_as: steer
---

Tell the agent that sensitive content appeared.
```

## Current scope

This version supports `tool`, `bash`, `file`, and `prompt` events. It does not yet implement strict Claude Code `stop`-event parity.

`act_when: after` is currently treated as preflight execution with a warning because the current hook points are interception-oriented.

## Commands

- `/hookify` starts a guided authoring flow when no arguments are provided
- `/hookify Warn me before using rm -rf` opens a confirmed authoring flow, then creates a matching rule file in `.pi/`
- `/hookify:list` shows parsed rules from `.pi/` and legacy `.claude/`
- `/hookify:configure` toggles rule state interactively or via `/hookify:configure <name> on|off|toggle`

The guided `/hookify` flow currently focuses on `warn` and `block`. For advanced actions, edit the markdown rule file manually in `.pi/`.

## Install

```bash
pi install git:github.com/trotsky1997/pi-hookify
```

For the richer Claude Code-style confirmation UI, also install:

```bash
pi install git:github.com/trotsky1997/pi-claude-code-ask-user
```

## Install locally

From a project that uses Pi, load the package path in settings or install it as a Pi package source.
