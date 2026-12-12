# Relay roadmap

**Can one developer direct ten agents across three projects and still make a good decision in under a minute?**

A solo developer should still be able to start with one prompt. See the [README](README.md) for the current product and the [project trial](PRODUCT.md#first-substantial-trial) for how we test it.

## P0 — One goal through verified review

Prioritize the amount of correct, reviewed work one person can direct across many threads. Start with the [full repair workflow](AGENT-MANAGEMENT.md#end-to-end-trial) and use the [agent management checklist](AGENT-MANAGEMENT.md) to track the evidence.

1. Give the captain one goal. Run independent assignments in parallel. Bring one consequential decision to the developer. Verify the intended Git revision and return one result with the supporting checks.
2. Prove the team uses its memory. Save a decision, restart, and have a fresh agent apply it. Ask a teammate directly about the one unresolved detail. Check that the result uses both answers and that a routine finding waits for the next turn.
3. Repeat the [ten-thread, three-project trial](test/workspace-capacity.integration.mjs). Measure time to locate and act on the main blocker, repeated questions, manual forwards, unnecessary interruptions, avoidable queue waits, duplicate starts, revision mismatches, input and project-switch latency, turn count and context size. Compare with the same task in plain Codex when feasible. Keep human timing, scripted timing and real token use separate.

Run `npm run trial:core` to reproduce the [baseline and comparison](PRODUCT.md#coordination-and-responsiveness-baseline). Treat **tokens per correct result** as a release criterion. Run `npm run trial:efficiency` for [matched solo and delegated comparisons](PRODUCT.md#efficiency-per-correct-result). Count every helper, retry and wake-up. Investigate unexplained growth before expanding scope. Include provider-reported input and output when available. Keep cached input and reasoning output within those totals. Leave unknown usage unpriced.

The [matched CLI trial](test/efficiency-delegated.integration.mjs) now covers four strategies. For four small goals, direct Codex and solo Relay each used four requests. Two helpers used 28 with separate calls and 20 when the script reused the supplied roster and grouped calls. These scripted responses cannot establish model judgment or token cost. The [24-batch comparison](PRODUCT.md#efficiency-per-correct-result) shows how repeated history grows. Prioritize avoiding unnecessary delegation and reducing that overhead. Retain permissions, exact decision versions, direct peer answers and verified results.

The [team brief trial](test/brief-delta.integration.mjs) cut serialized request traffic by about 40% over eight assignments on one busy thread with a large, stable brief. Rotating across four threads saved about 10%. Editing the brief every turn added about 0.5%. These are scripted CLI measurements. Verify actual usage per correct result before drawing conclusions about token savings.

The human target is under one minute to identify and act on the key blocker. The targets for manual forwarding, duplicate starts and incorrect revision checks are zero. Address the worst observed bottleneck first. Keep account continuity and live verification in scope. Broader provider support, new automation and unrelated visual changes follow the core workflow.

## Account continuity and provider expansion

**Goal.** Bring your own Codex, Claude Code and Google Antigravity accounts to one office, queue, inbox and Usage view. Connect several accounts from one provider or mix providers on the same team.

**First milestone — two Codex connections, fixture-tested.** Relay uses one local Codex connection by default, with a separate conversation for each agent. The opt-in `RELAY_CODEX_ACCOUNTS` setting adds named connections with separate Codex home directories. Select the owning account to [find, preview and import a conversation](README.md#work-in-a-repository).

- **Installed CLI with simulated inference.** Two Codex processes ran simultaneous turns against a scripted local endpoint. Interrupting one left the other running. After restart, each process could read only its own history. In [one shared project](test/account-project.integration.mjs), one worker sent a message and another acknowledged acting on it. A second test imported an existing conversation and continued it on the original connection.
- **Simulated accounts with identical IDs.** Steering, approvals and usage stayed on the correct account. Disconnecting one preserved the other’s work. An event from an old turn could not dismiss a pending approval.
- **Simulated scale trial.** [Ten connections shared four slots](test/account-scale.test.mjs). One dropped during an approval. Another assignment filled its slot. Ten assignments completed in eleven attempts, including the interrupted attempt and its explicit retry. The usage totals matched the saved history.
- **Host restart.** The [browser and server tests](test/account-host.mjs) use two installed CLI clients with scripted responses. One test renames a profile, restarts the server and opens the saved conversation from the map without another turn. A second stops the server mid-turn, restarts it, submits the same reassignment twice and restarts again. It verifies one assignment, two attempts and two inference requests. Only the shared context reaches the second client.
- **Mixed team setup verified offline.** [Team templates → Preview](test/teams-accounts-browser.test.mjs) supports a connection per role. After a simulated disconnect, setup created only the remaining agents. [Template tests](test/teams-accounts.test.mjs) confirmed that local account choices stay out of exports.
- **Live verification pending.** The next test uses two signed-in Codex accounts in one project. Verify routing, disconnect recovery, approval expiry and usage after restart. Claude Code and Antigravity have no live integration yet.

| Parallel work | What must pass |
| --- | --- |
| Local accounts and connections | Name two accounts, open both connections and keep their sign-ins separate. Identical thread, turn and request IDs on different connections must never mix messages or approvals. |
| Scheduling and recovery | Run independent work on available accounts. Hold affected work on disconnect. Reconcile uncertain turns before retrying. Never silently switch accounts. |
| Agent profiles and picker | Choose an account when assigning work. Keep the binding through forks, restarts and edits to project defaults. Show the actual settings on each attempt. |
| Claude Code and Antigravity | Verify each supported client independently. Detect missing or incompatible clients promptly and explain which actions are unavailable. |
| Combined Usage | Count turns once, reconcile totals after reconnect and show which account can take the next assignment. Preserve each provider’s own limits. |

The [Claude Code](server/providers/claude/INTEGRATION.md) and [Antigravity](server/providers/antigravity/README.md) prototypes run in tests only. Verify native authentication, session ownership, cancellation and permission handling before offering either as a live connection. Record fixture results and live account checks separately for each provider.

### P0 — Project memory and continuity across accounts

**A project should remember the work when an agent changes.** Today Relay stores the project brief, decisions, findings, task history and check results locally. An agent receives the relevant brief, pinned decisions, assignment and prerequisite results. The remaining work is to make these records a reliable, reviewable starting point on another account.

**Manual reassignment verified with simulated accounts.** The [restart test](test/account-continuity.test.mjs) moves an interrupted task between two threads in a shared checkout. A changed decision holds the task until confirmed. The new owner gets the accepted prerequisite result and a warning about possible side effects. An old approval cannot authorize a new request, even when native IDs collide. Each account records its own usage and incomplete measurements stay marked partial.

**Reviewed continuation notes.** [Reassignment review](README.md#move-an-assignment-between-agents) now previews assignment text and pinned decisions across accounts or checkouts. The developer can describe completed steps, remaining work and possible side effects. [Offline tests](test/move-note.test.mjs) verify a pending note survives a failed connection and never follows a different recipient. A lost submission acknowledgement leaves an [unconfirmed receipt](test/move-note-receipt-browser.test.mjs) and no automatic resend. The [installed CLI trial](test/account-host.mjs) uses scripted responses to check the recipient prompt after restart. A developer can [choose prior checks and revisions](test/move-evidence-browser.test.mjs) and must [review unconfirmed commands and file changes](test/move-outcomes-browser.test.mjs) before moving affected work. The [shared brief preview](test/move-brief-browser.test.mjs) shows the current decision versions and flags changed requirements. [Offline previews](test/move-reports-browser.test.mjs) show the current prerequisite excerpts. On a failed or interrupted assignment, [Reassign](test/move-pick-browser.test.mjs) lets the developer omit individual excerpts from the first receiving attempt. Confirming the full outgoing context at dispatch, checking effects outside recorded actions and automatic routing remain open.

**Worktree comparison verified offline.** [Disposable Git worktrees](test/move-checkout.test.mjs) confirmed that Relay can distinguish an interrupted attempt’s final commit from later work on the same branch. [History tests](test/move-checkout-history.test.mjs) cover incomplete ancestry. A [local check with simulated turns](test/checks-coordinator.test.mjs) held a reassigned task for fresh approval in its new checkout even at the same revision. Comparison is advisory until a missing commit is selected in Reassign. [Read-only inspection](test/move-inspection.test.mjs) compares reviewed paths. With [installed Codex and scripted responses](test/move-commit.integration.mjs), a held task started once after the exact commit reached the receiving checkout. A [two-profile Chromium trial](test/account-host.mjs) with installed clients and scripted responses confirmed the reviewed source revision and a missing commit requirement survived restart. An [outdated recheck](test/move-combined.test.mjs) after an agent edit was rejected in simulation. Equivalent patches and live two-account testing remain open.

[Profile changes](test/move-draft-refresh-browser.test.mjs) invalidate confirmations while allowing the developer to review typed text again for the same agent. [Commit removal](test/move-waiver-browser.test.mjs) requires fresh consent after a recipient change. [One combined trial](test/move-combined.test.mjs) used disposable worktrees, SQLite restart and simulated turns. Stale selections failed. Integrating the required commit released one prompt with the selected evidence and no private command or instruction.

1. **Keep one task record.** Record completed steps, accepted results and source links, the decision revisions used, check results, checkout and Git revision, uncertain side effects and remaining steps. Keep the original evidence accessible after a restart. Let the developer inspect and correct the shared summary. Leave private conversation history and unrelated notes on the original thread.
2. **Route new work within project permissions.** Let the developer approve a set of accounts for each project and restrict particular tasks. The captain may propose a new assignment on an eligible account, explain the choice and hold work when no suitable account is available. Keep the current explicit choice as the default. Respect each provider’s quota and authority.
3. **Review before continuing an interrupted task.** Reconcile the original attempt first. Show completed and uncertain actions, the original revision and what the proposed recipient can see in its checkout. Require a decision on unresolved side effects. Continue in a linked conversation on the approved account with the same task ID and a new attempt ID. Verify the destination checkout, repeat any required checks and obtain fresh permissions. Never replay a command or transfer a prior approval automatically.
4. **Reconcile usage.** [Simulated profiles](test/usage-task-accounts.test.mjs) show attempts grouped under one task with colliding native IDs, unrelated message turns and partial readings. Compare the same task with two signed-in accounts and confirm both provider quota reports separately.

**Acceptance test.** Agent A records a decision, finishes a step and passes its required check, then goes offline. Restart Relay. From Inbox, inspect the prior attempt and continue on eligible agent B without retyping the goal. B receives the decision, accepted result and remaining step, confirms the checkout and completes the task once. Usage shows both attempts under that task. Repeat with a stale commit, a pending permission and a missing account. Each must stop for the correct reason without repeating a side effect, sharing a private transcript or carrying an approval across accounts.

### P0 — Project roles and reasoning limits

Give each project its own tiers for the captain, specialists, workers and custom roles. Let the developer set a default model and effort, permitted reasoning levels, an optional account for new agents and Fast mode when the provider confirms support. Show which values an agent inherits and which it overrides. Keep existing conversations on their original accounts and apply changes to future turns.

**Project defaults verified offline.** [Role effort policy](README.md#set-reasoning-effort-by-role) gives the lead the highest recognized level on its model. Other agents use Medium or High. Each role can inherit a model or set a default, with an override per agent. [Dispatch tests](test/role-policy-dispatch.test.mjs) cover independent projects, account-specific limits, changes during binding, dedicated messages and running turns. [Profile tests](test/role-policy-resolver.test.mjs) cover imports, templates and delegation with synthetic catalogs. [Simulated account refreshes](test/role-policy-refresh-race.test.mjs) verify that failed, superseded and disconnected clients cannot restore stale reasoning support. Custom tiers, role account preferences, Fast support and live provider verification remain open.

**Recovery through Inbox.** A [held assignment or message](test/effort-issue-coordinator.test.mjs) raises one request per affected agent. [Mission progress and Overview](test/effort-hold-routing.test.mjs) link affected stages to the same request. With the [installed CLI and scripted responses](test/account-host.mjs), an assignment held across a server restart began once on its original profile after the user disabled the policy from Inbox.

### Next verification steps

1. **Prove identity on two signed-in profiles.** Use a disposable repository and a fresh Relay database. Privately confirm both identities in their native clients. Assign each profile a different reply-only task in the same project. Verify one attempt per profile in Usage and reopen both conversations after a restart without starting another turn. Then test a single shared-project handoff, approval expiry and quota attribution after reconnect. Record the result without saving account details. Two local labels alone cannot establish separate billing identities.
2. **Validate a routing recommendation.** The [mission preview](test/mission-account-readiness-browser.test.mjs) lists the selected owners, accounts, models and reasoning support. The [offline recommendation tests](test/account-recommendations-browser.test.mjs) exercise approved alternatives and disconnected profiles. [Draft pins](test/mission-account-pins-browser.test.mjs) now persist across previews. Next, verify provider authority and current capacity at dispatch and enforce any explicit task limits. Keep account changes explicit.
3. **Measure how much the developer has to relay.** Repeat the trial below. From the map, follow one delegated assignment through the message, reply, changed files and final review. Count every point where the developer must copy a result or open an unrelated thread.

### See who is doing the work

Keep the agent’s name, role and avatar stable. In Office, Team Map, List and the thread header, show the provider, account nickname, model, reasoning level and speed. Pair a small provider symbol with text and a lightning bolt with **Fast**. Reserve status colors for work state. Show only supported controls and label unknown settings when a provider cannot confirm them.

Show the settings used for the current turn separately from changes queued for the next one. Preserve the actual settings on completed attempts. Start with Codex and extend the same controls as each provider is verified.

### Connect accounts and keep work moving

1. Let a developer connect, name, reconnect and remove multiple accounts from the same provider. Use each provider’s own sign-in flow. Keep credentials out of Relay projects, templates, logs and exports. Verify that concurrent sessions stay isolated before enabling them for a provider.
2. Set a project default, pin an agent to one account or let the captain choose among accounts approved for that project and task. Match new work to the required model, tools, permissions and available capacity. Show the selected account and the reason for the choice.
3. Keep conversations tied to their provider and account across restarts. If an account goes offline, continue independent work. For a permitted transfer, start a linked thread with the goal, accepted decisions, checkout revision and remaining steps. Preserve the original history, check uncertain actions before retrying and request fresh permissions at the destination.
4. Give the whole team one Usage view. Lead with how many agents can take work now and which tasks are waiting. Count each task and turn once. Sum reported tokens and costs where units match, label partial totals and let the developer inspect usage by provider, account, model and agent.
5. Show each account’s reported quota, reset time and last refresh. Count shared allowances once and keep unrelated quota windows separate. Mark missing data as unknown. Respect provider limits and billing boundaries. When a limit is reached, show when affected work can resume and any supported options for continuing.

**Provider checks** — Validate sign-in, simultaneous sessions, resume, interruption, approval routing and usage reporting with the [Codex app server](https://developers.openai.com/codex/app-server/), [unmodified Claude Code CLI](https://code.claude.com/docs/en/legal-and-compliance) and [Antigravity’s Agent Client Protocol](https://antigravity.google/docs/ide/extensions/acp/). Check [OpenAI’s usage terms](https://openai.com/policies/terms-of-use/) and [Google’s integration guidance](https://antigravity.google/docs/faq/) before enabling automated routing. Surface any unsupported combination before launch.

**Preview a handoff.** Before work crosses an account or provider boundary, show the recipient, destination account and exact context that would travel. Allow individual files or notes to be omitted. Keep a receipt linking the original assignment and the new thread.

**Scale test** — Run the same mission with different account combinations. Try ten Codex accounts, then a mix of five Codex accounts, two Antigravity accounts and one Claude Code account. Support other combinations as well. Identify a fast agent and its account without opening a chat. Disconnect one account and verify independent work continues. Restart Relay and reconnect the account. Each thread resumes under its original account, usage reconciles and no assignment or approval is duplicated.

## Next priorities alongside P0

### Read the team at a glance

The following behaviors have offline browser coverage. Codex CLI 0.151.0 did not report the effective service tier in the turn response or start event during the local contract check. Keep Fast hidden until a provider confirms it for that turn.

**Ten-second trial.** Starting in a busy project, identify the assignment, the two agents exchanging a message and the agent using high reasoning effort without opening a conversation. Open the delivery receipt, then visit Overview and return to the same project view in one click.

1. **Return from Overview.** Keep “Back to [project] · Map / Office / List” visible with the sidebar collapsed. Remember the actual project and view. If the project was removed, offer a valid destination.
2. **Lead with the assignment.** Use the current task as the main label on desks and map cards, or the role when idle. Keep the short name visible for identity across assignments and provide a way to read long titles.
3. **Show real exchanges.** Trace a verified exchange from sender to receiver and open its receipt on click. Keep idle, queued, blocked and historical connections still. Suppress motion on stale data and respect reduced motion. Changing views must never replay traffic.
4. **Recognize the model.** Give each model family a consistent avatar accent. Show the model and reasoning effort separately from work status, using the running turn when active. Show next-turn changes separately. Display Fast only when the provider confirms it. Never infer settings or capability from response time.

**Next usability trial.** After playing the Orbit sample, ask a first-time user to identify the sender, the receiving agent and the separate blocked task, then open the original receipt. Record whether they can distinguish playback from live activity.

### Project trials

| Priority | Available today | Next proof |
| --- | --- | --- |
| Real project onboarding | Start with one prompt or find existing Codex conversations for this checkout. Previewing starts no turn. Relay rechecks ownership and thread identity when you confirm an import. | Take an imported conversation through its first reviewed assignment in a working repository. Check that unrelated conversations stay untouched. |
| Visual coordination | Office and List show live activity. Team Map traces managed agents, assignments, delegation, message receipts and shared files. Search by agent or account to inspect its connections. | With ten agents across three projects, identify the critical wait, the responsible agent, who has capacity and which agents share files in under a minute. Open the supporting receipt directly. |
| Mission capacity preview | **What if?** estimates first turns using worker rotation, account availability, dependencies and file scopes. It accounts for [pending reviews and shared turn limits](test/mission-forecast-coordinator.test.mjs) on earlier work. | Compare predicted and actual starts on a busy project. Change a review or budget between preview and launch and verify that the scheduler explains any difference. The preview itself must consume no turns or change settings. |
| Checkout boundaries | New worktrees start at committed HEAD. Forks share their source checkout. Verified commits and named checks can gate dependent work. | Try a reviewed move with a partially integrated change, then verify the receiving agent identifies the remaining work without a manual recap. |

### A trial that exercises all four priorities

Open an existing repository and import the lead’s conversation after checking the preview. Give the lead the goal “Add passwordless sign-in to the web and mobile apps.” Preview the plan with four concurrent agents and require approval for changes to the public API. Launch the mission and close the tab.

When you return, the team map shows which agents are waiting on one decision.

> **Should existing login links expire after 15 minutes?**
>
> The backend agent recommends keeping the current lifetime for existing links. Changing it now breaks emails already sent. Web and mobile are waiting on the contract. QA can keep preparing fixtures.
>
> **Keep existing links valid** · **Change the policy** · **Ask for evidence**

You inspect the relevant test, answer once, and both clients receive the same versioned contract. QA starts integration tests only when its checkout contains both implementations. The lead returns a working preview, test results, a reviewable diff and any remaining risks. Each claim links to its source.

## What has shipped

| Area | Current capabilities |
| --- | --- |
| Interrupted tool requests | [Simulated transports](test/request-lifetime.test.mjs) retire buffered tool calls before a late start confirmation. [Two simulated profiles](test/delegation-delivery.test.mjs) verify that a cancelled request cannot start a helper and a committed assignment survives a lost reply without a duplicate turn. |
| Delegation and routing | Leads can use the current roster or [refresh just the routing information](test/codex-delegate-deps.integration.mjs). [Scripted parallel calls](test/efficiency-delegated.integration.mjs) verify both child assignments and their receipts. If one call is denied, [only the accepted helper starts](test/delegation-partial.integration.mjs). [Offline checks](test/lead-policy.test.mjs) cover changed recipients, limits and ambiguous findings. |
| Handoff history | [Saved versions](test/move-brief-at-move.test.mjs) on a continuation note can be [compared with dispatch](test/move-brief-audit-browser.test.mjs). The [scripted CLI trial](test/codex-omit-results.integration.mjs) confirms the recipient receives current guidance without the earlier text or receipt IDs. |
| Result review | [Offline Chromium](test/overview-baseline.mjs) verifies side-by-side impact and evidence at desktop width, a phone shortcut to the report and one downstream start after acceptance. |
| Solo context reuse | [Ordinary solo tasks](test/solo-ownership.test.mjs) keep the full assignment in the user message and avoid repeating it in the roster. [Installed CLI with scripted responses](test/solo-ownership.integration.mjs) covers restart, explicit compaction and adding a teammate. |
| Team brief reuse | [Scripted CLI checks](test/brief-delta.integration.mjs) verify independent brief and assignment changes, interrupted attempts and required decisions. A [cold restart and fresh teammate](test/brief-resume.integration.mjs) use the edited brief after explicit compaction. |
| Efficiency checks | [Solo inventory](test/efficiency-solo.integration.mjs) and [delegated reconciliation](test/efficiency-delegated.integration.mjs) compare the installed CLI with scripted responses. [Usage fixtures](test/coordination-usage.test.mjs) cover duplicate, incomplete and cross-account readings. [Instruction and schema tests](test/coordination-wording.test.mjs) track repeated bytes. |
| Delegated evidence | [Submitted sources](test/delegated-reports.test.mjs) bind child attempts to a confirmed parent turn. [Offline receipt navigation](test/delegated-evidence-browser.test.mjs) opens the recorded check with no new work. [Payment recovery](test/repair-continuity.test.mjs) verifies the earlier interruption and QA revision in the accepted receipt. |
| Required decisions | Relay [sends each pinned recent revision once](test/pinned-context-cost.test.mjs), keeping the full [preview](test/move-brief-browser.test.mjs) and [dispatch history](test/brief-dispatch-browser.test.mjs). A simulated turn with a 2,000-byte decision used 2,005 fewer bytes of serialized context. |
| Verified delegation | A [new lead task](test/after-delegation-check-browser.test.mjs) can require a fresh check before review. The [coordinator simulation](test/after-delegation-check.test.mjs) holds the lead through reports, handoffs and restarts. The [dependency path](test/task-path.test.mjs) shows when the check can run. A [successful acceptance](test/overview-review-close-browser.test.mjs) returns to the queue when the same review is still open. |
| Payment repair after disconnect | The [offline repair trial](test/repair-continuity.test.mjs) uses simulated accounts, a SQLite restart and a real failing check. One reviewed reassignment, a manual Git integration and a passing check on the new revision release QA once. Live accounts and repeat-event drafts remain open. |
| Core coordination trials | The installed CLI and scripted responses cover [one goal through acceptance](test/goal-review.integration.mjs), [peer answers after restart](test/context-reuse.integration.mjs) and [ten workers with a direct comparison](test/workspace-capacity.integration.mjs). [Offline Chromium](test/overview-baseline.mjs) times the decision path and interactions during updates. [Overview](test/overview-return-browser.test.mjs) opens without full project history reads. Activity still reads the archive. |
| Codex connections | [Select a profile per team role](test/teams-accounts-browser.test.mjs), import a conversation on its original profile and inspect usage by account. Simulated profiles passed [disconnect and recovery testing](test/account-scale.test.mjs). Verification with two live subscriptions remains open. |
| Account recovery | [Overview](test/overview-account-waits.test.mjs) flags the next task or message waiting for an account. [Connection settings](test/connection-health-browser.test.mjs) identifies affected projects and agents. [Offline Chromium](test/connection-navigation-browser.test.mjs) verified that opening the thread and assigning work respect project identity. [Model hints](test/model-truth-browser.test.mjs) require a confirmed profile and catalog for the next turn. |
| Mission preview | [Check account availability per stage](test/mission-account-capacity.test.mjs), [compare model and reasoning support](test/mission-account-readiness-browser.test.mjs) and [estimate first turns](test/mission-forecast-coordinator.test.mjs) with current queues and limits. [Rank profiles](test/account-recommendations.test.mjs) for advisory comparisons with role settings and [recent quota checks](test/account-recommendations-quota.test.mjs). A disconnect invalidates old readings. [Lead and worker preferences](test/account-recommendations-browser.test.mjs) apply only to eligible suggestions. [Queue evidence](test/mission-agent-availability.test.mjs) distinguishes a compatible profile from an available agent. [Local draft pins](test/mission-account-pins-browser.test.mjs) hide alternatives for a stage across reloads and stay out of portable workflows. The preview leaves the queue unchanged. |
| Tasks across accounts | [Compare original owners, profiles and recorded usage per attempt](test/usage-task-accounts-browser.test.mjs) without adding those totals to project budgets again. |
| Role effort policy | [Preview model inheritance and effort by agent](test/role-effort-browser.test.mjs), [save the policy across restarts](test/role-policy-defaults.test.mjs) and review holds in [Inbox](test/effort-issue-browser.test.mjs), [tasks and threads](test/thread-effort-policy-browser.test.mjs) or the [mission forecast](test/mission-policy-hold.test.mjs). [Delegate previews](test/mission-owner-effort-browser.test.mjs) and [scheduled reviews](test/scheduled-review-browser.test.mjs) identify holds before launch. |
| Specialist review | [Review one suggested specialist](test/specialist-review-browser.test.mjs) or [choose an existing agent](test/specialist-trial.test.mjs) for a proposed stage. [Offline retries](test/specialist-create.test.mjs) create one non-lead agent. [A delayed response](test/specialist-race.test.mjs) preserves a newer stage owner. The [installed CLI with scripted responses](test/codex-planning.integration.mjs) ran only the approved stage after launch. |
| Reviewed project guidance | [Workers can suggest a rule with a finding](test/worker-guidance.test.mjs). [Project brief](test/finding-guidance-browser.test.mjs) cycles through pending suggestions and previews a new decision or correction. [Versioned approvals](test/finding-guidance.test.mjs) preserve earlier receipts and flag affected assignments. The [installed CLI with scripted responses](test/codex-guidance.integration.mjs) kept pending and declined wording out of a second agent’s context, team summary and searches. [Fork checks](test/codex-guidance-fork.integration.mjs) allow a reply before the suggestion while preventing copies of its tool arguments. |
| Mission conversation | [Follow stage owners, waits, handoffs, exchanges and delegated reports](test/mission-conversation-browser.test.mjs) in Progress. [Ask one agent by ID](test/mission-question-browser.test.mjs) and follow its answer from Team Map or the mission. [Drafts survive reload](test/mission-question-draft-browser.test.mjs). The [installed CLI with scripted responses](test/mission-question.integration.mjs) confirmed one answer on the chosen thread. [Offline browser tests](test/held-delivery-browser.test.mjs) follow a held delivery through Quick Open, both threads and Map, including recovery without losing the prior receipt. [Two scripted profiles](test/account-host.mjs) verified the same receipt in Map after reload. Reading starts no turn. |
| Stalled handoffs | When unanswered peer questions hold up every remaining stage, [Progress links to the existing Inbox requests](test/mission-stalled-handoff.test.mjs). Offline tests cover approvals, capacity, restarts and clearing on reply. |
| Orbit demo | [Play the sample handoff from Fern to Nova](test/office-first-visit.test.mjs) or open the original receipt directly with reduced motion. Playback leaves the blocked connection still, creates no turn and never replays on navigation. |
| Team Map | [Trace assignments, delegation, messages and shared checkouts](README.md#see-how-agents-work-together). Inspect [confirmed exchanges](test/team-map-browser.test.mjs), distinguish [active and next-turn settings](test/map-account-browser.test.mjs) and [return from Overview](test/overview-return-browser.test.mjs) to the last project view. |
| Prerequisite sharing | [Browser selection](test/move-pick-browser.test.mjs) and [offline dispatch](test/move-omit-results.test.mjs) preserve dependency and code gates, original source numbers and one-attempt receipts. An [installed CLI trial with scripted inference](test/codex-omit-results.integration.mjs) interrupted a turn, repeated the same reassignment and verified a single receiving turn with the selected excerpt absent. |
| Manual reassignment | [Review the agents](test/move-review-browser.test.mjs), [assignment and pinned decisions](test/move-contents-browser.test.mjs) before changing accounts or checkouts. Add an optional [continuation note](test/move-note-browser.test.mjs) for interrupted or failed work. [Simulated restart coverage](test/account-continuity.test.mjs) verifies separate approvals and usage in a shared checkout. [Attach evidence](test/move-evidence.test.mjs) and [review unconfirmed actions](test/move-outcomes.test.mjs) before moving. Files stay in place. |
| Compare checkouts | [Inspect both worktrees](test/move-checkout-browser.test.mjs) before moving interrupted or failed work. See local edits and whether the destination includes the recorded and current source commits. [Require a missing commit and a fresh check](test/checks-coordinator.test.mjs) in the destination. [Office, List and Missions](test/move-code-wait-browser.test.mjs) show the wait on the receiving agent and link cancelled code dependencies to the prerequisite editor. Inspecting starts no turn. |
| Coordination | Atomic mission launch, delegation, versioned decisions, reviewed results, verified commit prerequisites and successful checks tied to a revision. |
| Attention and recovery | Catch-up, snoozing, downstream impact, steering, editable queues, one reviewed answer for matching questions and exact Codex turn lookup for uncertain dispatches. |
| Review evidence | [Review the outcome, report and attempt together](test/result-evidence-browser.test.mjs). Inspect commit changes, local edits, starting checks, command output and [browser-local Preview evidence](test/preview-review.test.mjs). [Revision feedback](test/revision-receipt.test.mjs) survives retries and restarts. |
| Reuse | Role and team presets, visual workflows, team and workflow JSON import and export, scheduled workflow reviews, and manual mission preparation from a GitHub issue or pull request. |
| Development | Reviewed project actions, shell sessions while the host runs, file excerpts, branch and run comparisons, line comments, manually refreshed GitHub tracking, preview annotations and manual retests. |
| Capacity and usage | Concurrency limits, assignment and mission turn budgets, near-limit warnings, elapsed time, reported tokens and on-demand Codex quota windows. |
| Handoffs | [Preview the shared context](test/move-brief-browser.test.mjs), [select historical evidence](test/move-evidence-browser.test.mjs) and [require a receiving commit](test/move-commit.integration.mjs). Peer exchanges, Markdown mission summaries and selected results shared with another local project. Integration of separate branches remains a developer action. |

## Regression coverage

Repeat these scenarios when changes touch the corresponding behavior. Extend them to each supported account and provider where applicable.

| Area | What to test | Passing result |
| --- | --- | --- |
| Protect unsent work | Launch a mission in one tab, then edit the same draft in another before confirmation arrives. | The submitted version runs once. The newer draft survives reload and can be launched separately. |
| Show accurate settings | Change the project model during a turn. Choose a model that lacks the agent’s saved reasoning level. | The current turn and its history keep the settings sent at launch. The next turn shows the supported fallback and explains the change. |
| Check GitHub from the workspace | Request the issue list and open an issue through the coordinator with Codex offline. Repeat without a GitHub origin. | The configured project shows the issue details. The second project explains how to set up the missing origin. |
| Preserve review evidence | Return an attempt for revision, edit the feedback, restart and accept the revised result. | The latest feedback survives. Each attempt keeps its own result and evidence. The acceptance receipt points to the reviewed attempt, observed revision and decision versions. |
| Verify a handoff | Accept a backend contract, restart, then integrate the backend change into QA’s checkout and run the required check. | Frontend can use the accepted contract immediately. QA waits for the required commit and successful check in its checkout, then starts once. A stale check cannot release it. |
| Recheck a decision | Revise an accepted decision required by a lead, its automatic delegate and a mission stage. | Affected work flags the changed version for review. The old approval cannot authorize the new version. |
| Group questions safely | Snooze routine updates, answer two matching questions together and inspect a separate permission request and review. | The developer confirms recipients. Both agents receive the answer once. The permission request and review remain visible and require separate action. |
| Recover uncertain work | Disconnect during dispatch, reconnect and inspect the recorded turn. | A known turn reconciles once. Unresolved work stays visible for inspection without an automatic duplicate. |
| Preview and launch | Change a proposed limit, then occupy a slot before launch. | Preview leaves settings and the queue alone. Dispatch rechecks actual capacity, owners and prerequisites. |
| Reuse a workflow | Import a template, schedule a review, restart and approve a run with a turn limit. | The scheduled review waits for approval. The run starts once, pauses at its limit and identifies the unfinished steps. |

See the [scheduler](server/coordinator.mjs), [checkout verification](server/handoffs.mjs) and [handoff restart tests](test/handoffs.test.mjs) for the distinction between a reported result and code present in the receiving checkout.

## Further goals

- **Richer context and fewer interruptions.** Preview file ranges, diff comments, screenshots, terminal excerpts and specific replies together before sending. Bundle routine findings for the next turn. Escalate repeated exchanges that make no progress with one clear decision.
- **Repeatable project setup.** Coordinate setup, development, checks and cleanup per checkout. Keep ports and logs separate, show commands before approval and support private local overrides.
- **Workflow automation.** Support opt-in unattended schedules and issue or webhook triggers under explicit project policy. Deduplicate events and resume at the first unfinished step after a restart. Show cost estimates separately from measured usage.
- **Verified repairs.** Route a failed check, review comment, conflict or base-branch change to its owner once. Bound repair attempts, rerun the same reproduction and compare screenshots, patches and check results. Keep publishing and merging under explicit control.
- **Integration evidence.** Explore verification of equivalent patches after a rebase or cherry-pick. Preserve the original evidence and require a fresh check in the receiving checkout. Never overwrite edits or merge to satisfy a dependency automatically.
- **Multi-repository goals and remote workers.** Coordinate one mission across repositories and hosts with explicit permissions at each destination. Give a remote reviewer only the selected contract, patch and source links. Support phone notifications, evidence review, decisions and pause controls with an audit trail.

## T3 Code design references

These examples inform both existing features and future work.

| Area | T3 Code reference | Design goal for Relay |
| --- | --- | --- |
| Review | [Turn and branch diffs, file editor and inline comments](https://t3.codes/docs/diffs) | Connect each review thread to the owning task, revision and evidence. |
| Chat | [Queue or steer, attachments, thread references and persistent goals](https://t3.codes/docs/composer) | Choose when a worker receives input and which context travels with it. |
| Organization | [Snooze, settle, side chats and beta thread groups](https://t3.codes/docs/thread-sidebar) | Let an entire goal return to attention when a decision matters. |
| Execution | [Project actions](https://t3.codes/docs/t3-json) and [persistent terminals](https://t3.codes/docs/terminal) | Run checks in the right checkout and preserve results as evidence. |
| Automation | [Scheduled tasks and webhooks](https://t3.codes/docs/project-settings) and [multi-stage workflows in Labs](https://t3.codes/docs/workflows) | Let a lead propose an editable workflow with explicit approval points. |
| Supervision | [Permissions](https://t3.codes/docs/permission-modes) and [usage reporting](https://t3.codes/docs/usage) | Explain which project budget or account limit paused the work. |
| Delivery | [Issue tracking and pull request watching](https://t3.codes/docs/source-control) | Assign regressions to the right agent and verify the repair. |
| Visual tools | [Preview browser and annotations](https://t3.codes/docs/browser) and [interactive replies](https://t3.codes/docs/html-renders) | Turn a defect the user can point at into a reproducible test. |
| Scale | [Multi-repo projects](https://t3.codes/docs/multi-repo-projects), [delegation](https://t3.codes/docs/subagents) and [portable handoffs](https://t3.codes/docs/portable-handoffs) | Keep one auditable goal across repositories, providers and machines. |
| Away from the desk | [Mobile notifications](https://t3.codes/docs/mobile-notifications) | Send the decision, supporting evidence and consequences to the phone. |

## How to measure progress

Repeat the [substantial project trial](PRODUCT.md#first-substantial-trial) after each milestone. Time how long it takes to identify the most consequential blocker and make a decision. Count manual relays, unnecessary interruptions, idle agents with eligible work and discrepancies between predicted and actual starts. Check how often a reported result can be reproduced. Target zero manual relays and duplicate starts.

Treat lost work, cross-account disclosure, misrouted or missed approvals, duplicate dispatches and checks run on the wrong revision as release blockers.
