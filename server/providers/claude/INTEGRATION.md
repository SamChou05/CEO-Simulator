# Claude Code CLI prototype

The adapter invokes the local Claude Code executable directly. [Adapted T3 Code sources and license](NOTICE.md) ship in this directory. No T3 Code installation, runtime, service, account or proxy is required. The adapter is available for isolated tests. Relay does not offer it in the account picker or route live tasks to it. Importing the module starts no process. Run the isolated fixture from the repository root with Node 22.13+ on macOS or Linux.

```sh
node --test test/provider-claude.test.mjs test/claude-*.test.mjs
```

The fixture launches a temporary Node executable with real stdin, stdout, stderr and signals. It needs no Claude installation, network or account. It checks the invocation and parser against synthetic events. Native testing was limited to version and help output in an empty temporary home.

## Offline coordinator trial

The [mixed account trial](../../../test/claude-coordinator.test.mjs) injects a [Claude client](client.mjs) into the account pool alongside a simulated Default Codex client. Both workers run through the real queue and SQLite store. The production launcher still creates only Codex connections. There is no environment variable or user setting to enable the prototype.

- One trusted host supplies a fresh private home and a separate empty, private directory outside Git for each client. The host fixes a full model ID and Medium or High effort. The prototype requires the project effort policy to be off. Requested settings are recorded on the attempt. Applied settings and provider token counts remain unknown in Relay.
- Only a newly registered worker on this connection can receive a new, direct text task. Its prompt contains role instructions, the assignment, the current brief and required decision revisions. Subsequent assignments resume that worker’s native session. Other workers’ chat, arbitrary findings and CLI transcript identifiers stay out of the prompt.
- A local start counts once. [Reply and interruption tests](../../../test/claude-boundary.test.mjs) verify that command-shaped replies stay text and that permission failures and interrupted invocations retire the session. Reviews can accept a result. Revisions, steering, tools, file access, handoffs, dependencies and delegation are unsupported.
- On [disconnect or restart](../../../test/claude-restart.test.mjs), outstanding work requires inspection. A saved worker cannot reuse a replacement account or silently start elsewhere. Only local handles are persisted. A future production connection needs verified account identity and a safe, explicit way to reattach the native conversation.

The [availability projection](../../../test/claude-availability.test.mjs) reports when a new worker is required or a session cannot be verified. It never grants permission to dispatch. [Offline Chromium](../../../test/mixed-thread-readiness-browser.test.mjs) checks the thread, settings and account label. The [task form](../../../test/task-text-only-browser.test.mjs) lets the user correct incompatible inputs before sending. These tests use simulated accounts.

## Interface

```js
import { createClaudeAdapter } from './server/providers/claude/index.mjs'

// Paths come from a trusted local launcher. Use the fake executable for tests.
const adapter = createClaudeAdapter({
  executable,
  home,
  timeoutMs: 120_000,
  selection: { model: 'claude-sonnet-4-6', effort: 'medium' },
})
const diagnostic = await adapter.checkStatus() // optional, never starts a model turn
const turn = adapter.startTurn({ cwd, prompt })
const reply = await turn.result
const followUp = adapter.startTurn({ cwd, sessionId: reply.sessionId, prompt: nextPrompt })
const next = await followUp.result
```

- Supply an absolute executable path, an existing private home outside the checkout and an explicit absolute working directory each time. Use a fresh home per isolated fixture. The adapter passes HOME, CLAUDE_CONFIG_DIR, a minimal system PATH and LANG. It has no credential or arbitrary environment input. Native settings and transcript storage still belong to the CLI.
- The optional `selection` requires a full Claude model ID. Its optional effort accepts `low`, `medium`, `high`, `xhigh` or `max`. The adapter captures both values at creation and requests the same settings on resume. The [CLI reference](https://code.claude.com/docs/en/cli-reference) explains model-dependent effort support. Requested settings do not confirm availability, applied effort, speed or authority.
- `checkStatus()` explicitly runs `--version` and, for a compatible version, `auth status` in the configured home. It returns only `version` and `status`. A compatible, first-party Claude.ai login can report `signed-in`. Other outcomes include `signed-out`, `unsupported-auth`, `config-mismatch`, `missing`, `unsupported-version` and `unknown`. A reported config directory mismatch takes precedence over an otherwise valid sign-in or sign-out. This diagnostic neither signs in nor authorizes dispatch. It does not run automatically.
- One adapter owns one conversation and one active turn. Creation requests a random UUID. Resume requires the exact confirmed UUID and canonical working directory on that same instance. The CLI can search beyond the checkout by ID, so names, external IDs, automatic continuation, import and restart recovery are unsupported. There is no automatic retry.
- Call `turn.interrupt()` while pending. The first request returns true and sends SIGINT to the local child. A child still running after one second receives SIGKILL. Later requests return false. The promise rejects even if a late success arrives. Local interruption or failure leaves remote delivery, spend and transcript state uncertain.
- Input and busy checks throw synchronously. Process and protocol failures reject `result` with a bounded `ClaudeError`. Use `error.code` to distinguish invalid input, unsupported options, session mismatches, permissions, transport errors, limits and interruption. No raw diagnostic, thinking block or intermediate assistant message is forwarded.
- Success requires a matching initialization, exactly one complete success result with `end_turn`, empty denials and a clean exit. The reply contains `sessionId`, untrusted `text`, `usage`, `turnUsage` and `estimatedSessionCostUsd`. The four optional counters are `inputTokens`, `outputTokens`, `cacheReadInputTokens` and `cacheCreationInputTokens` from the final result. Missing or invalid values are null. Usage itself is null if all four are unknown. A reported zero stays zero. The cost is an estimate that can include prior turns. Do not sum it across resumes or infer quota, billing or exact turn deltas.
- `turnUsage` records distinct model IDs from matching top-level assistant events, excluding replayed and nested events. It adds cache-read and cache-creation counts to raw input once. Missing counts leave inclusive input unknown. Reported reasoning is bounded by output. The status describes coverage of input and output, which can be complete even when reasoning is unknown. Never add these totals to raw usage.
- The limit is 64 KiB per UTF-8 prompt, 256 KiB per JSON line, 1,024 lines, 2 MiB of stdout and 64 KiB of discarded stderr. Timeout defaults to 120 seconds and accepts 1 through 600,000 milliseconds.

## Native contract and limits

The [CLI reference](https://code.claude.com/docs/en/cli-reference) documents print mode, text input, verbose stream JSON, session selection and permission flags. The adapter sends a single prompt through stdin and closes it. It uses default permission mode, an empty built-in tool set, MCP denial and strict MCP configuration, disabled slash commands and Chrome, and a single agentic turn. It cannot grant approvals, run code, steer, switch accounts, change a session’s selection or accept caller-supplied flags.

[Bare mode](https://code.claude.com/docs/en/headless) ignores Claude.ai and Console logins. This adapter uses [safe mode](https://code.claude.com/docs/en/debug-your-config) to preserve the native authentication path while disabling user customizations. Safe mode retains ordinary tool access and permissions. Keep all explicit tool restrictions above. The adapter excludes project and local setting sources. Managed policies and some managed hooks can still apply. A private home alone cannot establish account isolation.

Use a trusted current binary and private home. The [changelog](https://code.claude.com/docs/en/changelog) records safe mode starting in 2.1.169. Missing or older version evidence fails closed. Version, tool list and permission checks occur after launch. They cannot sandbox an incompatible or untrusted executable.

## Local compatibility check

The installed native client reported Claude Code 2.1.251. Its help advertises safe mode, the empty tool set, MCP controls, session selection and stream JSON. It lists manual permission mode. The help parser accepted `default` and its alias `manual` and rejected an invalid mode. It also accepted `--max-turns 1` and explicitly rejected a nonnumeric value, even though the flag is absent from this build’s help listing. These checks used no prompt, account status lookup, login or paid turn.

The fixture models 2.1.251. Before enabling routing, confirm that this client emits the expected init version, exact canonical cwd and session UUID, `permissionMode: "default"`, empty tools and MCP servers, and a one-turn result with the expected stop reason and denial list. The adapter rejects incompatible evidence and never falls back to a less restrictive invocation. Native authentication, session persistence across CLI launches and actual on-wire fields remain untested.

The [SDK message definitions](https://code.claude.com/docs/en/agent-sdk/typescript) and [usage guidance](https://code.claude.com/docs/en/agent-sdk/cost-tracking) inform the stream fixtures and accounting. Treat the expected native event shapes as assumptions until a permitted live trial confirms them. A deployment still needs a supported user-owned authentication path, isolation and session recovery checks, and real interruption and usage evidence. Review [Anthropic’s integration and authentication terms](https://code.claude.com/docs/en/legal-and-compliance) first. This prototype does not authenticate, copy credentials or expose a login flow.
