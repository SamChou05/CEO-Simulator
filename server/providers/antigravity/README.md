# Google profiles and Antigravity second opinions

## Lead-selected subagents

Follow [the setup and sharing controls](../../../README.md#let-a-lead-choose-subagent-models). The [login command](../../../scripts/gemini-login.mjs) creates a dedicated private CLI home for each label. On macOS the directory is under `/Users/Shared/Relay-<uid>/gemini` with owner-only access. Otherwise it is under `~/.relay/gemini`. The default host reads an owner-only `~/.relay/gemini-accounts.json`. It contains paths and labels only. Remove a profile entry and restart to disconnect it. Use the native CLI with the matching HOME to sign out.

Custom hosts including those using `RELAY_DB` can set `RELAY_GEMINI_ACCOUNTS` to a JSON array of objects containing `accountId`, `home` and `executable` as below. Use distinct private directories and names for all connections. Explicit configuration overrides the file. Use a separate profile for the receipt reviewer. Only use a trusted executable and private home. The signed-in CLI must support Google OAuth status, ACP v1 and session configuration options. Relay checks the local OAuth address before discovering and dispatching, compares it in memory and excludes it from the model picker. A CLI status check cannot prove remote identity.

The [model selector](models.mjs) adapts T3 Code's MIT-licensed [ACP handling](NOTICE.md). An [opt-in live trial](../../../scripts/live-subagents.mjs) exercised GPT-6.3 Astra and Gemini Helium Low through agy 1.6.5. Account-change checks use a [scripted CLI](../../../test/provider-antigravity-host.test.mjs). Multiple Google sign-ins, live cancellation and billing remain unverified.

## Separate receipt reviewer

Relay offers one optional, explicitly approved excerpt review on an accepted Codex receipt. Each request gets a fresh conversation and temporary empty working directory. The CLI never joins the job queue or inherits the repository. Its account, billing and usage stay separate. Relay saves the question and successful answer in the receipt. A restart interrupts an unfinished review. Check the official client's history before sending another request.

## Set up a trusted local CLI

1. Use a standalone, signed-in [Antigravity CLI with ACP](https://antigravity.google/docs/ide/extensions/acp/). A desktop launcher alone is insufficient. Choose a dedicated home owned by your user with mode `0700`, outside Git and separate from other provider homes. Use that same HOME when signing in with the CLI. Never put credentials in the profile label.
2. In that home's `.gemini/antigravity-cli/settings.json`, select request review and configure [deny rules](https://antigravity.google/docs/permissions/). Google uses the empty `agentMode` string for request review. Leave allow rules, hooks and MCP servers out of this profile.

```json
{
  "agentMode": "",
  "permissions": {
    "deny": ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"]
  }
}
```

3. Start the local server with your canonical private home and an absolute CLI path. The public label starts with a lowercase letter and can contain lowercase letters, digits, underscores or hyphens up to 40 characters.

```sh
RELAY_ANTIGRAVITY='{"accountId":"reviewer","executable":"/absolute/path/to/agy","home":"/absolute/private/home"}' npm start
```

4. In an accepted Codex result, open **Second opinion from Antigravity**. Select up to 8,000 characters, confirm the highlighted excerpt and enter a question. Review both for secrets before sending. Relay adds a fixed text-only instruction. Sending can incur charges outside Relay budgets. A reply requires a normal end of turn with no permission denial or reported tool use. Confirm sign-in with the native CLI, especially after a restart.

**Limits.** The profile identifies a local configuration. Relay cannot verify the identity behind an OS keyring or sandbox the native runtime. Only use trusted executables and profiles. The client refuses ACP permission prompts and interrupts on tool notifications. A CLI could act before notifying Relay. Use the [host test](../../../test/provider-antigravity-host.test.mjs) for a scripted subprocess and SQLite, the [browser test](../../../test/provider-antigravity-browser.test.mjs) for excerpt selection, and the [transport tests](../../../test/provider-antigravity.test.mjs) for mocked ACP pipes. Live authentication, native permission behavior, usage and cancellation remain unverified.

## Interface

`connectAntigravity({ executable, home, cwd, accountId })` launches the supplied absolute executable with the single argument `acp`, a fixed working directory, no shell and a minimal environment. Use trusted absolute paths for the CLI, a private home and an empty working directory. The test seam `launch` accepts a spawn-compatible function. Only a successful [ACP v1 handshake](https://agentclientprotocol.com/protocol/v1/initialization) with the documented server name returns a client.

| Client call              | Contract                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `newSession()`           | Returns an immutable binding with `provider`, `accountId`, `cwd` and the CLI's `sessionId`.                                                                                                                          |
| `resumeSession(binding)` | Requires the same provider, routing key and checkout plus advertised [native resume](https://agentclientprotocol.com/protocol/v1/session-setup). Never loads history or starts a replacement.                        |
| `prompt(text)`           | Runs one turn at a time. Returns `{ text, stopReason, denied }` from the matching session's agent text chunks, final reason and number of permission denials. Inspect the reason before treating a turn as complete. |
| `cancel()`               | Reports whether a cancellation notification was sent. Await the [original prompt result](https://agentclientprotocol.com/protocol/v1/prompt-turn) for confirmation.                                                  |
| `close()`                | Releases the process. Uses advertised native close for an idle session. Closing mid-request aborts the connection with an unknown outcome.                                                                           |

One process handles one session. Only true entries in `client.capabilities` are supported. Authentication, account discovery, quotas, model selection, steering, history replay and approvals are outside the adapter. `accountId` is a caller-supplied label. Neither that label nor a separate HOME verifies account identity or isolation from OS keyrings. Keep credentials in the official runtime and review [Google's integration guidance](https://antigravity.google/docs/faq/) before enabling routing.

The client advertises no file, terminal or authentication capabilities and supplies no MCP servers. It selects only an unambiguous [one-time rejection](https://agentclientprotocol.com/protocol/v1/tool-calls), otherwise cancelling a matching turn. It refuses reported non-default modes. [Google documents](https://antigravity.google/docs/ide/extensions/acp/) that CLI rules can allow actions without prompting. Denying ACP requests cannot sandbox the CLI or prevent those actions.

[Stdio](https://agentclientprotocol.com/protocol/v1/transports) is limited to 1 MiB per frame, 4,096 frames and 8 MiB of input per request, 128 KiB prompt text and 1 MiB reply text. The default `timeoutMs` is 10 seconds for setup, session operations and cancellation. `promptTimeoutMs` defaults to five minutes. A silent executable fails with `unsupported_client`. Errors exclude raw CLI diagnostics. The adapter never retries a turn.
