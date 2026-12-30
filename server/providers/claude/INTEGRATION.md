# Claude Code profiles, assignments and reviewed changes

## Interactive subscriptions

Follow [the setup steps](../../../README.md#use-multiple-claude-subscriptions) for each subscription. Relay runs the unmodified interactive CLI in a local terminal. [Anthropic describes separate sign-ins](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts) through `CLAUDE_CONFIG_DIR`. Under its [authentication guidance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use), these sessions are for direct use by the account holder. The scheduler never routes prompts, approvals or retries through them.

- Relay looks for a trusted standalone CLI at `~/.local/bin/claude`, `/opt/homebrew/bin/claude` or `/usr/local/bin/claude`. Set `RELAY_CLAUDE_BIN` to an absolute path before starting Relay to override discovery. The interactive launch requires version 2.1.169 or later for safe mode. It excludes project settings, inherited API keys and shell login variables. Claude Code can still read and modify project files and run tools. Managed policies may apply.
- Each label selects its own private directory under `/Users/Shared/Relay-$(id -u)/claude-interactive` on macOS or `~/.relay/claude-interactive` on Linux and hosts with a custom home. These directories must be outside Git and accessible only to their owner. They use the same OS user as other local processes. Keep labels free of personal information. Claude Code manages its login and local history.
- If the browser does not open, cancel the attempt and use **Sign in from your system terminal** for the profile-specific command. Then choose **Check again**. To change accounts, stop sessions for that profile and run the same command with `auth logout` in place of `auth login --claudeai` before signing in again. Separate labels do not prove distinct subscriptions.
- The status check reads the native CLI report. Relay rechecks the installation, directory, reported sign-in and checkout before launch. Missing identity fields limit the changes Relay can detect. Check each account inside Claude Code. Terminal output may contain personal information and remains in host memory for reattachment. Only share selected output with another agent after reviewing it.
- The [loopback host and Chromium test](../../../test/claude-profiles.test.mjs) uses two real PTYs and a scripted CLI. It verifies profile persistence, sign-in isolation, rejection of a changed login or branch and independent input in split panes. The installed macOS CLI 2.1.251 reported signed out for two fresh temporary directories. Two simultaneous local terminals with fresh configuration directories also reached the native setup screen using the interactive launch flags. Both were stopped before login or inference. A live trial still needs two subscriptions, account checks in both panes, independent prompts, interruption of one session and verification of sign-in after host restart.

### Reviewed handoff

[Prepare a handoff](../../../README.md#return-a-claude-code-report-to-a-waiting-agent) asks a local Codex agent to call `relay_decide` with a self-contained brief. Only the user can insert the draft into the selected interactive terminal. The insert action writes a single line without Enter. The user submits it inside Claude Code, reviews selected or pasted output and returns the report. Relay binds the response to the waiting request and marks it as untrusted evidence. It creates no shared decision or separate agent assignment.

Run `npm run build && node --test test/claude-handoff-host.mjs` for the [offline Chromium trial](../../../test/claude-handoff-host.mjs). It uses the installed Codex app server with scripted model replies and a simulated Claude CLI in a real terminal. [Request lifecycle tests](../../../test/tool-retry.test.mjs) cover skip, replay and expired requests. A live trial still needs to verify that Astra asks for the handoff, the intended subscription handles the prompt and Astra uses the reviewed answer.

## Personal SDK experiment

The [source launcher](../../../README.md#try-a-personal-claude-text-helper) runs an account holder’s local automation. It uses the [official Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) and [adaptations from T3 Code](../../../scripts/claude-local/NOTICE.md). It is separate from the interactive terminal, persistent worker pool and standalone macOS distribution. [Anthropic describes plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) and [restricts routing through consumer credentials on behalf of others](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use). Keep this experiment for your own use. Use API credentials or obtain appropriate approval for a product serving others.

With the optional SDK installed, the host checks named Relay profiles at startup, sign-in and profile refresh. Only profiles with a confirmed eligible sign-in and a nonempty SDK model list appear. A detected sign-out or account switch revokes previous choices. The host checks the login again before each request. Each probe and request starts a fresh CLI process in a temporary directory, with session persistence, tools, MCP and hooks disabled. The SDK receives the profile directory and executable path. Claude Code handles credentials. Relay compares the native status with SDK initialization before releasing the brief. A changed login, unavailable model or failed call requires refreshing the models and reviewing the new choices. Model aliases can change resolution on older clients. Managed policies may still apply. The directory is not a sandbox.

Run `node --test test/claude-local-host.mjs test/subagents-browser.test.mjs` after installing the optional SDK. The [offline host test](../../../test/claude-local-host.mjs) uses the real SDK, a scripted Claude executable and loopback Codex replies. The [browser check](../../../test/subagents-browser.test.mjs) uses simulated choices. A live trial must verify CLI compatibility, the selected account, model, quota and interruption. Only the helper start, brief and final text are recorded in Relay. A local stop cannot confirm remote cancellation.

## Automated assignments

Relay can launch an explicitly configured local Claude Code CLI for text assignments and scoped code proposals. This is **experimental and off by default**. The [host test](../../../test/claude-launch.test.mjs) uses the real server and SQLite with a scripted executable. [Offline Chromium](../../../test/teams-provider-browser.test.mjs) covers team selection and excerpt review. Neither verifies live authentication, billing, model access, CLI compatibility or remote interruption. The [adapted code and license](NOTICE.md) require no T3 Code service or installation.

## Opt in on a trusted machine

Use a dedicated Claude Console API key you control. A turn can incur API charges. Review [Anthropic’s authentication guidance](https://code.claude.com/docs/en/legal-and-compliance) and [programmatic CLI mode](https://code.claude.com/docs/en/headless). Relay uses `--bare` for configured profiles and requires Claude Code 2.1.286 or later. It does not offer subscription sign-in or use the current shell’s credentials for this connection.

1. Choose a trusted executable at an absolute path on macOS or Linux. It must be executable and not writable by the group or other users. The launcher checks file identity on every invocation. Use a standalone CLI compatible with the minimal system PATH.
2. Create two dedicated directories owned by your user with mode `0700`. Keep both outside Git and separate from all Codex and Claude profile paths. The workspace must remain empty. Use a fresh home with no `.claude/settings.json`, login, custom endpoint or hooks.
3. Provision the key in the home’s `api-key` file using a local secret manager or private editor. Use a regular file owned by you with mode `0600`, no symlink or hard links, and only the key as its contents. Each profile needs a distinct key. Keep keys and personal information out of the profile name and startup JSON.
4. Set `RELAY_CLAUDE_ACCOUNTS` only for Relay startup. Replace the example paths and model with your own. Use one object per connection and either `medium` or `high` effort.

```sh
RELAY_CLAUDE_ACCOUNTS='[{"name":"Analysis","executable":"/absolute/bin/claude","home":"/private/analysis-home","workspace":"/private/empty-analysis","model":"claude-sonnet-4-6","effort":"medium"}]' npm start
```

The server removes the profile list from its environment before starting child processes. It runs a local version check without the key. An available connection means the file and version passed local checks. Remote access remains unverified. Only the Claude turn process receives the key via `ANTHROPIC_API_KEY`. The key, binary identity and private directories are checked again before a turn. The CLI’s local session files may contain sensitive text. This is not an OS sandbox. Other processes running with your user’s permissions can read private files. Only run trusted projects and software on the host.

## Lead-selected text specialists

The [subagent picker](../../../README.md#let-a-lead-choose-subagent-models) lists the configured model. Optionally add `"subagentModels":["claude-opus-4-6"]` to a connection to allow other model IDs with the same effort and credential. These are local choices. Relay does not know which models the key can access. The [CLI fixture](../../../test/claude-launch.test.mjs) verifies model arguments and new sessions. Each call starts a separate one-turn process in an empty temporary folder. The lead writes the shared text automatically within the task's approved model list. Persistent Claude workers still have one fixed model and cannot take automatic assignments.

## Choose a role and review what goes out

- In a real project with the effort policy off, preview a team or role preset. Choose **Provider and account** for a non-lead agent. Check the fixed model and effort and edit the purpose and instructions for text work. Each Claude connection supports one agent across the whole server. Account choices stay in that creation attempt. Unsupported completion rules are omitted. Creation sends no assignment.
- A regular direct text task includes the agent’s role, instructions and goal when present, the current brief, required decisions and assignment text. Later tasks on that agent resume its native conversation. Review shared text for secrets. Tools, files, checkouts, automatic messages, delegation, dependencies, imports, forks, steering and Send back are unavailable.
- To ask about a specific accepted Codex answer, open its **Review receipt** and choose **Share an excerpt with Claude**. Select a fresh Claude agent in the same project, highlight a contiguous passage, choose **Use selected text**, review it and enter a question. **Send excerpt to Claude** sends just that question and passage with a fixed text-only instruction. No brief, role instructions, prior conversation or files are included. The result needs a separate human review. The server checks the source approval and recipient before queuing and rechecks the excerpt before dispatch. Retrying the same request key returns the original assignment.
- Each restart creates new connection IDs. Prior worker history stays visible. A disconnected or retired worker cannot automatically reattach or replay work. Inspect uncertain work and charges before starting another conversation. Use a new agent after restart or key rotation. To disable the integration, remove the startup variable and restart.
- A local start counts once. Usage records the CLI’s reported input, cache reads, cache writes and output as one token total per completed turn when all four counts are available. Missing readings leave a gap. Relay does not calculate a Claude bill or confirm remote charges, applied settings or interruption. Native account ownership and safe reattachment still need a live trial.

## Propose code changes

1. In a **fresh Claude agent** thread, open **Propose code changes** under Chat or Tasks. Enter the goal and up to six project-relative paths, one per line. Select **Review files**. Relay reads regular text files from the named commit. Local edits, staging changes and untracked files are excluded. The entire request must fit in 64 KiB.
2. Inspect every file, the source revision, account and model. Relay screens common private paths and credential patterns but cannot detect every secret. **Send files to Claude** sends the goal and these exact file contents with fixed edit instructions. The agent receives no checkout, shell, project brief, role instructions or other conversations. Its response can quote code and is saved in Relay history. A review expires in five minutes.
3. Open the result in Inbox and select **Review proposed edits**. Check each original selection, replacement and resulting file. Relay rejects unknown paths, ambiguous or overlapping substitutions, and changed source branches. **Create reviewed branch** commits the reviewed changes on a separate local Git worktree under the displayed path. It leaves the project checkout untouched. Accepting the report before creating the branch closes the proposal without changing files.
4. To test the branch, select **Verify final revision**, choose a project check and inspect the command and any listed scripts before choosing **Run check**. Project scripts run with your local permissions and may require dependencies. Only run them in trusted projects. Once started, the latest check must pass on that exact branch and revision before acceptance.
5. For another iteration, accept the result or cancel the assignment and return to **Propose code changes**. You can select the previous local branch and review fresh file snapshots. Only a conversation used exclusively for code proposals can continue the workflow. Regular text assignments or sharing excerpts require a fresh agent for subsequent code proposals.

The branch stays local. Review, integrate and remove worktrees yourself. If an interruption leaves a worktree without a receipt, inspect the displayed branch before taking further action. Relay refuses to overwrite or silently remove an existing branch. The [scripted host trial](../../../test/claude-code.test.mjs) creates a real commit and runs a local npm check. The [Chromium trial](../../../test/claude-code-browser.test.mjs) uses simulated snapshots and actions to verify the separate approvals.

## Offline verification

Run with Node 22.13+ from the repository root. The fixtures use temporary homes and real process pipes and signals. No live CLI, account or network access is required.

```sh
node --test test/provider-claude.test.mjs test/claude-*.test.mjs test/teams-provider-browser.test.mjs
```

The [mixed account trial](../../../test/claude-coordinator.test.mjs) keeps simulated Codex work running while a scripted Claude client processes text. [Interruption and permission tests](../../../test/claude-boundary.test.mjs) and [restart tests](../../../test/claude-restart.test.mjs) cover retirement and replay prevention. [Availability](../../../test/claude-availability.test.mjs), [thread readiness](../../../test/mixed-thread-readiness-browser.test.mjs) and [task form checks](../../../test/task-text-only-browser.test.mjs) cover unavailable sessions and incompatible inputs.

## Isolated adapter fixture

The low-level adapter below exercises a separate safe-mode fixture with a synthetic status response. The production launcher always supplies its own credential reader and uses bare mode.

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

[Bare mode](https://code.claude.com/docs/en/headless) ignores Claude.ai and Console logins. The isolated fixture uses [safe mode](https://code.claude.com/docs/en/debug-your-config) to preserve the native authentication path while disabling user customizations. Safe mode retains ordinary tool access and permissions. Keep all explicit tool restrictions above. The adapter excludes project and local setting sources. Managed policies and some managed hooks can still apply. A private home alone cannot establish account isolation.

Use a trusted current binary and private home. The [changelog](https://code.claude.com/docs/en/changelog) records safe mode starting in 2.1.169. Missing or older version evidence fails closed. Version, tool list and permission checks occur after launch. They cannot sandbox an incompatible or untrusted executable.

## Local compatibility check

The installed native client reported Claude Code 2.1.251. Its help advertises safe mode, the empty tool set, MCP controls, session selection and stream JSON. It lists manual permission mode. The help parser accepted `default` and its alias `manual` and rejected an invalid mode. It also accepted `--max-turns 1` and explicitly rejected a nonnumeric value, even though the flag is absent from this build’s help listing. These checks used no prompt, account status lookup, login or paid turn.

That binary is too old for the opt-in launcher. The new host fixture simulates 2.1.286. A live trial must confirm the expected init version, exact canonical cwd and session UUID, `apiKeySource: "ANTHROPIC_API_KEY"` for bare mode, `permissionMode: "default"`, empty tools and MCP servers, and a one-turn result with the expected stop reason and denial list. The adapter rejects incompatible evidence and never falls back to a less restrictive invocation. Native authentication, session persistence across CLI launches and actual on-wire fields remain untested.

The [SDK message definitions](https://code.claude.com/docs/en/agent-sdk/typescript) and [usage guidance](https://code.claude.com/docs/en/agent-sdk/cost-tracking) inform the stream fixtures and accounting. Treat the expected native event shapes as assumptions until a permitted live trial confirms them.
