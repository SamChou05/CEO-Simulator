# Relay

Tell Relay what you want to do. Build a workspace for [client updates, research or release notes](#create-a-personal-workspace), [write and review software with coding agents](#work-in-a-repository), or [plan content and manage operations](#switch-workspaces). Ask Relay to change the workspace as your work evolves.

[Talk to Relay](#talk-to-relay) · [Work in a repository](#work-in-a-repository) · [Verify a final revision](#verify-a-final-revision) · [Deliver a pull request](#deliver-a-pull-request) · [Pair a phone](#pair-a-phone) · [Try a simulated handoff](#try-the-demo) · [Connect agents](#connect-agents-on-the-map) · [Draw a workflow](#draw-a-workflow) · [Route future results](#route-future-results) · [Watch conversations](#follow-an-exchange) · [Customize the Map](#customize-the-map) · [Save a layout](#save-a-layout) · [Roadmap](ROADMAP.md)

## Start

Use Node 22.13 or newer and Git. AI suggestions and drafting also need a signed-in Codex CLI on your path. Skip the login check for manual routines.

```sh
npm ci
codex login status
npm run dev
```

Open [Relay](http://127.0.0.1:4321/#start). First use opens Today. Later visits resume the last workspace. [Go straight to Today](http://127.0.0.1:4321/#personal) or use the [base address](http://127.0.0.1:4321) for a Coding start on a fresh browser profile. To serve the production build, run `npm run build` and then `npm start`. Both modes use the same database. Run one server at a time. Node 22 may warn about experimental SQLite.

### Open a macOS window

Build on macOS 14 or later with Swift build tools and a standalone Node distribution. Run `npm run build`, then `npm run package:macos` for `.relay/Relay.app`. To make a disk image, choose an unused path with `npm run package:macos -- /path/to/Relay.dmg`. Open it and drag Relay to Applications. The portable app bundles Node, Relay and the terminal components for the build machine’s architecture. The Mac that runs it still needs Git and a signed-in Codex CLI. The local build is ad hoc signed. It has no Developer ID signature or notarization.

Quit other Relay servers using this database before starting the app. The app runs its own loopback server on port 14321. Choose **Relay → Set Up Codex…** to find the CLI, and **Keep Running When Window Closes** to leave the server working until you quit. Reopen from the Dock or **Window → Show Relay**. Relay remembers the window size and position, and fits the window to an available display if you disconnect a monitor. Use **Window → Zoom** or **View → Enter Full Screen** for more room. Use the browser for embedded previews, downloads and external links. Browser preferences and drafts are separate from the app’s.

Use **Window → Show Second Window** (⇧⌘N) to open Today beside your current work. Choose **Linked workspaces** in both windows to see changes to the same plan. Use ⌘0 to show the main window. Closing either window while Relay is running keeps its page in memory. The same shortcut brings it back.

When you quit the Mac app, Relay waits up to three seconds for both windows to finish pending Today chat, workspace setup, designer, linked project and app session saves. If it can’t confirm a save or an app field draft exists only in memory, choose **Stay Open** to check your work and save a copy. **Quit Anyway** can lose the latest changes. This check applies to normal Quit. It cannot protect against a force quit.

For a local update, quit Relay, build the new source, then run `npm run package:macos -- --update /path/to/Relay.app`. This preserves a backup of the earlier app. Local builds have no feed. The [opt-in release process](desktop/RELEASE.md) builds a Developer ID signed and notarized app with Sparkle updates. It requires release credentials and a hosted HTTPS feed. To keep using a checkout and its original Node installation for development, run `npm run package:macos -- --linked /unused/path/Relay.app`.

Run `npm run test:macos` to check packaging and lifecycle with a disposable child process, then exercise the built workflow canvas offscreen in WebKit. The test uses a temporary database with the provider offline.

### Connect subscriptions and delegate across providers

Open **Settings → Connection → Subscriptions** on the Relay host. Install the provider’s CLI first. Choose **Connect** or **Add account**, give the profile a short label and finish the provider’s browser sign-in. For Claude Code choose **Manage profiles**. Repeat for additional accounts. Use distinct labels across Google and Codex. CLI credentials stay with each provider.

| Subscription | Role in Relay | Setup |
| --- | --- | --- |
| ChatGPT through Codex | Lead or checkout worker | Keep the default login or add named ChatGPT accounts. |
| Claude Code | Interactive terminal and reviewed handoff, plus text leads and helpers with the optional personal SDK | [Sign in](#use-multiple-claude-subscriptions) and check [personal helper availability](#try-a-personal-claude-text-helper). |
| Google through Antigravity | Gemini text lead or helper | Install [agy](https://antigravity.google/docs/getting-started/?tab=cli). |
| GitHub Copilot · preview | Text helper | Install [Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) with [ACP](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server). |
| Grok Build · preview | Text lead or helper | Install the [Grok CLI](https://docs.grok.com/build/overview) with [ACP](https://docs.grok.com/build/cli/headless-scripting). |

For checkout work, keep **Lead model** on **Current agent settings**. Choose a local Codex lead such as Astra, open **New task → Subagent models**, and review which accounts and models can receive the brief. Search by account, provider or model. Leave at least one free slot under **Settings → Project → Team size limit**. For example, ask the lead to compare independent reviews from two selected providers and explain any disagreement. Inspect the sent briefs and returned reports on the task. [Delegation rules and data sharing](#let-a-lead-choose-subagent-models) apply.

For text tasks, [choose any connected model as lead](#choose-a-lead-for-a-text-task). Any of the five providers can supply both leads and helpers.

A profile label identifies a local folder. Check the intended account and subscription limits with the provider. Relay cannot establish remote identity or billing from ACP. Copilot and Grok use separate native logins, a fresh temporary folder for each consultation and restricted tool settings. Relay rejects tool requests and incomplete replies. **Disconnect** removes the selected preview profile from Relay and invalidates its model choices. The CLI login remains on disk. New task approvals are required after a host restart.

The normal macOS host stores managed CLI profiles under `/Users/Shared/Relay-<uid>`. Linux and custom home directories use `~/.relay`. Subfolders are `codex-profiles`, `gemini`, `claude-interactive` and `acp/<provider>`. The default Codex home stays in place. Custom database hosts and explicit Codex or Google account lists use startup configuration for those profiles. The optional `RELAY_COPILOT_BIN` and `RELAY_GROK_BIN` overrides accept absolute paths to trusted local executables.

Run `npm run build && node --test test/provider-hub-host.mjs` for the [offline browser trial](test/provider-hub-host.mjs). This uses a local Codex app server with scripted responses, simulated provider CLIs and, when installed, the real Claude SDK against the simulated CLI. Live sign-in, quota, independent account ownership and cross-provider billing still require verification.

### Use a second Codex account

Use **Subscriptions → Codex → Add account** for a separate managed ChatGPT profile. To manage additional profiles through startup configuration instead, keep the original Codex home as **Default**. Use the CLI’s [native sign-in](https://developers.openai.com/codex/auth/) in a separate [Codex home](https://developers.openai.com/codex/config-advanced/). For example, on macOS or Linux, choose a private folder outside your repositories and run the following before starting Relay.

```sh
mkdir -p -m 700 "$HOME/.codex-work"
CODEX_HOME="$HOME/.codex-work" codex login
CODEX_HOME="$HOME/.codex-work" codex login status
export RELAY_CODEX_ACCOUNTS="$(node -e 'console.log(JSON.stringify([{name:"Work",home:process.env.HOME+"/.codex-work"}]))')"
npm run dev
```

- **Connect.** The JSON array lists extra accounts. Give each a unique display name and an existing absolute home path. Keep credentials with the CLI. Check **Settings → Connection** after restarting Relay. The names identify local profiles. Relay cannot verify that they belong to different people, subscriptions or billing plans.
- **Assign.** Choose **Add agent** to select an account and its available model and reasoning effort. The quick first assignment uses Default. In **Team templates → Preview**, select a connection for each role before creating agents. When importing an existing thread, choose the account that owns it. An agent keeps its account. Forks and newly delegated workers inherit the source account. Sending work to an existing agent uses that agent’s own connection.
- **Inspect.** With several profiles, search by provider or nickname in **Map**, **List**, the **Office** finder or **Quick search**. The sidebar and desks also identify the account. Open a thread to check its connection and compare current and next settings. **Usage** groups project activity by account and lets you check each quota separately. If a profile ID changes providers, earlier usage keeps its original provider label. Shared allowances may appear on more than one connection.
- **Recover.** Keep each profile signed into the same account. An extra profile’s canonical folder determines its ID, so renaming the label is safe. Changing folders creates a different binding. If queued work needs an unavailable profile, open **Overview → Connection settings**. Under **Affected agents**, check the project path, the agent’s queue and pending messages, or open the exact thread. Restore a missing profile at its original path and restart Relay. Queued work can resume on that profile when it reconnects. Review interrupted turns in **Inbox** before retrying. If the profile is missing or a different provider now uses its ID, **Resume** stays disabled. Restore the original connection and choose **Check turn** to look for an existing answer. You can also review a move to another configured Codex agent. An offline destination waits for its own connection.
- **Sign-in changed.** If Codex reports a different ChatGPT email or stops reporting a previously seen email, Relay holds that profile and expires its approvals. Restore the original sign-in in the same Codex home and reconnect in **Settings → Connection**. If the server restarted during the hold, choose **Review account**. Check the original account in the native Codex client before confirming. Queued assignments and messages across projects can start immediately. Interrupted turns still need review in **Inbox**.

Relay remembers an ID derived from the canonical Default Codex home in the workspace database. The first startup with an accessible home establishes the baseline, including when upgrading an older database. Before upgrading, check that **Default** still points to the intended home. If that folder changes later, Relay holds Default work across restarts. Restore the original `CODEX_HOME` and restart. If you moved the same ChatGPT account, verify it in native Codex and use **Settings → Connection → Review sign-in** to confirm the new folder. API-key users should restore the original home. Named profiles continue independently.

Relay compares the email in memory when Codex reports account information. For an unresolved login change it saves the affected Relay profile ID. After a restart it can verify that Codex reports a ChatGPT login, but relies on you to confirm it is the original one. Check each profile before restarting. Sign-in changes inside the same folder while Relay is stopped can go undetected, as can API key changes and different subscriptions sharing one email. If Relay reports a storage failure, restore the original login and resolve the storage warning before restarting. A crash may lose an unsaved hold.

All clients run as the same OS user. Separate profiles keep conversations and request routing distinct. Agents on one checkout still share files and can communicate through Relay. Use **New isolated Git worktree** for independent edits. See [Git review and isolation](#git-review-and-isolation).

In Today and the workspace designer, choose a Codex account for each workspace in this window. The last explicit choice is the starting preference for new windows. Changing it leaves other open windows on their chosen accounts. When several profiles have the same name, check the ID beside the name. If a selected profile disappears or signs out, reconnect it or choose another account to generate a design. You can still edit and preview local code.

These Codex account checks used separate CLI processes with scripted local responses. Two signed-in subscriptions remain unverified.

### Use multiple Claude subscriptions

Install the [standalone Claude Code CLI](https://code.claude.com/docs/en/setup) on macOS or Linux. Interactive sessions use your own subscription and require no API key.

1. In **Settings → Connection → Subscriptions → Claude Code**, choose **Manage profiles**. Enter a label such as `personal`, click **Add profile**, then **Sign in with browser**. Finish the native Claude Code flow. For a second subscription choose **+ Add profile** and repeat with a different name and login.
2. From a local project, select the profile and choose **Open in Terminal**. Check the branch and folder, then choose **Start Claude Code**. Verify the intended account with `/status` before entering a prompt. The CLI has normal local tool access. Use a trusted checkout.
3. In **Terminal → Claude Code**, start the second profile. Use the named tabs or click **Split** next to the other tab to work side by side. Both sessions can edit the same files. Select a separate checkout for independent changes.

You enter prompts and review permissions directly in Claude Code. With the [optional local SDK](#try-a-personal-claude-text-helper) installed, eligible profiles also appear in the subagent picker after sign-in. Interactive sessions stay separate from automatic tasks and usage totals. Terminal sessions end when the host stops. Profile directories persist. See [profile storage and verification](server/providers/claude/INTEGRATION.md#interactive-subscriptions).

### Return a Claude Code report to a waiting agent

After [signing in](#use-multiple-claude-subscriptions), you can do the whole handoff inside Relay.

1. Open a local Codex agent such as Astra. In **New task**, check **Prepare a Claude Code handoff** and assign the task. Relay asks Astra to draft a brief and wait for your response. This requires the agent to call `relay_decide`.
2. Open **Inbox → Claude Code handoff → Review in Claude Code**. Choose a profile and start Claude Code. Verify the account and checkout. You can also choose **Continue without Claude** in Inbox.
3. Review and edit the brief. Remove sensitive details and keep it to one line of up to 6,000 characters. Wait for an empty Claude Code prompt and choose **Insert brief**. Check the text in the terminal, then press **Enter** to submit it. Handle permission prompts there.
4. Select Claude’s answer in the terminal and choose **Review answer**, or paste the answer in the review field. Edit the report (up to 24,000 characters) and choose **Return to Astra**. The report stays in the original thread and Inbox history. Relay sends only the reviewed text back to the waiting turn and asks the agent to verify it.

The handoff expires when the original request ends. Closing the panel leaves the request in Inbox while the turn is active. Reopen it there to continue. Stopping the agent does not stop the separate Claude Code terminal.

### Try a personal Claude text helper

After you sign in, the [local SDK experiment](server/providers/claude/INTEGRATION.md#personal-sdk-experiment) lists models for eligible Claude Code subscriptions. A lead such as Astra can send text automatically only after you approve specific models for a task. This flow has been tested with simulated accounts.

1. For a fresh source checkout, install the optional SDK once with `npm ci --prefix scripts/claude-local --omit=optional --ignore-scripts` and run `npm run build`. Start Relay normally with `npm start` or open the linked macOS app. The standalone app does not include the SDK.
2. In **Settings → Connection → Subscriptions → Claude Code**, [sign in to a named profile](#use-multiple-claude-subscriptions). Check the Claude Code row for **Subscription · personal** if you used the label `personal`. If you change accounts outside Relay, choose **Check again** to update the list. Signed-out and free profiles offer no models.
3. In Astra’s **New task**, enable **All signed-in models** or choose individual Claude models under **Subagent models**. Leave the manual handoff unchecked. Try “Ask one approved Claude helper for the product of 37 and 19 and verify its answer.” Inspect the sent brief and reply on the task.

To limit discovery to particular profiles, start with `npm run start:claude -- personal work` or set `RELAY_PERSONAL_CLAUDE=personal,work`. Set `RELAY_PERSONAL_CLAUDE=` to disable subscription helpers. Restarting the host invalidates old task approvals.

### Choose a lead for a text task

1. Open **New task** on a local team lead. Keep **Automatic delegation** on **Project rules**. In **Lead model**, select a ready subscription model. The existing agent keeps its usual account for future tasks.
2. In **Subagent models**, approve one or more other models or use **All signed-in models** for this task. Models on the same account can work together. Personal Claude models require the [optional SDK](#try-a-personal-claude-text-helper). Copilot and Grok are previews.
3. Enter a self-contained goal and any context. For example, choose Claude as lead, approve a Codex model, then ask “Have Codex check the arithmetic in this estimate and explain any discrepancies.” The selected lead receives the goal, context, expected result and approved model and account labels. Helpers see only the briefs the lead writes. The same lead receives the reports and writes the answer in Relay.
4. Inspect the lead, sent briefs and replies on the task. A direct answer uses one provider call. Delegating uses a planning call, one to three helper calls and a final call. Allow at least three starts, two concurrent turns and one open team slot. Independent accounts can run together when capacity permits.

This mode is text only. It provides no checkout, tools or native thread history, including when Codex participates. The lead may answer directly. Helpers cannot delegate further. Approval expires on restart or a login change. If interrupted or unsuccessful, check the receipts before creating a new task. Relay does not switch providers or resend the brief automatically.

The [routing tests](test/model-team.test.mjs) simulate all 20 cross-provider directions. The [browser trial](test/provider-hub-host.mjs) uses scripted replies and disposable accounts. Live mixed-subscription results, latency and quota remain unverified.

### Let a lead choose subagent models

A Codex lead can pick a new checkout worker on an approved Codex account or consult a Gemini, Claude, Copilot or Grok text specialist. Use a native Relay thread in a real repository. The Orbit demo stays offline.

1. In **Settings → Connection → Subscriptions**, check the local model list for each account. Relay reads the models offered by its selected Codex CLI. If the list differs from another installed client, choose its trusted executable in **Relay → Set Up Codex** and reopen Relay.
2. [Connect the profiles](#connect-subscriptions-and-delegate-across-providers) you want to offer. To configure Google on a standard host from the command line, run `npm run gemini:login -- personal` and restart Relay. Profiles added in Settings work without a restart.
3. In **Thread options → Edit agent**, select **Team lead** and the desired model. In **Settings → Project**, set **Team size limit** above the active agent count. Each concurrent text helper needs one open slot while it works. A new Codex worker keeps its slot.
4. In Chat or **New task**, turn on **All signed-in models** once for this lead. This device remembers your choice per project and lead. Each new assignment includes all ready Codex, Gemini, personal Claude, GitHub Copilot and Grok Build profiles, including their currently offered models and Google thinking levels. The lead chooses when to delegate and which account and model to ask. Try “Ask a Gemini helper for an edge case, then have a Codex worker add a test.”
5. To restrict choices, turn the option off and use **New task → Subagent models**. Claude Console API keys always require manual selection. The manual Claude handoff suspends automatic selection. Requiring a check after delegation limits choices to Codex. Keep **Automatic delegation** on **Project rules** and set a subtask limit if needed.
6. Open the task to inspect its choices, sent briefs and replies. A login added later is available to new assignments. Existing tasks, steering messages and retries do not gain permissions from the new login.

**Optional local default.** On the standard desktop host, a private `~/.relay/subagent-defaults.json` file (mode `0600`) can select lead models that start with the option on. For example, `{"automaticLeadModels":["gpt-6.3-astra"]}` enables it for new work assigned to that model. The checkbox overrides the default for that lead. The file contains model IDs only. Custom database launches ignore this file.

**What the selection permits.** These are additional choices for a new helper. Existing agents keep their own account and model. A new worker without an explicit route uses the lead’s account and project defaults. A lead cannot silently rebind an existing agent. Off, existing-only and shortlist policies exclude new helpers. The approved list expires on server restart. Use a fresh task after changing the assignment or account. Imported conversations do not receive the new authorization.

**What leaves the project.** A Codex worker follows the project checkout policy. A text specialist receives only the role, goal, context and expected result written by the lead. This can include project data or source code. Checking a model approves automatic sharing of these briefs for this assignment without a second preview. Only select providers trusted with that material. For human review of exact excerpts use the receipt actions below. Each text request uses a fresh CLI session in an empty temporary folder with tools disabled. Relay retains the sent brief and response in the local database. The provider CLI may retain its own history. The credential filter is incomplete and the temporary folder is not an OS sandbox.

Each text call consumes a turn and a delegation slot, including failed or interrupted attempts. The lead receives its answer inline. Text consultations do not produce Git evidence and cannot be combined with **Require a check before reviewing delegated work**. Inspect provider history before retrying an interrupted request. Billing, actual token use and available quota remain provider-specific. No failed request automatically switches provider.

For an opt-in test, `npm run trial:subagents -- --live personal gpt-6.3-astra` spends one real Codex turn and up to one Gemini turn on synthetic arithmetic. Omit the model to use the Codex default. [The trial](scripts/live-subagents.mjs) uses a temporary Git repository and checks both answers, the saved receipt and the turn count.

### Choose a reviewer or propose code changes

[Configure Claude Code](server/providers/claude/INTEGRATION.md) with a dedicated API key, private home, empty workspace and Claude Code 2.1.286 or later. Relay requires the [bare mode restrictions](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode) for this connection. The adapter is experimental and off by default. With role effort policy off, open **Team templates → Preview → Provider and account** and choose a non-lead role. Claude works from supplied text and has no direct shell or checkout access. Direct assignments include the project brief and selected decisions. API calls can incur charges.

To limit a handoff to one passage, open an accepted Codex result, choose **Share an excerpt with Claude**, select a fresh worker and highlight the passage. Choose **Use selected text**, inspect the excerpt and enter a question before sending it. Files and other conversation history stay out of this transfer. A restart requires a fresh worker. The [host trial](test/claude-launch.test.mjs) uses a synthetic executable. Live authentication and billing remain unverified. For code, choose **Propose code changes** in a fresh Claude thread. Review up to six committed text files within 64 KiB. Inspect the replacements in Inbox before **Create reviewed branch**. Relay uses an isolated local worktree. Choose **Verify final revision** there to run a separate local check. See [code proposal limits](server/providers/claude/INTEGRATION.md#propose-code-changes).

For a separate question about an accepted answer, [configure Antigravity](server/providers/antigravity/README.md) and open **Second opinion from Antigravity** on the receipt. Review the selected excerpt and question. The result stays on the receipt. This experimental connection uses a fresh CLI session and separate billing.

When choosing a Codex account in **Add agent** or a team draft, open **Suggested account** or **Selected match** to compare approved preferences, model support, quota observations and active turns. The picker leaves the choice with you. It reserves no capacity.

### Pair a phone

For a [private Tailscale connection](server/phone/README.md), sign in on both devices as the same owner, review the HTTPS certificate privacy implications and leave port 9443 free. Run `RELAY_PHONE_TAILSCALE=1 npm start` in an interactive terminal and open the printed HTTPS address. Pair using the steps below. For SSH, use the separate loopback port instead.

Start the production server in an interactive terminal with `RELAY_PHONE_PORT=14322 npm start`. The companion is off by default and separate from the main app. Use your own trusted SSH connection to forward **only** the phone’s local `127.0.0.1:14322` to `127.0.0.1:14322` on the Relay host. On the phone open `http://127.0.0.1:14322/`. Keep both ports private. Do not forward the main Relay application or terminal.

Type `pair` in the server terminal. Enter the one-use code within two minutes. The session lasts 15 minutes. Type `unpair` to revoke it or `pair` again to replace it. Reloading the phone tab forgets the credential. Pairing is available only in an interactive server session.

A paired phone can see project names and counts, inspect eligible reports and pause new starts. Review the exact task, agent, report, check and commit before confirming acceptance. Only passing final checks qualify. The report is shared verbatim and may contain sensitive text. Each confirmation expires after one minute. Other reviews, resuming work and tool permissions stay on the desktop. Activity records phone decisions. Alerts require an open tab and browser notification support.

**Ready for review** collects checked results across projects. An alert can focus a new result without opening its report. Choose **Review result** to inspect it. **Next unopened result** moves to another report without accepting the first. **Viewed** applies only to the current pairing session. A changed result needs a fresh inspection.

### Return to work

Open **Overview** to jump to the decision with the most waiting tasks. Expand **Active agents** to visit a thread, **Tested results** to open acceptance and delivery receipts, or **Reported tokens** for per-project totals. Unknown and partial readings stay visible. The latest remote state requires a GitHub refresh.

## Talk to Relay

Open **Today** and type what you need. For example, “Draft a short update for volunteers. Saturday’s tour moves to 2 pm. Meet at the side gate.” Ask for a revision or say “Turn this into a weekly routine.” Choose **Review routine** to edit the proposed setup before creating it. **Review app** opens an editable brief for a tool such as a tracker. **Open Coding** takes you to the project workspace. Chat itself cannot run tools, read files, schedule work or send messages for you.

- If the composer shows **Codex offline**, choose it to check the connection. **Reconnect** can resume queued work. Your message stays in Today until you send it. Choose **Back to chat** or press Escape to continue editing. Use **Advanced settings** to review a sign-in change.
- Press Enter to send or Shift+Enter for a new line. Use **New chat** to start another task while a response is in progress. Choose a conversation under **Recent chats** to return. Stopping a response keeps the prompt.
- On desktop, choose **Open file** (⌘O on Mac) or drop a UTF-8 text or Markdown file onto Today. Preview up to 100,000 characters from a `.txt`, `.md` or `.markdown` file and choose **Open copy**. You can also choose **Blank draft** and give it a name. Either starts a separate local chat without a model request. Edits stay in Relay, even if the source file moves. Changes on disk do not sync back into the draft.
- On desktop, choose **Edit draft** to write beside an answer. Drag the divider or focus it and press the arrow keys to resize the panes. Double-click it to reset. Your original answer stays intact. Each answer has its own working draft. Use **Copy** to take the text elsewhere. Select a passage and choose **Quote** to append it to your unsent message. With no selection this adds the whole draft if it fits. Working drafts stay out of follow-ups unless you include them. Changes beyond 100,000 characters remain in the open tab until you shorten the draft.
- To ask about a long document, select a passage or leave the selection empty for the whole draft. Choose **Attach**, check the exact text and choose **Attach to message**. A copy of up to 100,000 characters stays with your unsent message, separate from the 4,000-character question. Editing the draft leaves this copy unchanged. If Relay flags a difference, review the attachment before sending. It may still contain text you removed. Attach the revised passage to replace it. Older attachments may lack a link to their source, so check the preview even when there is no warning. Click the attachment to review it or the × to remove it. For a new file chat, **Summarize**, **List next steps** and **Build a workspace** fill in an editable prompt. Only sending the message shares the attached text with the selected Codex account.
- The attachment applies to one message. Click the attachment above a sent question to inspect it or choose **Attach again**. Follow-ups can include earlier questions and replies, including details quoted in those replies. Use **Review context** to check or **New chat** to start fresh. Text added with **Quote** is part of the message itself.
- To change one passage, select it and choose **Revise**. With no selection, Relay offers to revise the whole draft. Check the text shown, write instructions, then choose **Suggest changes** or press ⌘Enter. Only that text (up to 24,000 characters) and your instructions (up to 2,000) go to the selected Codex account. Compare the changes or choose **Preview** to read the result. **Apply revision** updates the working draft.
- Choose **Pause** or press Escape to keep your instructions and any suggestion locally with the draft. Choose **Resume revision** after a restart. Opening it sends nothing. If the draft changed, select a new passage before reusing your instructions. **Cancel** discards the revision. If Relay says the revision is only in this tab, keep it open and choose **Retry saving**.
- Use the clock icon for **Draft history**. Choose **Save version** to keep a copy of your current draft before editing. Applying or restoring also keeps a copy of the draft it replaces. Each answer retains the last ten versions and its original text locally. To return to older wording, pick a version and choose **Restore version**.
- With any draft open, choose the download icon **Save a copy** (⌘S on Mac). Check the text, name and format. After a canceled or failed save, press Return in the file name field to retry. Closing the preview after ⌘S returns you to the editor you were using. The Mac app asks for a new destination and refuses to replace existing files. The browser uses its download settings. The copy contains the current text as UTF-8, without the chat or earlier versions. Switching extensions leaves the wording and Markdown syntax as written.
- In the built-in **Today** view, **Continue working** shows the three most recent drafts on a blank chat. Open **All drafts** or choose **Drafts** in the sidebar to see the rest. Search files, edited answers, unsent chat messages and unfinished workspace setups by title or text. Each edited answer has its own result. If another window removes the highlighted draft, use ↑ or ↓ to choose a new one before pressing Enter. Attachment contents and older versions stay out of draft search. If another window saved a newer version, search shows that copy. Escape keeps the text you have open. Choose **Open latest** to switch, or edit your version to keep a separate copy. Reloading the same tab brings back the open edited answer.
- To find unfinished work in another personal workspace, search **Drafts** by workspace name, title or kind. Results include entry drafts, proposals, unsent designer requests and paused designs. They show names and times. Private answers, request text and code stay out of this search. Anyone using the same profile can open these drafts. Coding drafts remain in their own project.
- Select a result or use the arrow keys and Return. Review an entry before choosing **Reopen draft**. If you were using a custom app in that routine, **Back to app** returns to it. Proposals open for review and paused previews wait for **Resume**. Opening a result sends nothing to a model.
- If another window has already sent a message, choose **Open latest** to review its answer. In browsers that support Web Locks, editing the same chat in a second window during a send creates a separate copy. The waiting chat stays protected until the reply finishes.
- In the Mac app, press **⌘N** for a new chat or **⌘F** to search recent chats on Today. Search includes filenames, current draft text, messages, replies and unsent prompts. Use the arrow keys and Return to open a result. A draft match puts typing in the matching editor. A conversation match takes you to the earlier message or reply. Escape closes search or the working draft. Browser shortcuts can take precedence, so the sidebar also offers **New chat** and **Search chats**.
- **Review context** shows which prior messages and proposals will accompany your next message to the selected Codex account. This includes up to six recent exchanges from this chat. It excludes other chats, unfinished setup edits and workspace records. A message can contain up to 4,000 characters.
- Relay keeps conversations and unsent messages in this browser profile. Anyone using the same profile can see them. Simultaneous edits in separate tabs produce separate copies. **Delete chat** removes the local conversation, unsent prompt, attachments and all its local file copies, drafts and versions after confirmation. Files on disk stay in place. Created workspaces are separate. Clearing site data removes local chat history.

For an optional live check after building, `node scripts/live-relay-chat.mjs --live` uses two Default Codex turns with synthetic museum notes and a disposable workspace. Add `--rewrite` for a third turn that revises a selection, reloads it and restores the earlier draft. Use `--file` instead of `--rewrite` to open a synthetic Markdown file, move the original, revise one passage, restart and verify the downloaded copy.

To try a long selection, `node scripts/live-chat-source.mjs --live` uses two Default Codex turns with a synthetic shift roster. It checks the answer and the proposed workspace. Add `--build` to generate an app in the disposable workspace with up to three additional turns and test session recovery.

## Work in panes

Choose **Open panes** in the workspace list. In Coding, open **Switch workspace** first. You can also press Command-Shift-Backslash or Ctrl-Shift-Backslash. Use the workspace menu at the top to move between workspaces, then choose a project in the sidebar. **Return to workspace** opens the original full view. The project and tabs stay saved on this device.

- Use **Split right** or **Split below** to add a chat. With the keyboard, focus moves to the new editor after a split or after opening a chat or document. Tab to a shortened name to see the full title. Escape hides it. When you reopen a workspace with a chat or document pane selected, you can continue typing at the end of the draft. Use **Open tab** for other tools. Drag a tab onto another pane or use **Tab actions** to move or rename it. If another window renamed the tab, check the new name before choosing **Replace name**. Drag a divider or focus it and use the arrow keys. Maximize a pane to focus on it. **Pop out** opens the same tab in a separate window.
- Press Enter on **Send** to put the cursor back in **Message** for a follow-up. Keep the sending window open while Codex replies. You can leave panes or switch projects. A second window shows the same conversation. To cancel, return to the chat in the sending window. Closing that window can interrupt the reply. Check the unanswered prompt and your latest draft before sending again.
- If two windows change the same tab, open **Recovery** in the window with the unsaved draft. Choose **Keep as new tab** to continue editing it alongside the saved version. If you undo an earlier layout change, look for the recovered tab under **Closed tabs**.
- **Layouts** saves an arrangement for the current project. If another window changes the arrangement or replaces a saved layout, choose **Refresh layouts** to review the latest version without losing the name you’re typing. If the project switches, return to the original project and reopen **Layouts** in the same pane session to finish naming it. Restoring a layout keeps the latest text. Tabs added afterward are available in **Closed tabs**. If two windows edit the same version, check **Recovery** and copy the work you need before discarding anything. If Relay says the draft is open in another window, return to that editor to decide which changes to keep.
- In Today, open an **App** tab to import or choose a plan. Each tab remembers its own view. Select a saved record to edit it and use **Back to pane** to return. In **Coding** tabs, choose a project and search its tasks. Open the full Coding workspace to work with the repository.
- Choose **Use panes** beside **Send** to copy a chat draft into a new request. The original stays in chat. To share part of a document, highlight it before opening the request, then check **Use selected text only**. The edit preview covers only that passage.
- In **Ask across panes**, select **All panes** or individual visible panes and preview the request. Codex can use selected saved documents and up to ten recent completed chat exchanges per chat. Layout-only sharing omits their text. Select changed or renamed sources again before sending. If another window changes a selected source while you wait, use **Back to request** to update your selection. Use **Unfinished requests** to resume a question after closing its editor or restarting during review. You’ll need to select your sources again and ask for a new proposal. Applying changes or closing a current review clears the saved question. With Web Locks, another window cannot take or discard a request you are still editing. In browsers without Web Locks, resuming creates a separate copy and removal is unavailable. App, Coding and dashboard tabs start with layout only. Check the extra box under a selected pane to include a read-only snapshot of the visible plan rows, task titles and statuses, or dashboard counts. Check the preview before sending. Web links and the original workspace tab share layout only.
- Open a citation to highlight its source. If several passages match, use the surrounding words to choose the right one. Choose **Resume review** to return to the citation you followed. Use Page Down to read a long answer before tabbing through its sources.
- **Before** and **After** open at the first difference. Tab to either side to scroll it independently. Selecting the edit keeps your place.
- Check individual edits or layout changes and apply the selection. **Undo changes** restores the last review in this project. It survives a restart and work in other projects. If you rearrange panes after approving a layout and document edit together, **Undo text only** keeps your new arrangement. Editing the affected documents makes that undo unavailable.

Browser and connected-app tabs save links for external opening. In the Mac app, choose **Copy link** and paste it into your browser. If another window changes a bookmark while you type, choose **Use saved address** or **Keep editing my address**. Keeping your address leaves it unsaved until you choose **Save bookmark**. They do not read the page or sign you into a service. Opening a link never grants permission to send a message or read a page.

## Connect an app over MCP

Open **Integrations** in the workspace list. Each workspace has separate connections and permissions. To try it without signing in, use **Connect Microsoft Learn**. Choose **Permissions**, check `microsoft_docs_search`, then **Save permissions**.

1. Choose **Open panes**. Under **Open tab**, choose **Connected app**, then **Read from app**.
2. Enter a query such as “Excel freeze panes”. Review the destination and inputs, then choose **Run read tool**. Only those inputs go to the selected app. The result stays in this pane until you share it.
3. In **Ask across panes**, select the pane and check **Include app result**. You can include other documents with it. Review **Preview data for Codex**, ask a question and follow a citation to the exact passage. The app result is read-only.
4. To change access, return to **Integrations**. **Permissions** changes which tools can run. **Refresh tools** clears all approvals for that connection. **Disconnect** removes it locally. Previously sent requests and replies remain with their recipients.

**Linear** uses its [read-only MCP endpoint](https://linear.app/docs/mcp). Complete consent in your browser. On Mac, choose **Copy sign-in link**, paste it into a browser on this Mac and keep Relay open until sign-in finishes.

**Add MCP server** accepts public HTTPS Streamable HTTP endpoints on port 443. Do not put secrets in the address. Only connect servers you trust with the inputs and optional bearer token. Custom servers declare their own read-only tools, and Relay cannot enforce what a third party does on its server. Relay excludes local processes, private network addresses and redirects. Links and likely credentials are excluded from shared result text. Inputs containing URLs are unsupported.

Only the connection name and endpoint persist after restarting Relay. Reconnect and approve tools again to resume. Read results expire for sharing after 30 minutes or earlier if permissions change. Rerun a read to get a fresh result. MCP access does not transfer to coding agents or scheduled jobs.

For opt-in live checks, `npm run trial:mcp:live` uses public Microsoft Learn and Default Codex in a temporary profile. On Mac, `npm run trial:mcp:mac` uses Microsoft Learn across two native launches without contacting an AI provider.

## Inspect agent runs

Open **Run traces** in the workspace menu and turn on **Record run traces**. Recording starts with new runs in that workspace, across provider switches. Coding has its own setting. Open a run to see its outcome, timing, available model and token information, and any steps Relay observed. A successful response can still have a rejected proposal or a later undo. Summary-only providers expose fewer details. Traces cover requests managed by Relay, excluding independent activity in a terminal or another app.

Run traces alone keep local SQLite metadata. They exclude prompt and answer text, command contents, tool arguments, raw tool results, credentials and account labels. Opaque references link related steps without storing original identifiers. Connected tool reads can be matched to selected pane sources. A trace never authorizes a new action. Recording does not enable memory, provider sharing or model training.

Choose 7, 30 or 90 days of retention. The default is 30 days, with a maximum of 100 recent runs per workspace and 128 steps per run. Turning off recording interrupts active traces and keeps earlier history until expiry. Use **Delete trace** or **Delete all traces** to forget it sooner. This controls the trace store separately from chats, work history and original records.

## Learn from completed work

Open **Run traces** in the workspace menu. Turn on **Record run traces**, then open **Workflow learning** and turn on **Save workflow examples**. Both settings start off. Each workspace, including Coding, has its own settings. Relay only considers new work.

An example can include up to 600 characters each from the visible request and final reply, the observed steps and the outcome. Relay can capture completed chats, pane and linked plan work, applied revisions and eligible top-level Coding tasks. Proposed edits need an apply receipt. Restarting before review or reviewing offline can leave a gap. The collector skips some sensitive text and avoids collecting raw tool arguments and results. **Excerpts can still contain private information**, including details repeated in a reply. Inspect the examples before sharing.

1. Open an example and choose **Add correction** to record what you would change, such as “Flag missing receipts first.”
2. Reopen or refresh **Workflow learning** to see local matches. Relay compares request and result wording, recorded steps and corrections. Choose **Select group** or pick two to six distinct examples from one project yourself.
3. Choose **Preview examples**, inspect **Exact data**, then choose whether to **Send to Codex** using the selected linked account. This sends the selected excerpts, outcomes, corrections and step labels for analysis. Local comparison requires no model call.
4. Review the proposed inputs, steps, preferences and checks. **Save workflow** keeps a reference in this workspace. Saving does not run the workflow, schedule a job or train a model.

Turn off example collection to pause capture and analysis. Turning off run traces also turns off example collection. Examples expire with their traces. Correcting or forgetting an example removes workflows that depend on it. **Forget all examples** leaves the original conversations and trace metadata intact. Local removal cannot recall information already sent to a provider.

## Use memory across workspaces

1. Open **Memory** from the workspace list. In the source workspace, turn on **Learn from this workspace**. Use **Add preference** to teach Relay a correction. Supported completed actions can also produce a procedure when you repeat the same steps.
2. Choose **Share** on a preference or procedure. Describe the general rule in simple English, such as “Put blockers before progress in status updates.” Preview it and choose **Confirm sharing**. Only your new wording is shared. Facts, examples and their source links stay in the original workspace.
3. In the receiving workspace, enable **Use memory here**. Enter a question, choose **Use memory**, and check the guidance you want for that request. Review it again if you change the question. Changing workspaces or accounts does not carry a selection forward.
4. To stop future use, choose **Revoke** on the personal copy, **Forget** the original memory, or turn off recall in the receiving workspace. Previous replies remain in chat. Forgetting a memory leaves the original work intact.

## Work with a linked plan

On **Today**, choose **Import a plan**. Choose **Try a sample plan** or drop in CSV, Markdown and plain text files together. Review the mapping and source lines, then choose **Create workspace**. Cancel leaves no project. Import works offline, copies up to 100 records and 100,000 characters of UTF-8 text, and leaves the originals alone.

If you need to fix a CSV, leave the import window open and choose the corrected file again. Relay keeps your column choices for the same filename and headers in the same order. Check the matches if columns changed or have ambiguous names. A different filename starts with fresh matches. Create the workspace before quitting to keep the records. Discarding the import clears your edits.

- Use a CSV with a title column. Optional fields include `kind` (plan, task or update), `body`, `date` (YYYY-MM-DD), `owner`, `status`, `id` and `dependencies`. A dependency names another row’s ID. In notes, headings mark plans, checklist items become tasks and a heading like `# Update: Client email` starts an update. Put `Dependencies: launch` directly under that heading to link it to a CSV record with ID `launch`.
- Open a record to edit it or check its original source. All views share the same saved records. Close an edited record to set it aside. Choose its name under **Unfinished** to resume. Use **Linked workspaces** on Today to reopen a project on this device.
- If a record changed while you were editing, choose **Review newer changes**. Relay keeps edits to different fields together. For each field you both changed, choose **My draft** or **Latest saved**. Older drafts may require a choice for every difference. **Update draft** changes only your local draft. Check it before choosing **Save changes**.
- Try “Give me a launch timeline, a task board with Date renamed Due, and a list of updates.” Review the suggested views before replacing the old ones. To ask about the project, select the records to include, then try “What changes if we move launch back two weeks? Propose new dates and revise the client update.” **Preview data for Codex** shows the question, selected saved fields including notes, links between selected items and current views. Original source snapshots and unfinished record edits stay local. Each request has its own scope. Earlier answers are not automatically sent.
- If a source changes after an answer, **Reuse question** brings back the original wording. If you’ve started a follow-up, **Return to draft** keeps your new text. Choose **Review updated selection** or deselect the changed records. Check the preview before asking again. If sources disagree, open the citations to compare them, then clarify which one to use. A disabled citation means the saved record changed.
- Open a citation to see the highlighted words in the saved record. If they appear more than once, use **Next match** or **Previous match** to compare the surrounding text. **Go to field** selects the words in the editor or focuses the date. If you change that field, the highlight still shows the saved text.
- Check the quotes and date shifts. Tick only the changes you want and choose **Apply selected**. This edits the local project. Relay never sends a client message from this review. **Undo last change** covers one batch, including after a restart. Check **Current** and **After undo** before confirming, especially if another window is open. Long notes open at the first change. Tab to either version to scroll through the full text. A later save replaces that undo. Escape cancels the preview and keeps your current view. If an affected record has unfinished edits, **Apply selected** names the blocker. Finish the draft or uncheck that record. For Undo, open the draft marked **Blocks undo**.

After a restart, open the linked workspace and choose **Resume question** to recover an unsent question from a closed window. Select the records again before sending. If Relay flags a URL or possible credential, that question stays in memory. Keep the window open until you remove the sensitive text. If a save fails, keep the window open and choose **Retry**. Relay waits for the last question edit or deletion to finish saving during normal quit. Recovery requires Web Locks and available IndexedDB storage.

Relay shows **Draft on this device** after a record edit finishes saving. If a write fails, keep the window open and choose **Retry saving draft**. Edits made in separate windows can appear as separate copies under **Unfinished**. In the desktop app, discarding a draft leaves a copy open in another window intact. If Relay can’t confirm the saved copy, choose **Keep as separate draft** before closing. Browsers without Web Locks can’t check which drafts are open elsewhere.

Linked projects, their latest undo, new record drafts and recoverable questions use IndexedDB in this Mac app or browser profile. Relay still reads older browser storage copies. Clearing site data removes them. Other devices and browser profiles do not share them. After a build, `npm run trial:linked:live -- --live` runs two synthetic requests with Default Codex in a disposable installation. Use `npm run trial:linked:sources -- --live` for three more requests about conflicting deadlines and similar client names.

## Create a personal workspace

Open **Today** from the workspace switcher. If you have no projects, **Personal workspaces** in the Coding sidebar also takes you there. Choose **New chat** for a fresh start. Once you have a routine, choose **New routine** to make another.

1. Choose **Client update**, **Meeting follow-up**, **Research brief**, **Release notes** or **Start from scratch**. Choose **Software project** to go directly to Coding. For a custom suggestion, choose **Writing routine**, describe the task and choose **Suggest a setup**. For example, “Every Monday I turn garden notes into a short volunteer bulletin. Keep event codes intact.”
2. Edit the name, one to six fields and draft instructions. Choose **Create workspace**. Pick a different name to keep separate histories for two clients.
3. Fill in the fields. Write a title and output yourself or choose **Draft with Codex**. Review the suggestion and choose **Use draft** to bring it into the editor. If you changed the inputs while Codex was drafting, Relay asks before using the earlier response. Your updated inputs stay in place.
4. **Save entry** adds a snapshot to history. Use **Copy output** for the clipboard and **Clear for next** to start again. Saving an edited result adds a new entry. At 100 entries, remove an old one to make room.
5. For a repeat task, choose **Start next entry** beside a report in **History**. Check the details to reuse and choose where each goes. For example, move last week’s **Next steps** to **Progress this week**, then update the wording to reflect what actually happened. **Start draft** leaves the title and output blank and makes no Codex request. The original stays in History. If another window removes it and the dialog tells you it’s gone, close the dialog to return to your current entry. Starting a draft or opening a saved entry keeps unfinished work in **Draft recovery**. If Relay can’t keep your draft, it leaves it open.

**Prepare weekly reports.** Open **Automations** in a writing routine. **Learn from saved reports** is off by default. Turn it on before saving two different reports for the same named client or project. If clients share a project name, include a **Customer ID** field. Relay checks that both reports have the same ID, including capitalization. Select a report in **Suggested routine**, or expand a saved example and choose **View saved report**. Check the original inputs, report and saved correction without changing your new draft. Short references distinguish reports with the same title. Expand an example to mark a correction, such as “Use three bullets in the summary.” Matching feedback can become an optional preference. You can forget the examples without removing your reports from History.

To resume unfinished work, open **Automations** and use **Preview edits** to check the account, inputs and instructions. Choose **Reopen review** for the copy you want. Previewing or reopening keeps the work local.

Review the suggested steps, choose a linked Codex profile and fill in fresh values for every field. Try one draft or approve a weekly time. If Codex disconnects before approval, choose **Connection** in Automations, then **Reconnect Codex**. Relay checks the configured accounts. Queued work may resume. The current review keeps your notes and date, and waits for you to approve a run. If the sign-in changed, review it in **Settings → Connection**. If you open the same review in two windows, only the first approval schedules work. Check run history before choosing **Start a separate review** to run it again. Keep Relay running. Each run needs new values, including after restarting Relay. Schedules and past results survive a restart, but queued values are cleared because Relay cannot confirm the previous sign-in. Choose **Review report** to read the generated text. In **Run history**, **Accept report** and **Decline report** record your decision on the original. **Undo decision** returns it to **Needs review**. These choices stay local and leave your schedule, learned preferences and edited copies alone.

Choose **Open as draft** to edit a copy. **Saved from this run** shows the saved entry’s title, even if you rewrote the report. Reopening the original output or editing it in two windows keeps both drafts. Once one is saved, choose **Save as another entry** only if you want a second copy. Older entries can still show a match by title and output. Nothing is sent to a recipient. If two reports share a date, check their reference numbers in **Run history**. Expand **Approved inputs** to verify which report you’re about to change. If another window pauses or resumes the schedule, unchanged inputs stay visible. If they are replaced, open the review again. If Run history moves a different action under your pointer, check the automation number and select the action again. During a weekly run, choose **Cancel run** to stop this draft and keep next week’s date. **Pause** stops the current draft and holds the schedule until you resume it. **Disable** ends the schedule.

**If a routine backup fails**, keep Relay open. Choose **Retry backup** in the routine or in **Today → Continue working**. Until the warning clears, copy your latest text before quitting. The list may show an older version.

**Pause a setup.** Choose **Back to chat** to keep working on something else. Edited setups save automatically in this Mac app or browser profile. Anyone using that profile can find them under **Today → Drafts** by name, description, field or instruction. Reopening a setup sends nothing and creates no workspace. An untouched chat proposal stays in the original chat when you go back.

**Find and export a report.** In a routine, press ⌘F or Ctrl+F to search History by saved title or output. Use the matching passages to distinguish entries with similar titles. Search stays in this workspace and skips the input fields. Press Escape to clear it.

Choose the download icon beside a result to export that version while leaving the editor alone. For your current output, choose **Save a copy** beside Output or press ⌘S or Ctrl+S in the editor. Review the text and filename, then choose Markdown or plain text. The file contains exactly the displayed output in UTF-8. If you included a private detail in that text, remove it before exporting. The Mac app asks for a new file, and browsers use their download settings. Saving a file leaves History and draft recovery unchanged.

**Keep separate versions.** In a routine, choose **Back** to revise the description and **Return to fields** to keep editing. Picking another template keeps your earlier fields in Drafts. If two windows edit the same version, Relay keeps separate copies. **Discard… → Discard setup** removes only that setup. If a save fails, keep the window open and choose **Retry save**. After **Continue to designer**, look for the request in the new workspace’s builder. If Relay can’t save the request there, it keeps the setup in Today.

Names appear across this Relay installation. Definitions and history live in its SQLite database. In-progress entries use tab storage and a separate recovery copy in this browser when available. After closing a tab, open the same routine and choose **Draft recovery → Review draft → Reopen draft**. Another tab’s work stays separate. **Clear for next** removes the active recovery copy. Removing a history entry does not erase a copy in the editor. Reload to see another window’s history changes. The existing Content and Operations transfers do not include routine history.

If another window changes your routine, Relay pauses **Draft with Codex** and saving when it detects the conflict. Reload to review the new setup and your recovered edits. Check the fields before trying again.

Setup sends only the description to the selected Codex account when requested. Drafting sends the routine definition and current field values. Each request uses a separate read-only conversation without tools or a repository. History stays out of those requests. Relay never sends the finished message to recipients.

### Change a workspace by talking to Relay

In a routine choose **Talk to Relay**. Try “Put progress first, rename it Highlights, add a budget field and stack the sections.” Review the field matches, correct a source or ask a follow-up. **Apply changes** saves a new setup. Relay sends the setup, your request and the pending proposal to Codex. Draft values and entries stay local.

Saved entries retain their original labels. Values removed from the current draft appear under **Retired inputs**. Open **Setup history**, review an earlier version and choose **Restore setup** to bring the original fields back. Restoring a setup adds a version and leaves entries alone. If another tab changed the setup, reload to see the latest version. Save important work as an entry before clearing browser storage.

For a custom app, choose **Custom app** from a new chat on Today. You can also choose **Talk to Relay → Full workspace** inside a routine. Describe a dashboard or interactive tool, then choose **Build preview**. Ask for refinements, try the preview and choose **Use this app**. A dashboard can request permission to read up to 100 saved titles, dates and setup versions from this routine. That permission excludes inputs, drafts and output. **Use built-in view** returns to the routine.

Installing a preview keeps it running with your edits intact. Discarding it returns to the current app. If you replace a running app, **Previous session** lets you copy work such as an unsaved list with external actions disabled. This live view ends when you leave the app, reload or install another design. For saved session copies, see [Recover unfinished work](#recover-unfinished-work). **Edit app → App history** can restore up to five previous designs in this browser. If a change affects how the app stores data, review the warning before installing it.

### Recover unfinished work

- If a field edit cannot be saved, open **Field drafts** and select **This tab**. For ordinary edits, choose **Retry save** once storage is available. Deleting the tab-only copy leaves earlier saved copies intact. Copy unsaved values before closing the window if saving still fails.
- **Field drafts** keeps edits to generated app inputs in this browser, separately for each workspace or Coding project. Open it after a redesign or restart. Review suggested matches for empty fields, choose a new destination for a renamed field, or copy a removed value. In a record app, or when a saved choice differs from the current form, check the open record and choose each destination yourself. Look for the card title beside a repeated field name. **Restore fields** passes only your selection to the open app. It leaves the original draft available and never clicks app buttons. Some fields only support copying.
- Browser copies can contain private text and can remain after submitting a form. Use **Remove this draft** to delete a field draft. Sessions can include these values too. Remove those copies separately. Clearing site data removes these copies. If storage fills up or a field exceeds 131,072 UTF-16 code units, copy the edits before leaving the tab.
- For an unsaved list or board, choose **App sessions**, inspect the contents and choose **Resume session**. **Back to open work** returns to the original. Editing an automatically saved session starts a separate copy. **Remove this session** deletes a recovery copy and leaves the open app running.
- If the app changed, **Open earlier app** uses the matching design in app history with external actions disabled. You can still copy the data if the design is unavailable. Recovery never replays clicks or API calls.
- Relay starts saving a session after a local button changes supported state. It keeps the latest version for that session in the same browser and workspace or Coding project.
- After you allow an API action, automatic recovery pauses for that running app. Choose **Review session** to inspect the app definition and session values. They can contain private results. **Save local copy** keeps exactly one copy in this browser profile. Look for **Reviewed copy** in **App sessions**. Results outside the displayed data won’t reopen.
- New field edits in that app stay in the current tab. To keep a field draft separately, open **Field drafts**, select the draft marked **This tab** and choose **Review and save all fields → Save field copy**. Restoring a reviewed session or field keeps automatic saving paused. Review later changes again or copy them before leaving.
- Cards and rows can keep their own edits. For example, an unfinished note follows its task when the list is sorted. If the app hides or removes the task, look in **App sessions** for the original ID, field and value. Removing a row does not erase these recovery copies.
- For app authors, use `React.useRecordState(recordId, 'note', '')` in a row component. Give each record a permanent, unique string ID and a stable field name. Never recycle an ID or use a list position. The first edit starts recovery even without a button click. Ordinary React state and reducers are supported in the main Workspace component. Ordinary child state, mutable refs and unsupported values can prevent recovery. Use plain JSON values within the session limit of 131,072 UTF-16 code units and the renderer’s output limit.
- **Designer requests** save locally in the current Mac app or browser profile. Open the same workspace’s builder or the same Coding project’s **Settings → Workspace**. Under **Continue working**, choose **Reopen request** to edit an unsent routine change, layout request or full workspace request. Opening it sends nothing. Someone using the same profile can see these copies.
- For a routine, choose **Talk to Relay → Open proposal**. Review the field matches and up to four recent requests. Choose **Set aside** to keep the proposal under **Continue working** while you try a different idea. **Reopen request** brings back an unsent follow-up separately. If another window changed the setup, choose **Review latest fields**. Relay follows renamed and reordered fields. If a field was removed, choose a replacement or leave it empty. A new field with the same name starts empty.
- To recover a separate entry draft, choose **View unfinished entries** in the proposal or go to **Draft recovery** below the designer. Select an entry and choose **Reopen draft**. You can do this before or after applying a proposal. Removed answers appear under **Retired inputs**.
- For **Tools & layout**, choose **Open layout draft → Resume layout draft**. Review the preview and any unfinished component or API code. Choose **Keep design** when ready. The draft saves the design and source edits. It excludes data produced by interacting with the preview.
- For a **Full workspace** preview or unfinished code, choose **Open design draft**, then **Resume design draft** to run the preview checks. After a same-tab reload you can go straight to **Resume design draft**. If the installed app changed, **Revert edits** restores your draft’s last checked code when available. **Preview TSX** checks the code again. The installed app stays in place until you choose to replace it. This recovery includes unfinished API definitions. App inputs and session data have separate recovery controls above.
- If another window changes an open draft, choose **Save separate copy** or keep editing to save both versions. Use the trash button and **Discard copy** to remove an inactive draft. If a save fails, keep Relay open and choose **Retry save**.

To undo a saved data change, use **Recover app data** in the routine’s full workspace designer or **Workspace tools → App data** in a standalone app. Compare the current and earlier data, then restore the version you want. Relay keeps up to ten previous values per tool and storage API in local SQLite, including the value displaced by a restore. This history cannot recover a deleted database or unsaved app inputs.

After building, run `node --test test/routines-host.mjs test/reshape-host.mjs test/proposal-recovery-host.mjs test/layout-recovery-host.mjs test/field-drafts-host.mjs` for offline walkthroughs. The optional `node scripts/live-routines.mjs --live` and `node scripts/live-reshape.mjs --live` each use two real Default Codex turns in a temporary installation with synthetic data. Add `--dashboard` to the second command to generate a dashboard with up to three additional requests. Run `node scripts/live-designer.mjs --live` to test two restarts and a working shift planner with up to three real Codex turns.

## Switch workspaces

Click **Relay / Coding** at the top of the sidebar. In the other workspaces the destinations are always visible. Relay remembers your last workspace on this device.

- **Coding** keeps your Git projects, Codex threads, tools and review inbox.
- **Content** opens an editorial board. Choose **New post**, write a draft, set a channel and publish date, then save. Use **Calendar** to move a post to another day. Scheduling and publishing are tracking states. Relay does not post to external services.
- **Operations** opens a task list with a board option. Add an owner, notes and a due date. Mark a task blocked, complete it or reopen it. The owner is a label and receives no notifications.
- **Today** opens outstanding decisions from real repositories, blocked tasks and unfinished posts or tasks due today or earlier. Select an item to open it in context.

Content and Operations start empty and work without a repository or Codex connection. They share this installation’s SQLite database across projects and provider sign-ins. Save to keep changes. Unsaved edits stay in the current tab during switches and reloads. If another window saves first, you can load the latest version or save your work as a copy.

Use **Customize** to save a named view on this device with a layout, stage, date range and channel or owner filter. **Design a view** sends only your request and workspace type to the selected Codex account and returns a configuration you can edit before saving.

**Ask Codex** sends your prompt and workspace type, plus the open editor’s title and text when present. Follow-ups can include the last reply for the same unchanged document. The composer shows what will be included. Review the result and save it explicitly. These turns run in a temporary read-only folder without tools.

### Replace the workspace frontend

Choose **Build with Codex → Full workspace**, or enter `/ui full` followed by a request in Coding Quick search. Try “Make a writing studio with Dashboard and Help pages. Give me a Log session button that saves and shows the session count.” Coding uses the Office area for the new UI. Other workspaces use their main area. Navigation, account controls, permission dialogs and recovery remain in Relay.

**Build frontend** sends your request and current source, including API definitions, to your selected Codex profile. Relay checks the initial render and handler tests locally and may request repairs, up to three turns in total. **Frontend code** also accepts hand-written TSX and API definitions without a provider. Define `function Workspace({call, result})` with React in scope. Use synchronous hooks, native controls and inline styles. The isolated renderer has no DOM, imports, timers or network access. See the [supported elements and styles](src/frontends/protocol.ts) and [API contract](server/frontend-prompt.mjs).

Use **View preview** to try the controls. **Keep frontend** installs the code in this browser. A button can request one declared API action per click after installation. Relay asks for approval each time. Approved handlers can use scoped storage, read project resources in Coding or summarize active records in Content and Operations. After reopening the app, check [App sessions and Field drafts](#recover-unfinished-work) for unfinished edits. **Edit frontend** offers five prior versions. Restoring code leaves API data intact. **Use built-in view** returns to Relay and preserves the saved frontend.

After `npm run build`, run [the offline browser checks](test/full-frontend-host.mjs) with `node --test test/full-frontend-host.mjs test/session-recovery-host.mjs`. The [live studio trial](scripts/live-frontend.mjs) uses the Default Codex subscription and a disposable database with `npm run trial:frontend:live -- --live`.

### Build tools in any workspace

Choose **New workspace** and enter a name to start with a blank canvas. In Content, Operations, Today and custom workspaces, **Build with Codex** or **Cmd/Ctrl+K** opens the builder. Content and Operations also accept `/ui` in their assistant. In Coding, use `/ui` in chat or Quick search. Review the prompt, choose **Generate with Codex**, try the preview and choose **Keep design**. Reopen the builder to inspect code, refine the tool, undo a change or restore one of five previous versions.

- In Content, try `/ui Build a report that counts posts in review by channel. Refresh the totals only when I click Update.`
- In Operations, try `/ui Build a button that counts my blocked tasks and groups them by owner.`
- In a blank workspace, try `Build a session log with a persistent server tally, a Log session button and a Read total button.`

The builder uses the connected Codex profile selected for that workspace, initially Default. When multiple profiles are configured, choose one in the account menu. Drafts and generated views use the same selection. Changing accounts changes which subscription handles future requests. If a profile disconnects, Relay stops the turn. It never switches subscriptions automatically. The builder requires Codex’s isolated, structured turns. No separate API key is needed.

The workspace list and generated API stores live in Relay’s local SQLite database. Designs, version history, selected accounts and non-API component state stay in this browser. Restoring a design keeps saved posts, tasks and API data intact. Custom workspaces have independent identifiers and no connection to a coding checkout. They can run local tools, compute on explicit inputs and request isolated storage. Today has the same access. Content and Operations can additionally request the latest 100 active record summaries in their own workspace. Each approved read includes IDs, titles, stages, dates and channel or owner labels. Draft text, notes and archived records stay out. Reads are separate from writes to the tool’s own store. A tool cannot edit a post or task, publish externally or access arbitrary network services.

Run `npm run trial:desks` for the production browser and SQLite checks. After building, `npm run trial:desks:live -- --live` uses your Default account’s quota for three real Codex turns in a disposable installation. The trial retries once after a rate limit. For the [live builder trial](scripts/live-workspace-builder.mjs), run `npm run trial:builder:live -- --live` after building. It connects the installed Codex subscription as a named account with Default disconnected, using up to three turns each for Content, Operations, Custom and Today. Append one of those names to test only that workspace. Run `node scripts/live-api.mjs --live` for the Coding equivalent.

### Move tools and records between workspaces

Open **Workspace tools** beside **New workspace**. In Coding, open the workspace switcher first.

- Use **Tool templates** to add components and styles to the same kind of workspace. Relay checks for conflicting IDs and styles. Review access and try the preview before choosing **Keep design**.
- **Full workspace** transfers the saved TSX and handler definitions to a compatible workspace. Inspect the source, preview the interface, then choose **Keep frontend** or discard it. Preview cannot call live APIs. Templates omit stored data, approvals, history and account settings. Review source, labels and tests for embedded private text before sharing. In an existing installation, matching API IDs can reuse saved data after approval.
- **Data backups** exports all saved Content posts or Operations tasks, including archived records and their full text. Keep this plaintext JSON private. Files are limited to 64 MiB. Import rejects potential credentials. In the matching workspace, select the file, review the records and run a dry run. Confirm to create copies with new IDs. Rechecking the same file skips prior copies, even if someone has edited them. Changed source records produce new copies. A restore can stop partway through. Run the dry run again to resume. Backups cover records only. They exclude unsaved changes and private tool stores.

To try an approved write, ask Codex in Operations to “Build an intake form that creates a real task from a title and owner.” In Content, try “Save the headline and body I type as a new draft.” Each **Allow once** authorizes one local record with the exact values shown. The handler receives only those values. It cannot change the destination, edit an existing record, publish externally or notify anyone. The generated form accepts up to 2,048 characters of body text. Unsent builder prompts stay in the current tab through a reload, separately for each workspace and builder mode.

After a production build, run [the offline transfer checks](test/workspace-transfers.mjs) with `node --test test/workspace-transfers.mjs`. The [live intake trial](scripts/live-workspace-write.mjs) uses up to three Codex turns with `node scripts/live-workspace-write.mjs --live`.

## Try the demo

**Orbit** uses editable example data and makes no model calls. Choose **Try a connection** to review an automatic update from Nova to Pip. Choose **Save rule**, then **Open Nova’s task → Complete demo task**. With the suggested delivery timing, Pip receives the update immediately. Choose **Trace on Map** to highlight the route, then **View demo receipt** to open the update. Closing the guide leaves the demo changes intact.

In **Office**, choose **Play sample handoff** to follow the message from Fern to Nova and open its receipt. Reduced motion opens the receipt directly. Playback leaves history unchanged.

For a repeatable trial with four Codex threads in two temporary repositories, see the [automated coordination trial](PRODUCT.md#automated-coordination-trial). It uses scripted model responses.

1. In **Office**, select Bolt’s question. Choose **Use recommendation → Send and resume**, or send your own decision.
2. In the resolved question, choose **Implement session API → Complete demo task**. Completing the API releases Pip’s dependent tests and closes the task.
3. Reopen **Bolt → Tasks → Implement session API → Hand off result**. Check the recipient, enter the remaining work and choose **Send handoff**. On the receipt, choose **Record action**, enter the result and confirm.
4. In **Project tools**, check **Project brief** for the saved decision and **Changes** for an example patch. Restore the original scenario with **Settings → Project → Reset demo → Confirm reset of Orbit demo**.

## Connect agents on the Map

To practice with a disposable repository, run `npm run trial:first-use`. The exercise uses scripted replies and measures the first setup separately from delivery. For an [automated rehearsal](PRODUCT.md#timed-first-use), add `-- --rehearse`.

1. In an empty project, choose **+ → Build and review trio** in the composer. Check the lead, builder, reviewer and their accounts. Under **Optional connection**, keep Rio → Scout for this example, choose another direction or choose **No connection**. Choose **Create 3 agents**. This starts no turns.
2. Choose **Review rule** for the suggested connection from Rio to Scout.
3. Check the direction (**Rio → Scout**) and the delivery timing, then choose **Save rule**. By default the update shares the title and optional note with Scout’s next eligible assignment. To send sooner, **As soon as possible** can steer active work or use a separate turn.
4. Choose **Open Map → Rules**, then select the line from Rio to Scout on the canvas. Choose **New task for Rio**, enter a **Goal**, check the matching updates and choose **Assign task**. Once the task finishes and any required review is accepted, open **Latest update** or select the line in **Map → Messages** to see the delivery status.

For an existing project, open **Project tools → Team templates → Build and review trio → Preview**. If the project already has a lead, clear **Team lead** on Luna or confirm that you want to replace the lead. Opening the new team on the Map clears the mission filter.

To connect a different pair, drag the sender’s link handle toward the recipient. Check the highlighted card and the two names before releasing. Choose **Rule** for automatic updates. Saving a manually drawn rule returns to the Map.

With focus inside the Map, press **C** to find both agents in one window. On wide boards you can also click the magnifying glass next to **Connect**. Enter a unique sender name, press Enter, then repeat for the recipient. Choose a particular result when names overlap. **Change** returns to the sender. The pair opens for review.

### Draw a workflow

Choose **Map → All → Workflow**, **Missions → Plan → Builder**, or find **Workflow builder** with **Cmd/Ctrl+K**. Give the team a goal. A blank plan with two eligible agents offers **Build & review**, **Parallel research** and **Review and revise**. You can also start with your own stages.

1. Drag an agent onto empty canvas space to add a stage, or onto an existing stage to change its owner. Clicking a name assigns the selected stage. Edit its goal, scope, checks and context on the right.
2. Drag from the arrow on one stage to another stage. You can also select the arrow and then the receiving card. A stage with several inputs waits for all of them. A cycle is rejected. Stages with the same owner run one at a time.
3. Select a line to inspect the receiving instructions, check which result will be shared, require a verified commit or disconnect the stages. A code requirement waits for the commit in the receiving checkout. Relay does not merge it for you.
4. Drag cards or use **Alt+Arrow** on a card to move it. **Arrange** resets manual positions. Choose **Canvas style** for the grid, color, heading, avatars and connectors. **Match team map** uses your Map choices. Undo and redo cover stage edits in this draft.
5. Choose **Preview** to check owners, readiness and limits. **Launch mission** submits the draft. **Templates** saves reusable stages and **JSON** lets you review a portable workflow. Manual positions stay with this browser’s draft.

**Templates → Review and revise** creates one or two review rounds. Each review passes findings to the builder. The builder can report that no changes are needed. The plan ends with a separate final review. The stages are explicit, and you approve the reviews. It never adds more rounds on its own.

### Route future results

Choose **Map → Rules → Branches**. Pick the sender and drag to a recipient or select that recipient. Set a title condition, optional note, report inclusion and timing for each route. Try a title in **Test title** to see which routes match. Several can match the same task. The test sends nothing.

Name, copy or reopen these drafts in this browser. Choose **Review rules** to select which new rules to activate. Saving affects future completions and leaves existing rules intact. Edit an existing route from the Map’s Rules list.

### Choose what to share

In the composer, **Shorten** previews a shorter excerpt with an omission marker. Review the omitted material before sending. **Decisions** inserts an editable, versioned copy from the project brief. A warning appears if the source changes. To require a specific version for work, use a task decision requirement instead.

To send once, choose **Connect** and select two cards in order. Choose **Message**, **Question** or **Handoff**. Before sending, choose **Preview** to check the outgoing text, file references, any remaining work and delivery timing. **Edit** returns to your draft. A question can hold the sender’s assignment until a reply arrives. Escape cancels selection.

A **Rule** applies to subsequent task completions in this project, including tasks already in progress. Message-only turns and plans do not trigger it. Add an optional note and choose whether to include the first 2,400 characters of the final report. To limit which tasks trigger it, check **Only matching task titles** and enter a phrase such as “checkout”. The match ignores case and treats punctuation literally. Open **Preview message** to see how many of the sender’s last eight eligible task titles match. Try a sample or choose a completed task to see the exact update. Previewing sends nothing.

### Find and edit connections

On the unfiltered Map, choose **Rules**. Dragging from one agent to another opens the rule editor directly. To start from a selected sender, choose **New rule**, then the recipient. Select a line, then its completion rule to edit, pause, resume or remove it. **Latest update** opens the last receipt and returns to your edit. After several updates, choose **History** to check earlier deliveries.

The list shows each direction separately, including which rules share reports or may use another turn. Each direction links to its latest verified update and, if different, the newest one still waiting. If a rule couldn’t send, **Update skipped** shows the task and reason for its most recent verified skip in the last 200 Activity events. Check **Activity** for older events. With four or more rules you can search or filter by **With updates**, **Awaiting delivery** or **Recent skip**. **Show on map** locates the corresponding pair.

For a keyboard shortcut, press **Cmd/Ctrl+K**, type `connect Rio Scout` and press Enter. Review the direction and choose **Save rule**, or switch to a one-time message, question or handoff. A saved rule opens for editing. To see available recipients, type `connect Rio ->`. Use an arrow between multi-word names, as in `connect Scout Park -> Ari Lee`. Opening the review starts no turns.

To pick each agent in turn, press **Cmd/Ctrl+K** and choose **Connect agents**. Search the current project by name, role or account, then choose the sender and recipient. Review the new or existing rule, or switch to **Message** for a one-time send. Press Backspace in the empty recipient search to change the sender. You can assign a shortcut to **Connect agents** under **Settings → Shortcuts**.

Type `rule Rio Scout` in **Cmd/Ctrl+K** to find a saved rule. Matches with Rio as sender come first. Try `rule paused` to find paused connections. This searches the current project by agent and rule state. Notes, title filters and reports stay out of rule results.

Open **Matrix** in **Map → Rules** or **Map → Messages**. Rows are senders and columns are recipients. Use the magnifying glass (**Find pair**) to jump to a cell by name. Type the sender and press Enter, then do the same for the recipient. If several names match, choose from the list. From Messages, you can filter first. For example, choose **Questions** to count just the questions and open the latest matching receipt. Select a cell or use arrow keys, then choose **Add rule** or **Edit rule**. The swap button reverses the selection. Switch to **Messages** for counts in each direction, including pending deliveries. Choose **Latest receipt** to inspect one, or **Exchange** to open both chats and their conversation, even before the first message. Choose **Pending** to count unanswered questions and messages awaiting delivery. The previous and next buttons visit directions in order of their oldest pending message. Choose **Oldest pending** for its receipt. The matrix uses the active Map group and leaves out archived agents, ambiguous identities, dismissed and withdrawn messages.

### Inspect an exchange

On a line with messages, **View conversation** shows both sides in order. In that view or **Exchange**, change **Both directions** to a single sender to narrow the history and search results. Swapping the chats keeps that sender selected. Use **Find** or **Cmd/Ctrl+F** inside the conversation to search its full history. Choose any message for its receipt or write on behalf of either agent.

For a one-time message, question or handoff from an agent, choose **Find file** beside **Relevant files**. Search the sender’s checkout and select a path. Only the path goes into the draft. You can add line numbers such as `src/SignIn.tsx#L2-L4`. On the receipt, click a recognized path to inspect the current file in the sender’s checkout. Files may have changed since the message. Relay checks the checkout and location before reading.

To notify several people with the same settings, start a new rule on the Map and choose **Add recipients**. Pick individuals or choose a saved Map group, review the preview and add the new names. Check the extra names and accounts before saving. Existing directions keep their settings. Editing the group later leaves saved rules unchanged. Each recipient gets an independent rule with the same note, filter, report access and timing. Immediate delivery can start a turn per recipient. Existing connections are excluded. If another connection has the right settings, use **Copy settings from…** in the rule editor. Preview its note, title filter, report choice and timing. You can undo until the next settings edit. Check your recipients before saving.

Use **Map → Messages → Filter messages** to isolate pending exchanges. Choose **Awaiting reply** for questions that reached their recipient, **Awaiting delivery** for sends still in transit, **Blocked** for holds and failures, or **Deferred** for updates waiting for an assignment. Counts follow the selected mission, agent or pair. Switching layers clears this filter. Opening an exact receipt restores its place in the full history. Under **By type**, choose questions, replies or handoffs. A handoff that answers a question appears in both Replies and Handoffs. **Automatic task updates** includes both standing rules and one-time updates. Choose either source separately to check where an update came from.

Choose the star in a message receipt to keep it in **Messages → Starred**. For agent-to-agent traffic, choose **Map → Messages → Filter messages → Starred**, then **Replay** to follow just those exchanges. Stars stay in this browser and save the receipt identifiers without copying the message. A withdrawn message can still have a saved receipt, but it leaves the Map.

### Work with a pair

To assign work to a pair, select a connection and choose **Build and review**. You can also start from **Connect** before sending a message. Enter the mission goal, check the two stages and choose **Swap agents** if needed. **Launch mission** creates both assignments. The reviewer waits for the first stage, receives the result and returns a review for your approval. The review instruction asks the agent to leave files unchanged. It does not change its checkout permissions. When a result needs your approval, open **Review result** on the connection or in its conversation. Choose the relevant mission if the pair has several pending reviews.

The Map shows who builds and who reviews. When the last message was a reply, a single active rule between the pair suggests the direction outside mission views. A saved draft takes precedence. The pair shares that draft from either direction. Different worktrees start with **Require code in this owner’s checkout** enabled on the review. Relay waits for the commit. A [local fast-forward](#git-review-and-isolation) needs your approval. In **Progress**, choose **Show on Map** to open just that mission on the Work layer. If a draft underneath would be lost, use Back to return to it. A separate completion rule is optional. If enabled, the rule can send its own message alongside the prerequisite result.

To work with both agents, select a connection and choose **Split chats**. Without an existing connection, open one chat and choose **Thread options → Split chats** and the other agent. Each side has its own draft, search, task queue and send controls. **Send to teammate** suggests the agent on the other side unless you already named someone. Drag the divider or use the arrow keys to adjust the widths. Double-click it or press Enter to center it. On a phone, select a name to switch sides. The directional buttons open a message for review. Opening the chats starts no turns and sends no messages. On desktop, choose **Expand chat** beside the thread options for a full-width review. Select either name at the top to switch agents. **Restore split chats** or Escape returns to the previous widths and reopens Exchange if it was visible.

Choose **Exchange** for the pair’s searchable conversation, receipts and automatic updates. Open **Add rule** or select a delivery setting to edit the rule for that direction. On screens at least 1,110 pixels wide, use **Exchange position** to put the conversation on the left, in the center or on the right. Drag an inside edge or focus it and press the arrow keys. **Reset Exchange layout** centers the conversation and restores automatic width. Enter or a double-click restores automatic width. Relay remembers the width locally and returns to your previous chat split when you close Exchange. Check **Also show these messages in chats** to repeat each message on the sides. Chat search always includes them. On narrower screens, close **Exchange** to return to your drafts.

Choose **Pin split chats** to keep up to six pairs per project. Find a pair by either name in **Cmd/Ctrl+K** or open **Thread options → Split chats** from either side. Pins remember agent and account IDs, leaving message contents out. If storage is unavailable, your pins last until the tab reloads.

For larger teams, select a card and choose **Add map label** to give the agent a color and optional short label. These labels stay in this browser for that project. Choose **Find** or press **Cmd/Ctrl+F** on the canvas to search by name, role, label or current task. On teams with several accounts, use **Accounts** to search by connection too. During **Connect**, use **Find sender**, then **Find recipient** to reach the right person even when the whole Map is zoomed out. Enter selects a single match. Use the arrow keys to pick among several. Press Enter on an agent card to jump to its first connection. Escape returns to that card. Use **Show matches** to isolate the search results or **Select agents** to handpick a group across searches. Connect and Replay stay inside the group. **Show all** restores the previous view. Choose **Save group** to keep the name and agent IDs for this project in this browser. **Find → Saved groups** lets you preview who is still available, reopen a group, rename it or remove it.

In a message, question or handoff, open **Templates** to start from a suggestion or **Save draft** to reuse your own text within this project and message type. Check the preview before appending to or replacing your draft. Recipients, timing and linked task results stay out of saved templates. Check your text for private information before saving.

### Follow an exchange

In **Task details**, choose **Follow messages on Map** to watch an active assignment, even before its first exchange. **Replay messages on Map** opens a completed assignment at the earliest visible exchange. **All missions** indicates the Map will clear a mission filter that excludes the task.

Choose **Replay** to step through visible messages by send time. Select an agent or line first to narrow the sequence. Drag the slider, press play or step with the arrows. Pick a speed from 0.5× to 4×. Relay remembers it in this browser. With motion enabled, a hollow ring traces confirmed deliveries from sender to recipient. Live traffic uses a filled arrow. Open the excerpt for the receipt. The status reflects the latest known delivery. Replay reads history and never triggers a turn. During Replay the Connections panel becomes a timeline. Pick a row or use the arrow keys, Home or End to move between exchanges. Choose **Task** to find one assignment by title or ID and follow its exchanges across the selected agents. Replies stay with their original question. If the timeline is hidden, use **Show timeline**. Escape exits replay and restores the previous panel. During Replay, press **Cmd/Ctrl+F** to search the full text of the visible exchanges. Use ↑ and ↓ to move between matches, Enter to open the receipt and Escape to return to the timeline.

Choose **Sequence** in Replay to see each agent in a column. Follow the arrows from earlier messages at the top to later ones below. A label such as **+3m** means three minutes elapsed since the previous visible send. Filtering changes which sends are compared. Solid arrows show confirmed deliveries. Dashed arrows show messages without a confirmed delivery for this attempt. Select a row to inspect it, move with ↑ or ↓, or press Home or End. Use the receipt icon on the selected step to see the full message. Select **Sequence** again to return to the Map at the same step.

Enable **Follow** inside Replay to keep the newest visible exchange highlighted. On an empty **Messages** layer you can start following before the first message. Stepping back, moving the slider or focusing the message pauses following so you can inspect a receipt. Use **Pair only** to see just the sender and recipient of the current message. When they switch directions, both stay in place. Exiting Replay brings back the full Map.

### Control updates for a single task

In **New task**, expand **Notify on completion** or the current recipients under the assignee. For a standalone Codex task, choose how Relay should handle completion.

- **Use project rules** follows the rules active when the task finishes. Pick another agent to create a rule or edit an existing one. **Preview message** uses your draft goal. Saving a rule affects the whole project even if you cancel the task.
- **One-time update** replaces all project rules for this task. Choose a teammate, add an optional note and decide whether to include the report. By default only the title and note travel with the next eligible assignment. Immediate delivery may use another turn. A required review waits for approval. The planned Map connection opens the task. After delivery, open the message for its receipt.
- **No automatic updates** skips every completion rule for this task, including rules added later. Dependencies and ordinary messages are unaffected.

The one-time recipient stays bound to the original agents and accounts. Reassigning or archiving either endpoint turns off a pending one-time update. You can select new settings in **Edit** on an eligible task. A full deferred queue skips the update and records why in Activity. Reusing the task starts with project rules.

Each direction supports one completion rule. To add the other direction, select the active connection in **Rules** and choose **Add reverse rule**. Review the new sender and recipient. The draft starts with just the title and waits for the next assignment. Both the rule and its updates remember the accounts you reviewed. If an account no longer matches, check **Rules → Review accounts** before confirming future sharing. Earlier updates still require the original accounts. Updates include up to 240 characters of the task title and your note. Check the recipient’s account before sharing reports. By default the update waits for the next eligible assignment. A full deferred queue skips the update and records this in Activity. **As soon as possible** can steer active work or use another turn. Pausing or removing a rule leaves existing messages intact. Resuming starts with the next completion and skips work finished during the pause. Archiving an endpoint removes its rules.

If an automatic update is still waiting for an assignment, open its receipt. **Deliver separately → Confirm separate turn** moves that same update into its own turn. This uses tokens and counts toward the original task’s limits. It is available before the first attempt when the recipient is idle and no assignment filters or unresolved reviews apply. Pauses, account holds and capacity limits still apply. You can withdraw a queued update before dispatch.

### Work without a repository

Choose **New project → No repository**, name it and add an agent. In a Git project, choose **Add agent → Checkout → No checkout** to mix researchers, writers or other specialists with coding agents. Give them source material in the task context. A teammate can depend on their result. File scopes, code prerequisites and repository checks require an agent with a checkout.

These Codex agents use conversation context, skills and authorized Relay tools. They have no local shell or file tools. **Allow hosted web search** is off by default. Enable it only for work where sending queries outside the project is appropriate and the provider supports it. Agent YAML records `sandbox: no-checkout` and includes `web_search` in `tools` only when selected. Choose the workspace and web access when creating the agent. Full forks inherit them. A new helper created by a checkout-free lead also runs without Git and starts with web search off. Existing teammates keep their own access.

Relay still runs the local Codex app server. It supplies a temporary empty directory for thread setup, removes it before work starts and requests an empty execution environment. Project context, shared findings and delegation permissions still apply. This setting does not isolate confidential data from other authorized project members.

Run `npm run build && node test/no-repository-host.mjs` to check creation, task queuing and restart locally with Codex offline.

### Reuse a role or team

In **Add agent**, enter a name and describe any ongoing responsibility in **Role or purpose**. For example, an agent can summarize customer interviews. Use **Custom instructions** for standing guidance such as “Group feedback by theme and cite the original notes.” Give the agent its first assignment after creation.

- **Use a role preset** is optional. Preview a saved role, a teammate under **This project** or a built-in example such as **Independent reviewer**. Reusing a teammate starts a fresh conversation and keeps the draft’s account, checkout and team permissions. A role with no modules keeps your selected skills, tools and sandbox.
- Under **Skills & tools**, write reusable instructions with **New skill** or select an example such as **Source checks** or **Action items**. Expand a skill to inspect it or save a **New version**. Choose a version beside the skill, then **Apply modules**. The selected text accompanies each assignment. Choose **Read-only** to restrict Codex commands.
- Choose which optional Relay tools the agent can use for searching project information, publishing findings and checking delivery receipts. These tools are separate from the command sandbox. Messaging, team roles and delegation still follow project rules.
- **Save as role preset** keeps a draft for reuse. Once created, the thread and its forks keep the chosen skill versions, optional tools and sandbox. To change them, load the role on a new agent. Relay records a fingerprint of the modular definition on each attempt.

Open **YAML** to edit the definition. **Save version** adds a snapshot in this browser, grouped by agent name. Select a saved version, paste YAML or use **Open YAML file**, then **Apply YAML**. Review the instructions, tool list and sandbox before choosing **Create agent**. The account, checkout and team permissions stay with the draft. Download a `.agent.yaml` file in the browser or use copy and paste in the macOS app. Remove private information before sharing.

```yaml
schema: 1
harness: codex
name: Scout
role: Review API compatibility
instructions: Report breaking changes with file references.
sandbox: read-only
tools: [relay_lookup]
skills:
  - name: API contracts
    version: 1
    instructions: Compare public signatures with the last release and give a migration example for each change.
```

Relay accepts older files with just `name` and `role`. Omitted sandbox and tool settings default to workspace write and all three optional Relay tools. Skills travel inside the file. Optional `model` and `effort` strings override inherited preferences, subject to the chosen account and project policy. The sprite keeps its base color. Its right badge indicates a recognized model family and the left gauge shows reasoning effort. Expand **Model & reasoning** to inspect the draft settings.

To reuse one agent, choose **Edit agent → Save as role preset**. Review the current form, including unsaved instructions, before saving the preset. Remove anything private. This leaves the original agent unchanged. **New agent…** opens the role preview with a fresh identity. Check its name, connection and model before creation. Applying a role in **Add agent** keeps the current checkout unless you opt into the preset’s checkout setting. **Undo role** reverses the last application and keeps fields you edited afterward. Press **Cmd/Ctrl+K** and type a saved team or role name to open its preview for the current project. Check the roles and connections before creating anything.

**Team templates → Capture team** saves the active roles and their unpaused connections. Use **Choose agents** to filter the roster and keep only selected agents and connections between them. Choose **Connect agents** in the template editor to pick a sender and recipient in the diagram. Edit recipients and notes under each sender. If a name or purpose needs fixing, the button beside the warning takes you to that field, even on another agent. In Preview, **Proposed connections** shows the routes before anyone is created. When reusing a team, check the new agents, their accounts, delivery timing and any report sharing. Skipping a role skips its connections. Each suggested rule stays off until you review and save it, including rules imported from JSON.

For a larger team, choose **Feature squad → Preview → Create 4 agents → Review 3 rules**. Check the agent names, accounts, message contents and timing. Choose which directions to enable together, then save once. **Select all** is available when every suggestion waits for the next assignment and omits the final report. To edit the note or timing for one connection, use its individual **Review rule** button. Saving starts no turns.

### Customize the Map

For busy teams, choose **Customize → Map lines → Priority**. The canvas highlights blocking work, pending messages, rules needing review and selected routes. The Connections list, Matrix and Replay retain the full set for the current filters. Open **Who’s waiting** in Connections to follow each chain to the task or question that can unblock it.

**Customize → Card heading → Live** keeps the assignment on the card and shows the latest kind of operation still open. The extra count includes other open operations. Click the heading for the current turn and recent events. Idle cards and Replay keep the usual task label. The Orbit sample labels simulated activity.

**Customize → Card heading → Exchange** shows the latest visible message on each agent’s card. Verified completion updates show **Rule** or **One-time** and the task title. Open the excerpt to see the full receipt. During Replay the cards follow the selected message. A card without an exchange falls back to its task or role. Choose **Message and rule colors → Sender** to match each arrow and exchange heading to its sender’s card stripe. Two-way exchanges show a sender color at each arrowhead. Set a custom color with **Add map label**. Paused rules and account warnings keep their status colors.

**Customize → Focus connections** shows only the links for the selected agent or pair. Turn it off to keep other lines visible while the inspector follows your selection.

For a starting arrangement, open **Customize** and choose **Rows**, **Lead first**, **Pairs** or **Flow**. Pairs groups agents that share more links. Flow places senders above recipients using the current layer. It keeps cycles on one row and puts unconnected agents below. New traffic leaves the arrangement in place. Use **Undo** or **Redo** in Customize for up to 32 moves, resets and arrangements during this Map visit. With the canvas focused, use **Cmd/Ctrl+Z** or **Cmd/Ctrl+Shift+Z**. Loading saved positions or changing the team clears this history.

Use the grip at the top left of a card to drag it, drop it on a teammate to swap places, or use arrow keys with optional Shift for larger steps. **Reset layout** restores automatic placement. Positions are saved in this browser for the project and mission. A narrower screen can temporarily use automatic placement to prevent overlap.

Choose **Customize** to lead with the task, agent or role, show or hide details, and change the canvas color and grid. Enable **Compact cards** to fit more agents on desktop. Hand-arranged boards can stay taller to preserve saved positions. These preferences apply across Maps in this browser. Drag the background to pan. Hold **Option/Alt** and scroll to zoom at the pointer. Focus the canvas and use **+**, **−**, **0** or **F** to zoom, reset to 100% or fit the whole team. For a board larger than the viewport, open **Map overview** next to Fit when space allows. Click or drag the outlined area to pan, or use arrow keys and Home or End. Choose **Individual cards** to preview a single agent’s heading and details. Switch a field back to **Map** to follow your current layout, or select **Use map defaults** to clear that card’s overrides. These choices stay with that agent in this browser across the project’s layouts and missions.

To style several agents at once, open **Individual cards → Edit multiple cards**. Check the cards or choose **Select all**, change just the fields you want and choose **Apply changes**. **Keep mixed values** preserves each card’s setting for that field. **Use map default** makes that field follow the layout again.

Under **Connection badges**, choose **Labels**, **Icons** or **Counts**. Counts include all links on the selected layer for that pair. Select a badge for the individual entries. On **Messages**, two arrowheads mean the pair has sent messages both ways. The dash-dot lines on **Rules** show configured directions. A rule can exist before either agent has sent a message. Turn on **Preview messages** to see the latest visible message in each direction when hovering or focusing a badge. Escape closes the preview.

When the Map has at least 895 pixels of space, place **Connections** on the left, right or bottom in **Customize**. Drag the divider or focus it and press an arrow key. Hide the panel to make room for the canvas. Selecting an agent or line brings it back. Narrower Maps have an independent bottom drawer. Choose **Settings → Workspace → Chat and brief side** to place docked chats and the project brief on the left or right. Named layouts remember the side.

When the sidebar is hidden, your pinned chats appear under the project header outside focus mode. Click a name or move with arrow keys and press Enter. A draft indicator keeps the text private. Drag a pinned chat in the sidebar or use **Options → Move up** or **Move down**. This sets the order for that project’s sidebar, pin strip and List. **Follow agent sort** restores your usual order.

In **Customize → Individual cards**, preview a different avatar, accent and stripe, fill or border treatment for each teammate. Change several cards together without replacing unrelated custom fields. Turn on **Preview messages** and expand a badge to read the exchange or reply. When the overview is available, **Live activity** highlights agents currently at work.

The activity inspector can show a short, labeled code block from the current agent’s reply. It is reported text. **View current changes** opens the checkout, which can include other contributors. During replay, links open current files while check evidence is limited to what was recorded by that moment.

### Save a layout

Use **Settings → Workspace** to switch between **Simple** and **Full**. In Simple, hover or focus a card or reply to reveal secondary tools. Touch controls stay visible. Save the current mode and workflow canvas style with a named layout. **Export layout** previews the name and appearance settings for a JSON file. **Import layout** adds a separate entry. Choose **Restore** to apply it. Local project IDs, agent positions, account visibility and conversation contents stay out of the file. Check the name before sharing.

Drag pinned chats or docked Files to float or snap them. Positions are remembered per project. The layout bar on tools including Changes, Missions and Preview lets you float, resize a docked panel or use the full window. These tools retain their dialog focus while docked. In Terminal, **Split** shows two running sessions in the same checkout. **Show only** returns to one.

In **Settings → Workspace**, choose **Classic**, **Fjord**, **Grove** or **Clay** to preview a coordinated palette. A saved accent stays in effect until you choose **Match preset**. Named layouts remember the palette and accent. **Reset colors** leaves your pane settings alone.

Try a starter in **Settings → Workspace**. You can also press **Cmd/Ctrl+K**, type `starters` or `message flow`, and open a preview. Select the starter in Settings to apply it. A saved layout with an identical name appears first in search. **Blocker watch** fits compact cards and highlights priority lines. **Pending messages** filters to unanswered questions and messages awaiting delivery. Both preserve your selected group. **Message flow** fits the Messages layer and keeps your selected group. It shows recent message excerpts on cards, enables link previews and colors arrows by sender across Maps in this browser. **Team canvas** fits the Map, **Code review** leaves room for Files and chat beside a compact List, and **Activity watch** shows the Office with the feed on wide screens. To undo, reopen **Settings → Workspace** and choose **Undo** beside the name of the last starter you applied to that board. Applying a starter leaves card positions alone.

For a custom accent, choose **Settings → Workspace → Appearance → Custom**. Use the color picker or enter a six-digit hex value. Relay adjusts shades for contrast in light and dark themes. Select a preset to clear the override.

Under **Settings → Workspace → Appearance**, choose **Chat text size** and **Code text size** independently. The code setting applies to Files, Git diffs and code in chat. Both sizes are saved with new layouts.

Save a named layout in **Settings → Workspace** or **Map → Customize → Layouts** and switch by name with **Cmd/Ctrl+K**. Enter a **Layout name** and choose **Save layout**. After the first save, **Switch layouts** beside **Project tools** also opens the list. Both buttons use icons on phones. Use **Manage layouts** to edit it. Layouts remember the page, appearance, pane visibility, widths, chat docking and focus mode. A Map layout also restores zoom, card positions, layer and the Messages filter when the project and mission match. To keep a focused team, check **Include Map group** when saving or replacing a layout. The layout restores the exact members and group zoom only in the original project and mission. Missing agents stay unavailable. Leaving it unchecked saves the full Map. Layouts omit the selected conversation and playback. Choose **Duplicate layout** to give a saved view a new name and keep both versions. This copies the stored layout without switching views. Choose **Edit layout** to rename one. Check **Replace the saved view** to update it with the current workspace. Applying a layout does not send messages, change rules or reopen conversations.

## See how agents work together

Choose **Map** beside **Office** and **List**. Start with **Orbit** to see a simulated team. Real projects show the workers and exchanges managed through Relay. Separate Codex chats on the same machine do not appear automatically.

By default the assignment is the largest label on the desk or card. Idle agents show their role. The smaller name stays with the agent. When available, model and reasoning effort describe the active turn. **Next** marks defaults for a future turn. The map inspector shows both when they differ. Small pins on the avatars distinguish recognized model families. Relay hides these indicators when the data is stale.

From **Overview**, use **Back to** in the header to return to the last project and view visited in this tab, even with the sidebar closed. The Map remembers the layer and selected worker or connection separately for each project and mission in this tab. If the worker or connection disappears, the selection clears.

From **Messages**, open a peer receipt and choose **Show on Map** to focus that exact exchange, even in a long history. Choose **View in sequence** to jump directly to the matching arrow in Replay. **Show on Map · All missions** clears the current project’s mission filter when it would hide the exchange. The shortcut stays hidden while you answer, prepare a handoff or inspect a receipt inside another panel.

On a message receipt, select the sender or recipient to open their side of the exchange. Press Escape to return to the receipt. The sender’s thread shows the outgoing message. The recipient’s thread can jump to the recorded delivery once it arrives. If Relay cannot locate a unique entry, it opens the conversation without highlighting one. Verified questions and replies appear together at the top of either receipt. Expand each excerpt independently. Opening the opposite receipt and returning preserves your place and draft.

- **All** shows each agent’s assignment and status. Select a card to trace its connections, review a blocker or draft a message. The chat icon opens the thread directly. Press Escape to clear the selection.
- **Work** shows active delegation from lead to worker and dependencies from prerequisite to dependent. In Orbit, Bolt’s session API blocks Pip’s tests. Select their connection to find the question holding them up.
- **Messages** shows questions, replies and handoffs. The arrow follows the featured exchange. Select the line to see every exchange between that pair in this layer, including replies in the opposite direction. Open a record to check what was sent, when it arrived and whether the recipient reported acting on it. A past exchange can remain visible after both workers go idle. **Related task** shows the task’s current title when the exchange still has a clear source. For a reply, the title comes from the original question.
- **Files** groups agents by checkout. Workers in the same group see each other’s uncommitted edits. A fork may share a worktree with its source. A handoff between different worktrees carries context and file references. Integrate the changes before running tests that need both branches.

When a saved project has workers with the same name, look for the ID beside each name on the Map and in the conversation header. When the usual suffixes match, Map cards show a distinguishing tag. Open the thread to see the longer ID. You can also search **Messages** by the displayed name and ID. Selecting a worker still opens that worker’s own thread and account.

Use the mission filter to focus on one run. Office, Map and List remember it for each project when you reload this tab. **Clear mission filter** shows all work again. A new standalone task stays outside the mission. Check **Assign to** before sending, since the list includes agents outside the filter. On narrow screens, select a worker or open the connections panel below the map. When labels would overlap, the panel still lists every connection.

## Save your own slash commands

1. Open **Saved prompts** in the sidebar or Quick Open. Choose **New prompt**.
2. Give the command a name like `/cleanup` or `/code-review`. Paste the complete instructions into **Prompt**, review them and choose **Save prompt**.
3. In any agent chat, type the command and press **Enter**. Relay puts the instructions into the editor. Review the text and target before sending. Press **Escape** in the command menu to keep a slash command as plain text instead.

For example, save `Review {{area}} for regressions. Cite each file and line. Suggest a test for {{area}}.` as `/review-area`. Type `/review-area checkout` to prefill the first field. Review the preview and choose **Insert into chat**. Repeated names share one value. Turn off **Ask for values when inserting** to keep braces literal. For a prompt without fields, text after the command becomes a separate paragraph.

Use `/prompts` in chat to search, edit, rename, favorite or delete commands. Favorites appear first when you type `/`. You can also choose **Save prompt** on a draft or **Save as prompt** on one of your earlier messages. Select a passage first to save just that part. The library uses this browser’s local storage across projects. Clearing site data removes it. Keep secrets out of saved prompts.

To give feedback, highlight a passage of a completed agent reply and choose **Annotate reply**. Check the quote, write a comment or append a saved prompt, and choose **Add to draft**. Repeat to collect multiple comments before sending. A prompt inserted into a comment is plain text, so replace any placeholders yourself.

## Work in a repository

Choose **Open repository** and paste a local Git folder path or a local file URL. You can also pick one of the five most recently active repositories. Relay checks that the folder still belongs to the selected project.

If two projects have the same display name, use the short ID beside the name to follow a question from **Overview** or **Needs you** to **Messages**, **Map** and the worker’s conversation. Search for the ID in **Quick search** to check the repository path before replying. You can also give each project a distinct local name in its settings.

In an empty shared checkout, type a goal in **Office**, **Map** or **List**. Send it with the arrow or **Cmd/Ctrl+Enter**. Open the **Codex** menu to switch modes. **+** opens team templates, thread import, the workflow builder and workspace settings. All three modes use the Default Codex account. If the project is paused or Codex is offline, the button queues the work for later.

| Mode | What happens |
| --- | --- |
| **Codex** | Sending creates one developer and opens the conversation. Choose **Review** to hold completion for your approval. |
| **Build and review** | Sending creates two threads sharing the checkout. Rio implements the goal, then Scout gets the report and your success criteria. Scout is instructed to inspect the changes without editing. Both threads have file access. Review Scout’s result in **Inbox**. This creates a single mission with no standing message rule. |
| **Lead plans** | Sending creates Luna as team lead. A read-only planning turn proposes stages for your approval. Open **Inbox** to edit and launch the proposal or decline it. |

For example, try “Fix the checkout total when someone buys multiple items. Add a regression test for three items.” Use **Build and review** to get a second opinion. Use [team templates](#reuse-a-role-or-team) for custom roles, isolated checkouts or different accounts.

After typing a goal, choose **+ → Compare modes** for a local suggestion, initial turns and the per-task limit. The wording of the goal guides the suggestion. You choose the mode. Relay never switches it for you. See the [timed comparison](PRODUCT.md#ten-task-live-comparison) for how to measure the tradeoff.

For the first task or a handoff, use **Add expected result** to describe the checks or evidence you want. Request a review to see the expected result alongside the worker’s report in **Inbox** before marking the task complete. Changing the review choice for one assignment keeps the project default intact.

Relay saves your first assignment on this device for the current project and folder. Reopen the project to resume the prompt, expected result, mode and review choice. If another window changes the draft, choose **Keep a separate copy** to keep both versions. Use **Other drafts** to switch copies. Check the destination and review setting before accepting changed project settings. Reopening a draft never starts work.

If you add agents before sending the prompt, choose **Use in new task** when available. Check the suggested agent, goal, expected result and review setting. Relay keeps the original prompt and saves edits to the task separately. After restarting, choose **Review task draft**. Reattach any missing reference or explicitly continue without it. **Lead plans** still requires a reviewed plan. **Build and review** needs a connected pair. If delivery is uncertain, check Tasks before retrying. Relay reuses the request ID.

With one active, unfiltered connection, **Use draft · Build and review** opens an editable plan for the named pair. The first line becomes the goal. The remaining lines, expected result and review choice go to the builder. The second stage asks for your review. This plan stays in the tab until reload, separate from any saved draft for the same pair. If the response is lost, choose **Check launch** and retry the same plan.

When you submit directly from the first prompt, the request also stays in this tab’s session storage until Relay confirms it or you discard it. If the connection drops, **Retry** reuses the original request. Discarding a draft cannot cancel work already accepted. Check **Tasks** before replacing an unconfirmed request.

**Find Codex threads** is available under **+** in the first prompt, on the team map and in **Project tools**. If you have multiple accounts, select one before searching by name, ID or snippet. Switching accounts clears the previous results and preview. Selecting a conversation reads up to three recent turns and their recorded file names. This is a snapshot of history. Another Codex session can still be working even when the latest recorded turn has ended. A preview leaves the original conversation alone and starts no model turn.

Choose **Set up import** to review the agent name, role and thread ID, then confirm **Import thread**. Relay rechecks the checkout and excludes conversations that another worker already owns. Only conversations for this exact folder are listed. Open the appropriate checkout if the thread belongs to another worktree.

Choose **Refresh from Codex** in an idle thread’s menu to update its conversation. If a message ID is missing, invalid or conflicts with another entry, Relay stops the import or refresh and keeps the saved history unchanged. Check the original conversation in Codex before retrying.

Choose **Add agent** to name an agent, set a purpose, use an isolated checkout or resume an existing conversation. A new agent connects to a persistent Codex thread on its first assignment. To reuse one member of a team, select **Use a role preset**, review the instructions and model, then **Apply role**. Check the name, lead permissions and checkout before creating the agent.

Before dispatch, Relay checks for a known active turn on the destination thread. If another Codex session is using it, wait for that work to finish. A separate app server may keep its writer lock until you close that session. Inspect the conversation before choosing **Resume** in Relay. Activity checks rely on the Codex notifications and thread state available to this connection.

- **Fork from this reply** creates a separate agent with the original conversation through the selected final reply. Open an idle agent and choose the action on a completed answer. Both agents use the current files in the same checkout. Tasks and goals stay with the original. The new thread links back to the source reply. Relay checks the exact history before adding the agent. If Codex created a thread but Relay lost confirmation, check the Codex thread list before trying again.
- When two tabs edit the same agent, **Edit agent** shows what changed. Choose which edits to keep for conflicting fields. Your other draft edits stay in place. A remote rename can finish before a conflicting local save. If Relay reports a mismatch, check the thread name in Codex.
- **Set goal** gives one agent standing context for future assignments. Saving a goal uses no turns. A running turn keeps its original goal. Open the task’s attempt history to see which version was sent. Clearing the goal stops Relay from adding it to new turns. Codex may replay earlier goals from conversation history, including on a fork with an empty goal field. Use a fresh agent for a clean start. Search the current goal from Quick Search or the agent list.
- **Insert pinned lines** by typing `@line:` and part of the filename in the agent’s chat. Choose a pin with the arrow keys and press Tab or Enter. Relay checks the file in that checkout and inserts a reference such as `schema.ts#L2-L3` if it still matches. The code stays out of the draft and nothing is sent.
- **Insert a file path** in chat with the **@** button or type `@file:` followed by part of a name. Matching pins appear first. Choose with the arrow keys and insert with Enter or Tab. Escape leaves the text alone. This inserts only the checkout-relative path. It sends nothing and reads no source text. In a completed agent reply, open an underlined file reference such as `src/SignIn.tsx:12:5` or `src/SignIn.tsx#L12-L18` to read it in that agent’s current checkout. File contents can change after the reply. Relay checks the exact path and branch when you open it. If a filename is ambiguous, choose it directly in Files.
- Type `/connect Scout` in an agent’s chat to open the rule editor for updates to Scout. Select the intended teammate and review the settings before saving. Cancel keeps your command in the draft. In the chat’s **Messages** tab, choose a teammate from **Everyone** to see both directions and open **Message** or the rule button for that pair. The star filters saved receipts. Press **Cmd/Ctrl+F** to find text in the agent’s message history, including results and reported filenames. Enter focuses the first match.
- **Share reply with an agent** sends a reviewed excerpt on behalf of the agent who wrote it. Select text in a completed reply first, or choose a passage in the original text. **Use whole reply** is an explicit choice. Choose a recipient, check the outgoing text and delivery timing, then select **Send message**. The preview trims outer whitespace. Sharing leaves both chat drafts in place.
- **Address a teammate** from an agent thread with `/ask Scout: Which test failed?`, `/tell Rio: The fix is ready` or `/handoff Scout: Review the branch`. You can also choose a teammate from the list. Enter opens the addressed draft for review. Check both names and choose **Send** to send on behalf of the current agent. Cancel returns to the command.
- **Team** appears in a thread with delegated work. Select a lead assignment and use **Needs you** to find requests or **Done** to read results. Search by agent, task, file or report text. Your draft still goes to the agent named in the thread header.
- **Start from a template** by typing `/template` and part of a template name in chat. Select a saved project template or a built-in one and press Enter. Review the selection in **New task**, choose **Use template**, then edit the fields before choosing **Assign task**. Save recurring assignments with **Save as template** in a new task.
- **Thread commands** open local controls. Type `/` in an empty composer, use the arrow keys and press Enter. `/goal` opens the goal editor. Include a goal after the command to draft it, then choose **Save goal** when ready. `/task`, `/message`, `/queue`, `/activity`, `/brief`, `/usage` and `/profile` open their respective views. Press Escape to keep the command as literal text. File paths and unknown commands stay in your message.
- **Expand composer** gives you more space for a long draft in a regular or split chat. Choose **Restore composer** or press Escape in the editor. If a picker is open, Escape closes it first.
- **Chat** starts an assignment when idle. While a turn is active, **Steer now** changes direction. **Queue next** puts a separate task at the front. **Queue last** appends it after earlier ready tasks. Queue position is independent of prerequisites. Add a dependency when work must wait for a result. Quote a reply to keep the relevant text in view. You can edit or cancel queued work. Chat shows the next queued assignment and known reasons it is waiting, including a paused queue, missing connection or usage limit. The thread menu supports interrupt, fork, refresh and archive. Restore an agent from **List → Archived**.
- **Thread options → Pause agent queue** holds new assignments and incoming messages for just that agent. Submitted turns keep running and you can still steer them. **Resume** in the thread releases the queue. The project pause and all prerequisites and budgets still apply. The setting survives a restart. A lead can see paused queues when choosing teammates.
- **New task** captures a goal, context, expected result and file scope. Choose prerequisites under **Start after…**. From an agent’s **Tasks** tab, choose a queue number to pick a new position. With the number focused, press **↑** or **↓** to move one place. **Move to front** promotes urgent work. If the queue changed in another tab, review the new order first. Active work continues and prerequisites still apply. Enable review to hold dependent tasks until you accept the result. Request changes to send feedback to the owner.
- Open **New task → Unsent tasks** to recover a draft you closed in this tab. This includes tasks started from **Project brief** while they still require the selected decision. Review the restored draft before sending. If you close it during a disconnect, wait for the project to reconnect. When Relay cannot verify the owner or requirements, copy the saved text and review the settings in a new task.
- If the agent or checkout changes while you write, select the recipient again. If only settings or team permissions changed, review the agent and choose **Use current settings**.
- If Relay loses confirmation, choose **Open matching task** when available. This finds a single task by the original request ID. Compare its current contents with your draft before sending edits. A retry with a different agent or delegation policy cannot create another copy of the same assignment. Changing the goal or other task details can create a new task.
- Relay keeps up to eight drafts per project and 64 per tab in memory until reload. This excludes the demo, edits, subtasks, attached evidence and drafts opened from Git or Files.
- **Task templates** cover reviews, bug fixes, tests and planning. Save a custom template for recurring work. It remembers the task fields and review preference. Pick the owner and prerequisites for each assignment.
- **Team lead** enables delegation. Ask the lead to plan and delegate a task, or assign subtasks yourself. The lead resumes to review its children’s results. That review cannot launch another round of delegation. Assign a new goal to request more work. A team size limit above the current roster permits automatic agent creation. Zero disables that permission. Manual additions remain available.
- If a new lead has nobody to delegate to, choose **Add teammate** or **Agent limits** from the empty chat or new task form. You can keep the current draft and still ask the lead to work alone.
- In **Result evidence**, compare **Expected outcome** with **Worker report**. Open the attempt under **Verification** for the checkout, turn ID and recorded revisions. **Compare commits** opens the recorded range when both commits are available and differ. The diff excludes local edits. A passing check before the turn only covers the starting revision. Inspect the changes and [verify the final revision](#verify-a-final-revision) before accepting. Use **Send back** to request a revision. Relay sends the assignment followed by your latest feedback as the next user message.
- Open **Review history** on the task or its next Inbox review to see what you asked the worker to change. Each request preserves the original report and feedback. New requests also save the expected outcome and link to the exact run and commands when Relay can confirm the match. Older requests can show the original text without a run link.
- Open the lead assignment to check **Subtasks**. With multiple subtasks, the collapsed view links to the next blocker. Permission requests come first. A question between agents stays visible without counting as a request for you. Review outstanding decisions, file scopes, who assigned each task and which workers have reported. A cancelled subtask counts as a report for the lead. It cannot satisfy a code requirement.
- **Overview** ranks decisions and work to check across repositories. Expand a project to see its missions, queued assignments and dependencies. Open a specific prerequisite, thread or decision directly. **Inbox** collects questions, approvals, reviews and failures. Enable browser notifications under **Settings → Connection** while a tab is open. The local server continues when the tab closes. Pause a project to hold new assignments and deliveries. Active turns continue.

To review a plan before any delegation, choose your lead in **New task**, check **Draft a mission for my review** and select **Request plan**. Relay requests one read-only Codex turn with network access and approvals disabled. The lead can inspect the team. Relay holds peer deliveries and blocks delegation, messaging, notes and permission requests during planning. A proposal can contain up to 12 stages assigned to existing agents.

Relay withholds a proposal if Codex reports a completed file change or settings that conflict with the requested read-only, offline, approval-free planning turn. Inspect the thread and checkout before retrying. Relay cannot detect unreported changes.

The lead can suggest one additional specialist for a specific stage. The stage keeps its original owner unless you change it. In the editable draft, choose **Review specialist** to see the assignment, files and expected result. Use **Choose existing** or review a new agent’s role, instructions, account, model and checkout. **Create and select** adds a non-lead agent to the project immediately. Automatic assignments from the lead are off for this agent unless you opt in. If the plan changes during creation, check the updated stage and explicitly select the new agent again. **Skip** leaves the team unchanged. Neither choice launches the mission.

Review the proposal in **Inbox** or the lead’s conversation. Decline it, or open a separate editable draft to adjust owners, dependencies, review requirements and a turn limit. Only **Launch mission** starts the stages. The original plan remains linked to the mission. If Relay cannot verify the thread’s original permissions, planning stops before dispatch. After planning, the next ordinary turn on the loaded thread explicitly restores its prior settings.

Before launching a mission, check any stage marked **New launch blocked**. If Relay detects a changed Codex sign-in or a thread bound to another profile or provider, change the owner or review **Connection settings**. The proposal or scheduled review stays open and no stage starts. A disconnected agent with a valid profile can still queue work. If a launch reply was lost, **Retry same launch** checks the original request.

If a saved agent’s profile is missing, you can still queue a mission for a correctly bound thread. Relay waits for the original profile and never substitutes Default. Moving work that closes an interruption or failure still requires a configured recipient.

From a GitHub issue or pull request, choose **Plan mission** to prepare a saved workflow. Select the one stage that should receive the item URL as a reference. The draft stays separate from your other drafts, with a fresh run ID and no inherited turn limit. Review existing linked work, repair unavailable owners, then launch. No issue body, reviewer discussion or GitHub URL is added to the saved workflow. The resulting mission links back to the original item.

If someone edits a linked task, launches another mission for the item or changes the intended agent, review the updated work and recipient before assigning again. These checks use Relay’s local records. Refresh GitHub separately to see remote changes.

GitHub item details group related mission runs and show outstanding stages. Open a run to inspect its progress. If another stage completes after you fetched the pull request checks, refresh GitHub before relying on that comparison. A successful local task does not establish that CI ran on its changes.

For checks with identical names, Relay uses the check IDs returned by GitHub to distinguish runs. If those IDs are missing or ambiguous, inspect GitHub before relying on the comparison. A change in which run failed can invalidate a repair draft even when the overall result stayed the same.

Once a mission launches, use **All missions** in **Office**, **Map** or **List** to focus on one run. Office keeps everyone visible, highlights participants and shows when an owner is working on something else. List narrows to participants. Select the task or message count to inspect that run. **Fit** temporarily arranges desks in a grid if your saved positions would overlap on this screen.

In **Progress → Decision status**, inspect which stages require a decision, compare their accepted versions and open the exact task to review a change. Counts separate unfinished stages that need a decision from downstream waits and past work.

In **Tasks** and **Messages**, filter by one or more mission runs across repositories, then use **Save view**. The view follows the original assignments, delegated work and linked conversations through renames and reassignments. A missing run stays marked as unavailable. The **Needs action** filter shows assignments with a direct request, including those sharing a turn limit. Open a task to see which prerequisite needs attention. Inbox remains independent of mission selection.

After accepting a mission, choose **Missions → Progress → Save this process**. Name it, enter new reusable stage goals and select **Save process**. Relay saves the dependency graph and review requirements in this browser. It leaves the old goal, owners, decisions, GitHub references, approvals and schedules behind. Saving starts no work.

Choose **Saved processes → Prepare new run**. Enter the new issue as the mission goal, choose fresh owners and a turn limit, and select current decisions where needed. Reconfigure any flagged checks with new success criteria and verify the new commit at review. Preview and launch are separate steps.

For a multi-stage mission, open **Progress → Reuse stage layout** to review the current dependency graph, code gates and review requirements. **Create separate draft** gives you fresh stage IDs and blank goals, assignments and turn cap. Reopen the same shortcut to continue that draft. Relay keeps the original run and any unrelated drafts intact. Some layouts with external prerequisites cannot be reused.

While a mission draft is open, **Review owner changes** flags a change to the selected agent, goal, instructions, effective model or delegation authority. For a lead, this includes changes to the next model, reasoning level or reasoning hold of an eligible teammate, even if that teammate owns no stages. Review the current values before launch. Once work is queued, stages take their settings when each turn starts.

Mission drafts and saved workflows detect edits from other tabs. Review a changed draft before launching. The same protection applies to JSON preview and import.

New tasks from **Files**, **GitHub**, **Git review**, **Preview** and **Terminal** separate the selected **Reference** from the instructions you type in **Context**. Review the reference, edit it or remove it before assigning. Confirm any file paths you want the team to treat as the assignment’s scope. References stay with the task and are sent to Codex as untrusted material, even after editing. Templates exclude them. The encoded limit is 96 KiB. Previous tasks retain their original context.

When drafting from a saved Preview check, review the app URL, query string, steps and observations before sending them to an agent. Screenshots stay in this browser. Removing the reference creates an ordinary, unlinked task. Follow-up drafts use the latest linked task’s current owner.

If the check or target changes during a retest, copy any notes before going back and reviewing it again. A known branch or checkout mismatch keeps the manual result separate from the task. Relay cannot verify which code a local URL serves.

In **Preview → Checkout shortcut**, select a checkout, load a trusted loopback page and choose **Remember server**. The shortcut keeps only the server origin in this browser. **Use URL** fills the address bar without making a request. Confirm which app is running before pressing **Load**. Bookmarks and saved checks may include the full URL.

For completed fixes and pending reviews, **Preview checks** shows whether a linked check still needs a manual retest for that attempt. An earlier pass stays attached to the earlier attempt. Choose **Retest fix** to inspect the URL before loading it.

Under **Preview → Checks**, choose **Due** for the latest linked attempts still awaiting a verdict or **Failed** to revisit a manual failure. **All** includes historical and unlinked checks. Open the linked review or task to inspect the work. Only **Open preview** loads the app.

A check keeps its current task link and up to four earlier task links in this browser. A previous task can lead you to the current fix. Inspect recorded turns and checkout information under **Checks**. Choose **Retest fix** in a linked task to inspect the saved URL and viewport before loading the app. Repeat the steps manually. For a completed Codex turn, Relay associates your observation with its assignment version, owner, turn and available Git details. A later attempt makes it a prior result. Check which build is serving the URL yourself. A page load alone cannot verify the build or prove a fix. A manual pass does not satisfy a required command check.

Check the checkout path above the Git comparison. You can switch files and reload while writing a comment in the same window. If the line changes, open **Review → Unfinished comments** to copy or discard the text. Choose **Add to review** beside the original line to include a comment in a task. Save or cancel edits to collected comments before drafting the task.

After quitting Relay, return to the same checkout, agent, branch and comparison and choose **Restore review**. Each window saves its own local copy. If you have several copies, use the filename and time to choose one. A copy open in another window remains there. Choose **Discard saved review** and confirm to remove a closed copy.

The restart copy contains comment text, relative file locations and line fingerprints. Relay reads the source again on restore. If a line changed, find the previous wording and any unfinished rewrite under **Review**. Comments flagged by the local privacy filter, including URLs and likely credentials, stay in the current window. Copy those before quitting. If a write fails, keep the window open and use **Retry save**.

Use **Back to review** in a new task opened directly from Git to return to your comments and keep the draft. When you draft a task from a Git review, your comments stay in **Context**. Each numbered comment points to the matching code and line in **Reference**. Check the paths before assigning and remove anything the agent should not receive.

In a working-tree diff, choose **Open in Files** or select an underlined new line number. Relay checks the checkout and patch again, then verifies the selected lines against the file before highlighting them. If the diff changed, return to **Changes** and review the current version. Removed lines and historical comparisons stay in the diff viewer.

In a conversation, use **New task from reply** on a completed answer. Select text first to share just that passage. If the rendered selection is ambiguous, choose the exact passage from the original text. The new task carries a read-only reference. Relay rechecks the source before saving, and keeps the saved excerpt if the original later changes. Older conversations may need **Refresh from Codex** before a reply can be referenced.

To pass a finished result between local projects, open a completed task and choose **Send to another project**. Select the passage to share, choose an existing agent in another checkout, write the goal and expected result, then review the destination and exact text. The destination gets a queued assignment under its own permissions, limits and review settings. Relay sends only the selected text as an untrusted reference alongside your new instructions. The receiving thread can retain or repeat that text. Check it for sensitive information.

When names overlap, compare the agent identifiers and current profiles in the picker, then check the recipient again in the preview. Relay checks the destination profile before copying the excerpt. Resolve any changed sign-in, missing profile or conflicting thread binding first. A configured offline account can still receive a queued task. You can follow the handoff in **Overview** or from either task. Profile labels follow the current roster and can change after the handoff.

If Relay loses the reply to **Assign task**, reopen **Send to another project** from the same result in the same browser tab. When Relay can verify the saved assignment, **Open assigned task** takes you straight to it. The receipt shows the current checkout. If the task is missing, check its destination before retrying. Relay never resends automatically. The tab keeps only a fingerprint and a retry ID for the most recent pending assignment. Reloading clears unsent text.

During review, expand **Destination context** to check the receiving project’s brief, recent decision versions and the number of deferred messages ready for a new assignment. Once opened, this review stays in effect even if you collapse it. A change to that guidance or the eligible message list before assignment requires another review. Your draft stays available. The actual inputs can still change while the assignment waits in the destination queue.

Choose **Pause if guidance changes** to check the destination brief and recent decision versions again before the first submission. If either changes while the task waits, only that task pauses. Open the paused task from **Inbox** or follow **Shared guidance changed** on the original task’s destination link. Choose **Review shared guidance**, compare the revisions and **Confirm current guidance**. Confirmation can start work if other checks pass. A further change before submission requires another review. If the same change holds several handoffs, you can [review them together](#review-a-guidance-change-on-several-handoffs).

Choose **Limit to current messages** if later arrivals should wait. Only messages that were ready at review and are still eligible can attach to the first attempt. If the list was empty, the first attempt skips all deferred messages. Another assignment can receive a message first. The receiving thread still has its history. A retry or a new turn triggered by a peer answer uses the normal queue.

Use either option or both. Open the receiving task to see pending reviews and message receipts. **Run history** compares the guidance at handoff with the submitted version and shows how many messages were selected, included or left for later. A failed connection before submission keeps the limit for the next start. The guidance check ends at the first submission, even if the connection drops before Codex acknowledges it. If confirmation was lost, check the turn before retrying.

Changes to the destination agent’s settings before you submit require a new review. At dispatch the assigned agent uses its current settings. Follow the links on either task to check progress. The excerpt and recipient stay fixed. To send a different excerpt or choose a different agent, start again from the original task. A second assignment for the same result and recipient requires explicit review, even after cancellation. This action shares no files, grants no access to the other checkout and creates no dependency. It requires a recorded completed Codex turn. Demo tasks and planning proposals are excluded.

When a response is lost, retry an unchanged submission from the same form. Relay reuses its request ID. A chat retry keeps the original target turn and action, including across tabs. Editing the draft starts a new request.

Editing a task starts from its latest saved fields. If another tab changes the assignment, your draft stays visible. Copy any edits you want to keep before choosing **Reload assignment**. Relay also checks the current owner and turn before cancelling or moving work.

A draft keeps its recipient when you change the sender. If that would send a message to the same thread, **To** clears and you choose again. If either thread disappears, the composer keeps your text and asks you to review the address.

When a Codex agent receives a peer question, Relay includes the asker’s stable ID for an explicit reply when that ID is unambiguous. If the name changes while the agent is answering, it can still use the ID. A running turn keeps its original roster. An agent can call `relay_team` to check for new teammates. A name that changed hands stays unavailable for the rest of that turn.

When you ask a question on behalf of an agent, check **Question source**. If the sender changes turns while you type, Relay keeps the draft. Review the new assignment before choosing **Use current source**. Only send if that work should wait for the answer.

When two agents attempt more than six automatic messages to active turns in a minute, Relay holds the exchange for review in the inbox. Inspect the pending messages and allow six more or stop the exchange. Stopping dismisses the held messages and interrupts assignments waiting for those answers. Direct instructions, replies to open questions and unrelated work can continue.

Relay asks Codex to disable native goal continuations and native subagents for the threads it runs. This keeps new turns and delegation under the Relay scheduler. It leaves goals in external Codex clients intact. The tested CLI can retain native delegation tools on previously created or imported threads and their forks. Start a fresh agent in Relay for managed delegation. Avoid using the same live thread from another client.

Live turns, messages and delegation can consume Codex usage. Agents have workspace-write access with on-request approvals. Open trusted repositories and manage active threads from one client. Use **Refresh from Codex** after working elsewhere.

### Edit or hand off code

In **Files**, select line numbers and choose **Edit lines**. Preview an edit and download a patch or prepare an agent task. The editor keeps a local draft and never directly writes to the checkout. It needs a complete preview. The maximum is 500 lines per side and 12,000 combined reference characters. Files with a byte order mark or mixed line endings cannot be exported as patches.

From docked Files, drag selected lines or a small complete file to a Map card in the same checkout. You can also activate the handle to choose an agent. Review the task draft before assigning. A request for review leaves existing agent permissions in effect.

Use **Changes → Worktrees** to compare two agents’ versions of a file. For new tasks, review the suggested owner before assigning. **Overview** flags potential duplicate work when goals or active file scopes overlap. Check with the owners before changing assignments.

## Project tools

Open **Tools** in the toolbar or press **Cmd/Ctrl+Shift+P**. Choose a different project at the top or pin a tool beside the launcher. Shortcuts in a thread use that agent’s checkout when available. Use **Edit shortcuts** to pin and reorder up to four actions or saved layouts. Look for them in the toolbar on wide screens and inside **Tools** on small screens. When you open Tools, Files or a new message over a draft, use Back to return. A project switch warns before dropping unsaved text that Relay can’t recover. Closing an editor directly can still discard changes.

| Tool | What you can do |
| --- | --- |
| Missions | Map a goal to stages, assign owners and draw dependencies. Check **Preview** for free slots, shared owners, reviews and potential file overlaps. Try a different slot limit without changing settings. Save the plan as a reusable workflow. Launch creates all tasks together. Follow progress and open a blocker from the affected stage. |
| Team templates | Capture an existing team or start with a preset. Review names, roles, models, checkouts and accounts before creating agents. Local account choices stay in the preview and out of exported templates. If an account disconnects, reconnect it and continue the batch. Agents already created keep their original assignments. If the lead changes during creation, review the replacement again. |
| Attention center | Review related questions, see downstream work, or catch up on recent events. **Answer together** lets you select 2–25 matching ordinary questions in one project. Compare each agent’s reasoning and recommendations, confirm the recipients and check the receipt for unanswered questions. Ordinary unsent group drafts stay in the current tab for up to 30 minutes, until reload or until the reviewed work changes. Permissions and reviews stay separate. Snooze a thread from its menu or hide it until its next update. A blocker or permission request brings it back. |
| Usage | Set project concurrency and turn allowances per root assignment, including delegated work and peer exchanges. A zero limit is unlimited. Check remaining turns and near-limit warnings. Renew a held budget explicitly from the inbox. **Check quota** reads available account windows from Codex on demand. |
| Files | Browse the shared or an agent’s checkout. Search for literal text, optionally matching case. Choose **Search here** on a folder or enter a checkout-relative file or directory. Use Next and Previous to page through matches. Select lines to add a cited excerpt to an editable task. Previews are capped at 256 KiB. Check excerpts for secrets before submitting. |
| Terminal | Open **Project shells** to see active terminals across checkouts. Attach to one, open a new shell or inspect a script before running it. Send selected output to a task draft. |
| Changes | Compare a branch or the current checkout, collect line comments and turn them into a single editable task for an agent. |
| GitHub | Inspect issues, pull requests, checks and reviews from a GitHub.com origin using a signed-in local `gh`. Choose **Track locally** to compare checks and review status on refresh. Open related tasks or prepare follow-up work. This viewer is read-only. [Publish and merge](#deliver-a-pull-request) require separate approval from a tested result. |
| Preview | Open a trusted loopback app, bookmark it, mark a location and draft feedback for an agent. **Save check** records steps and observations. **Retest** lets you repeat the steps and record a manual verdict. Bookmarks require an explicit load. Some apps block framing or require cookies. |
| Project brief | Edit goals, constraints and conventions. Correct a decision or finding and follow it back to its source. |

Before launching a mission, open **Preview → Accounts & models**. Check each owner’s stages, connection and next model and reasoning level against that account’s catalog. Unknown support means Relay lacks current information. Check quota in **Usage & limits**. This preview leaves assignments and account choices unchanged.

With multiple accounts, open **Settings → Project → Account recommendations → Review accounts** to rank which profiles Relay may suggest. Optionally choose preferred accounts for leads and workers from that list. In **Accounts & models**, expand the approved order to see why a profile matched or was skipped. Review matching agents and their queue status. Relay checks every unpinned stage for that owner against each candidate’s checkout before suggesting an idle alternative. It skips agents with unknown file scope or a declared overlap with active work or an independent stage. A compatible account can still have no available agent.

When at least two slots are free, Relay can help keep independent stages on separate queues. If two idle agents on the same approved account qualify, it favors one without another starting stage in the draft. The account order and role preferences still apply. The forecast shows what could start under the current limits.

To change an assignment before launch, open **Launch preview → Accounts & models**. Pin the stages that should stay with the current agent. If an eligible alternative is idle, choose **Review switch**. Check the proposed agent, account, checkout, settings and stage list. **Apply to draft** moves that owner’s unpinned stages together. **Keep owner** leaves the plan unchanged. Review the updated forecast before launching. Neither action starts work or changes an agent’s account.

Pins stay in the draft in this browser across reloads. Changing a stage’s owner or account clears that pin. If browser storage is unavailable, pins last for this tab only. Templates and exports omit them. An account can go offline after you apply a switch. Work waits on the selected agent until you intervene or it can start. Relay never chooses a replacement on its own.

When an account is offline or signed out, go to **Overview → Work to check**. If the next task can be compared with another agent on an approved account, **Compare agents** opens its [reassignment review](#move-an-assignment-between-agents) with the original owner still selected. Use **Connection settings** to restore the original profile. Replies and other immediate messages stay with their thread.

If **Thread account mismatch** appears in Overview, Relay could not verify a queued agent’s saved thread against its configured account. Open the affected thread and check the profile before reassigning the work. A signed-in account alone cannot clear this hold.

Provider permissions remain unverified. Manual quota checks stay in this tab for up to five minutes or until the reported reset. A full window, including an additional limit whose scope is unknown, rules out a suggestion. After a disconnect, refresh previously checked accounts in **Usage**. An unchecked quota gives no assurance of remaining capacity.

During a mission, open **Progress → Mission conversation** to see who owns each stage, what is holding it up and which handoff was most recent. Open an exchange for its receipt or a report for its source task. Reading the conversation starts no turns. Approvals stay in **Inbox**.

For long conversations, start with **Jump to pending reply** to reach a waiting exchange. Relay shows recent messages from each stage, open questions and the latest handoff. Choose **Show more** on a stage to read earlier messages. Keyboard focus moves to the first newly shown receipt.

Choose **Ask an agent**, select the stage and the exact recipient, then choose **Send question**. Check the agent ID when names match. The question queues a separate turn against that stage’s budget. Include any necessary details in your question. Relay does not append the stage result. An unsent draft stays in this browser when storage is available. Open the same receipt from the mission or the recipient’s **Mission questions** in Team Map.

If a question will wait for an account, check the recipient and profile in the warning. You can still queue it while that profile is offline. **Mission conversation** and **Team Map** show the account reason on the message next in line. Open the receipt to reconnect the original profile or inspect a mismatched thread. A queued question only needs to be sent once.

Select a line range in Files and choose **Pin lines** to keep up to eight locations per checkout. Find a saved path or line range in Files or **Quick search**. Search lists pins for the current project when the checkout and branch are unambiguous. Source text stays out of the pin. Changed or incomplete files open without the old selection and show a warning. For a long list of shortcuts, switch between pinned files, pinned lines and recent files using the counts in Files.

When you assign from Files, Relay rereads the cited ranges and compares them with the originals. If they changed, review a proposed refresh or keep the current text. A different checkout requires a new selection. These checks apply to the open draft. They cannot lock the source or refresh an already saved task.

In a chat with unsent instructions, choose **Task with files** to copy the text into a separate assignment. Select lines from the agent’s checkout and review the excerpts before opening the task editor. Your original chat draft stays in place. Assigning the task leaves any active turn running.

Open **Files** and select a path to preview it. Open another file to show tabs for up to eight recently viewed files in this checkout. Switching tabs reads the file again. If its preview matches, Relay restores your selected lines, scroll position, Find and Markdown view. Use the arrow keys to focus a tab, Enter to open it and Delete to close it. The **File tabs** menu lists open paths and the last three files you closed. Reopening a file reads it again and restores your place only if the preview still matches. Tabs and closed-file history last until you close Files or switch checkouts.

You can paste a checkout-relative location such as `src/main.tsx:42:7` or `src/main.tsx#L42-L54` in **Filter files**. Relay checks for literal filenames first and offers a choice for ambiguous locations. Choose **Go to line** or press **Cmd/Ctrl+G** to select a line or range such as `42-57` in the loaded preview. Press Escape to cancel the jump. **Pin file** saves up to eight paths for that checkout and branch in this browser. **Recent** shows up to six other paths opened in this tab. These shortcuts save paths only. Opening one reads the current file, including after a branch is recreated at the same location.

### Schedule a workflow review

In a repository, open **Missions → Plan → Templates**, save or select a workflow and choose **Schedule review**. Choose a future date, local time and time zone. Relay supports one-time, daily and weekly reviews. A calendar badge beside **Inbox** counts due reviews separately from decisions. A due review never starts a Codex turn on its own.

Open a review to edit a separate copy. Check the stages, agents, dependencies and limits, then choose **Review launch** and **Launch once**. **Skip review** also asks for confirmation. One choice covers all the missed dates shown, even after a restart. **Progress** records the dates for each launch. Later occurrences need fresh approval. Pausing a schedule discards pending dates after confirmation. Resuming picks the next future date.

The host stores timing, a template ID and a fingerprint. Template text and review drafts stay in the browser until you submit work. If the template changes or is unavailable, use **Manage schedule** to relink a saved template, or skip the review. A launch checks the schedule, displayed date range and selected agent settings again. Queued stages still use the effective settings when they start.

### Planning and following up

In a manual mission plan, choose **Decisions** and **Require** to pin the reviewed version of a project decision on every stage. A changed decision needs a new review. Plans with decision requirements stay local to that project and cannot be scheduled or exported as reusable workflows.

In **Missions → Progress**, choose **Compare runs** to inspect two runs in this project. Matching stages show differences in evidence, checks, owners and confirmed turns. Runs with different or ambiguous stage definitions stay separate.

Open **Missions → Progress → Review blockers** to see which decision would free the most stages. Follow the link to the exact request, check, prerequisite or paused queue. Each affected stage counts once, including stages waiting indirectly. If every unfinished stage is waiting on a delivered question and the recipient finished without replying, **Stalled handoff** opens the existing Inbox request. Answer there to unblock work.

In **Missions → Progress**, choose **Export summary** to preview a Markdown handoff. By default it uses stage numbers and agent aliases. You can include agent names, a verified GitHub link or specific excerpts from completed results. Inspect the exact text before copying or downloading. If progress changes while you review, refresh the summary and select any optional details again.

In a pull request, open **Inline reviews** to see file locations, discussion excerpts and resolved or outdated labels. Relay reads up to eight threads and the first two comments in each. Follow the GitHub link for the full discussion. Choose **Review follow-up**, check the recipient and any related work, then choose **Refresh & draft**. Relay rechecks the PR and opens an editable task with the selected feedback as a reference. You write the instructions and decide whether to assign it.

- In **Missions → Plan → JSON**, inspect a workflow, preview an import and choose the agents. If a selected owner becomes unavailable or changes name, role or checkout, review that choice again. Apply the plan to a draft and launch when ready. Team templates also support JSON import and export. Check exported text for project details or secrets. Shared templates include your typed fields and can contain names.
- Mission previews estimate contention from the latest snapshot and declared file scopes. “Independent” means the stage has no prerequisites. In **Preview → What if?**, try a concurrency limit to estimate which stages can take a first turn. Enter zero to try unlimited slots. This leaves project settings and the queue unchanged. The scheduler checks actual conditions at dispatch.
- Choose **Add excerpt** to collect up to six ranges from one checkout. **Review excerpts** shows the combined text and file scope before you create the task. File searches stop at 750 files, 8 MiB read or 100 matching lines. The preview indicates incomplete results. Review the exact source text before submitting an assignment. Source-based drafts stay in memory when you go back to their tool. Closing the parent tool discards those edits.
- Track up to 12 GitHub items per project and repository in this browser. List refresh compares visible items. Under **Tracked**, use **Refresh tracked** to check up to four saved items, starting with those outside the current page. **Refresh next** continues through the rest. Cancelling keeps finished comparisons and ignores the pending response. The current GitHub request can still finish on the host. New tasks keep a project-specific GitHub link even when you edit the context. Uncheck the link to remove it. Older tasks are recognized from their generated heading and URL. The tool warns when it finds unfinished work. If another tab starts or reassigns related work while you draft, review the updated list before creating a separate task.
- **Check every 2 minutes while Tracked is visible** opts into bounded refreshes. The visible panel reads up to four tracked items at a time, advancing through the list. Leaving the panel, hiding the tab or encountering a failed or incomplete read stops monitoring. Existing ownership and acknowledgement rules still apply. A new failure can lead to a reviewed repair draft. No task starts automatically.
- On a tracked pull request, **Mark reviewed** records your place in this browser. Refresh the details to compare the head commit, checks and submitted review metadata. Partial reads can limit the comparison. This action sends nothing to GitHub.
- Add a PNG or JPEG screenshot when saving a Preview check, then compare it with the latest retest. Choose **Compare screenshots** to switch between images or move a divider when their dimensions match. Images stay in this browser. Review them for private information. Opening a task from the check links the created assignment to that observation.
- Preview stores saved checks in your browser, including the full URL. Keep credentials out of URLs and notes. A check records what you observed. It does not automatically run a browser test.

The usage ledger counts attempts at dispatch, including unconfirmed starts and retries. Steering an existing turn does not start another. Token observations can be incomplete. Quota is account-wide and can change outside Relay. Usage marks an elapsed reset window or a failed refresh as a previous reading. Refresh to check the current allowance. In **Usage → Set token prices**, enter project-wide USD rates per million uncached input, cached input and output tokens. Estimated savings compare the two input rates for reported cached tokens. Rates stay in this browser and apply to all models in the project. Incomplete coverage is marked and unknown tokens remain unpriced. Treat these as estimates only. Mission stages have separate root assignments. Set a **Turn limit** in the mission plan to cap total starts across its stages, children, retries and peer turns. When exhausted, one inbox decision lists affected work. Increase the limit explicitly from **Usage**. Renewing a task’s budget leaves the mission limit in place. Templates and JSON exports omit this run-specific limit. Catch-up uses recent project events, with up to 200 entries per project.

In **New task → Assignment ceiling**, set an optional limit before the first turn starts. Leave the field blank to keep the existing defaults. Use **Usage → Assignment ceilings** to limit the lifetime starts of one top-level assignment. Its delegated tasks, retries and automatic peer turns share the ceiling. A running turn can finish. Raise or remove the ceiling to allow more starts. Renewing the project allowance leaves lifetime use intact. Other project and mission limits still apply.

If a message retry is held by a limit, open its receipt in **Usage**. Choose **Dismiss retry** to leave it in history without raising the limit. This can free the recipient for other work. Dismissing a question can interrupt the assignment awaiting the answer. Replies tied to a task require their own review.

If a tracked pull request changes while its task draft is open, review the change before submitting. **Refresh PR** opens the latest detail and **Back to task** preserves your edits. **Keep my draft** confirms that specific change. Relay compares observations in this browser. It does not poll GitHub.

Open **Overview → GitHub changes** to see outstanding changes from your tracked items across projects. These are the latest observations in this browser. Opening an item checks its current details. Acknowledge it when you finish reviewing.

On a tracked open pull request, choose **Review follow-up** when checks start failing, review feedback changes, or GitHub reports new conflicts or a branch falling behind its base. GitHub’s status alone does not identify conflicting files or the base commit. Inspect the observed change and any related work. **Refresh & draft** rereads the pull request and prepares an editable reference if the revision and feedback still match. Write a goal before assigning. This is a manual check. A newer change can arrive after the refresh. Relay leaves the pull request and tracking baseline untouched.

For a newly failing, non-draft PR, **Review follow-up → Save repair draft** offers a separate one-turn assignment. Choose a non-lead Codex agent with a clean checkout of the exact PR head. Relay needs complete check results with at most 20 unique check IDs. The draft survives a restart and uses a fixed instruction without remote titles, logs or comments. Inspect it in Tracked or on the PR before **Start one-turn repair**. Relay reads GitHub again before charging a turn. A changed head, owner or failure blocks dispatch. If the draft is stale, discard it. Review the result and run the local check yourself. A [tested receipt watch](#watch-a-tested-pull-request) and a tracked draft share one repair per head.

After a task linked to a tracked pull request completes, choose **Refresh checks**. Relay distinguishes the last check it read from a result read after completion and compares the two latest manual observations. It can detect a different base branch name. It does not check for new commits on the same base branch.

### Running local commands

In **Tools → Files**, choose **Dock files** to keep selected code beside the workspace. Use the divider to resize or move the pane to the opposite side. On a smaller screen, **Open pinned files** shows the same selection above your chat. **Back**, **Close** and Escape return to your draft with the file still pinned. Use **Undock files** to release the pane. Each project keeps its own open file pane for the current session. A layout stores the width and side. It never saves source text or opens a file.

On desktops, **Dock terminal** puts Terminal below the workspace. Drag the upper divider or use Up and Down on it to resize. Press **Shift+Escape** to leave terminal input. Use **Undock terminal** to return to the dialog. Named workspace layouts remember the preferred position and height. Restoring a layout never starts a shell.

In Terminal, select a complete checkout-relative location such as `src/app.ts:42:7` and choose **Open in Files**. It resolves from the terminal’s configured checkout, even after a shell `cd`. Back returns to the shell.

Terminals run on the Relay host with your local account’s access. Opening a shell reads your shell’s startup files. Inspect project code before trusting a command. Relay lists npm scripts and optional root-level `relay.json` actions. Use version 1 to label commands by purpose and include a short description.

```json
{
  "version": 1,
  "actions": {
    "smoke": {
      "purpose": "check",
      "command": "npm run check && npm test",
      "description": "Run type checking and the test suite."
    },
    "preview": { "purpose": "dev", "command": "npm run dev" }
  }
}
```

The Terminal lists all four purposes. Task checks prioritize declared `check` actions and exclude commands marked `setup`, `dev` or `cleanup`. String actions and npm scripts remain available in both places. Each list shows up to 100 eligible actions. Descriptions are one line of up to 160 characters. The repository supplies these labels. Check the command yourself.

While attached to a running `dev` action, choose **Open Preview** to see its checkout. Enter or select a trusted loopback URL, verify the address and choose **Load**. Relay never loads a URL from terminal output automatically. **Back** returns to the terminal.

Review the command and any npm pre/post steps, then choose **Run**. A change to the command requires a new review. For `relay.json` commands containing `npm` and package scripts whose steps call `npm`, changing the root `package.json` also invalidates the review. Rerun affected checks before acceptance. Relay shows declared steps for simple root npm commands. Review other scripts, dependencies and shell behavior in the repository. Shells and recent output survive panel and browser closure while the server is running. Stop shells explicitly before shutting down Relay. Archiving a worker leaves its shell running. If no active agent has access to that checkout, you can stop it with confirmation from **Project shells**. Press **Shift+Escape** to move keyboard focus out of the terminal. Output stays out of the shared project record unless you send an excerpt. Demo projects have no shell.

### Require a check before work starts

For a new lead task, open **Automatic delegation** and select **Require a check before reviewing delegated work**. The lead can start immediately. If the lead delegates, Relay waits for the reports and then puts one check request in Inbox. No delegation means no extra check. This checks the lead’s checkout, so integrate any work from separate branches before running it. Relay never runs the command automatically.

You can also require a check before the first turn. If you select both options, the initial check won’t count toward the review.

1. Select **Require a passing check before starting** on a local assignment. Open the waiting task from Tasks or Inbox.
2. Select **Review checks**, then choose a command from `relay.json` or an npm script in `package.json`. Inspect the checkout, revision, command and lifecycle steps. Only **Run check** starts the command. An approval expires after five minutes.
3. The command must exit successfully in the same clean Git checkout. Other prerequisites, pauses and turn limits still apply. Open the task to inspect its check history or stop a running check. A failed, interrupted or stale check needs a fresh review.

To waive the check for an existing review, edit the task and clear **Require a passing check for this delegated review**. Outstanding work still needs to finish. A new batch of delegated work will require another check.

Checks require a named branch, a committed revision, no Git-visible changes, and no active Relay turns or terminals in that checkout. They run on macOS or Linux with closed input, a temporary home and a two-minute command limit. Review only commands you trust. They run with your local account’s file and network access. Ignored files, external inputs and changes made and reverted between observations fall outside the evidence. Submodules and sparse or hidden index entries are unsupported.

Relay retains exit status, timing, revision, command fingerprint, byte counts and output digests. It discards the output itself. The exact successful run is linked from the assignment attempt. Editing or reassigning the task requires a new pass. After an unexpected shutdown, inspect the checkout and any remaining processes before trying again.

If the latest check failed or timed out, choose **Prepare repair** to send the original agent a separate assignment. Review its goal and expected result. Relay attaches a summary of that run, leaving out command text, approval and output. Each run can have one repair. It requires your review and disables automatic delegation. The original task still waits for a fresh passing check.

### Verify a final revision

Open a pending result in **Inbox → Result evidence**. If Relay observed the completed Codex attempt finish on a clean, committed branch, choose **Verify final revision**. Review the checkout, commit, command and any npm lifecycle steps. Previewing the command leaves the decision open and runs nothing.

Choose **Run check** to require a pass for this review. The same [local command restrictions](#require-a-check-before-work-starts) apply. While the check runs, wait or choose **Stop check**. If it fails, stops or is interrupted, run a fresh check or choose **Send back** after it finishes. A requested revision gets its own review.

**Accept result** is a separate decision. After a final check starts, Relay requires the latest passing run, rechecks the branch, clean commit and command, and links the run to the acceptance receipt. Earlier starting checks do not count. You can still accept an ordinary report without starting a final check. Its receipt records that no final check was made. Uncommitted changes and recovered replies without a recorded final commit need manual verification. Acceptance never publishes or merges code.

### Deliver a pull request

1. Use a clean feature branch with the latest default branch as an ancestor. Push it separately to the GitHub.com origin. Relay uses the host’s signed-in GitHub CLI. In **Overview → Tested results**, open the accepted receipt and choose **Preview pull request**. Confirm the account, destination, diff, title and body. The title comes from the commit subject. The body names the tested revision. Relay does not upload review transcripts or command output.
2. **Publish pull request** creates the PR on GitHub and may trigger CI. An existing matching PR opens for review. Choose **Inspect checks and reviews** to see details and track changes. Use **Refresh delivery** for a fresh merge decision.
3. **Merge pull request** needs a separate approval, a matching head, a non-draft PR with successful checks, an approved review and a clean merge status. Relay rereads the remote before writing. The [GitHub merge request](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) pins the head SHA. A simultaneous change to the destination or base can still affect the remote operation. Relay checks the actual destination and both merge parents before recording a verified receipt. If confirmation fails, inspect GitHub before retrying. The remote action may have completed.

Previews expire after five minutes and are single use. This workflow supports readable text diffs up to 512 KiB. Integrate and retest any changed revision before creating a new approval. Use branch protection on GitHub for server-side requirements.

### Watch a tested pull request

On a non-draft PR awaiting CI, open **Refresh delivery → Authorize one CI repair**. Inspect the proposed owner, account and exact local command. Only approve a trusted checkout. The command can execute code the agent changes, with local access. Relay polls while the server runs for up to 24 hours. **Stop CI automation** ends the authorization. Stop an active turn or command separately from the task.

One verified failure can start one Codex repair on that PR revision. For a pair, the original builder gets the repair when the completed dependency produced the reviewed commit. Relay checks the repository, branches, signed-in GitHub identity, worker settings and failure again before dispatch. It passes no GitHub logs, job names or comments into the task. Incomplete check lists and ambiguous failures stay unassigned. Changes to the checkout, command, identity or PR can stop automation.

A clean descendant with changed content on the same branch gets one automatic rerun of the approved local check. Inspect the new result in Inbox. Acceptance requires the original check to pass. Push the reviewed revision separately and refresh GitHub for the actual CI result. A second failure needs human attention. The local retest verifies only the selected command.

## Choose defaults and organize the workspace

### Build a custom component

Try `/ui Build a focus log with a session name, a duration picker, Log and Reset buttons, a running total and a bar chart of the last 10 sessions.` Enter it in the new thread composer, an open thread or **Cmd/Ctrl+K** Quick search. Press **Enter** to open **Settings → Workspace**. A saved personal `/ui` command takes priority in chat. Quick search always opens the workspace designer.

**Generate with Codex** or **Cmd/Ctrl+Enter** uses the Codex account selected for this workspace. When available Relay requests the model’s advertised default reasoning effort. Each turn runs in a temporary read-only thread outside your checkout. Relay sends your prompt, the current design including UI and API source and their tests, excerpts of Relay’s validation rules and a diagram of the workspace when available. The diagram uses measured boxes and colors. It omits text, media and generated components. Keep secrets out of prompts and code. Project data and saved component state stay local during generation.

**Review and repair with Codex** is on by default. A request uses at most three turns total. After local checks, Codex can review the candidate source and a layout diagram of the first changed component rendered with sample data. Check failures or review feedback can trigger a repair. A third-turn repair receives local checks only. Disable this option for single-turn generation. **Preview code** checks manual edits locally.

Codex can write JavaScript to build new tools with their own calculations, forms, filters, clocks, charts and interactions. Components appear under the workspace header or sidebar search, above the first prompt or inside chat. Codex can also restyle the sidebar, header, work views, prompt and chat or add simple panels with existing shortcuts.

- **View workspace** lets you try a preview. **Refine** requests another change. **Component code** lets you inspect and edit the JavaScript. Choose **Preview code** to test edits locally.
- In Coding, **Keep design** saves the design across projects in this browser. Each project has its own component data. **Discard** drops preview changes. Changing a component's source or ID starts it with fresh browser data. **Undo design** restores the last saved version and its data. **Reset design** removes the active design. Named layouts and their exports are separate.
- Relay checks repeated rendering, probes up to eight enabled controls per component, replays generated interaction steps and measures layouts at two widths. The checks simulate built-in actions and run generated API code against fixtures. **Fix with Codex** sends the failed source and diagnostic for another attempt. Runtime errors stop the affected component and offer **Retry**.

Try `/ui Add a button to read the Git diff for README.md and show the changes.` The preview lists [requested capabilities](server/component-contract.mjs). **Keep design** enables requests. Each operation needs a button click followed by **Allow once** in Relay’s own dialog. **Deny** cancels the operation. Preview, automatic tests and background updates cannot authorize actions.

- Read a project text file, inspect filtered Git changes or list open issues and pull requests from the reviewed GitHub origin using the host’s signed-in `gh`. Results are limited to 8,000 serialized characters. Whole-checkout diffs inspect up to 12 changed files and skip renames. Relay filters recognized private content. Check the requested target before sharing. After a read, component state and further edits in that instance stay in memory until it closes.
- Add a Codex agent, then separately approve an assignment to an existing agent. Adding an agent starts no work. An approved task may run immediately, use provider credits and change the checkout. Undoing a design does not undo project actions.

The [component runtime](src/design/runtime/worker.ts) runs each render in a fresh QuickJS environment in a dedicated browser worker. Relay validates and draws the returned [view tree](src/design/component-view-spec.mjs). Components have no direct DOM, filesystem, shell or network access. They can show shortcuts to existing Relay actions that the user activates. They cannot modify Relay's backend, Settings or approval dialogs. The [project snapshot](src/design/componentData.ts) includes the project name, branch, agent names and roles, task titles and statuses, issue count and flags for stale or truncated data. User interactions save up to 12,000 JSON characters of state per component per project in browser storage. The limit is four components per design and 18,000 characters of source per component.

### Generate a backend API and its controls together

Try `/ui Build a project review counter. Log review should increment a tally on the server that survives a restart.` Or ask for `/ui Show how many recent Git commits have subjects that start with Fix.` Codex can write both the interface and a [new handler](server/component-api.mjs) with typed arguments, requested resources and executable examples. Each definition travels with its component. Relay runs the selected handler on demand in a fresh [QuickJS server worker](server/component-api-worker.mjs) with time, memory and output limits. You can inspect and edit both sources in **Component code**.

Before preview, the host runs the generated handler tests on sample inputs and replays the UI checks against the handler. Tests have no project or database access. **Keep design** makes the tool available. Every real call still requires **Allow once**. The dialog shows the API, arguments, project, resource scope and **Inspect source**. Review what the handler receives before continuing.

- In Coding, handlers can compute on typed inputs, read up to four declared project text files (12,000 characters each), inspect the filtered file index or process up to 50 recent Git commit subjects, dates and short hashes. They cannot access arbitrary URLs, run commands, install packages, edit checkout files or change Relay permissions.
- A storage handler has a private JSON document of up to 32 KiB, scoped by project or workspace, component ID and API ID. It cannot also read repository resources. Relay checks revisions and records retries in [SQLite](server/component-api-store.mjs). No credentials should be stored here.
- API components keep browser form data and results in memory. Server data survives restart, editing the handler, undo and design reset. Reusing the same IDs in that project addresses the same data. Removing the project or resetting the demo clears that project's stored API data.

### Adjust built-in settings

For built-in preferences, try `/ui dark mode, compact spacing, larger chat text, hide Activity`. Review **Local settings** and choose **Apply** to use those changes offline. Unmatched phrases stay in the field. **Undo layout change** reverses the last local prompt in this tab while its settings are still unchanged.

Open **Composer, panels and sidebar links** to set the new thread prompt position in Office and Map, keep its tools expanded, set fonts and corners, choose sidebar links and resize panels. Full-width chat applies when you open a thread. Save the result as a named layout to reuse these choices. The startup page stays local to your preferences.

| Scope | Example |
| --- | --- |
| Settings → Project | Choose a default model and reasoning effort when the CLI advertises them. Set review, worktree and team size defaults. |
| Edit agent | Give the reviewer higher reasoning effort and instructions to report regressions with file references. Clear overrides to inherit compatible project defaults. The running turn and its history show the settings sent at launch. Changes apply to the next turn. An unsupported reasoning level falls back to a compatible value when available. |
| Sidebar | Pin projects and agents, drag agents to reorder them, and collapse inactive projects. Display names and folder colors are local labels. |
| Settings → Workspace | Choose the starting view, theme, office backdrop, density, motion, agent labels, sorting, chat docking and send key. |

### Set reasoning effort by role

Open **Settings → Project → Role effort policy** in a local project. Choose **Medium** or **High** as the worker default and review the next settings for each agent before saving. The policy starts off and applies only to this project.

- The designated lead uses the highest reasoning level Relay recognizes for that account and model. Calling an agent “Captain” in its role description does not make it the lead.
- Other agents keep a supported Medium or High preference. Otherwise they use the worker default, then the other allowed level when necessary. An Extra High preset cannot raise a worker above High.
- You can set a **Lead model** and a **Worker model**. An agent’s own model takes precedence. Choose **Inherit** to use the project model or the account’s default. The preview shows the source of each choice. A role model unavailable on the assigned account holds the next turn there.
- If Relay cannot confirm a compatible model and effort, queued work waits. **Inbox** shows one reasoning hold per affected agent, linked to the next assignment or message. Open **Connection** to refresh the account, **Edit agent** to set an override, or **Project settings** to review the policy. Resolving a hold can start queued work automatically.

Review the account and any reasoning hold before approving delegation or a scheduled mission. You can still queue the work. Running turns keep their original settings. Switching the policy off clears the two role model defaults and restores the usual project and agent preferences for future turns. The policy leaves account bindings and Fast mode unchanged.

### Navigate the workspace

In Coding, use **Overview** to see what needs attention, **Inbox** for decisions and **Tasks** for assignments. **More** reveals Messages, Activity and Missions. Relay remembers whether you leave it open on this device. A selected page stays visible when you collapse the list.

Choose **Projects** for the project tree or **Threads** to find conversations across repositories. **Chat** opens a conversation in the main area. The adjacent switch changes the project view between Office, Map and List.

In a fresh Office, the Activity panel starts closed. Use **Toggle activity** to set your own preference. Zoom and connection controls appear with the first agent.

### Notifications and shortcuts

Under **Settings → Workspace → Notifications**, opt into desktop alerts for live projects while Relay is open. **Only blockers and decisions** skips routine result reviews unless other work depends on them. **Hide details** replaces names and issue text with a generic prompt. The full Inbox stays available. Delivery depends on browser permissions. Duplicate suppression across tabs is best effort in browsers without Web Locks.

When several handoffs in one project need the same guidance review and appear in the same update, Relay sends one desktop alert. Open it to review the highest-ranked new task. Each task keeps its own Inbox entry and permission requests stay separate.

Expand **Project alerts** to limit an individual repository to **Blockers & decisions** or turn off its desktop alerts. **Use default** restores the global preference. These choices apply in this browser and leave the in-app Inbox intact.

Press **Cmd/Ctrl+K** to search projects, agents, tasks, messages, chat, decisions and findings, or run commands. Use the arrow keys and Enter to open a match. **Cmd/Ctrl+Shift+J** opens the highest-priority pending decision across repositories, **Cmd/Ctrl+Shift+D** opens Git changes, and **Cmd/Ctrl+Shift+L** switches office and list. Remap or clear shortcuts in **Settings → Shortcuts**.

In **Office**, choose **Message**, then select the sender’s desk and the recipient’s desk. Check both names, choose a message, question or handoff, then send when ready. Escape cancels desk selection.

Choose **Find agent** in the office to search names and roles. Press Enter or tap a result to center the desk. Open the desk for chat, or choose **Fit** to see the whole team. From a thread menu or the sidebar, choose **Show in Office** to center the agent’s desk.

With a desk focused, press **A** to check the current turn and five recent events. Use **Activity** for the full thread history. The timestamps describe observed activity. An earlier command start by itself does not establish that the command is still running.

Choose **Hide activity sidebar details** to replace names, questions and event text in that sidebar with categories and timestamps. Other views, including the office, full Activity and items you open, still show their details. This browser remembers the preference.

On narrow phones, open the sidebar and choose **More → Sidebar** next to Activity while in Office or List.

While a turn runs, a desk badge shows the latest reported operation and the total number still open. Open **Agent activity** to see commands, edits, searches, tool calls, message actions and context lookups grouped by category. Times come from observed starts. The display clears when the turn ends or contact is lost. While reconnecting, the workspace shows the last known state and hides live counts until a fresh update arrives.

Switch to **List** for the same counts alongside the assignment. Search for an operation such as “command” or “web search” to find active work. When attention is required, the reason takes priority.

Open a thread to compare its current turn with recorded events under **Activity**. Chat shows the same current operation counts. A command that finished earlier never serves as the live status of a different operation.

Press **Cmd/Ctrl+K** without typing a search to see up to three recent or active conversations with their current status. Use **Quick Open → Recent threads** to revisit conversations you opened in this tab. **Cmd/Ctrl+Shift+1** switches to the last other thread. You can change that shortcut in settings. Relay keeps up to 20 recent thread references per tab and keeps demo visits separate.

Use the arrow keys to choose a result and press Enter to open it. If a filter or account change removes your selection, choose again. Quick search keeps the selection tied to the original thread even when another result moves to the top.

**Chat** opens at the latest 60 entries in a long conversation. Choose **Show older messages** to read back. Following a link to an early reply opens its surrounding messages and keeps the latest replies available. Use **Show later messages** to read across the gap. If new messages arrive while you inspect a receipt, **Back** brings the original message into view. Return to the bottom to follow new replies.

Use **Find in chat** to search the full conversation Relay has loaded, including older pages. **Cmd/Ctrl+F** focuses the search unless you assigned the shortcut elsewhere. You can start typing while the history loads. Enter and Shift+Enter move between matches. Long searches open the page around the selected result. Choose **Show full chat** to read across gaps. Escape returns to your previous position. Search looks for the visible proposal goal and skips marked planning output, including drafts inherited by forks. Expand **Original response** to inspect structured draft text. **Find in activity** searches the recent event details Relay has loaded, including collapsed command output.

On the thread’s **Messages** tab, **Jump to pending** brings you to an outstanding exchange even if newer updates have filled the first page. Press Enter to inspect the receipt. Use **Show more messages** for older history.

Choose **Chat** next to **Office** to put the most recent thread in the main pane. You can also choose **Maximize chat** inside an open thread. **Details** reveals the checkout, goal and thread tabs. Choose **Workspace** to return to your project view. Relay remembers your layout choice for the next thread you open.

In **Projects**, a thread takes its title from the current assignment, then the saved goal or most recent non-cancelled assignment. The agent name stays visible. Use **Thread options → Rename thread** for a personal title saved in this browser. **Use automatic title** makes it follow the work again.

Choose **New subthread** in Chat or the agent’s sidebar menu to start an empty conversation under that thread. Check the agent name, role and checkout, then choose **Create subthread**. Choose **Fork thread** to carry over the conversation instead. Expand or collapse branches in **Projects**, or use the links in the thread header to move between parent and child. Archiving a parent leaves its active children accessible.

Choose **Threads** beside **Projects** to see recent activity across repositories. Search by title, parent, agent, project, assignment, branch or account. Filter for **Unread**, **Needs you**, **Working**, **Done**, **Drafts**, **Pinned** or **Hidden**. The bell beside a request opens it directly. Under **Customize threads**, choose the sort order and whether to show the task, checkout or account alongside status. Relay remembers the view, order and detail. Demo threads stay separate.

Press **Cmd/Ctrl+Shift+8** or choose **Next agent needing you** in Quick Open to cycle through chats across repositories. Permissions come first, then open decisions and other work needing attention, including failures and blocked tasks. Each agent appears once per cycle. This opens the chat and leaves requests unanswered. **Cmd/Ctrl+Shift+J** opens a decision directly.

For cleanup, choose **Done → Select finished**. Review the checked rows, uncheck anything you want to keep and choose **Settle**. Selection covers the loaded results and skips pinned threads, unread replies, drafts and outstanding requests. Newly arrived threads stay unselected. Settling hides a thread until new activity. Use **Hidden → Wake** to bring it back sooner.

To reopen a chat after refreshing the tab, choose **Settings → Workspace → Navigation and chat**, leave **On startup** set to **Last project view** and enable **Reopen chats on reload**. Relay stores only identifiers in the tab for this setting. It reopens a single repository chat or both sides of a split if the agents and accounts still match. Closing the chat clears the saved view. Reloading never starts a new turn.

To organize multiple checkouts, set a **Project group** under **Settings → Project**. Enter a name or pick one you already use. Pinned projects stay above groups. Fold a group to see its project count and open issues, or search for its name with **Cmd/Ctrl+K**. Clear the group field to remove a project. Saving only display changes leaves agent defaults untouched. If another tab changed those defaults, **Reload defaults** preserves the unsaved group, label and color.

**Inbox**, **Overview**, the office and **Next decision** use the same priorities within their scope. Permissions come first, followed by ordinary decisions and recovery items. Within a group, requests affecting more downstream work come first, then older requests. Expand affected work to see the assignments. The resolved history keeps the prerequisites reviewed at cancellation, including which ones required code. Search by the saved names or IDs.

**Activity** shows the 100 newest matching events first. Use **Show older events** to reveal another page. Search and filters cover the loaded history, including events you haven’t expanded. Reopening Activity in the same tab fetches just the new entries for each project. While Activity stays open, Relay catches up when a busy project fills its recent-event window. After a restart or a history reset, Relay reloads the affected history.

Filter **Tasks**, **Messages**, **Activity** and **Inbox** to a project group or your pinned projects, then save the view. Membership follows your sidebar changes. Inbox shows a count of open decisions outside the filter. Press **Home** in the project picker to return to all projects.

In **List**, search the roster and filter by status. Counts follow the current search and mission. An agent can appear under both **Working** and **Needs you**. Choose **Other task** to review a separate assignment while the current turn continues. Choose a waiting badge to see the blocker or open the title to inspect the assignment.

In **Run history**, each assignment run has the same number as in **Correspondence**. Open a reply under a run to check its receipt. One run can receive several answers. The receipt shows the current status. The brief saved with the run shows the decision revisions available at dispatch.

**You for Ada → Leo** means you sent that message on Ada’s behalf. The arrow still connects Ada’s thread to Leo’s. The question and the answer have separate authors. Open the receipt to see who sent each one and how far delivery got.

Open **Correspondence** on a task to see its linked messages, questions, replies and handoffs. Select a row for the delivery receipt. Choose **Show more exchanges** for earlier questions and their replies. An answer can be on its way back to the asker while the original exchange is still open. If a move, cancellation or interruption closes a question or dismisses a reply, the receipt records why. In **Map**, select the connection to see the original question’s status and the reason its reply was dismissed. Older exchanges may lack a recorded reason.

If an agent starts a turn just to answer a teammate’s question, Relay can forward the final answer directly. An extra instruction, a permission request or a decision during that turn requires an explicit reply linked to the question. If no answer arrives, open the question in **Inbox**. Commentary stays out of the reply. A separate handoff to the asker can wait for the next assignment.

If a linked reply fails to save or the recipient changes, the agent can retry using the original recipient’s ID. Relay won’t substitute the agent’s final status update for that reply.

If the turn ends without a linked answer, open **Inbox**. Search for **Answer in Inbox** in **Messages** or **Quick search** to find the exchange. In **Overview → Needs you**, read the two names and the task that is waiting. Project cards show who asked and which way the reply is travelling. In **Attention**, check both names before you open a request. If the title is shortened, choose **Read full question**. Open the question to reply. **Dependency path** on the task shows which questions still need a specialist and which need you. Look for the amber Inbox icon on the connection in **Map** or **Office**. Select the connection to inspect the receipt. In a bundle, look for **Answer in Inbox** beside the question. A permission request can take priority on the same connection. The worker’s thread and the mission conversation also flag the question. A question marked **Received** can still be waiting for the specialist. Check who asked, who received the question and which assignment is waiting. You have two ways to reply on the specialist’s behalf.

- Use **Send answer** in Inbox to save the answer as a shared decision in the project brief. **Preview shared decision** shows the exact text. It uses the question title, which can be shorter than the message. If two questions look alike, name the feature or environment your answer applies to.
- Use **Reply only** for a one-time answer. It stays in the exchange and adds nothing to the project brief. This button uses the same Inbox draft and appears for verified Codex exchanges. You can also choose **Review message** and then **Answer question** in the separate receipt editor.

In **Project brief**, the source link on a verified decision shows who asked whom and that you answered. Open it to review the exchange. If an older decision shows an incomplete character, use **Edit note** to correct the text. Agents can then find the new revision through project lookup. Earlier receipts keep the original text.

Both paths send the answer to the original asker. Open the question or reply to check whether the answer was shared as a decision. The receipt distinguishes a later edit or withdrawal from the original answer. If Relay can’t verify the saved choice, check the brief before relying on it. A paused queue can delay delivery. If the assignment or either agent changed while you were writing, review the current question before sending.

When a linked decision changes before delivery, the paused queue shows **Historical reply** and the revision or withdrawal. Relay sends the original answer with its ID and flags it as historical. The receiving agent can look up the active revision when lookup is available. Changes made after submission appear on the receipt and in the brief. They don’t rewrite the input already sent.

When you send a message for an agent, Relay identifies you as its author in the receiving agent’s input, including deferred messages. This attribution grants no extra permissions. The sender’s checkout and the thread that should receive a reply stay the same.

For repeated questions, check the mission run and task number in **Needs you** or **Inbox**. While Relay is sending a versioned answer, reopening the question or its message in the same tab still shows **Sending answer**. You can work on another question in the meantime.

After answering directly from **Overview** or **Inbox**, use **View reply** to check delivery, or **Open task** to inspect the requesting assignment. This shortcut appears after Relay verifies the saved answer. It stays on the current page until dismissed or replaced. You can also find the receipt in **Messages**.

When **View reply** is visible and no panel is open, press **Alt+J** (**Option+J** on Mac) to open it. **Escape** returns to the shortcut. This key works outside text inputs and selection controls. The receipt shows the requesting mission and distinguishes the sender’s own assignment when they differ.

To follow a dependent result, check **Overview → Since your last review**. In **Activity** you can search for the project tag, mission run or task number shown beside a completion. Open the event to inspect the task and its run history. The label reflects the current assignment record. For a task that ran more than once, choose a numbered **Started** event to jump to that attempt in **Run history**. The current task result is labeled separately.

When two agents share a name, check the full IDs below **From** and **To** before sending a handoff.

If the connection drops while sending, use **Check saved answer** in the same tab. Relay reads the latest exchange without sending another reply. If delivery is unconfirmed and the same question is still open, you can review and send again. If you see **Answer saved**, a refresh is still pending. Relay keeps the send button unavailable for that version even if an older snapshot still shows the question as open. If the saved answer differs from your draft, copy the draft before clearing it and checking again. A late reply can also leave a read-only copy of your edit in the open panel. Copy it before closing or reloading.

The resolved question shows the recorded answer and links to the reply when Relay can verify the exchange. **View decision** opens the linked project decision, including its current revision or withdrawal. An older answer can lack a verifiable source.

If a peer question hasn’t reached its recipient, open the question in **Messages**. When the original account is offline, **Connection settings** helps you reconnect it. A thread account mismatch links to the affected thread. After receipt, use **Answer question** to record an answer on the recipient’s behalf if needed. A separate message won’t resolve the question. A reply can also be waiting for its own recipient to reconnect. Open either side of the linked exchange for the current reason, even when there’s no task to resume. You don’t need to forward the answer.

For an immediate message or handoff, open its receipt from the map or **Messages**. The account warning refers to the next delivery in the recipient’s queue. Deferred notes wait for an assignment.

When the answer is ready but the requester’s account is offline, **Overview → Work to check** keeps the waiting task and adds **Open reply** for a single verified answer. Open either side of the exchange for the account or thread that needs attention. Reconnect the original account to let Relay deliver the answer. You don’t need to resend it.

In **Messages**, open a question to follow its answer back to the requester. An agent can answer a question before the original sender has received or acted on that answer. Each reply keeps its own delivery status. Search for the answer, files or remaining work to reopen the exchange.

Use **Overview → Workspace turns → Edit limit** to cap simultaneous Relay turns across repositories. Zero means unlimited. A limit from 1 to 50 includes connecting agents, deliveries that need a new turn and turns waiting for permission. Relay rotates between projects and agents as slots open. Per-project limits still apply. Lowering the limit lets submitted turns finish. Raising it may start queued work immediately. The limit survives restarts and excludes demo agents, terminals, checks and work outside Relay.

In **Overview**, expand **Turn budgets** to compare occupied slots and upcoming turn limits across projects. Open a project’s **Usage** to inspect the allowance. Choose **Compare project usage** to see confirmed starts and reported tokens for the past 24 hours, seven days or all recorded history. Partial counts can be low. An active hold shows its affected work and limit here, even when its decision is collapsed. Open **Inbox** to review the hold.

In **Usage → Project limits**, review the estimated effect of a limit change on existing work. If another tab changes the limits or renews a budget, review the current values before saving. Only edited fields are submitted.

In **Usage**, select **Turns started** for the breakdown by mission, other tasks and independent messages. Sort **Agents** by turns or reported tokens. Missing token reports stay separate from reported zeroes.

When Codex reports a breakdown, **Usage** shows input and output for the project, including delegated turns. Cached tokens are part of input. Reasoning tokens are part of output. Add only input and output to get the reported total. If only some reports include the details, the panel shows how many tokens the breakdown covers. **Run history** shows the figures for each attempt that has them. [Attribution and upstream source](server/usage/t3code/NOTICE.md) are included with the counter.

Expand **Usage by model** to compare confirmed runs by model and reasoning effort. These are the settings Relay sent at launch. An unspecified model leaves the choice to Codex. Incomplete token totals are marked partial. The **Inspect … peer message runs** button isolates turns started for agent messages. Attached messages add no separate start. Use the source filters to see retries and user-requested separate turns.

Select **Inspect all runs**, or choose a model or effort count. Filter by the last 24 hours or seven days and sort by reported tokens or start time. Follow a run to its task or message.

A dot on a thread in Office or List means a new agent reply arrived in this browser. Open Chat and scroll to the latest reply to mark it read. Activity and approval indicators are separate.

Open **Overview → Since last review** on any project to catch up on finished work, decisions and evidence. **Mark project reviewed** advances a marker in this browser. Open requests stay visible, even when you mute routine updates. The first review shows available history.

**Saved views** keep frequently used filters one click away. For example, open **Messages → Handoffs**, choose the lead under **All agents**, then **Save view**. Open it later from Messages or Quick search to see new matches. Tasks, Inbox and Activity also support saved views.

When another idea comes up while typing, choose **New draft** above the editor. The current draft stays in that chat. Choose **Drafts** to switch back or discard one after confirmation. Each draft keeps its queue position or steering target. If the original turn changed, choose how to send the restored text. Only the active draft is sent. **Threads → Drafts** finds chats with unfinished prompts, including hidden threads, without showing their text in the sidebar.

After a completed reply, Relay can suggest a follow-up in an empty chat editor. Click it or press **Tab** in the editor to insert it, then edit or send as usual. The suggestion comes from a small set of local questions. No extra model call is made. Dismiss it with **×** or turn off **Suggest follow-ups** under **Settings → Workspace → Navigation and chat**.

Unsent chat drafts stay with their thread. Drafts, templates, saved views, shortcuts and visual preferences use browser storage. Clearing site data removes those local choices. Project runtime settings, assignments, history and agent instructions live in SQLite. Relay leaves your CLI configuration unchanged.

Open a result review to see the report and feedback controls beside the downstream work on large screens. On a phone, **Evidence** jumps directly to the report. You can inspect it without accepting the result.

For ordinary result reviews, **Request changes** saves eligible unsent feedback on this device for up to 30 minutes after the last edit. Wait for **Feedback saved on this device** before closing. After restarting, reopen the same review and choose **Restore feedback**. Check the text before choosing **Send back**. Restoring never submits a decision. Each window keeps a separate copy. If you restore the wrong copy or type a new note first, **Choose another draft** keeps the saved note and returns you to the list. Clearing the field removes that draft.

If another window closes the review while you're writing, go to **Inbox → Resolved** and open the original review under the same account. Choose **View feedback** and **Copy feedback**, or **Dismiss feedback** to delete that copy. The original 30-minute limit still applies. The copy is read-only and stays separate from any new assignment or result. Retrying a save or removal never submits a decision.

Pinned and recovered reviews, recognized credentials, links and feedback over 16,384 characters stay in the open panel only. Avoid putting secrets in feedback. Clearing site data removes local drafts.

If the agent’s role or assignment changes while you answer an ordinary Inbox question, the editor clears. When the original request is still open, **Review outdated draft** lets you copy the old answer for up to five minutes in this tab. Permissions and sensitive requests are excluded.

When you leave an open peer question in **Inbox** to check another task, you can return to the same question in this tab. Relay keeps up to 20 eligible Inbox drafts in memory for 30 minutes after editing. A peer draft stays with the reviewed assignment and both agents. The message receipt has its own editor. Reloading, resolving the question or changing the exchange clears the saved draft.

## Git review and isolation

In **Changes**, select lines within one change in a working-tree diff, then choose **Ask agent** in that hunk’s header. With no selection, the whole hunk is used. Choose **Review** or **Explain** to open an editable assignment. Check the quoted before and after lines, the agent and the file scope. Relay rechecks the checkout, HEAD, base, patch and current lines before submission. This action requires a complete diff and a current line to verify. The draft asks the agent to leave files untouched. It does not enforce read-only access.

A shared checkout lets agents see one another’s uncommitted work. Declare file scopes to flag overlapping edits. Scope checks are advisory and commands can change other files.

For independent work, choose **New isolated Git worktree** when adding an agent. The project default also applies to agents created by the lead. Each worktree starts from the project’s committed `HEAD` on a `codex/` branch under `~/.codex/worktrees/<unique-name>/<repo>`. Uncommitted edits stay in the original checkout. Forks share their source checkout. Archiving preserves branches and files.

Open **Changes** and select a checkout. Refresh to see staged, unstaged and untracked files. Text previews combine staged and unstaged changes against that checkout’s `HEAD`. Select **New task** on a file to prepare a scoped review. The viewer is read-only, with up to 500 files and roughly 256 KiB per preview. Compare branches from their merge base or open **Run history** to compare two recorded commits. An exact comparison excludes uncommitted edits. Changes are checkout-wide, so overlapping work can affect the result. Completing a task or accepting a review never merges code.

For an ordinary dependency, task completion and any requested review release the waiting task. Select **Require code** when the next worker needs a committed change. Relay checks the producer’s recorded revisions, ancestry, changed paths and the clean target checkout. A dirty, conflicting or unverifiable result stays on hold. When the target is still at the recorded base, choose **Inspect code prerequisites → Preview integration**. Inspect both branches, revisions, files and the patch. **Approve fast-forward** updates the local receiving checkout and requires a new project check there before work starts. Neither branch may move during review. When the branches diverge, review the proposed merge and any overlapping files. For a text conflict, edit each resolution, choose **Preview resolution** and check the combined diff. **Approve merge** creates a two-parent local commit on the receiving branch and requires a fresh check there. Configure a Git author first. An approved same-file resolution applies only to the reviewed task and commit. Complex history, binary or structural conflicts, filters, private content and oversized edits need external integration and **Recheck**. The editor supports up to 12 conflicting files of 64 KiB each. The automatic path supports up to 200 regular files and 256 KiB of readable changes. Cherry-picks and equivalent patches with different commit IDs do not count.

## Coordination and recovery

### Move an assignment between agents

Open **Preview task inputs** on a queued, waiting, failed or interrupted task to see its current shared guidance, prerequisite excerpts and eligible queued findings. This read-only preview follows the saved choices for the next attempt, including excluded reports. Expand **New message to Codex** to check the user message, including any pending revision feedback and continuation note. The thread may still contain earlier notes. Relay sends role instructions and shared context separately. While a peer reply is pending, Relay hides the new message and queued findings because the reply can resume the assignment directly. New information and other assignments can change what reaches the agent before work starts.

Open a task and choose **Reassign**. When the account or checkout changes, review the source and destination before choosing **Reassign task**. Inspect earlier attempts for commands that may have completed. If a destination is offline, its queue waits. Relay never silently picks a different account.

**Reassign** and **Edit** show how many unanswered questions the move will dismiss, even when both agents share a checkout. Open a question to see who received it. If you still need their answer, keep the current owner. Moving the task also closes its open requests.

If a previous owner received a **Reply only** answer, **Reassign** and **Edit** link to that receipt before you move the task. The five most recent answers appear first. Use **Show more answers** to reach earlier ones. Relay leaves the answer in the original conversation. Open the receipt and include any details the next agent needs. Use **Back** or **Close** on the receipt to return to your unfinished move.

If a teammate’s answer is still waiting for delivery, expand **Review pending replies** in **Reassign** or **Edit**. Use **Preview reply** to read and select the exact text before deciding what the new owner needs. Moving the task back later won’t restore delivery. **Interrupt** keeps an undelivered answer with the original assignment. Choose **Resume** to let that thread receive it, even after a restart. To move the task, confirm dismissal of the listed replies. They remain in **Correspondence**. Relay won’t forward them to the new owner. If a new answer arrives while the original turn is stopping, Relay pauses the move and keeps the task with its original owner for a fresh review.

If you’ve set up **Account recommendations**, open **Reassign → Compare agents on approved accounts** before choosing a recipient. Relay compares idle agents against your account order, role preferences, model and reasoning settings, queue capacity and declared file scope. The comparison explains why it skipped an account. It can’t verify provider permissions or guarantee a free quota. Add a file scope to get a suggestion.

Expand **Other matching agents** to compare roles, accounts and checkouts. Idle matches appear first. Agents with pending messages, queued work or a checkout conflict show their current wait. Choose **Review with** on any idle match to fill the recipient picker. Check the destination account, checkout and shared inputs, then choose **Reassign task** to move the work. A later disconnect leaves the task queued on the chosen account. You can always choose a recipient manually. Suggestions are available for ordinary queued, waiting, failed and interrupted tasks. Active turns, plans and bound handoffs keep their existing controls.

Changing the owner through **Edit → Assign to** also shows the review. Even when both agents use the same account and checkout, expand **Preview assignment text** to see the goal, pending revision feedback, context, expected result, file scope and pinned decisions. If two agents have the same name, check the ID below the picker. In Edit, this preview uses your draft. If the selected agent’s settings change, choose the destination again. Relay checks the selected account, checkout and agent settings before moving the work, including after the original turn stops.

For an interrupted or failed assignment, choose **Reassign → Add continuation note** when the current agent made the last attempt. Describe any completed steps, remaining work or possible side effects. Review the exact note before submitting. Leave any field blank to omit it. Relay adds the note to the new agent’s first task prompt. The project brief and other shared context are assembled separately when work starts.

If a task returns to an earlier agent, expand **Earlier note received by** to inspect that agent’s most recent confirmed note for this task. The draft starts empty. If the receiving run stops, Task and Inbox show a reminder beside **Resume**. Open it to read the note from that run. Relay won’t resend it automatically, and the model may no longer have it in context. A pause for changes to guidance also applies only to the first submission.

To reuse a one-time answer, choose **Reassign**, select the destination and expand **Preview for Remaining work**. Check the original question and your answer. **Insert in Remaining work** appends only the answer to the editable continuation note. No message goes out when you insert it. Edit the note, check the named recipient, confirm your review and choose **Reassign task**. Changing recipients clears the draft.

If the receipt changes, review the text again. Relay keeps your draft even if the source becomes unavailable. You can remove the note or deliberately share the text as your own. The destination receives the note on its first start and may retain it in its conversation. Other answers and permissions stay behind.

In **Reassign** or **Edit**, use **Attach prior checks or revisions** to select up to six historical records from the task. Review the exact summaries. Relay leaves out command output, local paths and private conversations. These observations describe the earlier work. They cannot substitute for checking the receiving checkout.

If **Unconfirmed actions** appears, inspect the original conversation, files and any external effects before moving the task or resuming it on the same thread. Relay can flag observed commands and file changes with no final result, including a one-time permission followed by a disconnect. An earlier client or a different tool may have left no record. Confirmation acknowledges your review and grants no new permission.

In the task or **Inbox**, expand each available action to see what Relay observed. Confirm that it’s safe to resume, then choose **Resume**. A changed assignment, newer attempt or different action record requires fresh confirmation. Dismissing the Inbox item leaves the warning on the task. If there are no unconfirmed actions, Resume still takes one click.

If the agent is offline, the note stays on the task. Cancelling or changing the owner again removes it. After submission, expand **Run history → Continuation note** to check the original attempt and delivery status. **Delivery unconfirmed** means Relay could not confirm that Codex started the turn. Check the recipient’s conversation before retrying. Relay won’t resend that note automatically.

When you open **Preview shared brief and decisions** in Reassign or Edit, Relay remembers the brief and recent decision versions for that recipient. If they change before the move, your draft stays in place. Open the preview, review the changes and choose **Use latest context**. Ordinary moves still let you skip the preview.

If the guidance you reviewed changes while Codex is stopping, the task stays with its original agent even if the turn fails. In **Inbox**, open the affected task, choose **Reassign**, select the recipient and reopen the preview before trying again. **Resume with original agent** keeps the existing owner. Review any unconfirmed actions separately.

By default the receiving agent starts with the latest shared guidance. For a failed or interrupted task, open **Reassign → Preview shared brief and decisions** and choose **Pause if shared guidance changes**. You can use this without writing a note. If the brief or its ten recent decisions change before Relay submits the first attempt, only that task waits.

Open the task in **Inbox**, select **Review shared guidance** and compare the previous and current versions. **Confirm current guidance** lets work start once all other prerequisites are met. If guidance changes again before submission, Relay asks again. You can [review several matching handoffs together](#review-a-guidance-change-on-several-handoffs). Pinned decisions still need their own review.

In **Run history**, open **Compare shared context** to see which version of the brief was saved at reassignment and which went to the recipient. **Shared context changed** flags edits to the brief or its ten recent decisions while work waited. **Preview matched when saved** means the versions at reassignment matched the open or previously collapsed preview. Older notes may lack the comparison.

If the selected agent’s profile changes during **Reassign**, choose that agent again to restore or discard your typed note. The draft only lasts while the review is open. Review attachments, commit choices and confirmations again. Switching agents clears the draft.

The new owner gets the assignment, relevant project context and prerequisite results. **Preview shared brief and decisions** shows goals, constraints, conventions, up to ten recent decisions and any additional required decisions. A changed requirement blocks work until reviewed. **Preview prerequisite results** shows current excerpts, truncation and links to the source tasks. Relay uses the latest included results when work starts.

In **Reassign** or **Edit**, use **Preview prerequisite results** to review the current excerpts. If the included results are near their shared size limit, a pending result can change where an earlier excerpt begins. Expand **If more space is available** or **If less space is available** to see the alternate text. The highlight shows what would be added or left out. This includes queued and waiting tasks in the same checkout. For failed or interrupted work, open **Reassign → Preview prerequisite results**. Clear **Include excerpt** to leave out a completed result. If a prerequisite is still running or waiting, clear **Include future excerpt** to leave out its result even if it finishes after your review. This option applies to ordinary assignments and excludes planning work and reports owed by a direct delegate.

After a turn starts, open **Run history → Prerequisite results at dispatch** to see which ordinary results Relay could link to completed attempts. Report numbers match the excerpts sent on that turn. Open a task title to jump to its original attempt, or a passed check to inspect the revision it tested. A retry can include results you omitted on the previous attempt. Relay leaves older runs without these links when it has no receipt.

Both choices apply to the new agent’s first attempt. You can use them without writing a note. The task still waits for each prerequisite, review and required commit. The recipient sees the source task IDs. Copies in other references or conversations are unchanged.

If a file conflict appears before the new agent starts, **Wait for task** adds the other task as a prerequisite and can include its result. For an ordinary reassignment with a pending note or sharing options, **Wait without excerpt** keeps the same dependency and leaves the new result excerpt out of the first attempt. The agent still sees the source task. If the prerequisite is cancelled, Relay asks how to proceed.

If you remove a prerequisite and add it back before the same agent’s first attempt, Relay still withholds the excerpt you excluded. The choice follows the prerequisite ID through edits and restarts. It never transfers to another agent. Relay uses the selection when it submits the first attempt, even if Codex never confirms receipt. Run history lists only the exclusions that applied to that attempt. Resuming after that attempt restores normal sharing. The original thread retains its private conversation. An interrupted or failed attempt can leave changes behind. The recipient gets a reminder to inspect the checkout and verify uncertain actions. Each turn requires its own permissions. Both agents can see edits in a shared checkout. A move between worktrees does not copy uncommitted files.

For interrupted or failed work moving between different checkouts, choose **Compare checkouts** while both agents are idle. Relay shows each branch, commit and local edit status. It checks whether the destination history includes the current source commit and, when recorded, the commit at the end of the last attempt. A missing final observation stays unknown. **Refresh comparison** after integrating changes.

Comparison alone is advisory. In **Reassign**, you can require one missing commit from the last attempt or the current source when Relay can verify its changes. The receiving task waits. Office, List and Mission progress show the wait on the receiving agent. If a cancelled subtask still owes code, use **Edit prerequisites** to replace or remove that dependency. Open **Inspect code prerequisites** to examine the source attempt, commit and up to 12 reviewed paths. Integrate the change yourself, then choose **Recheck code** on the task and rerun any required check in the receiving checkout. If the agent changed in another tab, review its latest settings before rechecking. Relay verifies the receiving worktree, branch, clean state, commit history and affected file contents. It never merges or copies files.

If a required decision also changed, **Recheck code** leaves commit verification pending until you resolve the decision. Relay then checks the receiving checkout before starting work.

The requirement applies to the next confirmed start. Before that, use **Edit → Remove commit requirement** to explicitly waive it. This can release queued work. Changing the selection or refreshing changed agent details clears consent. A different commit with similar changes does not satisfy the exact history check.

When an account disconnects, **Usage** counts the tokens Relay observed and marks incomplete totals as partial. A retry keeps the task ID and creates a separate attempt. Open **Usage & limits → Tasks across accounts** to compare attempts when Relay can identify two or more profiles on the same assignment. Expand a task to see each owner, account, model, reasoning level and available measurements. Account labels use current profile names. Missing readings stay unknown. The breakdown leaves quota and budget totals unchanged.

#### Review a guidance change on several handoffs

**Attention center** groups handoffs waiting on the same guidance change into one card. **Inbox** and **Overview** keep each task visible with its short ID and the number you can review together.

Open a task in **Inbox → Review shared guidance → Review together**. The current task is included. Check the agent, account and checkout for each additional task you select. Confirm up to 25 tasks at once, or leave every other box unchecked to confirm just the open task.

This works across reassigned tasks and results sent from other projects when their last reviewed brief and recent decision versions match. Tasks with pinned decisions need individual review. Selected tasks can start as soon as their other checks, dependencies and queue limits allow. Unselected tasks keep waiting.

If any selected task, owner or guidance version changes before confirmation, review the updated selection. Relay saves the whole selection together. If a reply is lost, check the tasks first. Retrying the same confirmation retrieves its receipt without starting the work again.

### Decisions and messages

A subtask's final report goes back to the lead automatically. If a child uses the live `relay_send` tool to hand off separately to the idle lead already waiting for that report, Relay asks the agent to choose delivery timing. Set `defer` to true for the recipient’s next assignment or false for immediate delivery, which can cost another turn. Human handoffs and explicit replies keep their usual behavior.

The activity sidebar groups consecutive successful commands from the same agent within a minute. Select the summary to inspect the latest command in that thread, or open **View all activity** for the individual events. Waiting events record the relevant peer or outstanding work at the time.

Relay saves a local decision, its history and the request receipt before it can release work. If saving a resume, reassignment, prerequisite change or review fails, the original work stays in place. A group answer can succeed for only some agents. Each successful reply records the recipients reached so far. Review the remaining questions before answering again. Manual messages, handoffs, acknowledgments and queue changes also save their receipts before they can trigger work.

Before sending a group answer, Relay rechecks the entire comparison, including agents you deselected. If someone joined or left, or an agent’s assignment or profile changed, review the group again. Individual answers also check the question and recipient. Older browser tabs may lack these checks. Reload after updating Relay.

If **Answer together** loses the delivery report, choose **Check saved answers**. Relay looks up the original selection and answer without sending another reply. An unavailable report leaves delivery unconfirmed. Review any remaining questions individually.

If you close a report while sending or checking an answer, switch to the original project and reopen **Attention center** in the same tab. Select **Open report** to check the original recipients. **Done** clears a partial report after you review it. An unconfirmed report stays available. **Dismiss report** removes the local reminder. Relay keeps up to 20 of these reports in tab memory. Very large reports can only be checked in the original panel. Reloading clears the list.

**Answered** means Relay accepted the response for that question. An agent may receive it before the database saves it. If a storage warning appears in the delivery panel, use **Retry save** there, even when every question says **Answered**. This saves pending updates without sending the answer again. If the report was missing, check it again once the warning clears.

If **Retry save** appears, new dispatch in that project is on hold. An active Codex turn may still be running. Keep Relay open, check disk space and database access, then retry saving. This saves pending runtime activity before releasing the queue. Acknowledged work stays attached to its original turn. If Codex already received an answer, retrying the save records that answer without sending it again. If you restart while storage is unavailable, changes held only in memory can be lost.

Office and Map connections show the direction and status of each exchange. Pending replies and delivery problems take priority over older completed work. A moving arrow marks a newly confirmed receipt or the first confirmed turn of a delegated task. Queued, blocked and historical connections stay still. Select a shared route to inspect its connections. The same records are available with reduced motion. When both agents receive messages together, two arrows pass on opposite sides of the line.

A **Paused** connection points to a message waiting for the receiving agent’s queue. The question can already say **Acted on** while its reply still says **Sent · Queue paused**. Open the connection to see that reply. The Map inspector shows project and agent pauses separately, including while a turn or approval is active.

In **Overview**, a queued assignment with one verified reply waiting on its agent’s pause offers **Open reply**. The task title still opens the assignment.

On a paused message or the question it answers, choose **Resume agent queue** to release that agent’s entire queue without leaving the receipt. Other eligible work may go first. Project pauses, permissions and checks still apply. If the receipt or pause settings have changed, review the current state before retrying. You can also open the agent’s thread to inspect its work first.

If there is other work in the queue, expand **Review queue** first. You can inspect tasks, incoming messages and deferred findings without starting a turn. An earlier message may go first, and answers to one assignment can arrive together. If the queue changes after you click, Relay checks the reviewed version before releasing any work.

You can also choose **Resume agent queue** from a queued or waiting task while its agent is paused and has no active turn. Open the task from **Overview** and use **Review queue** to check other pending work. Resuming releases the whole agent queue in its existing order. The project stays paused if you paused it separately. If the shortcut is unavailable, **Open thread** shows the agent’s current state.

If one agent has several queued tasks with the same title, **Overview** and **Review queue** show their current queue positions. Waiting tasks have no queue position. Matching waiting tasks use a task ID so you can tell them apart.

On the Map, focus a connection and press **Enter** or **Space** to jump to its first item in the inspector. Press again to open it. **Esc** or **Clear** returns focus to the original connection when it’s still available.

On a busy connection, Relay shows the most important links and a count of the rest when you hover. Open the connection to see pending replies with their original questions. Use **Show more receipts** to read older completed exchanges without losing your place.

In **Office**, use **All connections** to follow one agent’s messages, handoffs, delegated work and dependencies. Filter by agent, then switch between **Open** and **Acted on**. Choose a connection for its underlying receipt or task. With an agent selected, **Trace in Office** keeps those connections highlighted on the floor. Reopen the filtered list from the trace bar or press Escape to finish. Expand **Wait chain** to follow an outstanding prerequisite or child assignment through the team. A separate link opens any associated decision. When a mission is selected, **Mission connections** keeps the same controls scoped to that run.

**Project brief** saves each revision of goals, constraints and conventions. When another tab updates the brief, compare your edits before saving. Unpublished edits stay in this tab until reload. **Run history → Project brief at dispatch** shows the brief and up to ten recent decisions included when Relay prepared the turn. Later edits and withdrawals leave that record intact. Required decisions are listed separately. When a recent decision is also required, Relay sends its text once with the exact required version. Both records stay visible in history.

Codex can reuse a large project brief and long custom instructions independently on the same thread. This works for teams and for a solo agent working on tasks with different file scopes. Each turn still identifies the current files and guidance. Editing or clearing the agent’s instructions changes what applies on the next turn. Earlier wording may remain in conversation history. A fresh teammate gets the current brief without a copy of anyone else’s conversation.

When one agent works alone or with idle teammates on successive file-scoped assignments, Relay lets Codex reuse unchanged instructions, project guidance and team details. Each assignment still identifies the current task, files, context and expected result. [Scripted measurements](PRODUCT.md#file-assignments-on-a-stable-team) show when this reduces repeated input.

A worker can save a finding with a suggested rule using `relay_note`. The finding is shared immediately. Relay keeps the proposed wording out of other agents’ instructions, team summaries and searches. Codex retains the original tool arguments even after a suggestion is declined. Relay blocks forks that would copy those arguments. Choose a reply before the suggestion or start a new agent.

In **Project brief**, **Next rule** cycles through pending suggestions. Choose **Review suggestion** or **Propose guidance** on a saved finding. Edit the rule, then choose **Review guidance** to see the affected assignments and the decisions future turns will receive. Approve a new decision, update an existing one or decline the suggestion. Declining preserves the finding. Editing the finding clears its pending suggestion. Each accepted version links to the exact finding revision while it remains available.

In **New task**, choose **Attach saved finding** to share a selection or the entire finding with the assignee. Confirm the original text in **Reference**. The assignment keeps that excerpt even if you later edit or delete the finding. To send an outdated excerpt to a different agent, remove it and select the current source. Agents can still request recent project findings through the team tool.

A bookmark keeps your own summary in the project brief. Open **View source** to revisit the original chat item. Relay checks new links for changes and identifies older links whose original text is unverified. Updating a finding in another tab invalidates an open edit.

Each assignment includes the brief, recent decisions, team scopes and relevant prerequisite results. In **Project brief**, choose **Create task with decision** to open a blank assignment with that exact revision selected. Choose an agent and enter the goal before assigning. You can also select **Require decisions** in the task form. If a selected decision changes while you write, review the updated version and select it again if it still applies. Record a decision from the brief or answer an agent’s question. Versioned decisions keep their original source links.

- If a required decision changes while a task waits, open it from **Inbox** and compare the two versions. Accept the new version for that task or edit its requirements. Withdrawing a decision keeps the history. Remove or replace the requirement to continue.
- An active turn can finish. Relay requires a result review before releasing dependents if the decision changed. Confirm that the result still applies or request changes. Completed work retains the original versions.
- On a task with an accepted review, select **View review receipt** to see the reviewed result, attempt, observed Git revision and decision versions at acceptance. For delegated reviews, **Delegated evidence** links each recorded child attempt to its agent, task and any matching check. An interruption warning can identify an earlier unfinished file operation. Older attempts without links show no inferred evidence. A revision identifies the checkout Relay observed. It does not establish who wrote each change. Older reviews can have incomplete records.
- When an answer resumes a stopped question in a new turn, Relay pins it automatically. A live Codex question receives your reply directly. Changing the brief cannot recall text already received by an agent.

Older Codex threads can retain the tool definitions from when they were created. If an agent does not see deferred delivery in its tools, the message form still offers it.

For a message or handoff still waiting for its first dispatch, open the receipt and choose **Withdraw** when available. Confirm the recipient. Withdrawing can release the next queued work. Questions, replies, uncertain attempts and older agent sends without proof of origin stay ineligible. The withdrawn message remains in the history.

In **Attention → Catch up**, filter the report by project, agent, category and words in visible summaries. Filters apply across all pages. They leave the review window and snooze settings in place.

Under **Attention → Threads → Project progress**, snooze routine results and findings in **Catch up** for 15 minutes to 24 hours. This timer runs in your browser and does not pause work. Decisions, risks and new messages stay visible.

In a repository with two or more agents, open **New message**, set **From** to **You** and choose **Share team update**. Select 2–50 recipients, write one update and review the names and roles before sending. Relay queues all copies together or leaves every queue unchanged. No agent wakes up for the update. Open any copy to see who received or acted on it. Dismissing one pending copy leaves the others in place. Use **Choose a saved Map group** to preview the group and add it to your current selection. Resolve unavailable members before adding the group, or select individual recipients instead.

In **Project brief**, choose **Share passage** on a decision or finding. Select exactly what to share and review the receiving agent in another local repository. **Queue for next assignment** sends the excerpt as untrusted reference material. It never starts or steers a turn by itself. The message links back to the source. Changes and withdrawals leave historical copies intact. Dismiss an unsent copy from its receipt to keep it out of the next assignment.

In chat and the task composer, open **Incoming context** to inspect deferred messages in delivery order, their source and the remaining space. You can open or dismiss one without abandoning the draft. Planning turns and direct steering skip these references.

When you move a task in **Reassign** or **Edit**, expand **Queued messages** to see which messages are ready for that agent. Inspect each receipt without leaving your draft. Another task may start first. After dispatch, open **Run history** to see what actually arrived. A lost start confirmation can leave a message on two attempts after an explicit retry. Only the confirmed attempt links back from the receipt.

When reassigning a failed or interrupted task, you can control which queued messages attach to the first attempt. These options apply to ordinary assignments.

- Open **Queued messages → Limit to messages shown**. Clear the checkbox for any message you want to leave for later. Even if you keep every message checked, new arrivals stay out of this attempt.
- Choose **Leave queued messages for later** to skip all eligible messages, including new arrivals. You can choose this with an empty queue.
- Keep normal delivery to include whatever is ready when the task starts.

Relay checks your selection again when you save. If a selected message disappears, review the queue again. Saving a selection does not reserve messages. Another task can receive them first. The recipient can still see its earlier conversation, including messages from those tasks. Immediate messages and prerequisite results follow their own rules.

While a move is pending, expand **Only selected queued messages** on the task to check eligibility or open a receipt. From a waiting message, expand **Assignment filters** to see which pending tasks selected it or will leave it for later. Another assignment can still receive it first.

If an agent changes names, **Run history** shows the name used when its message was attached and the current name. Older runs without a recorded sender name show only the current one.

**Run history** shows how many messages you selected, how many Relay included at dispatch and how many it left for later. Open an attached message for its receipt. Under **Selected but not included**, check the current status of a missing selection. If another task received it, choose **Open receipt** to see that delivery. The number left for later counts messages queued at dispatch, including ones you didn’t select. A connection or storage failure before Relay records the start keeps the choice pending. If Relay records the start but loses confirmation, check the conversation before retrying. **Resume** after a recorded attempt restores normal delivery.

For routine findings, choose **Deliver with next assignment** on a message or handoff. The recipient gets it as reference material when an assignment starts or resumes. Waiting items consume no turn. You can dismiss an unassigned item from its message. Each agent can have eight such items totaling 16 KiB. Questions and replies use immediate delivery. An idle agent can stay idle indefinitely. Review or dismiss pending messages before archiving.

When available, agents can use `relay_receipt` with an exact message ID from `relay_send` to check delivery. Relay reports the last confirmed stage and any delivery problem without waking the recipient or disclosing a private result. An acted-on question means the answer was written. Its delivery is tracked separately. Open the status check in **Activity** to inspect the exchange. Older or imported threads may lack the tool.

**Retry pending** means the recipient previously confirmed receipt and another delivery is queued. Check the prior receipt time and current hold before deciding whether to wait. A new receipt supersedes the earlier one. An open acknowledgment draft stays readable if the delivery changes, and you must review the new receipt before responding.

An automatic subtask inherits the lead assignment’s required decision versions at creation. A later revision can hold both assignments for review. Manually delegated work uses the requirements you select. Choose **Copy lead decisions** to include the same versions.

For a top-level assignment on the project lead, expand **Automatic delegation**. **Project rules** keeps the current team and worker limits. **Existing agents only** prevents the lead from creating new workers for this task. **Off** blocks automatic delegation through Relay. The separate **Ask** checkbox adds a direction to the prompt. Clearing that checkbox alone still allows the lead to delegate under the selected rules.

Use **Selected agents only** to restrict automatic delegation to a shortlist of existing agents for this assignment. A renamed worker keeps its identity. Archived agents and those who opt out stop receiving automatic assignments. The lead cannot add new workers under this setting. Messaging and direct assignments are separate.

A delegated subtask cannot acquire automatic delegation by switching its assignee to the lead. Only top-level lead assignments can delegate automatically. If a name, role or checkout changes while the lead is working, it can refresh the roster with `relay_team` and choose again. Manual drafts retain their text while you confirm the changed recipient.

Optionally set **Subtask limit** from 1 to 50. Each automatic assignment counts once, including failed and cancelled work. Retries, reassignment and restarts preserve the count. Manual **Delegate task** actions are exempt. Older subtasks with unknown origin count toward the limit. The limits apply to Relay assignments. Messages and direct commands remain available, and older imported threads may retain other Codex tools.

Turn off **Receive assignments from lead** in agent settings to reserve that agent for work you assign. The lead can see who accepts delegation via `relay_team`. Manual assignments, reviewed missions, messages and current tasks continue. This setting controls future Relay delegation. It does not change shell permissions or isolate files.

The lead receives a roster with the assignment. Relay asks it to handle small tasks itself unless you request delegation. For independent work it can send separate `relay_delegate` calls to different existing agents in a single response. Each assignment has its own receipt and can succeed or fail independently. The lead can refresh with `relay_team` when a recipient changes. If the tool supports `rosterOnly: true`, the refresh skips the brief and recent findings while keeping ownership, permissions to delegate and waits.

For solo coding with no pending messages, Relay asks the agent to use the supplied scope, read related files together and report directly. When you ask the lead to delegate a fully specified task, Relay encourages it to assign coupled files together. The engineer can batch related edits and checks. Results return automatically, so the lead can review the diff and run the required tests without polling or sending a second handoff. Separate messages can still need a reply or acknowledgement.

An agent can tell when a teammate’s question has reached your Inbox. In `relay_team`, the question stays **received** and gains `awaitingUser: true` while a verified escalation is open. This also works with `rosterOnly`. The flag identifies the wait without revealing the question or asking the specialist again. A missing flag does not prove the question was answered.

On demand, `relay_team` returns a coordination summary alongside the roster. It shows observed turns, project and workspace capacity waits, unanswered peer questions, pending prerequisites and file conflicts between related assignments. It omits question text, private chats and permission prompts. Each list is capped at 32 entries and the coordination summary at 16 KiB. A missing entry does not guarantee availability.

A lead can use `relay_delegate` with up to 50 task IDs in `deps`. A subset in `codeDeps` also needs the prerequisite commits in the receiving checkout. The lead can refresh open task IDs with `relay_team`. Older Codex conversations may still expose only the single-prerequisite form.

When all delegated tasks finish before a lead resumes from a peer answer, that turn reviews the answer and the child reports together. Review turns cannot delegate more work.

A lead and its delegated worker can run in parallel in separate checkouts or on disjoint files. When their declared scopes overlap in one checkout, the next assignment waits for the active turn to release the files. Open the waiting task to see who holds them. Relay checks again automatically. This only covers declared paths. A checkout created just before delegation was cancelled can remain unassigned. Check Activity for its branch and path before reusing it.

When an assignment depends on another result, Relay identifies the prerequisite, checkout and latest attempt separately from the report. Codex gets the end of each report as untrusted reference material. Long reports can be shortened. Open the original task for the full text. A cancelled child returns its title and status. Use a code prerequisite whenever a reported change must be present in the receiving checkout.

Open **Inspect code prerequisites** on a waiting assignment to check all required commits together. On the producer’s completed task, **Inspect code destinations** shows which receiving checkouts have the work. Look for missing commits, changed files and local edits. Inspection is read-only. For a manual integration, choose **Recheck code** on the waiting task to ask Relay to check again and release eligible work.

Agents with the `relay_lookup` tool can search current project decisions and findings by phrase, including older entries. Each search returns up to five excerpts. A decision-only search with exactly one match returns the complete current decision if it fits within 1,920 UTF-16 code units. A worker can read a longer entry by ID and revision. Results exclude withdrawn decisions, revision history and linked chat text. Planning turns and older tool definitions may lack this lookup. Peer communication stays within a project. A fork inherits its source conversation.

In **Activity**, select **Brief lookups** and open a row. In a thread’s **Activity** tab, choose **View receipt**. New receipts show which revisions or excerpts Relay returned, including searches with no matches. A receipt cannot tell you whether the agent used an answer. Use **View current decision** or **View current finding** to compare with the brief.

Relay saves the source references and excerpt boundaries in Activity without saving the search phrase or a second copy of the text. If a decision changed, the receipt uses its recorded revision. Edited findings lack version history, so the old passage may be unavailable. Older activity without a receipt still opens the brief.

For a lookup made during an assignment, **Open task attempt** takes you to that run once it completes. Relay checks the original worker, account and turn even after a retry or reassignment. Peer messages without a task, older receipts without those identifiers, and interrupted or recovered attempts have no shortcut.

| Message state | Evidence |
| --- | --- |
| Sent | Relay stored the message. |
| Received | Codex accepted the turn or steering input. |
| Acted on | The recipient reported an action, answered a question, or the developer recorded an action. Manual responses are labeled. |

On a deferred or received handoff, choose **Prepare assignment**. Type a goal or choose **Use remaining work** to copy the sender’s suggested next step into an empty draft. Edit it, check the recipient and reference under **Review assignment**, then choose **Assign task**. The task saves a read-only reference. File names in that reference do not reserve files.

For a handoff awaiting delivery, Relay reserves it for this task, even if you reorder the queue or restart Relay. Follow **Reserved for assignment** on the receipt to inspect the task. Cancelling before dispatch returns the handoff to the ordinary delivery queue. If delivery is uncertain, dismissing the retry still leaves the task’s saved reference intact. Check the thread before resuming. If you cancel the task after an unconfirmed dispatch, the handoff stays on hold until you explicitly reassign or dismiss it.

For an already received handoff, assigning a follow-up leaves the original delivery receipt unchanged. You can open an existing assignment or explicitly create another.

A steering draft stays with the run you were viewing. If that run ends, choose a new target before sending. Retrying an unchanged submission checks the original receipt. If Relay can’t confirm delivery, inspect the original conversation before creating a new message. A new submission can repeat an instruction Codex already received.

If the connection drops before Relay receives a turn ID, **Resume** could repeat work. On eligible ordinary tasks, choose **Check submission** in Task or Inbox. Relay reads the original Codex thread without starting work. A unique latest match shows the recorded status only. Check the conversation and checkout yourself. If the thread is active, wait and choose **Check again**. An unconfirmed submission may still have run. This check needs complete history within 25 turns and 100 items per turn. If history is incomplete, select **Open original conversation** to inspect the saved thread. Relay may be missing the latest reply. Confirm what changed in Codex and your checkout before deciding whether to resume. Peer deliveries and ambiguous histories require manual inspection.

For a first reassignment with a plain continuation note, **Check submission** looks for the exact task and note together. Both profiles must be connected, with the original handoff records still available. If the receiving attempt consumed the note, **Resume** sends the task without adding the note again. An earlier copy may still be in the conversation. Open **Run history** to inspect the note. If the note is still pending, Relay includes it on the next eligible submission. Moves that also select evidence, messages or other sharing options require manual inspection.

When a connection drops, open the interrupted assignment and choose **Check turn**. If Codex finished, **Review original result** can show the exact answer and the clean checkout observed now. **Send to result review** checks both again and opens a separate decision without starting a new turn. Check the recovered reply against your checkout before accepting, or request changes there. Recovery never certifies a code change or bypasses a check.

If the first **Send back** finished while Relay was disconnected, use the same steps. Relay checks the original answer, your feedback and the revised turn against the original review. Both turns must be on the same clean branch and revision. The original start must still be in recent activity. If Relay observed extra input, edits or conflicting activity on either turn, it requires manual inspection even if the later Codex history omits that activity. Edits, transfers, additional retries and unresolved exchanges can require manual inspection. The earlier review stays intact and you still decide whether to accept the revision.

If **Review original result** is blocked by messages, choose **Open receipt** to see the exchange. Relay shows up to five verified links, with messages linked to this task or turn first. Opening a receipt does not send, dismiss or resume anything. For pending messages, resolve the exchange and inspect the result again. If a message is linked to this task or turn, replying or dismissing it leaves that link in place. Choose **Open original conversation** and review the work manually. New messages can invalidate an open inspection even when another tab resolves them.

This option needs an exact match to the original assignment and the last completed turn on an idle thread. It supports new, ordinary tasks on unchanged, clean checkouts. Older runs, uncertain inputs, delegated work, pending requests and turns that require code verification stay on manual recovery. Inspect the conversation and checkout before choosing **Resume**.

Open **Goal token usage** in **Result evidence**, a task or one of its delegated tasks to see reported tokens for the whole assignment. It includes retries, delegated work and dedicated message turns charged to the same goal. A message attached to another turn adds no separate charge. Expand the section to compare attempts. Choose a linked row to inspect the run, task or message receipt. From a delegated task, **Whole goal** opens its original assignment. If a linked attempt changes identity, Relay closes its history and flags the link as unavailable. Missing reports stay unknown, and partial totals can understate usage. Opening the section makes no model request.

In **Run history**, each new attempt shows its own reported tokens and turn time. Relay marks partial observations and leaves missing figures unknown. A recovered reply retains the original interruption and the time it was recovered.

Choose **View commands** in an Inbox review or a task’s **Run history** to inspect what Codex ran during that attempt. Expand a command to see its exact text, exit code when reported, and the last 3,000 characters of output Relay received. Relay shows up to 50 recent commands with a confirmed turn and marks partial output. Older runs can lack these records. Inspecting a command never reruns it. The result describes the checkout at the time of execution, which may have changed since.

If Codex times out on an interrupt, the inbox keeps the original turn on hold. **Retry interrupt** checks the latest turn and checkout before resending the interrupt. Acknowledgement alone cannot confirm a stop. **Detach for review** releases local capacity and file ownership. Codex may still be working. This action is refused when Codex reports the thread active. Pause the queue first if other agents must stay off those files. Inspect the checkout and turn before separately resuming or dismissing the interrupted work.

Relay binds to loopback and stores plaintext project data in `~/.relay/workspace.sqlite`. Keep this file private. Override defaults with `RELAY_DB`, `PORT` or `CODEX_BIN`. After a disconnect or restart, inspect interrupted work before resuming. If a cancellation, interruption or reassignment went unconfirmed, Relay holds the task’s unsent questions for review. **Resume** releases them and **Dismiss** retires them. Questions already accepted by Codex have their own delivery records. **Check turn** looks up the latest failed or interrupted attempt without resubmitting it. An unavailable or inconclusive lookup leaves the work on hold. Review the checkout for side effects before retrying. A permission request from a lost connection expires. It cannot be used to authorize a later turn.

A specialist can answer a single question with a final chat reply. If additional input arrives during that turn, Relay keeps the reply in the conversation and requires an explicit answer linked to the question. Unanswered questions surface in the inbox.

If a task asks several peers for input, Relay waits for the answers. Eligible replies for the same task and budget can resume it together in one turn. Each reply still has its own receipt. When an agent fails while waiting for a reply, the answer stays attached to the assignment. Dismissing the failure leaves the task stopped. Resuming it from the inbox or task checks the same prerequisites and usage allowance.

Relay uses the [Codex App Server](https://developers.openai.com/codex/app-server/) over stdio. The experimental tool protocol was tested with CLI 0.151.0. Imported threads without Relay tools use a more limited final-message protocol. Relay keeps the final action in the original conversation and leaves it out of the published task result. For older results, Relay filters automatic prerequisite excerpts when it can match the imported agent and attempt. This does not rewrite saved conversations or prior copies.

## Verify

After building Relay, `node scripts/live-checked-assignment.mjs --live` uses one Default Codex turn on synthetic inventory data. The trial commits validated JSON in a disposable repository, runs a check with missing data, restores that data and verifies the accepted retry after restart. It never publishes the change.

Run `npm run trial:review` for the [first-prompt CLI checks](test/first-task.integration.mjs) and the [full browser trial](test/first-review-host.mjs). The installed Codex CLI uses scripted replies on loopback. The fixture commits a fix in a disposable repository. The browser previews and runs a real regression command, accepts the reviewed commit and checks the saved evidence after restart. A temporary fake GitHub CLI then verifies separate publish and merge actions and the saved delivery receipt. The second path returns a failed PR to the builder and retests it before acceptance. No live provider or remote repository is used.

The [component trial](scripts/live-component.mjs) uses a disposable profile in Chromium and the built Relay host. After `npm run build`, `npm run trial:component -- --live` uses one real Default account turn to generate a focus tracker, click it, verify persistence across reload and reset it. Without the flag it prints usage. The [scripted CLI tests](test/workspace-components-host.mjs) run on loopback without live inference.

The [permission trial](scripts/live-permissions.mjs) uses a temporary Git repository, isolated database and Chromium profile. Run `npm run trial:permissions -- --live` for two prompts with up to six design turns, a real read of public openai/codex issues using the signed-in GitHub CLI, and a paused agent queue. Run `npm run trial:permissions -- --live --dispatch` separately to generate the agent controls and complete one fixed assignment in a temporary repository without a remote. It uses up to three design turns plus one task turn.

Run `npm run trial:api -- --live` after building for a [live generated API trial](scripts/live-api.mjs) with a persistent counter and server restart. Add `--history` to test against a temporary repository with a randomly chosen number of fixes. Each variant uses up to three Default Codex turns. The [production browser test](test/workspace-components-host.mjs) uses scripted model replies to test failure, repair, approval and restart offline.

The [live smoke test](scripts/live-smoke.mjs) is opt-in. `npm run trial:live` prints usage. Adding `-- --live` spends up to four real turns on your signed-in Codex account. It uses temporary pricing fixtures and simulated GitHub responses. The harness validates and commits local JSON edits, checks two acceptances and verifies that a proposed plan stays unlaunched. Run it only when those charges and native session history are acceptable.

Run `npm run trial:soak` for 20 accelerated crashes and restarts using a disposable SQLite database with simulated provider requests. Use `npm run trial:soak -- --cycles 100` for more cycles or `npm run trial:soak -- --cycles 144 --interval-ms 600000` for roughly a day. Only the harness's own child processes are interrupted.

Run `npm run trial:first-goal -- --rehearse` to exercise all three first-prompt modes. Omit `--rehearse` for a timed human pair exercise. For solo or lead, use `--mode=solo` or `--mode=lead` after `--`. Inference is scripted in all three. Use [the paired comparison tool](PRODUCT.md#ten-task-live-comparison) to record real tasks separately.

`npm run trial:efficiency` compares [completed tasks and request sizes](PRODUCT.md#efficiency-per-correct-result) against direct Codex. Run it with the installed CLI. The trials use a local scripted endpoint. They count helper work and native tool calls. The same subtotal task runs in direct Codex, solo Relay and two delegation scenarios with the same helpers. See the [24-batch comparison](PRODUCT.md#efficiency-per-correct-result) to measure long sessions with and without explicit compaction. Actual tokens and cost remain unknown. For small tasks, start with one agent. On simple solo assignments, Relay keeps the exact goal in the message and lets Codex reuse unchanged instructions. File scopes and team assignments keep the full ownership list. Under **Automatic delegation**, choose **Off** to keep a lead working solo. The [ten-agent comparison](test/efficiency-ten.integration.mjs) checks one file result and a follow-up per thread across three projects. It runs sequentially to isolate request sizes. Use `npm run trial:core` for concurrent capacity.

Run `node scripts/live-memory.mjs --live` for a [live memory and token comparison](PRODUCT.md#live-project-memory-comparison). This spends up to seven real Codex turns per version using synthetic data, temporary read-only threads and disposable projects. Append `shipping` or `retention` for one decision lookup, or `scope` for five successive file assignments. Compare the same cases across versions using the same model and effort. The script checks answers and reconciles per-attempt usage with worker totals.

Run `node scripts/live-coding.mjs --live solo` for a [live coding trial](PRODUCT.md#live-coding-and-delegation-comparison) that spends one real Codex turn on a disposable copy of a Relay module. Use `delegated` for up to three turns including lead review. Use `delegated-retry` to repeat with a compatibility clarification in a fresh checkout. Include failed attempts when comparing usage. Run `node --test test/coding-cases.test.mjs` to check the grader offline.

For the [multi-file comparison](PRODUCT.md#repeated-live-delegation-trials), use `node scripts/live-coding.mjs --live usage-delegated` for message receipt timing or `files-delegated` for compact search. Each run uses up to three real Codex turns. Use `usage-solo` or `files-solo` for the same work in one turn without lead review. Run `node scripts/multifile/report.mjs` to audit the recorded results offline.

Compare elapsed time and token use on [four-file features](PRODUCT.md#solo-and-parallel-coding-time) with `node scripts/live-parallel.mjs --live inbox parallel`. Choose `inbox` or `search` and one of `solo`, `parallel` or `lead`. Each invocation uses real Codex turns in a disposable repository. The three modes plan one, two or four turns respectively and allow up to two follow-ups. Use `node scripts/parallel/report.mjs` to check the saved measurements offline.

`npm run trial:map` builds Relay and runs the [first connection trial](PRODUCT.md#first-connection-trial) from opening a disposable repository through three-agent setup, an automatic message, acknowledgement and restart. It uses Playwright Chromium and the installed CLI with scripted local model responses. It also covers split chats, a paired mission and [following a question and reply](test/sequence-host.mjs) through a file handoff.

`npm run trial:core` repeats the [coordination and responsiveness baseline](PRODUCT.md#coordination-and-responsiveness-baseline). It uses the installed Codex CLI with scripted responses, disposable Git repositories and local Chromium. The payment repair scenario uses simulated accounts, real Git checkouts and a local test command. It records the original failure, a reviewed transfer and the final revision. The [decision comparison](test/context-pin.integration.mjs) runs the same shipment calculation with a required revision or a lookup. Each scenario prints JSON alongside its test results. Run this separately from busy test suites for comparable timing. The [mission history check](test/mission-history.mjs) exercises a keyboard shortcut and verifies the draft while rendering up to 5,000 linked messages in offline Chromium.

`npm run verify` type-checks the UI and runs coordinator, temporary Git repository, CLI and browser tests. The CLI tests use temporary Codex homes and scripted responses from a loopback server. The browser suites use separate databases. The final [account restart check](test/account-host.mjs) launches two local CLI clients, restarts the production server with a renamed profile and opens its saved conversation from the map. No live model credits are required. Install Chromium with `npx playwright install chromium` if needed.

See the [product brief and trial](PRODUCT.md), [coordinator](server/coordinator.mjs), [Codex adapter](server/codex.mjs), [Git adapter](server/git.mjs) and [workspace UI](src/main.tsx).
