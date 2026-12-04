import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Trash2, Workflow } from 'lucide-react'
import { agentLabel } from '../agentLabel'
import { Avatar } from '../Avatar'
import { clearSentDraft } from '../localDrafts'
import { completionEndpoints, ruleAccount, ruleAccountsMatch } from '../../server/completion-address.mjs'
import { unique } from '../records'
import { resolveSplit } from '../splitChatTarget'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'
import { connectionTargets } from './connectCommand'
import { validTitleFilter } from '../../server/completion-text.mjs'
import { RuleTitleFilter } from '../RuleTitleFilter'
import { address } from '../ruleParticipants'
import { accountLabels } from '../work/threadAccount'
import { RuleRecipients, useRuleRecipients } from './RuleRecipients'
import { RulePreview, RuleSummary } from './RulePreview'
import { RuleHistory } from './RuleHistory'
import { CopyRuleSettings } from './CopyRuleSettings'
import { settingsOf, type RuleSettings } from './copyRuleSources'
import { Head, Footer, submit } from './Panel'
import './completion-rule.css'
import './rule-summary.css'

export function CompletionRuleEditor({ from, to, tabs }: { from: string; to: string; tabs?: ReactNode }) {
  const { p, panel, run, close, retire, busy, snapshot, foreground } = usePanel()
  const timingHint = useId()
  const form = useRef<HTMLFormElement>(null)
  const suggestion = panel.ruleSuggestion
  const agents = [unique(p.workers, from), unique(p.workers, to)]
  const endpoints = agents[0] && agents[1] && completionEndpoints(agents[0], agents[1])
  const current = p.completionRules?.find((r) => r.from === from && r.to === to)
  const [original] = useState(() => ({ rule: current, endpoints, project: p.id, cwd: p.cwd }))
  const initial = suggestion ?? original.rule
  const [settings, setSettings] = useState(() => settingsOf(initial))
  const [copying, copy] = useState(false)
  const { includeResult, defer, titleContains, note } = settings
  function change(patch: Partial<RuleSettings>) {
    setSettings((draft) => ({ ...draft, ...patch }))
  }
  const invalidFilter = titleContains !== undefined && !validTitleFilter(titleContains)
  const [paused, pause] = useState(!!original.rule?.paused)
  const intent = useIntentKey()
  const command = panel.tab === 'rule' ? panel.messageDraft : undefined
  const review = panel.worker === from && panel.source === to ? panel.connectionReview : undefined
  const commandTarget = useMemo(
    () => (command || review) && connectionTargets(p, snapshot, from).get(to),
    [command, review, p, snapshot, from, to],
  )
  // Only the demo exercise binds a rule preview to an in-progress task.
  // Ordinary assignment drafts provide a title without a stored task ID.
  const exercise = panel.taskRule && panel.task !== undefined ? unique(p.tasks, panel.task) : undefined
  const stale =
    original.project !== p.id ||
    original.cwd !== p.cwd ||
    (!!snapshot && unique(snapshot.projects, p.id) !== p) ||
    (!!command && (!commandTarget || commandTarget !== command.ruleAddress)) ||
    (!!review && commandTarget !== review) ||
    (!!panel.taskRule &&
      (panel.taskRule.cwd !== p.cwd ||
        panel.taskRule.version !== (current?.id ?? null) ||
        (panel.task !== undefined &&
          (!p.demo ||
            !exercise ||
            exercise.worker !== from ||
            exercise.status !== 'working' ||
            exercise.title !== panel.taskRule.title ||
            exercise.completionUpdate !== undefined)))) ||
    (!!panel.split && !resolveSplit(p, panel, snapshot)) ||
    !!(suggestion && original.rule) ||
    original.rule?.id !== current?.id ||
    JSON.stringify(endpoints) !== JSON.stringify(original.endpoints) ||
    from === to ||
    agents.some((w) => !w || w.archived || w.provider === 'claude')
  const more = useRuleRecipients(
    from,
    to,
    !original.rule && !panel.split && !suggestion && !panel.taskRule && !command && !stale,
  )
  const count = 1 + more.selected.length
  const settingsChanged =
    includeResult !== (initial?.includeResult ?? false) ||
    defer !== (initial?.defer ?? true) ||
    titleContains !== initial?.titleContains ||
    note !== (initial?.note ?? '')
  const changed = count > 1 || paused !== !!original.rule?.paused || settingsChanged
  const disabled =
    more.blocked || !!more.preview || foreground === false || stale || p.activityStale || !!p.storageHold
  const names = agents.map((agent) => agentLabel(p.workers, agent) ?? 'Unavailable')
  const profiles = accountLabels(p, snapshot?.accounts ?? [])
  const conflict = agents.some((w) => {
    if (!w || !ruleAccount(w)) return true
    const binding = profiles.get(w)
    return binding.ambiguous || binding.mismatch
  })
  const changedAccounts = current && !ruleAccountsMatch(current, agents[0], agents[1])
  async function save(remove = false) {
    // Switching back to Message detaches the form ref but keeps its draft.
    if (!form.current || busy || disabled || copying || (!remove && (conflict || invalidFilter))) return
    if (more.recipients.length) {
      const [sender, primary] = agents
      if (remove || original.rule || !sender || !primary) return
      const rules = [primary, ...more.recipients].map((recipient) => ({
        ...address(sender, recipient),
        expectedRule: null,
        includeResult,
        defer,
        note: note.trim(),
        titleContains: titleContains?.trim() ?? null,
      }))
      const payload = { rules }
      void run('createCompletionRules', { ...payload, key: intent.keyFor(payload) }, retire ?? close)
      return
    }
    const data = {
      from,
      to,
      endpoints,
      expectedRule: original.rule?.id ?? null,
      ...(remove
        ? { remove: true }
        : { paused, includeResult, defer, note: note.trim(), titleContains: titleContains?.trim() ?? null }),
    }
    const saved = await run('completionRule', { ...data, key: intent.keyFor(data) }, retire ?? close)
    if (saved && command && !remove) clearSentDraft(p.id, from, command.command, command.key)
  }
  return (
    <>
      <Head
        title={
          suggestion
            ? p.demo
              ? 'Review demo rule'
              : 'Review template rule'
            : original.rule
              ? 'Edit rule'
              : 'New rule'
        }
        detail={p.name}
        icon={<Workflow size={17} />}
      />
      <form
        ref={form}
        data-workspace-draft={changed ? 'rule' : undefined}
        className="rd-form completion-rule"
        onSubmit={submit(() => save())}
      >
        <div className="rd-body" inert={busy}>
          {tabs}
          <section className="rd-box rule-summary" aria-label="Rule summary">
            <div className="rule-pair">
              {agents.map((agent, index) => {
                const account = agent?.accountId ?? 'default'
                const profile = agent && profiles.get(agent)
                return (
                  <div key={index}>
                    {index === 1 && (
                      <ArrowRight className="rule-direction" size={17} role="img" aria-label="to" />
                    )}
                    {agent && <Avatar skin={agent.skin} size={30} />}
                    <span>
                      <strong>
                        <bdi>{names[index]}</bdi>
                      </strong>
                      <bdi className="rd-muted">
                        {p.demo
                          ? agent?.role
                          : (profile?.name ?? (account === 'default' ? 'Default' : account))}
                      </bdi>
                    </span>
                  </div>
                )
              })}
            </div>
            <RuleRecipients list={more} />
            {more.blocked && (
              <span role="alert" className="rd-warn">
                Check the additional recipients before saving.
              </span>
            )}
            {stale && (
              <p role="alert" className="rd-warn">
                This rule or its agents changed. Reopen the connection to review it.
              </p>
            )}
            {!stale && conflict ? (
              <strong role="alert">
                An agent’s thread and account do not match. Check the connections before saving.
              </strong>
            ) : (
              !stale &&
              changedAccounts && (
                <strong role="alert">
                  Updates are on hold. Review both accounts before saving. Earlier messages stay with the
                  original accounts.
                </strong>
              )
            )}
            {!stale && (
              <RuleSummary
                sender={names[0]}
                recipient={count > 1 ? undefined : names[1]}
                settings={settings}
                invalidFilter={invalidFilter}
                paused={paused}
              />
            )}
            {!stale && current && <RuleHistory rule={current} changedAccounts={!!changedAccounts} />}
          </section>
          {original.rule && !suggestion && (
            <div className="rd-stack rd-tight">
              <label className="rd-check">
                <input type="checkbox" checked={paused} onChange={(e) => pause(e.target.checked)} />
                Pause future updates
              </label>
              {(paused || original.rule.paused) && (
                <span className="rd-muted">
                  {paused
                    ? 'Queued messages stay in place. Tasks completed during the pause are skipped.'
                    : 'Resuming only affects future completions. Skipped updates will not be sent.'}
                </span>
              )}
            </div>
          )}
          {!suggestion && !panel.taskRule && (
            <CopyRuleSettings
              from={from}
              to={to}
              disabled={disabled || busy || conflict}
              edited={settingsChanged}
              draft={settings}
              update={setSettings}
              open={copying}
              toggle={copy}
            />
          )}
          <div className="rd-stack rd-tight">
            <label className="rd-field rule-delivery">
              Delivery
              <select
                aria-describedby={timingHint}
                value={defer ? 'next' : 'now'}
                onChange={(e) => change({ defer: e.target.value === 'next' })}
              >
                <option value="next">With the next assignment</option>
                <option value="now">As soon as possible</option>
              </select>
            </label>
            <p className="rd-muted" id={timingHint}>
              {defer
                ? 'No extra turn. If the queue is full, Relay skips the update and logs it in Activity.'
                : 'May start a new turn or interrupt current work. Queue pauses and usage limits still apply.'}
              {count > 1 && (
                <strong>
                  {' '}
                  Each of the {count} recipients will receive the same update
                  {includeResult ? ', including the final report' : ''}.
                  {!defer && ' Each delivery may use a turn.'}
                </strong>
              )}
              {p.demo && ' Orbit simulates delivery.'}
            </p>
          </div>
          <label className="rd-field">
            Note to recipient (optional)
            <textarea
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => change({ note: e.target.value })}
              placeholder="Check the changes and flag anything I should review."
            />
          </label>
          <div className="rd-stack rule-options">
            <label className="rd-check">
              <input
                type="checkbox"
                checked={includeResult}
                onChange={(e) => change({ includeResult: e.target.checked })}
              />
              Include the final report (up to 2,400 characters)
            </label>
            <RuleTitleFilter value={titleContains} update={(titleContains) => change({ titleContains })} />
          </div>
          {!stale && (
            <RulePreview
              draftTitle={panel.taskRule?.title}
              from={from}
              titleContains={titleContains}
              note={note.trim()}
              includeResult={includeResult}
            />
          )}
          {original.rule && !suggestion && (
            <button
              type="button"
              className="rd-link rule-remove"
              disabled={disabled || busy || copying}
              onClick={() => save(true)}
            >
              <Trash2 size={14} /> Remove rule
            </button>
          )}
        </div>
        <Footer
          label={
            changedAccounts
              ? 'Confirm accounts'
              : !original.rule
                ? count > 1
                  ? 'Save ' + count + ' rules'
                  : 'Save rule'
                : paused === !!original.rule.paused
                  ? 'Update rule'
                  : paused
                    ? 'Pause rule'
                    : 'Resume rule'
          }
          icon={<Check size={15} />}
          disabled={disabled || conflict || invalidFilter || copying}
        >
          {!paused && (includeResult || !defer) && (
            <span className="rd-warn rule-scope" role="status">
              {[
                includeResult && 'Shares final reports',
                !defer &&
                  (count > 1
                    ? 'May start ' + count + ' turns'
                    : p.demo
                      ? 'Demo · Simulates immediate delivery'
                      : 'May start a turn or interrupt work'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </Footer>
      </form>
    </>
  )
}
