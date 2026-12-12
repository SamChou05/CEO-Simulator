# Relay agent management checklist

**Goal** — Give the captain one assignment, let specialists work through it and return one review with the evidence. If an account goes offline, the developer should be able to continue the same task without reconstructing the conversation.

This checklist turns the [roadmap](ROADMAP.md) and the Turnstone and Grok Bot research into proposed work. Start with **1 and 2**. When closing an item, link the test or trial that demonstrates the pass condition. Label simulated and live results separately.

## P0 · Keep work moving across accounts

[Turnstone’s provider preferences](https://myturnstone.ai/changelog/0.8.7) and [account continuity](https://www.ycombinator.com/companies/turnstone) are useful benchmarks.

### Verified steps

- [x] **Choose a Codex profile per team role.** The [offline browser test](test/teams-accounts-browser.test.mjs) confirms setup resumes after a disconnect without creating duplicate agents.
- [x] **Preview account availability.** [Simulated connections](test/mission-account-capacity.test.mjs) show which stages can start and which wait for their selected profile. Item 4 covers account recommendations and the remaining dispatch checks.
- [x] **Review a manual reassignment.** The [browser test](test/move-review-browser.test.mjs) covers Reassign and Edit. Both reject a changed destination. The [restart test](test/account-continuity.test.mjs) preserves decisions and separates approvals and usage across simulated accounts sharing a checkout. The [installed CLI trial](test/account-host.mjs) uses scripted inference to verify a duplicate move request starts only one new attempt after a restart. Items 1–3 cover live identities, exact context and separate worktrees.

- [x] **Trace one task across profiles.** [Simulated reassignment](test/usage-task-accounts.test.mjs) and [offline Chromium](test/usage-task-accounts-browser.test.mjs) show separate attempts on the same task with partial measurements and links back to the assignment. The live check remains in item 1.

### Remaining verification and implementation

- [ ] **1. Verify two signed-in Codex accounts.** In a disposable repository, confirm the two identities in their native clients. Assign one role per account, exchange a message, disconnect A during an approval, keep B working and restart Relay. Use the [simulated host restart](test/account-host.mjs) as a reference for the live trial.
  - **Pass** — Each conversation reopens on its original account, the stale approval fails, B finishes once and Usage attributes each attempt correctly. Record the client versions and outcomes without credentials or private transcripts.

- [ ] **2. Preview exactly what the next agent receives.** Link individual claims to attempts, commits and checks. Include accepted results and relevant project context in the reviewed selection. Use that selection to generate the [turn context](server/turn-context.mjs) and require review of unresolved side effects.
  - **Verified offline** — [Assignment preview](test/move-contents-browser.test.mjs) shows the goal, scope and pinned decisions. For failed or interrupted work, the developer can [write, preview or omit a note](test/move-note-browser.test.mjs) about completed steps, remaining work and possible side effects. [Dispatch tests](test/move-note-dispatch.test.mjs) cover storage failures. [Simulated accounts](test/move-note.test.mjs) cover restart and lost acknowledgements. [Check turn](test/reconcile-coordinator.test.mjs) requires the original prompt including the note.
  - **Installed CLI with scripted responses** — The [host restart trial](test/account-host.mjs) checks the recipient’s exact prompt, one submission despite a duplicate request and the saved receipt after another restart. Live verification remains in item 1.
  - **Pass** — After a restart, the recipient gets the approved content once, with the same task ID and a new attempt. Omitted notes, private chat and old permissions stay behind. A changed decision or unresolved command outcome holds the move for review.

- [ ] **3. Check the receiving worktree.** Identify files needing integration and let the developer require a missing commit before dispatch using [handoff verification](server/handoffs.mjs). Keep required checks tied to the receiving checkout.
  - **Verified offline** — [Compare checkouts](test/move-checkout-browser.test.mjs) shows pending edits separately from commit ancestry. [Disposable worktrees](test/move-checkout.test.mjs) cover divergence, staged integration of two commits, stale selections and unrelated repositories. [History checks](test/move-checkout-history.test.mjs) treat missing evidence as unknown. The comparison alone never blocks a move.
  - **Real local checks with simulated turns** — The [coordinator test](test/checks-coordinator.test.mjs) moves interrupted work between two checkouts at the same commit. The old approval fails. The new agent receives the continuation note once after a fresh check passes in its own checkout.
  - **Pass** — QA waits when the commit is missing or the previous check is stale. After the developer integrates the change and the check passes, QA starts once. Rechecking never copies files or merges branches.

- [ ] **4. Recommend an eligible account before launch.** In project settings, let the developer rank approved accounts and pin exceptions per task. Use one eligibility check in [mission preview](src/missions/firstTurns.mjs) and [dispatch](server/coordinator.mjs). Show model support, permissions, capacity, quota freshness and the reason for the choice. Keep explicit selection as the default.
  - **Verified offline** — [Accounts & models](test/mission-account-readiness-browser.test.mjs) shows each owner’s stages, account status and next model and effort. Missing catalogs stay unknown. [Project preferences](test/account-recommendations.test.mjs) save the approved order. [Offline preview tests](test/account-recommendations-browser.test.mjs) cover disconnects, role models, preview pins and recent quota observations. Suggestions leave bindings unchanged. Durable pins, provider permissions and shared eligibility checks at dispatch remain open.
  - **Pass** — Disconnect the preferred account after preview. The captain proposes an eligible alternative or explains the wait. A pinned task stays put. An interrupted turn follows steps 2–3 and never silently retries.

- [ ] **4a. Enforce project role policies.** Configure tiers, defaults, permitted efforts and optional accounts in [project settings](server/project-defaults.mjs). Explain inheritance and incompatible overrides before launch. Verify model, reasoning and Fast support for the selected account again before dispatch.
  - **Verified offline** — [Project settings](test/role-effort-browser.test.mjs) preview separate lead and worker model defaults and agent overrides. [Simulated Codex accounts](test/role-policy-dispatch.test.mjs) confirm effort limits, project isolation and unchanged active turns. [Synthetic profiles](test/role-policy-resolver.test.mjs) cover imported and delegated agents and portable presets. [Refresh races](test/role-policy-refresh-race.test.mjs) and [failed reconnects](test/account-routing.test.mjs) invalidate stale support. [Mission preview](test/mission-effort-policy-browser.test.mjs) identifies held owners. Custom tiers, role account preferences, confirmed Fast and a live trial remain open.
  - **Recovery** — [Offline Inbox tests](test/effort-issue-browser.test.mjs) link held work to the correct agent and settings. [Changing one agent’s model](test/role-model-recovery-browser.test.mjs) releases its queue without changing the active turn on a second account. [Coordinator tests](test/effort-issue-coordinator.test.mjs) cover a change of lead and recovery when support returns. The [installed CLI with scripted responses](test/account-host.mjs) starts one turn after a restart and an explicit policy change from Inbox.
  - **Before launch** — [Offline delegation previews](test/mission-owner-effort-browser.test.mjs) distinguish new agents inheriting the lead’s account from existing workers. [Scheduled review](test/scheduled-review-browser.test.mjs) shows estimated settings, unavailable profiles and holds while allowing intentional queueing.
  - **Preset previews** — [Individual roles](test/role-policy-picker-browser.test.mjs) and [team previews](test/teams-accounts-browser.test.mjs) show the effective effort or a hold on the selected account. Applying a preset keeps its saved preference for future use.
  - **Pass** — A captain keeps the highest supported effort. A worker preset requesting Extra High cannot exceed High under a Medium and High policy. An unknown catalog holds dispatch. Verify new, imported, templated and delegated workers. Running turns and a second project keep their original settings.

- [ ] **5. Verify each additional provider separately.** Extend the [Claude Code](server/providers/claude/INTEGRATION.md) and [Antigravity](server/providers/antigravity/README.md) prototypes with capability checks. Exercise sign-in, session ownership, cancellation, permissions, resume and usage with each supported native client. Keep unsupported actions unavailable.
  - **Pass** — A reviewed provider change shows both accounts and models on the task timeline. The original thread stays accessible and the new attempt requests fresh permissions. Missing measurements appear as unknown.

## P1 · Manage a mission from one conversation

- [x] **6. Give the captain a mission conversation.** Combine [task correspondence](src/details/correspondence.ts) and [lead reports](src/details/leadReports.ts) by mission ID. Show each stage’s owner, current wait and latest handoff. Route an @mention to the selected worker ID and link to its receipt. Keep approvals in Inbox. See [Grok Bot group chat](https://docs.grok.com/grok-bot/chat-and-collaboration).
  - **Verified offline** — [Mission conversation](test/mission-conversation-browser.test.mjs) groups exchanges and reports by stage, updates delivery receipts and opens exact sources. [Message receipts](test/message-receipt-names-browser.test.mjs) keep same-named agents distinct. [Ask an agent](test/mission-question-browser.test.mjs) targets the selected ID and opens one receipt from both Mission and Map. [Draft recovery](test/mission-question-draft-browser.test.mjs) protects newer edits. [Coordinator tests](test/mission-question.test.mjs) cover permissions, budget holds and replay. [Delivery isolation](test/mission-question-isolation.test.mjs) keeps unrelated incoming messages out of the answer. [Reasoning holds](test/mission-question-policy.test.mjs) clear after catalog recovery.
  - **Installed CLI with scripted responses** — [Two agents shared the name QA](test/mission-question.integration.mjs). Only the selected thread received the question. Its answer survived a Coordinator reload. A live trial remains open.
  - **Pass** — Ask QA a question while two workers share a display name. Only the selected worker receives it. Its reply appears once in the mission and opens the same receipt from Team Map. Reading the conversation starts no turns.

- [ ] **7. Propose a missing specialist.** From the [lead’s plan](src/details/Proposal.tsx), offer an editable role, instructions, account, checkout, file scope, first assignment and expected result. Reuse [team preview](src/teams/Preview.tsx). Keep the suggestion separate from executable stages until an existing or newly approved worker is selected. See [Turnstone’s chief of staff](https://myturnstone.ai/).
  - **Pass** — Declining leaves the team unchanged. Accepting twice creates one specialist. The developer can substitute an existing agent and review the updated plan before launch.

- [ ] **8. Review proposed project memory.** Let a worker suggest a rule from a finding, reviewed answer or selected imported reply. Show its source, visibility and change from the current version in [Project brief](src/details/Brief.tsx). For example, QA could suggest “Run the payment tests in the sandbox before requesting review.” Apply accepted edits through [versioned project notes](server/project-notes.mjs). See [Turnstone’s shared memory](https://myturnstone.ai/blog/ai-agent-memory) and [Grok Bot’s review process](https://docs.grok.com/grok-bot/team-bots).
  - **Pass** — A rejected rule never enters another agent’s instructions. An accepted correction flags affected assignments for review. Earlier attempts retain the version they used.

- [x] **9. Return one evidence card to the captain.** [Result evidence](test/result-evidence-browser.test.mjs) links the expected outcome and worker report to the task, exact attempt, commit comparison, check history and risks. [Preview tests](test/preview-review.test.mjs) cover stale observations and private screenshots. [Offline retry tests](test/revision-receipt.test.mjs) and the [installed CLI with scripted inference](test/revision-input.integration.mjs) cover the feedback sent to the worker. Live delivery remains unverified. See [Grok Bot’s coding results](https://docs.grok.com/grok-bot/files-and-results).
  - **Pass** — Send a result back from the card. The correct owner gets the feedback once. A screenshot or passing check from the earlier attempt cannot verify the revision. Missing evidence stays visible.

## P2 · Turn repeated work into reviewed routines

- [ ] **10. Flag a stalled handoff once.** Use [mission blockers](src/missions/ProgressStalls.mjs) and delivery receipts to detect an unfinished mission with no running or runnable stage. Distinguish a missing response from an expected review, paused queue or budget hold. Offer one next action per unchanged blocker. See [Grok Bot initiative](https://docs.grok.com/grok-bot/initiative).
  - **Pass** — Refreshing or restarting produces no duplicate suggestion or new agent turn. A reply clears the suggestion. An existing approval remains the sole request for that decision.

- [ ] **11. Save a successful repair as a routine.** After acceptance, offer **Save this process**. Extend [Reuse stage layout](src/missions/reuseStages.ts) with editable steps, validation, required approvals and a turn limit chosen for the next run. Keep the [trigger](src/missions/ScheduleEditor.tsx) separate from the procedure. See [Grok Bot skills and routines](https://docs.grok.com/grok-bot/skills-routines-and-automations).
  - **Pass** — Run the draft against another issue with fresh owners and decisions. No private text, account IDs or approvals carry over. Unsupported checks are flagged for reconfiguration. Saving alone starts nothing.

- [ ] **12. Draft a repair from a failed GitHub check.** For a subscribed repository, turn a [check failure](https://docs.grok.com/grok-bot/routine-triggers) into the existing [follow-up draft](src/github/followUp.ts). Persist the repository, PR, head commit and check run ID together. Recheck the head before launch. Start with human review and one repair attempt.
  - **Pass** — Duplicate events across a restart produce one draft. A newer commit invalidates the old draft. A repeated failure returns to the developer with evidence. Publishing and merging remain separate decisions.

## End-to-end trial

> Find out why the payment test fails at checkout, fix it and show me the result before anyone merges.

1. Ask the captain once. QA reproduces the failure and one engineer owns the repair.
2. Disconnect the engineer after a file change. Restart Relay. Review the proposed continuation on a second account, including any uncertain actions.
3. Leave the fix out of QA’s worktree. Confirm the hold, then integrate it manually and rerun the original check on the new revision.
4. Review the evidence in the mission conversation. Save the procedure. On another PR, deliver the same failed-check event twice, restarting Relay between deliveries.

Record the tested revision, attempt IDs and review receipt. Target zero copied messages, zero duplicate starts, one final review and one follow-up draft for the repeated event. Time how long it takes to identify the blocker and make the decision. The [project target](PRODUCT.md#first-substantial-trial) is under one minute.
