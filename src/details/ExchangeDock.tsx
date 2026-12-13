import { Columns3, PanelLeft, PanelRight, RotateCcw } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import { exchangeWidthKey } from './ChatDivider'

const positions = [
  ['left', PanelLeft, 'Dock Exchange on the left'],
  ['center', Columns3, 'Center Exchange'],
  ['right', PanelRight, 'Dock Exchange on the right'],
] as const

export function useExchangeDock(controls: string, dismiss: () => void) {
  const { text, setText } = useLocalText('relay:split-exchange-dock:v1')
  const dock = text === 'left' || text === 'right' ? text : 'center'
  const picker = (
    <div
      className="split-dock"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          dismiss()
        }
      }}
    >
      <div role="radiogroup" aria-label="Exchange position">
        {positions.map(([position, Icon, label]) => (
          <label key={position} title={label}>
            <input
              type="radio"
              name={controls}
              aria-label={label}
              aria-controls={controls}
              checked={position === dock}
              onChange={() => setText(position === 'center' ? '' : position)}
            />
            <Icon size={16} aria-hidden />
          </label>
        ))}
      </div>
      <ResetExchange resetDock={() => setText('')} />
    </div>
  )
  return { dock, picker } as const
}

function ResetExchange({ resetDock }: { resetDock: () => void }) {
  const width = useLocalText(exchangeWidthKey)
  return (
    <button
      type="button"
      aria-label="Reset Exchange layout"
      title="Center Exchange and reset its width"
      onClick={() => {
        resetDock()
        width.setText('')
      }}
    >
      <RotateCcw size={14} aria-hidden />
    </button>
  )
}
