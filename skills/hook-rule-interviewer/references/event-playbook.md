# Event Playbook

Use this file when you need a quick mapping from a project concern to a Pi hook surface.

## Core event families

### `input`
Use for:
- intercepting or rewriting raw user requests
- asking clarifying questions before execution starts
- blocking clearly disallowed intents early

Good when the policy is about what the user is asking for.

### `tool_call`
Use for:
- command safety
- file mutation controls
- path restrictions
- per-tool approvals
- preflight argument rewriting

Good when the policy is about what the agent is about to do.

### `tool_result`
Use for:
- annotating results
- sanitizing or rewriting returned content
- turning suspicious outputs into clearer signals

Good when the policy is about how tool outputs should be interpreted or reshaped.

### `before_agent_start`
Use for:
- injecting a policy reminder for the current turn
- adding a one-turn custom message
- framing the model before it starts working

Good for high-level guidance, not constant low-level enforcement.

### `context`
Use for:
- pruning noisy messages
- replacing or curating context
- adding or reordering message context intentionally

Good when the issue is context quality, not tool behavior.

### `user_bash`
Use for:
- controlling direct `!` shell behavior from the human operator
- wrapping or replacing local shell execution

Good when the team wants policies for operator shell usage, not only model tool calls.

## Session boundary hooks

### `session_before_switch`
Use for:
- warning or blocking session switches under certain conditions

### `session_before_fork`
Use for:
- controlling or annotating forking behavior
- deciding whether to restore conversation state

### `session_before_compact`
Use for:
- canceling compaction
- providing a custom compaction result

### `session_before_tree`
Use for:
- canceling tree navigation
- overriding summary generation or instructions

These are project-process hooks, not content-enforcement hooks.

## Observe-only hooks

Use these mainly for audit, metrics, and rollout learning:

- `session_start`, `session_shutdown`
- `agent_start`, `agent_end`
- `turn_start`, `turn_end`
- `message_start`, `message_update`, `message_end`
- `tool_execution_start`, `tool_execution_update`, `tool_execution_end`
- `model_select`
- `session_compact`, `session_tree`

Prefer side effects here, not heavy policy logic.

## Default recommendations

- Most project guardrails should start with `tool_call`.
- Reach for `input` when intent itself matters.
- Use `before_agent_start` and `context` for policy framing and context hygiene, not as a substitute for concrete enforcement.
- Reserve `user_bash` for direct operator shell policy.
