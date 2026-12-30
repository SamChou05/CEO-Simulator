import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './paste-limit.css'

type Field = HTMLInputElement | HTMLTextAreaElement
type Rejected = {
  field: Field
  start: number
  end: number
  direction: Field['selectionDirection']
  limit: number
  excess: number
}

// Browsers apply maxLength before onChange. Once that happens an apparently
// valid message may already be missing its last instruction. Keep the editor
// untouched and never copy clipboard contents into React state or storage.
export default function PasteLimit() {
  const [rejected, setRejected] = useState<Rejected>()
  const box = useRef<HTMLDialogElement>(null)
  const title = useId()
  const details = useId()
  useLayoutEffect(() => {
    if (!rejected || !box.current) return
    const dialog = box.current
    dialog.showModal()
    return () => dialog.close()
  }, [rejected])

  function dismiss() {
    if (!rejected) return
    // Close while the dialog is still mounted so the browser releases inert
    // state before focus returns to the editor.
    box.current?.close()
    const { field, start, end } = rejected
    if (field.isConnected && !field.disabled) {
      field.focus({ preventScroll: true })
      field.setSelectionRange(start, end, rejected.direction ?? undefined)
    }
    setRejected(undefined)
  }

  // Handle paste once per window, including editors in portals. Let fields
  // with their own validation handle the event first.
  useLayoutEffect(() => {
    function guard(event: ClipboardEvent) {
      const field = event.target
      if (
        event.defaultPrevented ||
        !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) ||
        !event.clipboardData ||
        field.readOnly ||
        field.disabled
      )
        return
      const limit = field.maxLength >= 0 ? field.maxLength : Number(field.dataset.pasteLimit)
      if (!Number.isSafeInteger(limit) || limit < 0) return
      const { value, selectionStart: start, selectionEnd: end } = field
      if (start === null || end === null) return
      // A single-line input may turn embedded newlines into spaces. Removing
      // them from the count would allow the browser to truncate the last word.
      const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
      const excess = value.length - (end - start) + text.length - limit
      if (!text || excess <= 0) return
      event.preventDefault()
      event.stopPropagation()
      setRejected({ field, start, end, direction: field.selectionDirection, limit, excess })
    }
    document.addEventListener('paste', guard)
    return () => document.removeEventListener('paste', guard)
  }, [])

  return (
    rejected &&
    createPortal(
      <dialog
        ref={box}
        className="paste-limit"
        role="alertdialog"
        aria-labelledby={title}
        aria-describedby={details}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }}
      >
        <h2 id={title}>Paste too long</h2>
        <p id={details}>
          Your text is unchanged. Shorten the paste by {rejected.excess.toLocaleString()}{' '}
          {rejected.excess === 1 ? 'character' : 'characters'} to fit the {rejected.limit.toLocaleString()}
          -character limit.
        </p>
        <button className="btn primary" type="button" onClick={dismiss}>
          Back to editing
        </button>
      </dialog>,
      document.body,
    )
  )
}
