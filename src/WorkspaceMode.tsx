import { Check } from 'lucide-react'
import type { WorkspacePrefs } from './preferences'
import './workspaceMode.css'

function ModePreview({ full }: { full: boolean }) {
  return (
    <svg className="mode-preview" viewBox="0 0 84 56" fill="var(--secondary)" aria-hidden>
      <rect width="28" height="56" fill="var(--bg)" />
      <rect x="4" y="6" width="20" height="5" rx="2" fill="var(--control)" />
      <rect x="3" y="16" width="22" height="8" rx="2" fill="var(--tint)" />
      <path d="M7 20h11" stroke="var(--accent)" strokeLinecap="round" strokeWidth="2" />
      {[29, 38, 47].map((y) => (
        <g key={y}>
          {full && <circle cx="8" cy={y} r="2" fill="var(--accent)" />}
          <rect x={full ? 13 : 7} y={y - 1} width={y === 38 ? 7 : 10} height="2" rx="1" />
        </g>
      ))}
      <rect x="34" y="7" width="23" height="3" rx="1.5" fill="var(--ink)" />
      <rect x="48" y="16" width="30" height="8" rx="3" fill="var(--tint)" />
      {full && <circle cx="37" cy="33" r="3" fill="var(--accent)" />}
      <g className={full ? undefined : 'simple-preview-tools'}>
        {[64, 70, 76].map((x) => (
          <circle key={x} cx={x} cy="33" r="1.6" />
        ))}
      </g>
      <rect x={full ? 43 : 34} y="31.5" width="12" height="3" rx="1.5" fill="var(--ink)" />
      <rect x="34" y="40" width="40" height="2" rx="1" />
      <rect x="34" y="46" width="29" height="2" rx="1" />
    </svg>
  )
}

export function WorkspaceMode({ ui }: { ui: WorkspacePrefs }) {
  return (
    <section className="workspace-mode" aria-label="Interface mode">
      <h4>Interface mode</h4>
      <div className="mode-choices">
        {(['simple', 'full'] as const).map((mode) => {
          const full = mode === 'full'
          const selected = ui.prefs.uiMode === mode
          const description = full
            ? 'Keep avatars and tools visible.'
            : 'Fewer icons in the sidebar and chats.'
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={selected}
              aria-label={full ? 'Full' : 'Simple'}
              aria-description={description}
              onClick={() => ui.update({ uiMode: mode })}
            >
              <ModePreview full={full} />
              <span>
                <strong>
                  {full ? 'Full' : 'Simple'}
                  {selected && <Check size={15} aria-hidden />}
                </strong>
                <small>{description}</small>
              </span>
            </button>
          )
        })}
      </div>
      <p>
        <span className="mode-hover">In Simple, hover or tab to a Map card or reply for tools. </span>
        <span className="mode-touch">Card and reply tools stay visible on touchscreens. </span>
        {ui.prefs.uiMode === 'simple' && 'Choose Full here to switch back.'}
      </p>
    </section>
  )
}
