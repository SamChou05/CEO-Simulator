# Claude Agent SDK adapter attribution

Copyright (c) 2026 T3 Tools Inc. The [MIT license](LICENSE) accompanies these adaptations from [T3 Code](https://github.com/pingdotgg/t3code/tree/b95bc45dd65726547ecbcd17350b8723741c7b80).

- [ClaudeProvider.ts](https://github.com/pingdotgg/t3code/blob/b95bc45dd65726547ecbcd17350b8723741c7b80/apps/server/src/provider/ClaudeProvider.ts) supplies the capability probe options, including hook, MCP and IDE controls, and initialization-based account and model discovery.
- [ClaudeAdapter.ts](https://github.com/pingdotgg/t3code/blob/b95bc45dd65726547ecbcd17350b8723741c7b80/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts) informs the native executable selection, SDK query and session cleanup. Relay restricts the query to one text response and gates input on the selected profile and model.

Anthropic's SDK and CLI have their own terms. The CLI is installed separately.
