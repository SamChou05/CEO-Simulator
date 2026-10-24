# Relay product brief

**A solo developer should be able to leave several threads working, come back, and make one informed decision that moves the project forward.**

Relay takes inspiration from T3 Code’s [project settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/project-settings.md), [thread sidebar](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) and [keyboard shortcuts](https://github.com/pingdotgg/t3code/blob/main/docs/user/keybindings.md), and from the visual workers in [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents). The office shows who owns the work. The team map shows how workers depend on each other, what they exchanged and who can see the same files. The list, quick search and inbox help a developer act across projects without reading every conversation.

## What gets priority

Start with a developer returning to several active threads. Can they identify who owns each part, follow a handoff to its receipt, see whose files overlap and resolve the decision holding up the most work? A change earns priority when it makes one of those steps clearer or faster. A failure that loses work, misreports an exchange or sends instructions to the wrong worker takes precedence.

## One feature across four threads

Start with a single agent and add teammates when work can proceed independently. For a passwordless sign-in rollout, a lead might divide responsibilities this way.

| Owner | Assignment | What releases the next step |
| --- | --- | --- |
| Backend | Define the session contract | Developer chooses an expiry policy and accepts the design |
| Frontend | Connect the sign-in form | Backend hands off the contract and relevant files |
| QA | Exercise sign-in, expiry and revocation | Both implementations are available in the test checkout |
| Lead | Review results and integration risks | The assigned workers return their findings |

Make the contract a separate prerequisite if the frontend can start before implementation finishes. Use a shared checkout for tightly coupled edits or isolated worktrees for independent changes. A handoff shares information. The developer still needs to integrate separate branches before end-to-end tests can exercise the combined result.

## Design decisions

- **Keep context deliberate.** The project brief holds shared constraints. Agent instructions define recurring responsibilities. Templates reuse acceptance criteria. Peer messages carry specific evidence, and a decision or finding links back to its source.
- **Make authority explicit.** Agents handle routine choices and ask peers for clarification. The lead can delegate within the configured team limit. The developer handles permissions, consequential decisions and requested reviews. The model still has to recognize when a choice merits escalation.
- **Keep preferences separate from execution.** Display names, pins, shortcuts, layout, drafts and templates stay in the browser. Project and agent defaults persist with the coordinator. Changing a theme or rearranging workers leaves assignments intact.
- **Record evidence.** The coordinator stores project state and new events together. Stable operation keys, a single queue owner and turn IDs guard against duplicate execution. Uncertain work requires inspection after recovery. A successful turn is the agent’s report. Verification still depends on tests and review.

## First substantial trial

Use a disposable project with a feature spanning an interface, implementation and tests. Require review on the contract. Leave the office, work in another project, then return through **Overview**.

1. Identify each owner, blocker and pending decision within one minute. Use **Cmd/Ctrl+K** to find the source of a shared finding.
2. Inspect a peer question and its answer. Return a result for revision and check that its consumer waits for acceptance.
3. Interrupt the runtime during a turn. Restart and check that completed tasks stay complete, uncertain work is visible and old approvals have expired.
4. Review changes in each checkout, integrate the intended branches and run the project’s tests.

Count manual relays, missed blockers, unnecessary escalations and duplicate starts. Target zero manual relays and duplicate starts. Use the results to prioritize better integration evidence, grouped decisions or a concise summary of changes since the last visit.

## Coordination and responsiveness baseline

Run `npm run trial:core` with Codex, Git and Playwright Chromium installed. It runs the scenarios sequentially, including two screen sizes for the browser checks, and prints JSON diagnostics. The CLI trials use disposable projects and scripted responses over loopback. The browser trial runs the production frontend against a local coordinator with simulated turns. No live model credits are needed.

One local run on December 12, 2026 recorded the following observations. Timing varies with machine load. The tests assert correct routing and outcomes without imposing timing cutoffs.

| Scenario | Observation |
| --- | --- |
| [One goal through acceptance](test/goal-review.integration.mjs) | Two delegates overlapped for 172 ms. One developer answer, zero relays, four starts and four usage charges. The lead waited for a reviewed check. The check, final attempt and acceptance referenced the same Git revision after a restart. |
| [Use prior decisions after restart](test/context-reuse.integration.mjs) | A fresh thread computed the correct export layout from a saved decision and a direct peer answer. One deferred finding, zero repeated questions, zero manual forwards and zero extra starts. Four turns made ten scripted model requests with explicit calls or eight with grouped calls and a direct answer. |
| [Ten workers across three repositories](test/workspace-capacity.integration.mjs) | Ten assignments used ten starts and ten requests. While runnable work waited, the configured capacity was full for 1,379 ms and spare capacity went unused for 1.75 ms. These are elapsed intervals across the workspace. |
| [Overview under load](test/overview-baseline.mjs) | Chromium received 20 updates per second with six active agents. Overview displayed the highest-impact blocker in 53 ms. Programmatic acceptance updated the queue in 231 ms from opening Overview. Three requests for attention became two, and exactly one downstream task started. |
| [Interaction latency](test/overview-baseline.mjs) | At 1440 × 940, 30 project switches measured 14.6 ms median and 15.3 ms at the 95th percentile. Across 30 Quick Open inputs those values were 11.5 and 12.6 ms. Timing ends at the first matching animation frame. |

The [task history trial](test/task-history.mjs) runs separately with `node --test test/task-history.mjs`. It opens an interrupted task, changes the destination and types during incoming updates with Run history and Correspondence collapsed. In the largest fixture, all 5,000 messages belong to 2,500 question and answer pairs on one task. A development build that rendered every receipt link took 62 ms to open and 116 ms to select an agent. Loading reply links when needed and showing five recent answers first brought those medians to 5 and 10 ms. Typing during an update went from 64 to 15 ms. With 80 linked pairs out of 5,000 messages the new medians were 3, 4 and 5 ms respectively.

These are three-sample medians in offline Chromium at 1280 × 810 with a production bundle. The typing measurement pools six edits per sample. They cover rendering through layout and exclude paint, transport and snapshot copying. The trial also checks the first page of receipts, the destination and the submitted draft.

With [optional answer insertion](test/move-reply-only-browser.test.mjs) available, a repeat of the 2,500-pair case measured 7 ms to open, 13 ms to select an agent and 15 ms to edit during an update. The [timed path](test/task-history.mjs) leaves the answer previews closed. Separate browser checks exercise inserting, editing and reviewing one answer.

The [mission history trial](test/mission-history.mjs) runs separately within `npm run trial:core`. It mounts the production-mode component in offline Chromium. The final case links 5,000 messages to ten stages, with a pending reply under newer traffic on the last stage. In a December 13 comparison, opening the conversation took 408 ms before paging and 33 ms with paging. The initial view went from 5,010 article buttons to 61. From the conversation toggle, Tab and Enter moved focus to the pending reply. Enter opened the exact receipt.

The same run measured 159 ms before paging and 18 ms with paging from keydown through the next animation frame when a fresh snapshot arrived during typing. This deliberately includes snapshot cloning and synchronous layout. Opening times are medians of three samples and typing times are medians of nine keys with updates. Ordinary typing is recorded separately. The timings describe a synthetic workload on one machine. They exclude network delay, physical display latency and human reading time. Many simultaneous open exchanges can still increase the number of visible rows.

The [Team Map trial](test/map-pair-history.mjs) uses two synthetic agents and 500 or 5,000 completed question and answer pairs. An older reply is waiting for a disconnected account. In offline Chromium on December 13, opening the larger pair went from 614 ms to 14 ms and a refresh while open went from 154 ms to 25 ms. The initial inspector had 44 buttons, down from 10,003. Enter opened the pending reply. Tab reached its connection settings.

These are local medians across three pages with three refreshes per page. Opening measures keydown through layout in the next animation frame. Refresh includes cloning the project, adding an unrelated event, rendering and layout. The trial checks keyboard routes and accessible labels. Screen reader use and live traffic remain untested. Open exchanges and manually expanded history still increase the number of rows.

To measure a long worker conversation, run `node --test test/thread-history.mjs`. The [offline Chromium trial](test/thread-history.mjs) opens Chat from Quick search, types a draft with and without project updates, finds an old message and checks the receipt, return position and draft. Three fresh pages per size use a production build with 2% peer messages. Timings are local medians in milliseconds through layout. They exclude display paint and live inference.

| 5,000 chat entries | Rows on open | Open | Key during update | Focus Find | First older match |
| --- | ---: | ---: | ---: | ---: | ---: |
| All entries mounted | 5,000 | 1,806 | 1,012 | 519 | 820 |
| Recent entries first | 60 | 321 | 15 | 2 | 1,011 |
| Recent entries and shared date formatters | 60 | 326 | 15 | 2 | 731 |

Find takes input immediately and expands older pages on demand to search rendered Markdown. In the second run this delayed the first match by about 190 ms. Reusing two date formatters for the open thread brought that measurement below the original baseline in a follow-up run. The time includes the query inserted on focus. The longest gap between frames was still about 384 ms. The [browser checks](test/thread-window-browser.test.mjs) also cover cancelling before history finishes loading.

Reusing unchanged rows first cut the median Find keystroke during updates from 115 to 49 ms across 5,000 entries. The first older match still took 767 ms. Relay now searches rendered text across the history and opens a page around the match. Choose **Show full chat** to expand the gaps.

The next [offline Chromium comparison](test/thread-history.mjs) timed the first visible highlight **and** its usable action from the Find shortcut. Run the default trial for the old receipt and `RELAY_THREAD_HIT=middle node --test test/thread-history.mjs` for a middle phrase spanning bold text and inline code. These are medians in milliseconds from three runs per query and build at 5,000 entries. Each run included seven Find edits during incoming updates. Both builds opened 60 rows.

| Query | First hit before → after | Longest frame gap | Find key during update |
| --- | ---: | ---: | ---: |
| Old receipt | 769 → 307 | 407 → 112 | 49 → 23 |
| Middle Markdown | 760 → 296 | 419 → 101 | 50 → 25 |

The first search still processes every loaded text field. These measurements include browser scheduling and layout. They exclude live provider time and human reading time. [Receipt checks](test/thread-messages-browser.test.mjs) cover Back after a long reply grows and after 60 then 600 new chat entries. [Keyboard tests](test/thread-window-browser.test.mjs) cover focused actions, gap controls and an open editor as the match changes.

The [paired export trial](test/context-reuse.integration.mjs) uses identical operands and acceptance checks. In one run, B sent a question while acknowledging a separate finding and C answered in a dedicated turn. This took five tool calls and four follow-up requests. The explicit path took six calls and six follow-ups. Total serialized requests fell from 496,228 to 398,247 bytes. Both scripts verified the saved policy, direct reply, one developer decision, receipt links and final page counts. Each charged four Relay turns. The scripts choose the behavior. Live model judgment remains unverified.

Before shortening the coordination instructions, the capacity trial also ran the same first assignment in a fresh direct Codex thread with the same checkout, model, reasoning and CLI policies. Serialized input took 14,928 UTF-8 bytes with Relay and 11,052 directly. Tool definitions took an additional 11,858 and 5,710 bytes respectively. Across all ten Relay turns, the developer context accounted for 27,832 of 146,322 input bytes. Scripted usage counters cannot estimate real tokens, prompt caching or cost.

The [payment recovery trial](test/repair-continuity.test.mjs) uses simulated Codex accounts, a real SQLite restart and disposable Git checkouts. A local check reproduced the wrong total of 10. The engineer went offline during an edit. After review, a second account fixed the calculation in a separate checkout. QA waited for the commit, rejected the stale check approval and started once after the same command returned 21. Five distinct turns including the interruption and continuation led to one accepted result. The original edit and main branch stayed untouched. The trial prints the revision, attempt IDs, check IDs and review ID under `relay-repair`.

A [second comparison](test/helpers/capacity-baseline.mjs) kept both threads open for the same follow-up after identical scripted replies. The second row includes history. Values are serialized UTF-8 bytes. The context and other input columns split the difference in input size. Tool schemas are separate from input.

| Request | Relay input | Direct input | Extra wrapped Relay context | Other input difference | Extra tool schemas |
| --- | ---: | ---: | ---: | ---: | ---: |
| First assignment | 14,928 | 11,052 | 3,509 | 367 | 6,148 |
| Follow-up with history | 18,377 | 11,330 | 6,681 | 366 | 6,148 |

The follow-up added 3,320 input bytes in Relay and 148 directly. The 3,172-byte difference came from the new context and its JSON wrapping. Of 1,811 decoded instruction-line bytes in the new body, 1,185 matched earlier lines exactly, excluding line breaks. Each request carried the same tool schema overhead. These counts alone cannot predict latency or billed tokens.

In a separate [offline test with one overlapping decision](test/pinned-context-cost.test.mjs), a 2,000-byte decision appeared in the recent brief and was also pinned. Keeping the exact text once under required decisions reduced serialized `turn/start` context from 7,007 to 5,002 bytes. Both receipts still identified the included version. The API1 comparison above had no pinned decisions.

The initial run exposed a second assignment edit, an occasional extra dismissal and three unnecessary archive requests. A repeat with the [check chosen up front](test/after-delegation-check-browser.test.mjs) recorded one check, one acceptance and four starts without editing the goal. In [offline Chromium](test/overview-baseline.mjs), acceptance returned directly to the queue and [Overview requested no archives](test/overview-return-browser.test.mjs). The acceptance button originally fell below the dialog after expanding downstream work. The repeat checked visibility before clicking. At 1440 × 940 both the result and acceptance stayed visible beside three downstream tasks. At phone width the Evidence shortcut moved focus to the report without accepting it.

For the human comparison, give the same developer equivalent tasks and checkouts with and without Relay. Record the first correct blocker selection and decision time, manual forwards, avoidable interruptions, revisions requested, defects found after acceptance and actual usage. The under-one-minute target applies to this human trial. The scripted run measures UI response, message delivery and evidence handling.

### Reusing decisions with the same title

The [offline memory trial](test/scoped-peer-memory.test.mjs) runs twice with a simulated transport and a real SQLite restart. Two specialists receive “Which endpoint?” on the same assignment. The developer supplies both answers. A fresh worker uses project lookup to find the endpoint, asks the production specialist for the missing timeout and combines the two pieces in a saved task result. A routine finding waits for an existing turn.

| Developer wording | Saved production endpoint | Timeout from the peer | Endpoint after an edit and withdrawal |
| --- | --- | --- | --- |
| “Use /red” and “Use /blue” | Unknown | 2,500 ms | Unknown |
| “Production uses /red” and “Staging uses /blue” | /red | 2,500 ms | /green |

Both paths used eight starts, three lookups, two developer answers and zero human forwards. The check inspects the saved result, the original revision references and the updated guidance after restart. The scripted reader only recognizes the explicit production wording. Live judgment, token cost and any reduction in real questions remain unmeasured.

### Revising an answer before delivery

The [delayed reply trial](test/reply-revision.integration.mjs) in `npm run trial:core` pauses the asking agent before the developer answers. The answer changes from 8 to 17 labels per sheet. Ten newer decisions push it outside the recent brief. A scripted response reads the decision ID and revision from the warning, retrieves the new value and computes seven sheets for 109 labels. It acknowledges the original reply ID.

The installed CLI made three starts and six local provider requests including one follow-up turn for the asker. The script performed one lookup. This checks transport, version selection and the resulting calculation. A live model’s decision to look up the change and the token cost remain unmeasured.

### Finding an older decision

Can a fresh worker use a corrected decision after restart and ask a teammate only what remains unresolved? We drew the update and unanswered-question checks from [LongMemEval](https://arxiv.org/abs/2410.10813). [Anthropic’s context engineering guide](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) motivates comparing a short brief with on-demand lookup. [Google Research’s coordination study](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/) motivates counting the cost of the full team. Relay’s results below come from local trials.

Run `npm run trial:core` for the [installed CLI comparison](test/context-reuse.integration.mjs). A recorded an export policy. The developer corrected it before restart. B used revision 2 and a new count from C to calculate the same verified result in each case. Both brief windows held ten decisions of equal total length. The scripted responses produced four starts, one peer question, no repeated questions, no human forwards and no stale use per case. A deferred finding caused no extra start.

| How B got the decision | Provider requests | Input bytes | Tool schema bytes | Full request bytes |
| --- | ---: | ---: | ---: | ---: |
| In the brief | 8 | 130,420 | 81,632 | 399,738 |
| One successful literal lookup | 9 | 147,866 | 91,836 | 450,864 |
| Reordered phrase missed, then literal lookup succeeded | 10 | 164,733 | 102,040 | 501,533 |

These are medians of three local runs. Full request bytes include input and schemas. The loopback reports synthetic usage. Actual tokens, cache effects and the queries a model would choose remain unknown.

Run `node test/lookup-pilot.mjs` for a [separate offline experiment](test/lookup-pilot.mjs). A second author wrote [14 synthetic decisions](test/helpers/lookup-corpus.mjs), each with a newer competing scope and a distractor. We scored six query styles per target, plus 14 unanswered requests. Each alternative preserves literal hits, then tries all terms on eligible misses. Paths and dotted identifiers remain literal. Only current shared decisions enter the temporary index. Each result must still pass Relay’s ID and revision checks.

| Method | Target first out of 84 | Another entry first | Target in first five | Returned record bytes across all queries |
| --- | ---: | ---: | ---: | ---: |
| Literal | 2 | 12 | 14 | 4,928 |
| Substrings | 10 | 19 | 29 | 9,017 |
| Whole words | 7 | 19 | 26 | 8,429 |
| SQLite FTS5 with Porter stemming | 18 | 20 | 36 | 11,207 |

A phrase such as “rotate signing keys” can match both production and staging. In 12 of 14 exact searches a newer, differently scoped entry came first. The target was present in all 14. Short queries naming the scope found nine targets first with stemming. Full scoped questions found none. All methods returned nothing for the 14 unanswered queries. In an additional control, every fallback matched “sign Linux releases” to instructions to sign Windows releases and archive Linux builds.

The [scoped decision trial](test/context-pin.integration.mjs) compares literal lookup with one explicit selection of a required revision. Run `node --test test/context-pin.integration.mjs` to repeat it with a local scripted endpoint. Two warehouses have different carton limits under the same decision title. The developer corrected the North limit before restarting Relay. Both versions fall outside the ten recent decisions. The builder must apply the exact North decision and use a count obtained from Stock.

One local run measured the following totals across both workers. Full request bytes include input and tool schemas. Randomized counts and request metadata can change the sizes.

| How the builder got the rule | Developer selections | Provider requests | Input + schema bytes | Full request bytes |
| --- | ---: | ---: | ---: | ---: |
| Scoped lookup | 0 | 6 | 159,547 | 300,403 |
| Scoped pin | 1 | 5 | 134,075 | 251,333 |
| One missed lookup, then a scoped lookup | 0 | 7 | 185,708 | 350,040 |
| Ambiguous lookup, then one clarification | 0 | 7 | 187,191 | 351,523 |
| Ambiguous title with the North version selected | 1 | 5 | 133,971 | 251,351 |

Each completed case used revision 2, asked Stock once, returned the correct carton count and recorded three starts. The ambiguous pin supplies the scope up front. With the North rule withdrawn before dispatch, the pinned task stopped for review with zero requests. The lookup path reached a question after two requests. Neither supplied an answer from the other warehouse. This tests delivery and accounting with scripted choices. Human time, model judgment and actual token savings remain unmeasured.

A [scripted lookup with the installed CLI](test/codex-lookup.integration.mjs) searches for a phrase at the end of an older decision. Previously the excerpt omitted the quantity at the beginning, so the script needed a separate exact read. When exactly one result is a decision and the whole text fits within 384 UTF-16 code units, one lookup now returns both the quantity and its revision. [Boundary tests](test/project-lookup.test.mjs) preserve existing behavior for findings, multiple matches and longer entries. This measures the scripted path only. Live model behavior and token cost remain unknown.

Keep production search literal. Require a correct result, explicit uncertainty when the scope is unclear, and fewer total requests or measured tokens before adopting a more complex lookup. Never infer authority from ranking.

## Efficiency per correct result

Run `npm run trial:efficiency` with the installed Codex CLI. This is part of `npm run verify`. Each path uses a fresh thread in the same disposable checkout, the same goal, model, reasoning effort, permissions and acceptance checks. The [inventory trial](test/efficiency-solo.integration.mjs) reads eight batches, ignores duplicate and voided entries and carries balances forward. The [subtotal trial](test/efficiency-delegated.integration.mjs) runs the same four goals four ways. Direct Codex and a solo Relay agent each compute both subtotals themselves. Two more scripts ask the captain to combine reports from two existing helpers. One refreshes the roster and delegates separately. The other verifies the roster supplied at dispatch and sends both independent calls together. All Relay paths expose all eight tools. The scripts choose the strategy explicitly, so they cannot measure how often a real model would delegate.

The [ten-agent trial](test/efficiency-ten.integration.mjs) pairs ten Relay threads across API, Web and QA with ten direct CLI threads. Each writes a distinct sum to disk, then uses its prior answer to compute a second file. The test checks file contents and thread history, then removes the outputs before the next pair. It runs sequentially with Relay first. Use the capacity trial for concurrency.

In a December 13 loopback run with the installed CLI, each side produced 20 correct results in 20 starts and 40 requests. Neither had retries, duplicate starts or another project’s fixture markers in the request bodies. Per correct result, Relay added **8,988 tool bytes** and **7,453 input bytes** over direct Codex. About 5,341 of the extra input bytes repeated earlier input on that thread. These are serialized JSON sizes. Fixed run order and variable call IDs can affect them. The scripted endpoint provides no usable token, cost or model latency estimate.

In a December 12 run with the scripted loopback endpoint, each path passed every acceptance check. Input and schema columns measure **serialized UTF-8 bytes** across all requests including history and tool follow-ups. The first goal is part of the session. Native and Relay tools appear in the schema column. Bytes per result divide the sum of both columns by correct results.

| Path | Correct | Starts | Requests | Input | Schemas | Bytes per result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Inventory · direct, first | 1 | 1 | 2 | 23,035 | 11,420 | 34,455 |
| Inventory · Relay, first | 1 | 1 | 2 | 28,478 | 20,408 | 48,886 |
| Inventory · direct, session | 8 | 8 | 16 | 237,801 | 91,360 | 41,145 |
| Inventory · Relay, session | 8 | 8 | 16 | 337,048 | 163,264 | 62,539 |
| Subtotals · direct, first | 1 | 1 | 1 | 11,147 | 5,710 | 16,857 |
| Subtotals · Relay solo, first | 1 | 1 | 1 | 13,854 | 10,204 | 24,058 |
| Subtotals · separate calls, first | 1 | 4 | 7 | 118,374 | 71,428 | 189,802 |
| Subtotals · grouped calls, first | 1 | 4 | 5 | 82,556 | 51,020 | 133,576 |
| Subtotals · direct, session | 4 | 4 | 4 | 46,944 | 22,840 | 17,446 |
| Subtotals · Relay solo, session | 4 | 4 | 4 | 63,760 | 40,816 | 26,144 |
| Subtotals · separate calls, session | 4 | 16 | 28 | 854,180 | 285,712 | 284,973 |
| Subtotals · grouped calls, session | 4 | 16 | 20 | 555,796 | 204,080 | 189,969 |

Both inventory paths performed eight file reads. On subtotals, direct Codex and solo Relay each used one request per goal. Both delegated paths used eight helper turns, four initial captain turns and four reviews. Reusing the roster and grouping calls reduced follow-up requests from twelve to four. Every child had its own task, receipt and usage charge. No path retried or woke extra workers. Use one agent for work this small. Compare quality and rework on substantial projects before drawing conclusions about useful delegation.

The grouped trial also checks each request against the previous input on the same thread. It counts the repeated prefix as replay and treats new items and the two JSON array brackets as fresh bytes. The report separates captain dispatch, tool follow-ups, helpers and final review. These counts measure serialized input. They cannot tell us whether the provider cached it or how many tokens were billed.

| Grouped subtotal goals | Verified results | Requests | Fresh input bytes | Replayed input bytes | Tool schema bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 | 4 | 20 | 103,408 | 452,388 | 204,080 |
| 12 | 12 | 60 | 243,665 | 3,228,806 | 612,240 |

Run `RELAY_TRIAL_GOALS=12 node --test test/efficiency-delegated.integration.mjs` for the longer session. This repeats the same four pairs of subtotals under new goal numbers on the original threads. Each review must use the active report group and link both current child attempts. Repeated instruction lines are a subset of input and can include necessary context. The trial keeps all of them.

### Optional history compaction trial

Run the [same 12 goals](test/efficiency-delegated.integration.mjs) twice with `RELAY_TRIAL_GOALS=12` and `RELAY_TRIAL_COMPACT=0`, then `RELAY_TRIAL_COMPACT=1`. The second run requests native compaction after goals 4 and 8 on all eight threads. The scripted summary keeps only the last response. The `relay-efficiency-history` diagnostic includes every request, including 16 summary calls, and separates input from schemas. Both runs checked all 48 results and the exact child attempts. The goal-only report excludes summary traffic.

| Strategy | Requests before → after | Full request bytes before → after, rounded |
| --- | ---: | ---: |
| Direct Codex | 12 → 14 | 509,000 → 581,000 |
| Relay solo | 12 → 14 | 662,000 → 698,000 |
| Separate delegation | 84 → 90 | 8,436,000 → 5,936,000 |
| Grouped delegation | 60 → 66 | 5,492,000 → 4,163,000 |

For the decision check, add `RELAY_TRIAL_DECISIONS=1` to both runs. The three Relay paths pin a new decision revision on each goal. Every Relay request for work must carry the correct revision. Direct Codex remains the plain control. Grouped traffic fell from about 5.74 MB to 4.27 MB in that pair. Totals vary with temporary paths and the roster visible when a helper starts. These are serialized bytes in a scripted experiment. Actual token usage, cache behavior and live summary quality remain unknown. Relay does not schedule automatic compaction.

### Reusing stable context

Relative to the same fixtures on `2c22c1a`, shortening repeated instructions and tool descriptions reduced inventory traffic from 79,817 to 75,291 bytes per result. [Solo context reuse](test/solo-ownership.integration.mjs) brought it to 63,787. Further [marker edits](test/active-marker.test.mjs) and tool changes brought it to 63,503. The [shorter tool descriptions](test/coordination-wording.test.mjs) reduced extra schema bytes per request from 4,976 to 4,494, down from the initial 6,148. Each inventory result took two requests, bringing the average to 62,539 bytes. The solo Relay path still used about 52% more input and schema bytes than direct Codex. An [offline routing test](test/lead-policy.test.mjs) with ten agents and ten 2,000-byte decisions measured 43,913 bytes for the full team response and 3,260 with `rosterOnly`. The smaller response retains assignments, limits and waits.

On eligible solo turns the user message already supplies the goal and the active marker identifies the assignment. Removing the second copy from the ownership list lets Codex reuse unchanged instructions from history. Cumulative input in the inventory trial dropped from 430,808 to 337,048 bytes. The [installed CLI trial](test/solo-ownership.integration.mjs) checks the current assignment, restart, explicit compaction and restoration of the full list when a teammate joins. This optimization leaves the live ownership lookup unchanged.

For a longer check, run `RELAY_TRIAL_DAYS=24 node --test test/efficiency-solo.integration.mjs` and repeat with `RELAY_TRIAL_COMPACT_AFTER=0`. The first run requests compaction on both threads after batch 12. The script summarizes only the prior closing balances. Each of the 24 answers must still pass the same checks.

| 24 batches | Requests per thread | Direct input and schemas | Relay input and schemas |
| --- | ---: | ---: | ---: |
| Uninterrupted | 48 | 1,355,884 | 2,252,379 |
| Explicit compaction | 49 | 1,208,060 | 1,831,677 |

The totals include the extra summary request. The trial also reports complete JSON request sizes, including fields outside these columns, and splits the session into windows of up to eight batches. It omits HTTP framing and response streams. The result depends on an accurate summary. Automatic compaction during a turn and preservation of more complex work remain unverified.

The [idle team comparison](test/idle-roster.integration.mjs) ran eight successive assignments on one non-lead agent with three idle teammates. Each scripted answer used the amounts in the current assignment. The control included the task ID and goal in every roster. Relay can now refer to the current task ID and initial assignment in a stable roster. All peers remain visible. The [ownership trial](test/solo-ownership.integration.mjs) checks the full team lookup, restart and explicit compaction.

| Eight correct results | Requests | First input bytes | Total input bytes | Tool schema bytes |
| --- | ---: | ---: | ---: | ---: |
| Full roster every turn | 8 | 14,389 | 206,385 | 81,632 |
| Reuse with idle peers | 8 | 14,353 | 151,126 | 81,632 |

Serialized input fell 26.8% in this trial. Most savings came after the first turn. Changes to instructions or the roster can require a fresh copy. [Scoped work, active peers and open questions](test/solo-ownership.test.mjs) retain the full assignment details.

The [brief trial](test/brief-delta.integration.mjs) compares the same installed CLI with the brief embedded in the assignment or supplied separately. Relay separates a shared brief line of at least 3,600 bytes when it fits the context limits and the project has multiple agents or the task specifies files. This comparison keeps each changing file assignment in the roster in both arms to isolate the effect of separating the brief. The script reconstructs every active prompt and verifies it against the inline version. Each path made eight requests with 81,632 bytes of tool schemas. The large brief used a 13,174-byte goals field.

| Eight assignments | Change in cumulative input bytes | Change in full request bytes |
| --- | ---: | ---: |
| One busy thread on a team of four | −396,524 | −40.3% |
| Rotate across four threads | −55,700 | −9.9% |
| Solo agent with a different file scope each turn | −396,524 | −40.9% |
| Edit the large brief every turn, scoped solo or team | +4,968 | +0.5% |
| Small brief on a team or solo, large brief on unscoped solo tasks | 0 | About 0% |

The first request with a separate brief cost about 138 extra bytes. On the solo thread, eight turns with changing file scopes produced eight copies of the brief across the cumulative request histories, down from 36. A small amount of CLI metadata varies between runs. These figures measure serialized JSON with scripted responses. A [separate calculation](test/brief-resume.integration.mjs) checks edited brief and decision values after explicit compaction and restart, then checks a fresh peer without private history. In the [partial delegation trial](test/delegation-partial.integration.mjs), a denied request alongside an accepted one produced only the accepted child’s report, with three Relay turns and four provider requests.

The [worker instructions trial](test/instructions-delta.integration.mjs) compares the same ten file-scoped assignments with the instructions inline or in a separate group. Run `node --test test/instructions-delta.integration.mjs` with the installed CLI. A local scripted responder reads the settlement fee at the end of the current instructions. Each case verifies the output and the exact file, with one start and one request per assignment.

| Cumulative requests | Inline bytes | Separate group bytes |
| --- | ---: | ---: |
| First assignment | 56,745 | 57,185 |
| Eight assignments with the same 8,488-byte instructions | 791,636 | 546,208 |
| All ten including an edit and a clear | 1,101,086 | 732,944 |

These totals include history, schemas and variable CLI metadata. The first request grew by 440 bytes. Across the first eight assignments, input fell from 522,196 to 276,768 bytes and schemas stayed at 81,632 bytes. The [split rules](test/instructions-delta.test.mjs) apply independently to each formatted line of instructions or shared brief at 3,600 UTF-8 bytes or more on a team or a file-scoped solo assignment. Relay falls back to inline text when needed to fit the existing limits. A [restart trial](test/instructions-resume.integration.mjs) checks edits, compaction, SQLite recovery, a fork and clearing. Previous wording can remain in conversation history even when it no longer applies.

### Reusing the brief during delegation

Relay can give the CLI a separate, reusable copy of a 1,536–3,599 byte shared brief on an automatically delegated assignment or when a captain collects the results. The same thread and account must have two confirmed starts with identical guidance and the surrounding instructions must change. A successful collection can keep an active copy for the next dispatch. Each turn still supplies the current text and decision versions. [Offline tests](test/brief-layout.test.mjs) check identity, part limits and fallback to inline text. [Ordinary work and Send back](test/team-brief-authority.test.mjs) stay out of this optimization.

The [installed CLI comparison](test/team-brief.integration.mjs) runs a scripted captain and two helpers. Each answer uses the current fee, pinned adjustment and both subtotals. Both paths made four starts and five provider requests per verified result. Each included 51,020 bytes of tool schemas per result. The table shows input plus schemas per correct result, rounded to the nearest byte, for one run with a 2,048-byte brief. Full requests include the other fields and variable CLI metadata.

| Goals | Guidance edits | Inline bytes per result | With reuse | Full request change |
| ---: | --- | ---: | ---: | ---: |
| 4 | None | 232,055 | 223,820 | −2.35% |
| 4 | Every third goal | 231,995 | 227,055 | −1.42% |
| 4 | Every second goal | 232,085 | 232,349 | +0.08% |
| 12 | None | 457,393 | 386,333 | −12.36% |
| 12 | Every third goal | 457,642 | 436,637 | −3.65% |
| 12 | Every second goal | 457,672 | 458,728 | +0.17% |

Changing guidance every second goal can retire a new copy before the next turn reuses it. The test limits this overhead to 0.5% of input and full request bytes. Run `RELAY_TRIAL_GOALS=12 node --test test/team-brief.integration.mjs` to repeat the longer comparison. A [separate restart trial](test/team-brief-recovery.integration.mjs) covers cold resume, compaction and changes to both decisions and guidance. The loopback reports synthetic usage. Live token cost and latency remain unknown.

### File assignments on a stable team

The [scripted CLI comparison](test/scoped-assignment.integration.mjs) changes the goal, file scope, expected result and context over eight assignments. The responder computes a refund and reports the current paths from the delivered prompt. Each path used eight requests, one per accepted answer, with 81,632 bytes of tool schemas.

| Serialized input across eight assignments | Inline assignments | Adaptive grouping |
| --- | ---: | ---: |
| Solo | 193,466 | 193,466 |
| One worker with nine idle peers | 239,798 | 196,164 |
| Same team with alternating brief and name edits | 240,522 | 240,522 |

The first input on the stable team stayed at 15,200 bytes. The second grew by 539 bytes to introduce a separate assignment. Cumulative input fell below the control on the third result and ended 18.2% lower. Solo and changing-team inputs matched their controls on every request.

Relay compares the surrounding instructions with the last confirmed submission on that worker. Only the digest is retained in memory. If the surrounding text repeats, Codex can reuse it while receiving the current assignment in a separate versioned group. [Eligibility checks](test/scoped-assignment.test.mjs) keep active peer work, unresolved questions, reviewed handoffs and retries inline. The [ownership trial](test/solo-ownership.integration.mjs) follows an edited decision through compaction and restart.

**Real tokens per correct result remain unknown.** The loopback supplies fixed synthetic usage. [Accounting tests](test/coordination-usage.test.mjs) exercise chronological provider events, including retries and helper turns. The collector deduplicates readings per account, thread and turn. Cached input is part of input and reasoning output is part of output. Missing or inconsistent coverage leaves totals unknown. Investigate unexplained increases in turns, requests or context before expanding scope. A live comparison needs independently accepted results and complete provider readings.

## Automated coordination trial

Run `node --test test/cross-project.integration.mjs` to repeat the [two-repository scenario](test/cross-project.integration.mjs). It uses a temporary Codex home, the installed Codex CLI, local Git repositories, SQLite and scripted responses from a loopback server. With Chromium installed, it also opens the real Overview interface in an offline browser and connects the review action directly to the coordinator.

| What happens | What the test verifies |
| --- | --- |
| Backend defines the session contract in API. The developer sends one excerpt and one expiry rule to Client in Web. | Private migration notes and adjacent decision text stay out of the receiving project’s model inputs. |
| The host restarts and earlier submissions are retried. | Web has one implementation task, one QA task and one shared passage. |
| The limited variant queues one more finding after review. | The first Client turn sees only the selected rule. The later finding reaches Client when Design’s reply starts a second turn. Its receipt shows received, while the rule shows acted on. The finding never starts a separate turn. |
| In the guarded variant, Web revises the brief and expiry decision before Client starts. | The host restarts. A stale confirmation starts nothing. Client receives the current guidance and selected message once after confirmation. Replaying the confirmation starts no additional turn. |
| Client asks Design about expired sessions. Design answers and Client resumes. | Both messages and the original passage reach the acted-on state without a developer forwarding the conversation. |
| The developer returns to Overview. | One review shows Client’s result and identifies downstream QA. The QA assignment remains waiting. |
| The developer accepts once. The test sends that request twice. | QA starts exactly once. The full exercise uses four distinct threads and five turns. |

A [second scripted CLI trial](test/guidance-group.integration.mjs) sends three excerpts to a paused destination. After the brief and a decision change, the developer confirms two handoffs together. The host restarts and receives the same confirmation again. Resuming the queue starts each selected task once with its own excerpt and current guidance. The third stays on hold. Across both projects the trial used five turns and five model requests, including the three source turns. [Local HTTP and Chromium](test/send-result-http.test.mjs) separately exercise stale review and a lost confirmation response.

Without Chromium, the first test reports that it approved through the coordinator directly. The trial checks routing, recovery and approval behavior. It does not measure a model’s engineering judgment or how quickly a person can find the decision. Use the substantial trial above for those questions.

## First supervised trial with live Codex

On December 12, 2026, three Codex threads worked on Relay in an isolated clone. A lead delegated task attribution for pending peer questions. The builder consulted an auditor, resumed from the answer and returned its changes. No one needed to forward the exchange. The first review missed invalid and duplicate attempt IDs and unknown task states. The operator reproduced these cases and used **Send back**. The lead corrected the implementation. The revised review survived a host restart, and the operator checked the change and accepted it from Overview.

The trial used seven turns including the revision. A separate completion handoff woke the lead in addition to its scheduled review. This prompted the explicit delivery choice for live handoffs to a waiting lead. Future trials should measure redundant starts, missed defects and time spent reviewing across several simultaneous features. A single small change cannot establish unattended reliability.
