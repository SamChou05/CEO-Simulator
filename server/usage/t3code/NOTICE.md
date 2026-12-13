# T3 Code token accounting

The Codex breakdown and delta functions in `codex.mjs` are adapted from [CodexTurnTokenUsage.ts](https://github.com/pingdotgg/t3code/blob/da89351987ae1da2309b270e913d699550f3e9d1/apps/server/src/provider/CodexTurnTokenUsage.ts) in T3 Code. The resumed turn test follows [TurnTokenUsage.test.ts](https://github.com/pingdotgg/t3code/blob/da89351987ae1da2309b270e913d699550f3e9d1/apps/server/src/provider/TurnTokenUsage.test.ts) at the same revision.

Copyright (c) 2026 T3 Tools Inc. See the included [MIT license](LICENSE).

Relay uses plain JavaScript with validated counters and a persisted per-worker watermark. Only accepted token increments contribute to the breakdown. Resets, retries, late events and incomplete coverage retain Relay's accounting rules.
