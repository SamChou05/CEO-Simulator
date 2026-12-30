# Publish completed work

The owner of this project authorizes every Codex thread working in this repository to commit and push its completed changes to GitHub automatically. Do this when each coherent change is ready, before reporting completion. Follow any explicit instruction to hold publication, use a different branch or work locally. Read-only tasks need no commit.

- Check the branch, HEAD and working tree before editing. Other threads share this checkout. Track which files and hunks you change, including tests and documentation. Run relevant checks and review the exact changes for correctness, secrets and unintended files.
- Serialize publishing across threads. From the repository root, acquire the lock with `mkdir "$(git rev-parse --git-common-dir)/relay-publish.lock"`. If busy, wait and retry. Release only your own lock with `rmdir` in a shell exit trap, including on failure. Keep the lock only for the final review, commit, push and verification. Recheck HEAD, the index and your diff after acquiring it.
- Commit only your own finished changes with a descriptive message. For files entirely yours, add new files by exact path and use `git commit --only -m "…" -- <paths>`. For shared files, select just your hunks and inspect the staged diff before committing. Preserve other staged work. If ownership overlaps and you cannot isolate the change, leave it intact and report the affected paths. Never sweep up the checkout with `git add .`, `git add -A` or `git commit -a`.
- In this shared checkout publish to `origin/main`. On a dedicated task branch push that branch to its matching remote branch. Check the destination and outgoing commits first. Use a normal fast-forward push of the reviewed commit, never a force-push or history rewrite. Do not publish someone else's pending local commits. If the branch diverges, fetch and reassess without resetting, stashing or overwriting shared work.
- Verify the remote branch contains your commit. Report its short hash, branch and check results. If a check or push fails, address it within scope or state exactly what remains local and why. Do not create empty commits or publish work still in progress.

# Keeping Relay’s roadmap current

When a change completes or alters a roadmap milestone, update [ROADMAP.md](ROADMAP.md) and the relevant items in [AGENT-MANAGEMENT.md](AGENT-MANAGEMENT.md) alongside the change. If several threads share the checkout, the integrating thread consolidates the updates from their results.

- Link the test or trial that verifies the behavior. Distinguish simulations and offline browser checks from live provider trials.
- Record partial progress under the open item and state what remains. Check it off only when its pass condition is met. Move integrated capabilities into **What has shipped** and remove stale next steps.
- Reopen an item if the behavior regresses. Leave the roadmap unchanged when no milestone status changed.
