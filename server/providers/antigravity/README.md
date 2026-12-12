# Antigravity ACP prototype

Standalone, fixture-tested only. Relay does not import this adapter. Run `node --test test/provider-antigravity.test.mjs` to exercise the mocked pipes and process lifecycle.

## Interface

`connectAntigravity({ executable, home, cwd, accountId })` launches the supplied absolute executable with the single argument `acp`, a fixed working directory, no shell and a minimal environment. Use trusted absolute paths for the CLI, a private home and the checkout. The test seam `launch` accepts a spawn-compatible function. Only a successful [ACP v1 handshake](https://agentclientprotocol.com/protocol/v1/initialization) with the documented server name returns a client.

| Client call              | Contract                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `newSession()`           | Returns an immutable binding with `provider`, `accountId`, `cwd` and the CLI's `sessionId`.                                                                                                                          |
| `resumeSession(binding)` | Requires the same provider, routing key and checkout plus advertised [native resume](https://agentclientprotocol.com/protocol/v1/session-setup). Never loads history or starts a replacement.                        |
| `prompt(text)`           | Runs one turn at a time. Returns `{ text, stopReason, denied }` from the matching session's agent text chunks, final reason and number of permission denials. Inspect the reason before treating a turn as complete. |
| `cancel()`               | Reports whether a cancellation notification was sent. Await the [original prompt result](https://agentclientprotocol.com/protocol/v1/prompt-turn) for confirmation.                                                  |
| `close()`                | Releases the process. Uses advertised native close for an idle session. Closing mid-request aborts the connection with an unknown outcome.                                                                           |

One process handles one session. Only true entries in `client.capabilities` are supported. Authentication, account discovery, quotas, model selection, steering, history replay and approvals are outside this prototype. `accountId` is a caller-supplied label. Neither that label nor a separate HOME verifies account identity or isolation from OS keyrings. Keep credentials in the official runtime and review [Google's integration guidance](https://antigravity.google/docs/faq/) before enabling routing.

The client advertises no file, terminal or authentication capabilities and supplies no MCP servers. It selects only an unambiguous [one-time rejection](https://agentclientprotocol.com/protocol/v1/tool-calls), otherwise cancelling a matching turn. It refuses reported non-default modes. [Google documents](https://antigravity.google/docs/ide/extensions/acp/) that CLI rules can allow actions without prompting. Denying ACP requests cannot sandbox the CLI or prevent those actions.

[Stdio](https://agentclientprotocol.com/protocol/v1/transports) is limited to 1 MiB per frame, 4,096 frames and 8 MiB of input per request, 128 KiB prompt text and 1 MiB reply text. The default `timeoutMs` is 10 seconds for setup, session operations and cancellation. `promptTimeoutMs` defaults to five minutes. A silent executable fails with `unsupported_client`. Errors exclude raw CLI diagnostics. The adapter never retries a turn.
