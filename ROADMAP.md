# Relay roadmap

**Can one developer direct ten agents across three projects and still make a good decision in under a minute?**

This is a proposed build order. See the [README](README.md) for what works today. A solo thread should still take one prompt to start. The additional controls appear when the work requires them.

## What the next version should feel like

Give a lead the goal “Add passwordless sign-in to the web and mobile apps.” Set a limit of four concurrent agents and ask to approve changes to the public API. Close the tab.

When you return, the first thing you see is one decision.

> **Should existing login links expire after 15 minutes?**
>
> The backend agent recommends keeping the current lifetime for existing links. Changing it now breaks emails already sent. Web and mobile are waiting on the contract. QA can keep preparing fixtures.
>
> **Keep existing links valid** · **Change the policy** · **Ask for evidence**

You inspect the relevant test, answer once, and both clients receive the same versioned contract. QA starts integration tests only when its checkout contains both implementations. The lead returns a working preview, test results, a reviewable diff and any remaining risks. Each claim links to its source.

## 1. Make every handoff verifiable

Relay already tracks assignments, dependencies, peer messages, decisions and isolated worktrees. Its [scheduler](server/coordinator.mjs) currently uses task completion to release a prerequisite. That works for sharing a decision. It can release an integration test before the code exists in the consumer’s checkout.

| Prerequisite | What releases the dependent task |
| --- | --- |
| Result available | The producer completes the task and any requested review. Existing tasks keep this behavior. |
| Decision accepted | A specific version of a decision is accepted. A revision flags affected work for review. |
| Code present | The target checkout contains the required commit or a verified equivalent patch. |
| Check passed | The configured command succeeds against the exact revision and working tree being reviewed. |

Start with **Result available** and **Code present**. Record the assignment, attempt, worker, checkout, base revision, result revision or patch, and supporting evidence. Show the reason for a wait on the task card. When a shared checkout has unrelated edits, mark attribution as uncertain. Never silently merge or overwrite changes to satisfy a dependency.

Add turn-specific diffs, branch comparisons and line comments routed to the author. Keep the current whole-checkout viewer for context. On reconnect, compare stored attempt IDs, Codex turn history and checkout state before retrying an interrupted operation.

**Acceptance test** — A backend change is committed in an isolated checkout. The frontend can read the contract immediately. QA stays waiting until the fix is present in its checkout. Restart Relay between those steps. QA starts exactly once and its result links to the tested revision.

## 2. Make interruption a deliberate choice

- Give a running agent two chat actions, **Steer now** and **Queue next**. A queued prompt can be edited, cancelled or promoted. Acknowledgment shows whether Codex received it.
- Attach a file range, a diff comment, a screenshot, a terminal excerpt or a specific thread reply. Preview exactly what the recipient will see.
- Group related work under one goal. Let the developer snooze routine progress. Surface approvals, failures and time-sensitive decisions immediately.
- Group duplicate questions by the underlying decision and show every affected assignment before applying one answer. Keep permission requests separate when their commands or scope differ.
- Show a return summary with completed work, unresolved risks, decisions and evidence since the last visit.

**Acceptance test** — Two agents ask about the same API policy. One answer releases both. A separate permission request still requires its own response. Snoozing the project never hides that request.

## 3. Give each project a reusable way of working

Add a versioned repository configuration for setup, development, checks and cleanup. Show the exact commands for approval before enabling repository-defined actions. Use separate ports and logs per checkout. Allow local overrides without committing credentials.

Create reusable role presets with instructions, model, tools, file scope and authority. Let a developer save a team and a sequence of tasks as a workflow. Provide a visual editor and an inspectable text representation. A workflow can start manually, on a schedule or from a linked issue. Store every completed step so a restart resumes at the first unfinished step.

Track concurrent workers, turns, elapsed time, tokens and available quota. Enforce limits on the whole goal, including children and work triggered by messages. Treat cost estimates as estimates. A routine finding can wait for the recipient’s next turn. Repeated exchanges without progress should pause and produce one escalation.

**Acceptance test** — Run a saved bug-fix workflow twice against different issues. Retry one trigger and restart during verification. No duplicate assignment starts. The run stops at its configured limit and explains what remains.

## 4. Close the loop from issue to reviewed change

Link an issue to a goal and its pull requests. Watch for failed checks, review feedback, conflicts and changes to the base branch. Route each new event to the responsible agent once. Give it a bounded repair attempt and show the developer the before-and-after evidence. Keep publishing and merging under explicit project policy.

Provide a live app preview for each checkout. Selecting a broken element should attach its source, screenshot and reproduction steps to a task. A completed fix should include the same reproduction run again.

**Acceptance test** — A reviewer reports a broken dialog. The owner reproduces the bug, fixes it and reruns the check. The developer can inspect both screenshots, the exact patch and the latest test result without reading the full conversation.

## 5. Expand beyond one host

Support goals spanning several repositories, then add a second agent provider behind the existing Codex adapter boundary. Transfer a bounded handoff with the original goal, accepted decisions, recent results and source links. Make permissions explicit at every destination. Add remote workers and a phone inbox for reviewing evidence, answering decisions and pausing a goal.

**Acceptance test** — A web client and an API live in separate repositories. A remote reviewer receives only the relevant contract and patch. The developer answers one question from a phone and can later audit who received and acted on it.

## T3 Code features worth adapting

The middle column describes capabilities in the linked T3 Code user guide. The right column is the proposal for Relay.

| Area | T3 Code reference | Relay opportunity |
| --- | --- | --- |
| Review | [Turn and branch diffs, file editor and inline comments](https://t3.codes/docs/diffs) | Connect each review thread to the owning task, revision and evidence. |
| Chat | [Queue or steer, attachments, thread references and persistent goals](https://t3.codes/docs/composer) | Choose when a worker receives input and which context travels with it. |
| Organization | [Snooze, settle, side chats and beta thread groups](https://t3.codes/docs/thread-sidebar) | Let an entire goal return to attention when a decision matters. |
| Execution | [Project actions](https://t3.codes/docs/t3-json) and [persistent terminals](https://t3.codes/docs/terminal) | Run checks in the right checkout and preserve results as evidence. |
| Automation | [Scheduled tasks and webhooks](https://t3.codes/docs/project-settings) and [multi-stage workflows in Labs](https://t3.codes/docs/workflows) | Let a lead propose an editable workflow with explicit approval points. |
| Supervision | [Permissions](https://t3.codes/docs/permission-modes) and [usage reporting](https://t3.codes/docs/usage) | Give the whole team a shared allowance and explain why it paused. |
| Delivery | [Issue tracking and pull request watching](https://t3.codes/docs/source-control) | Assign regressions to the right agent and verify the repair. |
| Visual tools | [Preview browser and annotations](https://t3.codes/docs/browser) and [interactive replies](https://t3.codes/docs/html-renders) | Turn a defect the user can point at into a reproducible test. |
| Scale | [Multi-repo projects](https://t3.codes/docs/multi-repo-projects), [delegation](https://t3.codes/docs/subagents) and [portable handoffs](https://t3.codes/docs/portable-handoffs) | Keep one auditable goal across repositories, providers and machines. |
| Away from the desk | [Mobile notifications](https://t3.codes/docs/mobile-notifications) | Send the decision, supporting evidence and consequences to the phone. |

## How to measure progress

Repeat the [substantial project trial](PRODUCT.md#first-substantial-trial) after each milestone. Record how long it takes to identify the most consequential blocker, how many messages the developer has to relay, how many interruptions could have been handled within the team, and how often a reported result can be reproduced. Treat duplicate dispatches, missed approvals and checks run on the wrong revision as release blockers.
