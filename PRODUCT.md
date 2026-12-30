# Relay product brief

**Tell Relay how you work. Ask for changes as your needs evolve. Keep the work you’ve already done.**

Start with people who prepare recurring deliverables across clients, projects or teams. A consultant should be able to turn Friday notes into a client update, review it, keep it and come back next Friday without rebuilding a prompt. The same flow should work for someone organizing a volunteer group. A repository, an agent hierarchy and a model connection should all be optional for getting started.

## What gets priority

1. Make the first useful result easy. Offer a working example, a blank setup and a reviewed AI proposal. Keep the user's writing editable throughout.
2. Make the second use better. Let people change a routine or redesign the whole workspace by asking. Show where existing answers will go before applying a change. Keep earlier designs, drafts and saved records separate so someone can undo a redesign without undoing their work. Never send other clients' records along with a request.
3. Expand based on observed repetition. Watch what people copy in and out before choosing the next connection or scheduled action. Keep data sharing and external writes explicit.
4. Keep coding available as a specialist workspace. Maintain existing models, approval boundaries and recovery. Give new investment to capabilities that also help people doing everyday work.

### Repeat-use trial

Recruit five people with recurring work, including at least two roles. Have each bring two redacted examples of the same task. Watch the first setup without coaching. Measure time to an acceptable first result, corrections, and what they expect to be sent to a provider. At the next real occurrence, record whether they reopen the workspace unprompted and finish a second deliverable. Compare active time with their usual method and check for omitted facts. A proposed early signal is three independent returns out of five, with no disclosure surprises. No participant results yet.

## Coding workspace background

Relay takes inspiration from T3 Code’s [project settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/project-settings.md), [thread sidebar](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) and [keyboard shortcuts](https://github.com/pingdotgg/t3code/blob/main/docs/user/keybindings.md), and from the visual workers in [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents). The office shows who owns the work. The team map shows how workers depend on each other, what they exchanged and who can see the same files. The list, quick search and inbox help a developer act across projects without reading every conversation.

### Coding evaluation

Start with one goal in an empty checkout. Can a developer choose solo work, an independent review or a plan, then see exactly which revision passed which test before accepting the result? Measure [active developer time per correct change](#ten-task-live-comparison), including the cost of setting up and supervising teammates.

When the developer returns to several threads, can they identify the main blocker, see whose files overlap and follow a handoff to its receipt? For repeated work, can they set up a team and explain what each connection shares? A failure that loses work, misreports an exchange or sends instructions to the wrong worker takes precedence.

## Feedback from users of other agent tools

These individual reports come from indexed copies of public posts and examples selected by product teams. They help identify workflows worth testing. They don’t measure how common a preference is.

- [Audrey Sage on Orca](https://x.com/Audrey_Sage_/status/2098916083067731969) praised quick commands and asked for variables. [Theo’s T3 Code release notes](https://x.com/theo/status/2092455706582499815) highlighted improvements to skill discovery. [T3 Code’s composer](https://t3.codes/docs/composer) includes skills in its slash menu. Relay’s [Saved prompts](test/saved-prompts-browser.test.mjs) lets developers paste text under a personal slash command and optionally fill in named fields before sending.
- [Giovanni Beri](https://x.com/GiovanniBeri/status/2093441576861073767) liked [Herdr Annotate](https://x.com/plannotator/status/2093419561077154287) and wanted feedback to continue in the agent conversation. [Another user](https://x.com/VolSmile666/status/2095825478724575423) liked the tool but reported incorrect selections. Relay’s [reply annotation](test/saved-prompts-browser.test.mjs) shows the captured quote before adding it with feedback to the original chat draft.
- [Melvyn on T3 Code](https://x.com/melvynx/status/2137237123917115640) singled out drafts and [described switching between three unfinished prompts](https://x.com/melvynx/status/2137237140040003693). Relay lets a developer keep [several drafts per thread](test/composer-extras-browser.test.mjs) and find unfinished chats across projects.
- [Daniel Chamorro](https://x.com/danchamorro/status/2129039713537532215) praised Tab to accept [Orca’s suggested prompts](https://x.com/orca_build/status/2128949621175300594). Relay uses local rules to choose an editable question after a completed reply. [Offline checks](test/composer-extras-browser.test.mjs) cover Tab, dismissal, disabling suggestions and keeping agent-supplied instructions out of the editor.
- [Markus Ecker](https://x.com/mme_xyz/status/2093833032385937452) showed how his Herdr integration uses a shortcut to jump to an agent that needs attention. [Thanh Pham](https://www.nitter.cf/runsonai/reposts) described the same benefit with a Stream Deck in an indexed post. Relay’s [Next agent needing you](test/composer-extras-browser.test.mjs) cycles through matching chats, including agents with a failure and no open decision.
- [Adam on Orca](https://x.com/adamdotenv/status/2135162023763685740) liked switching between project structure and a chronological list for finding finished agents across projects. The [post](https://www.nitter.cf/adamdotenv/status/2135162023763685740) inspired Relay’s **Projects** and **Threads** switch.
- [Mimukit on T3 Code](https://x.com/mimukit/status/2130963109930230070) liked working with Claude and Codex together. A [separate post on usage](https://x.com/mimukit/status/2129822322156773446) reports settling over a thousand threads across 18 projects in 22 days. Relay’s [bulk selection](test/sidebar-threads-browser.test.mjs) is our response to that volume. The developer can review the selection and leave individual threads visible.
- [Untoshi on Herdr](https://x.com/untoshi/status/2121527123764736290) valued being able to customize an ongoing workflow. Relay remembers the sidebar order and detail field. An indexed [post by Dennie](https://wew.twstalker.com/dennie_dot_dev) praised session recovery after a laptop crash. Relay covers the narrower case of [reopening a chat or split pair on tab reload](test/sidebar-threads-browser.test.mjs). The setting only restores navigation.

- [Matt Van Horn on T3 Code](https://x.com/mvanhorn/status/2122862147554447803) valued getting work done on mobile. [Eddie Jaoude on Orca](https://x.com/eddiejaoude/status/2081468998982508750) liked hearing about work while away from his desk. Relay’s [paired phone queue](test/phone-queue-browser.test.mjs) brings checked results together and lets a notification focus a choice without fetching the report. [T3 Code](https://t3.codes/) and [Orca](https://www.onorca.dev/) published the excerpts.
- [Jason Zhou on Orca](https://x.com/jasonzhou1993/status/2076256816934392155) singled out custom commands among several features in [Orca’s collection](https://www.onorca.dev/). Relay’s [template command](test/template-command-browser.test.mjs) uses project task templates so the developer can inspect the assignee, file scope and review setting before launching work.
- [Anthony on Herdr](https://x.com/anthohad/status/2121377389666074668) liked managing helpers from one conversation and described losing track of simultaneous updates in the [archived post](https://www.teapaw.org/anthohad/status/2121377389666074668). The [Team tab](test/team-reports-browser.test.mjs) groups reports by lead assignment and keeps the lead’s draft in place.

## First goal trial

Run `npm run trial:review` to exercise the [pair and plan launches](test/first-task.integration.mjs) and the [production browser workflow](test/first-review-host.mjs). In the browser trial, a real regression test fails in a disposable checkout. A scripted builder commits a fix and a second thread receives the report. The browser runs the check, confirms that a pass leaves the review open, accepts the result and reopens the receipt after restart. The installed CLI uses scripted responses. A fake GitHub CLI checks two separate publication and merge approvals and the recorded parent commits. The [first-goal timing script](scripts/first-goal.mjs) runs a separate human exercise with scripted responses. Its automated rehearsal covered all three modes. A second scripted path fails CI on the published head. Relay sends one assignment to the original builder, runs the approved local check on the new commit, requires another acceptance and waits for an explicit merge. The push and subsequent CI status are simulated. Human timing remains open.

### Bounded live smoke test

On December 28, 2026, the [smoke test](scripts/live-smoke.mjs) passed with one signed-in Codex CLI 0.151.0 and four live turns. A builder changed only the regular fixture price. A separate conversation reviewed it. The harness accepted the checked result, supplied a simulated GitHub failure and submitted the same approval twice. The original builder corrected the weekend price in one additional turn. Relay ran the local check again and SQLite recorded the two accepted revisions. The fourth turn produced a plan in another disposable project and left it unlaunched.

The test harness supplied the local CI reproduction command, committed validated JSON changes, accepted the results and intercepted all GitHub requests. It verifies routing, fresh local testing and replay on a single account. It does not test a live remote, account switching or independent human evaluation. The four turns are separate from the matched comparison below. Run `npm run trial:live -- --live` only when authorized to use real provider quota.

### Unattended operation

The [accelerated soak](scripts/soak.mjs) killed and restarted a disposable process 100 times with a shared SQLite database and simulated provider. The 100 completed results had 200 unique starts, matching usage totals, no pending approvals and a passing database integrity check. This took 22.6 seconds on the test Mac. A day-long run is still needed to check real elapsed time, sleep and wake behavior. A clean machine, signed update and physical phone also require separate trials.

## First connection trial

Run `npm run trial:map` to exercise the [production browser and host](test/map-host.mjs) with a disposable Git repository, SQLite and the installed Codex CLI. The model responses are scripted on loopback. Count form actions and measure setup independently from running the agents. Start when the empty composer appears. Include opening **+** to reach the trio preview and stop at the saved rule.

In one local automated run, setup took eight actions and 389 ms including opening **+**, editing the note, opting into report sharing and choosing immediate delivery. After refreshing the Rules layer, the browser chose **New task for Rio**. The expanded draft identified Scout and previewed the title and note. From submission to acknowledgement took 275 ms on the local script. The recipient’s prompt included the previewed text and the final report. Rio reported 47 passing cases out of 50. Scout read the update, calculated three outstanding cases and acknowledged the exact message. The trial checked two CLI threads, three scripted requests, zero manual forwards and the same receipt after a server restart. The [extended trial](test/map-host.mjs) also finds the saved Rio → Scout rule in Quick search after restart. It checks that `connect Rio Scout` opens that rule with its original note and `connect Scout -> Rio` opens a blank review. It opens the Message flow preview, applies it, checks both Exchange cards and opens the same receipt through **Messages → Standing rule updates → Matrix**. These inspections leave the rule, receipt and request count unchanged.

These timings measure automation. A first-time human trial with live inference remains open. Ask the participant to distinguish the standing rule from actual traffic and show what Scout did.

The same command runs the [split chat trial](test/split-host.mjs). The local endpoint waits until both agents have submitted independent assignments. The browser changes widths, opens a reviewed update from Rio to Scout, sends once and inspects both receipts. Exchange shows the same saved message ID once between two drafts. The chat copies reappear on request and after closing Exchange. After a host restart, the installed CLI returns one turn in Rio’s thread and two in Scout’s, matching the saved turn IDs. All replies use scripted inference.

In the [paired mission trial](test/pair-host.mjs), the browser saved the trio’s deferred rule, opened **Build and review** on the Map and launched a two-stage plan. The local script held the builder’s reply to confirm the reviewer waited. The second assignment carried the builder’s result as a prerequisite and the automatic note as a separate message. The reviewer acknowledged its ID in the same turn. Relay restored the receipt and the pending human review after restart. The installed CLI reported one turn in each thread. Neither the note nor the result needed manual forwarding.

The [question and handoff trial](test/sequence-host.mjs) follows a two-way exchange across the production UI and installed CLI with scripted loopback inference. Rio asked Scout for the sign-in field. Scout used the question ID and stable sender address from the delivered prompt to return a handoff. Rio resumed the same assignment on its original thread and used the answer. The browser followed both directions in Sequence, opened the linked question and reply, and verified the indicated lines in Scout’s current checkout. The browser pinned those lines. After a host restart the same two receipts appeared under that assignment. The run used two CLI threads, five scripted inference requests, two attempts on the assignment and zero manual forwards. The browser checked the time between sends, used **Find pair** in Matrix and opened **Exchange**. Selecting the pin in Scout’s draft read the file once and inserted `schema.ts#L2-L3`. Filtering to Scout and swapping the chats preserved the sender and the unsent draft. Opening the reply receipt returned to the second arrow in Sequence. The request count stayed at five.

### Timed first use

Run `npm run trial:first-use` to start a disposable desktop exercise. The [timing script](scripts/first-use.mjs) uses the real coordinator and an isolated CLI with scripted responses. Setup starts at the empty Map and ends when the requested Rio → Scout rule is saved. It measures the assignment and receipt separately, checks the receipt ID and asks what saving did and which action Scout recorded. `npm run trial:first-use -- --rehearse` exercises the flow and answers automatically. The automated rehearsal passed. The one-minute first-time human goal is still open.

### Live builder and reviewer trial

On December 26, 2026, an automated browser drove the production Relay host with SQLite and a single signed-in Codex CLI 0.151.0 profile. The CLI advertised GPT-5.6 Luna. It generated real code and responses in disposable Git repositories. The browser created three agents, selected Rio → Scout, included the report and requested immediate delivery. These runs exercised the underlying coordination flow on the build from before the latest visual changes. The integrated UI was subsequently exercised with [scripted inference](test/map-host.mjs).

1. Rio implemented a searchable review queue with duplicate resolution, stable blocker ordering, accessible counts, safe text rendering and tests. The trial allowed only one turn for the whole goal. Relay held the automatic review for budget approval after Rio’s turn. The queue passed five generated Node tests and eleven independent browser checks. This run did not complete peer review.
2. A fresh fixture started from that code with a two-turn limit. Rio added a **Blocked only** checkbox that combines with search. Scout received the automatic update, independently reviewed the work, ran the tests and acknowledged the receipt. There was one assignment start, one dedicated message start, no manual forward and no third start. After restarting the host, the browser opened the same receipt from Replay. The result passed six generated Node tests and nineteen independent offline Chromium checks including input, keyboard toggling, ordering, arbitrary text and empty results.

| Live turn | Input | Cached within input | Output | Reported total |
| --- | ---: | ---: | ---: | ---: |
| Initial implementation | 194,443 | 169,754 | 4,163 | 198,606 |
| Follow-up implementation | 169,201 | 145,269 | 2,330 | 171,531 |
| Follow-up review | 58,485 | 38,377 | 382 | 58,867 |
| All three turns | 422,129 | 353,400 | 6,875 | 429,004 |

The follow-up alone used 230,398 reported tokens. Cached input is included once. No dollar charge was reported. The fixtures had a minor display issue with numbered empty states and assumed one queue per page. These observations cover one coding feature and one reviewed extension. A matched solo comparison, multiple independent accounts, first-time human timing and long-running unattended reliability remain open.

## Team Map at scale

Run [`node test/map-scale.mjs`](test/map-scale.mjs) with Playwright Chromium. Each of the 10, 20 and 40-agent fixtures includes a chain, a reviewer group and a fully connected team. The test checks that a connection still opens its latest receipt after rearranging the Map.

In one local run with 40 simulated agents, 780 pairs and 2,340 messages, the Map drew all 780 routes. It placed 382 badges without overlapping cards or other badges. The inspector listed every pair. Median route calculation took 2.6 ms. Drag input reached the DOM in 13.5 ms and zoom in 6.1 ms. Browser scheduling, machine load and geometry affect these times. They exclude provider latency. On the December 26 integrated build, the same offline fixture retained 780 routes and 382 badges, with 2.47 ms median route calculation, 12.8 ms drag input and 1.3 ms zoom input. Separately, the [Priority filter test](test/map-priority-lines-browser.test.mjs) reduced a 40-agent board from 84 visible routes to five while preserving all 84 in the list.

## One feature across four threads

Start with a single agent and add teammates when work can proceed independently. For a passwordless sign-in rollout, a lead might divide responsibilities this way.

| Owner | Assignment | What releases the next step |
| --- | --- | --- |
| Backend | Define the session contract | Developer chooses an expiry policy and accepts the design |
| Frontend | Connect the sign-in form | Backend hands off the contract and relevant files |
| QA | Exercise sign-in, expiry and revocation | Both implementations are available in the test checkout |
| Lead | Review results and integration risks | The assigned workers return their findings |

Make the contract a separate prerequisite if the frontend can start before implementation finishes. Use a shared checkout for tightly coupled edits or isolated worktrees for independent changes. A handoff shares information. Approve a [local fast-forward or reviewed merge](README.md#git-review-and-isolation) and rerun the check. The [offline payment repair](test/repair-continuity.test.mjs) interrupts the first engineer, moves work across simulated accounts and verifies the result on a divergent QA checkout after an approved text conflict resolution.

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

## Ten-task live comparison

**Proposed trial, no results yet.** Measure whether a developer can deliver more correct changes with Relay. Compare ten real engineering tasks twice each, once with direct Codex and once with Relay. Include small fixes, features spanning several files, changes requiring independent review and a repair interrupted after a write. Define the task mix and acceptance tests before starting.

1. Start each pair from separate clean copies of the same commit, with the same goal, model, reasoning effort, permissions, available tests and time limit. Use fresh threads. Allow normal Codex delegation. Alternate which tool goes first and record when the same operator sees a task twice.
2. Record the workflow chosen, active developer minutes, elapsed minutes, time to act on the main blocker, manual forwards, interruptions, helper turns, retries and token totals for the whole goal. Count setup, reading, corrections and integration as developer time. Keep waiting time separate. Include cached input once and mark unavailable prices or usage unknown.
3. Have an independent evaluator run the same acceptance tests on each final revision and check for regressions without knowing which tool produced it. Record the commit, command, result and any defects missed during review. Timeouts and abandoned attempts count as failures. Keep the effort spent on them in the totals.
4. Divide all active developer minutes for each tool by its number of independently passing changes. Compare those rates only if both tools delivered at least one correct change. Target a reduction of at least 30% with Relay, at least as many passing changes and no increase in escaped defects. Also compare elapsed time and tokens per pass. Report individual pairs and the task types that benefited. Ten pairs are an initial signal.

Use [the local comparison tool](scripts/compare.mjs) to create a record and measure each run. Choose a new private file outside your checkout.

```sh
npm run trial:compare -- --init ~/relay-trial.json
npm run trial:compare -- --time
npm run trial:compare -- --report ~/relay-trial.json
```

The timer starts in work mode. Type `wait` when you stop interacting, `work` to resume counting active time and `done` to print the two durations. Record those seconds with each run. Enter the shared starting conditions once per pair. Set `source` to `live` or `scripted`. Set `independentReview` only after the separate evaluation. Use `pass`, `fail`, `timeout` or `abandoned`. For completed tests record the full final and tested commit IDs. List any release blockers for each run and leave unknown token or cost fields null. The tool scores recorded data and never executes check commands. [Synthetic tests](test/compare.test.mjs) cover the scoring rules. No simulated run or unreviewed result can establish the target.

Record one row per run. Keep source code, credentials and private transcripts out of the report.

| Task and starting commit | Tool, mode and order | Active / elapsed min | Blocker sec / forwards / interruptions | Starts / helpers / retries | Total tokens / cost | Final commit and independent check | Pass / defects |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | |

Any duplicate dispatch, missed approval, cross-account disclosure, lost work or test attributed to the wrong revision blocks release regardless of the time saved. The [scripted request comparison](#efficiency-per-correct-result) is a regression check. It cannot measure this outcome.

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

A [scripted lookup with the installed CLI](test/codex-lookup.integration.mjs) searches for a phrase at the end of an older decision. Previously the excerpt omitted the quantity at the beginning, so the script needed a separate exact read. For a single matching decision, a decision-only search can now use the whole page allowance of 1,920 UTF-16 code units. A mixed search still allows 384 per excerpt. In the scripted label calculation, both paths returned 21 labels from revision 2. The complete decision added 884 serialized input bytes through the initial search. It saved one of three model requests when the calculation needed both ends of the rule, reducing cumulative input from 44,574 to 29,492 bytes. If the excerpt already answers the question, the extra text is overhead. [Boundary tests](test/project-lookup.test.mjs) cover competing results, longer entries, revisions and withdrawals. The [live comparison](#live-project-memory-comparison) measures the effect on two independent calculations.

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

The [scripted CLI comparison](test/scoped-assignment.integration.mjs) changes the goal, file scope, expected result and context over eight assignments. The responder computes a refund and reports the current paths from the delivered prompt. Each path used eight requests, one per accepted answer, with 81,624 bytes of tool schemas.

| Serialized input across eight assignments | Inline assignments | Adaptive grouping |
| --- | ---: | ---: |
| Solo with an empty brief | 193,466 | 176,859 |
| Solo with stable guidance | 299,378 | 220,989 |
| Solo with guidance edited every turn | 297,326 | 297,326 |
| One worker with nine idle peers | 239,798 | 196,164 |
| Same team with alternating brief and name edits | 240,522 | 240,522 |

The first input on the stable team stayed at 15,200 bytes. The second grew by 539 bytes to introduce a separate assignment. Cumulative input fell below the control on the third result and ended 18.2% lower. A solo worker saved 26.2% of serialized input with stable guidance and 8.6% with an empty brief. Cumulative savings began on the third and fourth assignments respectively. Editing the guidance or roster every turn matched the control input on every request.

Relay compares the surrounding instructions with the last confirmed submission on that worker. Only the digest is retained in memory. If the surrounding text repeats, Codex can reuse it while receiving the current assignment in a separate versioned group. [Eligibility checks](test/scoped-assignment.test.mjs) keep active peer work, unresolved questions, reviewed handoffs and retries inline. The [ownership trial](test/solo-ownership.integration.mjs) follows an edited decision through compaction and restart.

**Comparative token cost for solo versus delegated coding remains open.** The [live builder and reviewer trial](#live-builder-and-reviewer-trial) includes provider counts for one feature and its extension without a matched solo baseline. The loopback supplies fixed synthetic usage. [Accounting tests](test/coordination-usage.test.mjs) exercise chronological provider events, including retries and helper turns. The collector deduplicates readings per account, thread and turn. Cached input is part of input and reasoning output is part of output. Missing or inconsistent coverage leaves totals unknown. Investigate unexplained increases in turns, requests or context before expanding scope. A live comparison needs independently accepted results and complete provider readings.

### Live project memory comparison

The [trial](scripts/live-memory.mjs) ran on Codex CLI 0.151.0 with `gpt-5.6-luna` at low reasoning effort. Two server snapshots differed only in [project lookup](server/project-lookup.mjs) and [turn context](server/turn-context.mjs). Each case used a fresh, temporary read-only conversation. To repeat, run `node scripts/live-memory.mjs --live` on each version with the same model, effort and script. Each invocation uses up to seven live turns.

The two lookup prompts supplied a literal query and requested decisions only. Both needed a quantity near the beginning of a revised rule outside the ten most recent decisions. The earlier version made one search and two read calls per case. The updated version made one search each. Both returned five cartons and 49 backup slots. The solo worker then handled five invoices in its own thread. Each check required the current path, the matching series from the brief and the correct net amount, including a cleared refund on the fourth assignment.

| Completed live cases | Correct in each version | Earlier tokens | Updated tokens | Reduction |
| --- | ---: | ---: | ---: | ---: |
| Shipping decision | 1 | 37,351 | 18,397 | 50.7% |
| Retention decision | 1 | 37,351 | 18,379 | 50.8% |
| Five solo file assignments | 5 | 61,420 | 57,025 | 7.2% |
| Total | 7 | 136,122 | 93,801 | 31.1% |

| Provider counters | Uncached input | Cached input | Output including reasoning |
| --- | ---: | ---: | ---: |
| Earlier | 34,100 | 101,416 | 606 |
| Updated | 31,144 | 62,375 | 282 |

The solo trial used 9,659, 10,983, 12,279, 13,583 and 14,916 tokens in order before the change. With grouping, it used 9,673, 11,109, 11,590, 12,079 and 12,574. Cumulative savings began on the third assignment. In the completed comparisons, every attempt reconciled with its worker total. Cached input accounted for 39,041 of the 42,321 tokens saved. Uncached input fell 8.7%. The provider supplied no dollar charges.

The table compares complete sequences. Two earlier baseline starts stopped before the first invoice result. An interrupted run of the updated version used another 19,547 tokens on a correct first invoice, including an unexpected `relay_send` call with no teammate, before the second assignment hit a rate limit. The stopped attempts lack complete readings. We spaced out the requests and restarted in new threads. Total usage across all attempts is unknown.

These were synthetic calculations with live inference. The prompts specified the lookup type and the search terms. Repeat with naturally phrased requests, competing decisions and real coding tasks before projecting these savings to other workloads.

### Live coding and delegation comparison

The [live trial](scripts/live-coding.mjs) used Codex CLI 0.151.0, `gpt-5.6-luna` and low reasoning effort. Each run used a fresh Git repository with one [Relay module from 0d9dd94](scripts/coding-fixtures) and visible tests. The solo engineer fixed validation of sparse arrays and blank recipient IDs. A lead delegated grapheme-safe title truncation to an engineer, then reviewed the diff and ran tests in read-only mode. All implementation edits stayed in disposable repositories.

The [grader](scripts/coding-cases.mjs) reran the visible tests and applied separate held-out checks to the final source. [Offline controls](test/coding-cases.test.mjs) cover the original defects, working fixes and a partial fix that passes the visible checks but loses stored titles. Each pair used identical source, tests and task text. The compared server snapshots differed only in [turn context](server/turn-context.mjs) and [delegation guidance](server/delegation-guidance.mjs).

| Live run | Checks before / after | Calls before / after | Tokens before / after |
| --- | --- | ---: | ---: |
| Solo validation | 6 of 6 / 6 of 6 | 9 / 4 | 145,622 / 44,114 |
| Delegated title fix | 4 of 5 / 4 of 5 | 8 / 6 | 114,764 / 90,205 |
| Clarified retry | 5 of 5 / 5 of 5 | 8 / 9 | 127,435 / 143,779 |
| Clarified repeat | Ungraded / 5 of 5 | 11 observed / 8 | 142,460 partial / 118,794 |

Both first title fixes passed the two visible checks and missed one of three held-out checks. They failed to recognize some stored titles from the previous surrogate-safe cutoff. Both retries started fresh with identical clarification about preserving the previous behavior. Relay also began asking the engineer and reviewer to check each compatibility constraint against the original code. The updated retry still made two `relay_send` calls after testing. The final revision removed a conflicting instruction encouraging delegated engineers to send findings separately.

Counting the solo run, the initial failure and the first retry on each side, the two verified tasks took 25 versus 19 calls (24% fewer) and 387,821 versus 278,098 reported tokens (28.3% fewer). Uncached input fell from 64,637 to 62,276 (3.7%), cached input from 317,490 to 210,740 and output from 5,694 to 5,082. The solo baseline needed a second patch and called `relay_send` and `relay_team` after testing. It accounts for most of the change. Delegation alone took 16 versus 15 calls and 242,199 versus 233,984 tokens including the failures. Its uncached input rose from 49,887 to 50,599.

The repeat baseline stopped before independent grading with incomplete telemetry. The [run records](scripts/coding-fixtures/live-results.jsonl) include both repeats separately from the totals above. Compared with the earlier verified baseline on the identical clarified task, the final version used eight calls again. An extra review command offset one fewer acknowledgement. The only Relay call was the delegation. Reported tokens fell 6.8% from 127,435 to 118,794, while uncached input rose 4.1% from 25,196 to 26,236. Total usage across all attempts is unknown.

These are two distinct single-module jobs with evolving instructions and one completed baseline per prompt. They cannot establish typical savings or when delegation is cheaper than solo work. The [multi-file comparison](#repeated-live-delegation-trials) follows up with fixed instructions and independent checks.

Count each shell invocation, patch and Relay call once, including attempts that fail. One command can perform multiple operations. The counts exclude the harness and independent grading. Provider tokens include cached input and reasoning output. Each recorded total reconciles with attempt, worker and Codex thread totals. The provider supplied no dollar charges.

To repeat, use the same CLI, account model and effort on both versions. Copy the trial, grader and fixtures unchanged to each snapshot. Run `node scripts/live-coding.mjs --live solo`, then use `delegated` for the original task and `delegated-retry` for the clarified task. Repeat the clarified task in fresh repositories to check variation. Each solo run uses one live turn and each delegated run uses up to three. Retain unsuccessful attempts and check that the fixture hashes agree within each pair.

### Repeated live delegation trials

We ran two rounds on Codex CLI 0.151.0 with `gpt-5.6-luna` at low reasoning effort. [Receipt timing](scripts/multifile/usage.mjs) adds delivery and handling durations while preserving authorization, privacy and retry behavior. [Compact search](scripts/multifile/files.mjs) threads a display option through the search engine and excerpt formatter while preserving pagination and Unicode boundaries. Both tasks use unchanged source copies from `0d9dd94`. The [receipt](test/multifile-usage.test.mjs) and [search](test/multifile-files.test.mjs) controls show offline that the original and either one-file-only fix fail both suites.

Each [live run](scripts/live-coding.mjs) started in an isolated Git repository with a fresh Relay database. The lead assigned the task to one engineer, then independently checked the submitted diff and ran the visible tests in read-only mode. Solo runs used the same coding requirements without this lead review. Verification required both designated files to change, other files to remain intact, successful visible tests by each coding and reviewing role, and a separate grader passing both visible and held-out checks. The three-turn ceiling applies only to the trial. An unexpected follow-up stops the run before grading.

Only [turn instructions](server/turn-context.mjs) and [delegation guidance](server/delegation-guidance.mjs) differed between servers. The updated lead keeps coupled edits together and avoids duplicating the engineer’s inspection. Engineers can group edits and checks. Both sides use automatic reports for completion. The [offline tests](test/delegation-guidance.test.mjs) preserve explicit questions, replies, real acknowledgements and independent review. The instructions were fixed throughout. We reversed which delegation version ran first for each task in the second round and ran live jobs serially.

| Mode | First attempts verified | Verified after retries | Calls observed | Relay calls | Tokens observed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Earlier delegation | 2/4 | 3/4 | 61 | 13 | 885,616 partial |
| Updated delegation | 4/4 | 4/4 | 31 | 4 | 500,724 |
| Solo | 4/4 | 4/4 | 15 | 0 | 221,197 |

The earlier version tried to start a fourth turn after a reviewer sent a message on three occasions. Both initial failures received one fresh retry with unchanged requirements. The receipt retry passed. The search retry hit the same limit. These three interrupted runs account for 35 observed calls and 478,626 observed tokens. Their source changes were ungraded and their telemetry was incomplete. The totals include all 14 attempts. Exact savings including retries are unknown.

| Task and round | Earlier calls / tokens | Updated calls / tokens | Solo calls / tokens |
| --- | ---: | ---: | ---: |
| Receipt 1 | 7 / 104,046 | 7 / 105,842 | 3 / 46,123 |
| Search 1 | 8 / 108,325 partial, then 19 / 264,255 partial | 8 / 153,209 | 5 / 79,567 |
| Search 2 | 11 / 171,349 | 11 / 161,594 | 3 / 48,489 |
| Receipt 2 | 8 / 106,046 partial, then 8 / 131,595 | 5 / 80,079 | 4 / 47,018 |

Only receipt 1 and search 2 passed on the first attempt with both versions. Each version took 18 calls on those two jobs. Updated delegation used 267,436 tokens versus 275,395 (2.9% fewer). Cached input fell from 221,189 to 205,874 and output from 5,498 to 4,507. Uncached input rose from 48,708 to 57,055 (17.1%). The clearest difference was finishing within the turn limit. Each updated run made just one Relay call to assign the work.

For these small tasks, solo work used fewer calls and tokens than delegation and passed the same grader. It lacked independent lead review. Two tasks with one engineer cannot establish typical savings or the value of parallel engineering. The [four-file trials](#solo-and-parallel-coding-time) add a second engineer and allow up to two follow-ups. The separate inline-provider instruction is covered by an [offline test](test/delegation-guidance.test.mjs) and was outside the live trials.

The [run records](scripts/multifile/results.jsonl) retain attempts in execution order. Use `node scripts/multifile/report.mjs` to audit pairings and totals offline. A shell command, patch or Relay invocation counts once even if it performs several operations. Cached tokens are part of input. No dollar amounts were available.

To repeat, use the same trial script, grader, source fixtures, CLI, model and effort on each server version. Run `node scripts/live-coding.mjs --live usage-delegated` and `node scripts/live-coding.mjs --live files-delegated` on each version. Use `usage-solo` and `files-solo` on the updated server for the solo comparison. Two rounds use up to 28 live turns before retries. Compare workload hashes across modes and fixture hashes within each mode.

### Solo and parallel coding time

We compared three ways to implement the same four-file feature. **Solo** gave both parts to one engineer. **Direct parallel** gave two engineers one part each, with disjoint pairs of files in the same disposable Git checkout. **Lead-managed** added a read-only lead who assigned the work through Relay and reviewed the result. The [live runner](scripts/live-parallel.mjs) used Codex CLI 0.151.0 with `gpt-5.6-luna` at low reasoning effort and a frozen server snapshot. Each attempt started with fresh threads and an in-memory project.

- The [inbox task](scripts/parallel/inbox.mjs) added authorized receipt batches and a privacy-preserving summary with latency measurements. The two engineers owned validation and receipts, and aggregation and display. The grader ran five visible tests and four held-out tests.
- The [search task](scripts/parallel/search.mjs) added configurable result limits and compact previews. One engineer owned search and pagination. The other owned Unicode-safe excerpts and viewer reconstruction. The grader ran four visible tests and four held-out tests.

These were edits to copies of Relay modules, including the working checkout’s completion text formatter. The benchmark features stayed in the disposable repositories. [Inbox](test/parallel-inbox.test.mjs) and [search](test/parallel-search.test.mjs) controls verify offline that each engineer can pass their own checks independently and that both contributions are needed for the combined tests.

The clock starts at assignment dispatch and ends after independent grading. It includes thread startup, tools, coordination and any lead review. It excludes fixture setup, account connection, worker registration and pauses between attempts. We measured concurrent Codex turns from start and completion events, excluding the lead. This measures overlapping work windows, including waiting for tools and provider responses. The main solo and direct parallel trials had no internal delays. After rate limits interrupted lead review, we enabled a 90-second pause before review for the two second-round lead retries only. Their elapsed times include that pause.

We reversed the order of the three modes for each task in the second round. Workload hashes bind the sources, requirements and tests across modes. To verify a result, Relay must complete the expected assignments, change all four designated files, preserve tests and other sources, pass all three suites, and reconcile provider counters with worker and attempt totals. Parallel work also requires overlapping engineer turns. Lead review requires both automatic reports, an unchanged submission, diff inspection and a passing test command. Each unsuccessful job gets at most one fresh retry with unchanged requirements. Only same-task, same-round first attempts that passed on both sides enter the matched comparison.

| Verified first attempts on both sides | Solo | Direct parallel |
| --- | ---: | ---: |
| Dispatch through verification | 164.171 s | 129.026 s |
| Reported tokens | 251,773 | 550,520 |
| Uncached input | 52,807 | 84,880 |
| Cached input | 191,712 | 455,453 |
| Output including reasoning | 7,254 | 10,187 |
| Tool calls | 18 | 38 |

Across the three matched pairs, direct parallel work took 35.145 seconds less (21.4%) and used 298,747 more tokens (118.7%). Uncached input rose 60.7%. Each parallel run finished sooner. The engineers’ turns overlapped for 116.940 seconds in total. They still made 13 Relay tool calls between them, including peer messages, acknowledgements and roster checks. The solo runs had no Relay calls. The provider supplied no dollar prices.

| Feature and round | Solo seconds / tokens | Direct parallel seconds / tokens | Engineer overlap |
| --- | ---: | ---: | ---: |
| Inbox 1 | 49.555 / 86,131 | 43.044 / 138,571 | 32.808 s |
| Search 1 | 55.438 / 73,835 | 40.391 / 194,367 | 39.118 s |
| Search 2 | 59.178 / 91,807 | 45.591 / 217,582 | 45.014 s |
| Inbox 2 | 95.770 / 141,187 | Rate-limited twice | Unknown |

Solo verified all four scheduled jobs using 259.941 seconds and 392,960 tokens. Direct parallel verified three of four. The second inbox pair is excluded from both columns of the matched totals. Its two parallel attempts stopped before any tool calls after 2.051 and 2.440 seconds. No token readings were available. This was the slowest solo run, so comparing all solo time to only three completed parallel jobs would exaggerate the benefit.

The four lead-managed jobs took eight attempts. Five attempts hit provider rate limits. Three reached independent grading and failed held-out tests after passing visible checks. The first inbox attempt passed two of four held-out checks. The paced search retry passed three of four. The paced inbox retry passed two of four and threw two errors in `receiptSummary` on invalid inputs. That attempt’s `heldOutLog` preserves counts and errors from the test output because the grader stopped on an exception. No lead-managed run qualified for a speed comparison. We observed 1,043,142 tokens across the eight attempts with five incomplete readings. Exact all-attempt token use and dollar savings are unknown.

The [17 attempt records](scripts/parallel/results.jsonl) include 40 turn starts. The comparison measures how quickly agents execute predefined assignments. It excludes human planning time, waiting for space on the shared account and setup between runs. Two feature requests and three matched pairs are too few to predict typical performance.

Run `node scripts/parallel/report.mjs` for an [offline audit](scripts/parallel/report.mjs) of the [recorded runs](scripts/parallel/results.jsonl). [Negative controls](test/parallel-report.test.mjs) reject mismatched sources, timelines, counters and grades. The live command is `node scripts/live-parallel.mjs --live inbox parallel`. Choose `inbox` or `search` and one of `solo`, `parallel` or `lead`. The modes plan one, two and four live turns respectively and allow up to two extra turns for follow-ups. For the paced lead retry add `--pace-review`.

Use direct parallel work for clearly separable changes when saving elapsed time justifies the additional context. Compare more repositories and measure review findings under stable provider capacity before estimating typical savings.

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
