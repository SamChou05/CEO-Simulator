import { Check, RotateCcw } from 'lucide-react'
import { defaults, type WorkspacePrefs } from './preferences'
import { hasAccentOverride, paletteChoice, palettes, workspaceTones, type Palette } from './workspaceColors'
import './workspacePalettes.css'

export function WorkspacePalettes({ ui }: { ui: WorkspacePrefs }) {
  const { prefs, update, theme } = ui
  const palette = prefs.palette ?? 'Classic'
  const override = hasAccentOverride(prefs)
  return (
    <section className="workspace-palettes" aria-label="Color presets">
      <div className="palette-heading">
        Color preset
        <button
          type="button"
          className="link"
          disabled={palette === 'Classic' && !override}
          onClick={() =>
            update({
              palette: defaults.palette,
              color: defaults.color,
              customAccent: undefined,
              accentOverride: undefined,
            })
          }
        >
          <RotateCcw size={13} aria-hidden />
          Reset colors
        </button>
      </div>
      <div className="palette-choices">
        {(Object.keys(palettes) as Palette[]).map((name) => {
          const choice = paletteChoice(prefs, name)
          const { accent, primary } = workspaceTones({ ...prefs, ...choice }, theme === 'dark')
          const active = palette === name
          return (
            <button
              type="button"
              key={name}
              aria-pressed={active}
              aria-description={(prefs.customAccent || choice.color || prefs.color) + ' accent'}
              onClick={() => update({ palette: name })}
            >
              <svg
                className="palette-sample"
                data-palette={name}
                preserveAspectRatio="xMinYMid meet"
                viewBox="0 0 108 50"
                fill="var(--ink)"
                aria-hidden
              >
                <path fill="var(--bg)" d="M0 0h30v50H0z" />
                <circle cx="9" cy="10" r="3.5" fill={accent} />
                <rect x="15" y="8.5" width="9" height="3" rx="1.5" />
                <rect x="4" y="18" width="22" height="8" rx="3" fill={accent} opacity=".18" />
                <rect x="8" y="21" width="13" height="2" rx="1" fill={accent} />
                <rect x="8" y="30" width="10" height="2" rx="1" opacity=".55" />
                <rect x="8" y="39" width="13" height="2" rx="1" opacity=".55" />
                <rect x="39" y="9" width="28" height="4" rx="2" />
                <rect x="39" y="19" width="58" height="3" rx="1.5" fill="var(--muted)" />
                <rect x="39" y="26" width="41" height="3" rx="1.5" fill="var(--muted)" />
                <rect x="39" y="35" width="22" height="8" rx="3" fill={primary} />
              </svg>
              <span>
                {name}
                {active && <Check size={14} aria-hidden />}
              </span>
            </button>
          )
        })}
      </div>
      {override && (
        <div className="palette-override">
          Presets keep your accent.
          <button
            type="button"
            className="link"
            onClick={() =>
              update({ color: palettes[palette], customAccent: undefined, accentOverride: undefined })
            }
          >
            Match preset
          </button>
        </div>
      )}
    </section>
  )
}
