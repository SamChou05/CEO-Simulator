# Relay

Relay is a local workspace for a solo developer managing Codex threads across Git repositories. Each agent represents a persistent conversation. Assign work, open a thread from the office or list, and use one inbox for decisions across projects.

For proposed features and the next end-to-end trial, see the [Relay roadmap](ROADMAP.md).

## Start

Use Node 22.13 or newer, Git, and a signed-in Codex CLI on your path.

```sh
npm ci
codex login status
npm run dev
```

Open [Relay on port 4321](http://127.0.0.1:4321). To serve the production build, run `npm run build` and then `npm start`. Both modes use the same database. Run one server at a time. Node 22 may warn about experimental SQLite.

## Try the demo

**Orbit** uses editable example data and makes no model calls.

1. Click Bolt’s question in the office. Send the recommended answer or your own decision. Check **Project brief** for the saved decision.
2. Open **Tasks → Implement session API → Complete demo task**. Answering the question let Bolt continue. Completing the API releases Pip’s dependent tests.
3. Choose **Hand off result** on the completed task. Include files and remaining work. Open **Messages** to inspect delivery and record an action.
4. Inspect an example patch under **Changes**. Restore the original scenario with **Settings → Project → Reset demo**.

## Work in a repository

Choose **Open repository**, enter a local Git checkout, and select **Add agent**. Name the agent and give it a purpose, or import a Codex thread from that checkout. A new agent connects to a persistent Codex thread on its first assignment.

- **Chat** starts an assignment when idle and steers a running turn. The thread menu supports interrupt, fork, refresh and archive. Restore an agent from **List → Archived**.
- **New task** captures a goal, context, expected result and file scope. Choose prerequisites under **Start after…**. From an agent’s **Tasks** tab, move an urgent queued assignment to the front. Active work continues and prerequisites still apply. Enable review to hold dependent tasks until you accept the result. Request changes to send feedback to the owner.
- **Task templates** cover reviews, bug fixes, tests and planning. Save a custom template for recurring work. It remembers the task fields and review preference. Pick the owner and prerequisites for each assignment.
- **Team lead** enables delegation. Ask the lead to plan and delegate a task, or assign subtasks yourself. The lead resumes with results from its children. A team size limit above the current roster permits automatic agent creation. Zero disables that permission. Manual additions remain available.
- **Overview** summarizes outstanding work. **Inbox** collects questions, approvals, reviews and failures. Enable browser notifications under **Settings → Connection** while a tab is open. The local server continues when the tab closes. Pause a project to hold new assignments and deliveries. Active turns continue.

Live turns, messages and delegation can consume Codex usage. Agents have workspace-write access with on-request approvals. Open trusted repositories and manage active threads from one client. Use **Refresh from Codex** after working elsewhere.

## Choose defaults and organize the workspace

| Scope | Example |
| --- | --- |
| Settings → Project | Choose a default model and reasoning effort when the CLI advertises them. Set review, worktree and team size defaults. |
| Edit agent | Give the reviewer higher reasoning effort and instructions to report regressions with file references. Clear overrides to inherit compatible project defaults. |
| Sidebar | Pin projects and agents, drag agents to reorder them, and collapse inactive projects. Display names and folder colors are local labels. |
| Settings → Workspace | Choose the starting view, theme, office backdrop, density, motion, agent labels, sorting, chat docking and send key. |

Press **Cmd/Ctrl+K** to search projects, agents, tasks, messages, chat, decisions and findings, or run commands. Use the arrow keys and Enter to open a match. **Cmd/Ctrl+Shift+J** opens the oldest pending decision, **Cmd/Ctrl+Shift+D** opens Git changes, and **Cmd/Ctrl+Shift+L** switches office and list. Remap or clear shortcuts in **Settings → Shortcuts**.

**Saved views** keep frequently used filters one click away. For example, open **Messages → Handoffs**, choose the lead under **All agents**, then **Save view**. Open it later from Messages or Quick search to see new matches. Tasks, Inbox and Activity also support saved views.

Unsent chat drafts stay with their thread. Drafts, templates, saved views, shortcuts and visual preferences use browser storage. Clearing site data removes those local choices. Project runtime settings, assignments, history and agent instructions live in SQLite. Relay leaves your CLI configuration unchanged.

## Git review and isolation

A shared checkout lets agents see one another’s uncommitted work. Declare file scopes to flag overlapping edits. Scope checks are advisory and commands can change other files.

For independent work, choose **New isolated Git worktree** when adding an agent. The project default also applies to agents created by the lead. Each worktree starts from the project’s committed `HEAD` on a `codex/` branch under `~/.codex/worktrees/<unique-name>/<repo>`. Uncommitted edits stay in the original checkout. Forks share their source checkout. Archiving preserves branches and files.

Open **Changes** and select a checkout. Refresh to see staged, unstaged and untracked files. Text previews combine staged and unstaged changes against that checkout’s `HEAD`. Select **New task** on a file to prepare a scoped review. The viewer is read-only, with up to 500 files and roughly 256 KiB per preview. Compare committed branches and integrate changes separately. Completing a task or accepting a review never merges code.

## Coordination and recovery

Each assignment includes the brief, recent decisions, team scopes and relevant prerequisite results. Agents can request findings. Peer communication stays within a project. A fork inherits its source conversation.

| Message state | Evidence |
| --- | --- |
| Sent | Relay stored the message. |
| Received | Codex accepted the turn or steering input. |
| Acted on | The recipient reported an action, answered a question, or the developer recorded an action. Manual responses are labeled. |

Relay binds to loopback and stores plaintext project data in `~/.relay/workspace.sqlite`. Keep this file private. Override defaults with `RELAY_DB`, `PORT` or `CODEX_BIN`. After a disconnect or restart, inspect interrupted work before resuming. External side effects may already have occurred.

Relay uses the [Codex App Server](https://developers.openai.com/codex/app-server/) over stdio. The experimental tool protocol was tested with CLI 0.151.0. Imported threads without Relay tools use a more limited final-message protocol.

## Verify

`npm run verify` type-checks the UI and runs coordinator, temporary Git repository, CLI and browser tests. The CLI tests use an isolated home and a loopback model fixture. The browser suite uses a separate database with Codex disabled. No live model credits are required. Install Chromium with `npx playwright install chromium` if needed.

See the [product brief and trial](PRODUCT.md), [coordinator](server/coordinator.mjs), [Codex adapter](server/codex.mjs), [Git adapter](server/git.mjs) and [workspace UI](src/main.tsx).
