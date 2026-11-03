# Antigravity adapter attribution

Copyright (c) 2026 T3 Tools Inc. See the [MIT license](LICENSE).

Relay adapts the following pieces of [T3 Code at fae8c11c75](https://github.com/pingdotgg/t3code/tree/fae8c11c750af4f55fb9ac06e13e780183649ca8/apps/server/src/provider) in [models.mjs](models.mjs).

- `acp/AntigravityConfig.ts` provides grouped model options and thinking-level discovery.
- `AntigravityProvider.ts` supplies the duplicate ID and label handling and per-model thinking capability pattern.
- `acp/AntigravityAcpSupport.ts` supplies explicit model binding before selecting an offered thinking level. Relay requires confirmation and only selects advertised models.
- `AntigravityProvider.test.ts` and `acp/AntigravityAcpSupport.test.ts` inform [Relay's fixtures](../../../test/gemini-models.test.mjs).

Relay runs the signed-in local CLI directly. T3 Code and its services are not dependencies.
