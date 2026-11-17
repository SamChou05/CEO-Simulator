import { validTitleFilter } from '../server/completion-text.mjs'

type Props = { value?: string; update: (value?: string) => void }

export function RuleTitleFilter({ value, update }: Props) {
  const active = value !== undefined
  return (
    <div className="rd-stack rd-tight">
      <label className="rd-check">
        <input type="checkbox" checked={active} onChange={(e) => update(e.target.checked ? '' : undefined)} />
        Only matching task titles
      </label>
      {active && (
        <>
          <label className="rd-field">
            Title contains
            <input
              type="text"
              maxLength={100}
              required
              value={value}
              onChange={(e) => update(e.target.value)}
              placeholder="e.g. checkout"
              autoComplete="off"
            />
          </label>
          <span className="rd-muted">
            {value && !validTitleFilter(value)
              ? 'Enter a phrase on one line, up to 100 characters.'
              : 'Matches this exact phrase anywhere in the title, ignoring case.'}
          </span>
        </>
      )}
    </div>
  )
}
