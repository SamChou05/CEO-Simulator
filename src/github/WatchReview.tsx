import { useLayoutEffect, useRef, useState } from 'react'
import type { DetailProps } from '../types'
import type { GitHubDraftPanel } from './taskLinks'
import { differences } from './watch'
import { useWatchStore } from './watchStore'

export function TrackingConflict({ recovery }: { recovery: ReturnType<typeof useWatchStore>['recovery'] }) {
  return (
    <div className="gh-storage" role="alert">
      <strong>
        {recovery ? 'Saved tracking changed in another view.' : 'Saved tracking is unavailable.'}
      </strong>
      {recovery ? (
        <>
          <p>
            {recovery.replaced.length
              ? 'This will discard tab-only changes for ' +
                recovery.replaced.map((n) => '#' + n).join(', ') +
                '. Other edits stay in this tab.'
              : 'Combine saved tracking with your edits in this tab.'}
          </p>
          <button type="button" className="btn" onClick={recovery.apply}>
            Use saved tracking
          </button>
        </>
      ) : (
        <p>Tracking is paused until browser storage is available.</p>
      )}
    </div>
  )
}

// Compare with the actual observation behind the reference. The acknowledgement
// baseline, tracking owner and personal read marker can change independently.
export function useWatchReview(
  project: string,
  panel: GitHubDraftPanel,
  active: boolean,
  open: DetailProps['open'],
) {
  const before = panel.watchSignals
  const ref = before && active ? panel.github : undefined
  const store = useWatchStore(project, ref?.repo)
  const row = ref && store.records.find((r) => r.kind === ref.kind && r.number === ref.number)
  const after = row?.current ?? row?.baseline
  const stamp = JSON.stringify(after ?? null)
  const changed = !!ref && stamp !== JSON.stringify(before)
  const revision = changed && !store.conflict ? JSON.stringify([project, ref, stamp]) : undefined
  const [accepted, accept] = useState<string>()
  const blocked = store.conflict || (changed && accepted !== revision)
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (accepted && accepted !== revision) accept(undefined)
    if (blocked) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [accepted, revision, blocked])

  const current = () => !ref || (!blocked && store.synchronized())
  if (!ref || !before || (!changed && !store.conflict)) return { blocked, current, notice: null }
  const lines = after
    ? differences(before, after)
    : [store.unreadable ? 'Saved tracking is unavailable.' : 'This pull request is no longer tracked here.']
  const explanation = after
    ? 'These changes come from the latest manual refresh. Your draft is unchanged.'
    : 'Refresh the PR to check the earlier reference, or keep this draft.'
  return {
    blocked,
    current,
    notice: (
      <div ref={notice} className="rd-box rd-callout gh-assignment">
        {store.conflict ? (
          <TrackingConflict recovery={store.recovery} />
        ) : (
          <>
            <div role={blocked ? 'alert' : 'status'}>
              <strong>
                {ref.repo} · PR #{ref.number} · Tracking changed
              </strong>
              {lines.length ? (
                lines.map((line) => <div key={line}>{line}</div>)
              ) : (
                <div>Available revision, check or review details changed.</div>
              )}
              <p>{blocked ? explanation : 'You chose to keep this draft from an earlier read.'}</p>
            </div>
            <div className="rd-inline rd-wrap">
              <button
                type="button"
                className="rd-btn rd-mini"
                onClick={() => open({ kind: 'github', github: ref })}
              >
                Refresh PR
              </button>
              {blocked && (
                <button
                  type="button"
                  className="rd-btn rd-mini"
                  onClick={() => {
                    if (store.synchronized()) accept(revision)
                  }}
                >
                  Keep my draft
                </button>
              )}
            </div>
          </>
        )}
      </div>
    ),
  }
}
