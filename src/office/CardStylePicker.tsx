import { useId, type CSSProperties } from 'react'
import { Check, UserRound } from 'lucide-react'
import { colors, type Hue } from '../workspaceColors'
import { senderColors } from './mapAccents'
import { cardEmphasis, cardStyles, type CardSettings } from './mapCardSettings'

type Props = {
  card?: CardSettings
  change: (patch: CardSettings) => void
}

const presets = [
  { name: 'Orbit', color: 'Violet', emphasis: 'stripe' },
  { name: 'Grove', color: 'Teal', emphasis: 'fill' },
  { name: 'Spark', color: 'Orange', emphasis: 'border' },
] as const

function paint(color: Hue) {
  return { '--card-color': senderColors[color] } as CSSProperties
}

export function CardPresets({ card, change }: Props) {
  return (
    <fieldset className="card-presets">
      <legend>Style presets</legend>
      <div>
        {presets.map(({ name, color, emphasis }) => (
          <button
            key={name}
            type="button"
            style={paint(color)}
            aria-description={color + ' ' + emphasis}
            aria-pressed={card?.color === color && cardEmphasis(card) === emphasis}
            onClick={() => change({ color, emphasis })}
          >
            <span className="card-miniature" data-emphasis={emphasis} aria-hidden>
              <UserRound size={16} />
              <i />
            </span>
            {name}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

export function CardStylePicker({ card, change }: Props) {
  const id = useId()
  const emphasis = cardEmphasis(card)
  return (
    <>
      <fieldset>
        <legend>Emphasis</legend>
        <div className="map-look-options">
          <button
            type="button"
            title="Use the map style and clear the card color"
            aria-pressed={!emphasis}
            onClick={() => change({ emphasis: undefined, color: undefined })}
          >
            Map
          </button>
          {(Object.keys(cardStyles) as (keyof typeof cardStyles)[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={emphasis === key}
              onClick={() => change({ emphasis: key })}
            >
              {cardStyles[key]}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>
          Card color <span>{card?.color ?? 'Workspace'}</span>
        </legend>
        <div className="card-swatches">
          <label title="Use workspace accent">
            <input
              type="radio"
              name={id + '-color'}
              aria-label="Workspace accent"
              checked={!card?.color}
              onChange={() => change({ color: undefined })}
            />
            Auto
          </label>
          {(Object.keys(colors) as Hue[]).map((color) => (
            <label key={color} title={color} style={paint(color)}>
              <input
                type="radio"
                name={id + '-color'}
                aria-label={color}
                checked={card?.color === color}
                onChange={() => change({ color, emphasis: emphasis ?? 'stripe' })}
              />
              <span>{card?.color === color && <Check size={14} aria-hidden />}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}
