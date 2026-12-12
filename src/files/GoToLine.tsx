import { useId, useLayoutEffect, useRef, useState } from 'react'

type Props = {
  count: number
  go: (start: number, end: number) => void
  cancel: () => void
  dismiss: () => void
}

function range(value: string, count: number) {
  if (value.length > 48) return
  const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(value.trim())
  if (!match) return
  const start = Number(match[1])
  const end = Number(match[2] ?? match[1])
  if (start >= 1 && end >= start && end <= count) return { start, end }
}

export default function GoToLine({ count, go, cancel, dismiss }: Props) {
  const hint = useId()
  const input = useRef<HTMLInputElement>(null)
  const [invalid, setInvalid] = useState(false)

  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])

  return (
    <form
      className="files-go"
      aria-label="Go to line"
      onBlur={(e) => {
        // Blank space and the hint can move focus up to the surrounding dialog.
        const next = e.relatedTarget
        if (next && !e.currentTarget.contains(next) && !next.contains(e.currentTarget)) dismiss()
      }}
      onSubmit={(e) => {
        e.preventDefault()
        const selected = range(input.current!.value, count)
        if (selected) go(selected.start, selected.end)
        else {
          setInvalid(true)
          input.current!.select()
        }
      }}
    >
      <input
        ref={input}
        aria-label="Line or range"
        aria-invalid={invalid}
        aria-describedby={hint}
        placeholder="Line or range"
        autoComplete="off"
        spellCheck={false}
        onChange={() => setInvalid(false)}
      />
      <button type="submit" className="btn primary">
        Go
      </button>
      <button type="button" className="btn" onClick={cancel}>
        Cancel
      </button>
      <span id={hint} role={invalid ? 'alert' : undefined}>
        {count === 1 ? (
          'Only line 1 is available.'
        ) : (
          <>
            {invalid ? 'Enter a line or ascending range' : 'Select a line or range'} from 1 to {count}. Try 1
            or 1-2.
          </>
        )}
      </span>
    </form>
  )
}
