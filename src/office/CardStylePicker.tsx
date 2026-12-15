import { useId, type CSSProperties } from 'react'
import { Check } from 'lucide-react'
import { Avatar } from '../Avatar'
import { colors, type Hue } from '../workspaceColors'
import { senderColors } from './mapAccents'
import { cardAvatars, cardEmphasis, cardStyles, type CardSettings } from './mapCardSettings'

type Props = {
  card?: CardSettings
  visible: boolean
  change: (patch: CardSettings) => void
}

const presets = [
  { name: 'Orbit', color: 'Violet', emphasis: 'stripe', avatar: 'Antenna' },
  { name: 'Grove', color: 'Teal', emphasis: 'fill', avatar: 'Sprout' },
  { name: 'Spark', color: 'Orange', emphasis: 'border', avatar: 'Bolt' },
] as const

function paint(color: Hue) {
  return { '--card-color': senderColors[color] } as CSSProperties
}

export function CardPresets({ card, visible, change }: Props) {
  return (
    <fieldset className="card-presets">
      <legend>Style presets</legend>
      <div>
        {presets.map(({ name, color, emphasis, avatar }) => (
          <button
            key={name}
            type="button"
            style={paint(color)}
            aria-description={avatar + ' avatar · ' + color + ' ' + emphasis}
            aria-pressed={
              visible && card?.avatar === avatar && card.color === color && cardEmphasis(card) === emphasis
            }
            onClick={() => change({ color, emphasis, avatar, avatars: true })}
          >
            <span className="card-miniature" data-emphasis={emphasis} aria-hidden>
              <Avatar skin={cardAvatars[avatar]} size={20} />
              <i />
            </span>
            {name}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

export function CardStylePicker({ card, visible, change }: Props) {
  const id = useId()
  const emphasis = cardEmphasis(card)
  function chooseAvatar(avatar?: CardSettings['avatar']) {
    change(visible ? { avatar } : { avatar, avatars: true })
  }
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
      <fieldset>
        <legend>
          Avatar <span>{visible ? (card?.avatar ?? 'Agent default') : 'Hidden'}</span>
        </legend>
        <div className="card-swatches">
          <label title="Use agent avatar">
            <input
              type="radio"
              name={id + '-avatar'}
              aria-label="Agent avatar"
              checked={visible && !card?.avatar}
              onChange={() => chooseAvatar()}
            />
            Auto
          </label>
          {(Object.keys(cardAvatars) as (keyof typeof cardAvatars)[]).map((avatar) => (
            <label key={avatar} title={avatar}>
              <input
                type="radio"
                name={id + '-avatar'}
                aria-label={avatar}
                checked={visible && card?.avatar === avatar}
                onChange={() => chooseAvatar(avatar)}
              />
              <Avatar skin={cardAvatars[avatar]} size={24} />
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}
