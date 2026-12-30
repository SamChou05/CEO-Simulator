import type { Content, Edit } from './model'
import type { Passage } from './CitationLinks'

export type Selection = { revision: number; text: string; start: number; end: number }

// Keep the original offsets and surrounding text in this window. Textarea
// offsets count a CRLF pair as one character, even in imported text.
export function documentSelections(contents: Record<string, Content>) {
  const selections = new Map<string, Selection>()
  for (const editor of document.querySelectorAll<HTMLTextAreaElement>(
    '[data-tool-slot] textarea[aria-label="Document text"]',
  )) {
    const tab = editor.closest<HTMLElement>('[data-tool-slot]')?.dataset.toolSlot
    const saved = tab && contents[tab]
    if (
      !saved ||
      !tab ||
      !saved.revision ||
      editor.selectionStart === editor.selectionEnd ||
      saved.text.replace(/\r\n?/g, '\n') !== editor.value
    )
      continue
    let start = editor.selectionStart,
      end = editor.selectionEnd
    for (let i = 0; i < end; i++) {
      if (saved.text[i] === '\r' && saved.text[i + 1] === '\n') {
        if (i < start) start++
        end++
        i++
      }
    }
    if (saved.text.slice(start, end).trim())
      selections.set(tab, { start, end, revision: saved.revision, text: saved.text })
  }
  return selections
}

export function selectedText(selection: Selection) {
  return selection.text.slice(selection.start, selection.end)
}

export function originalPassage(selection: Selection, passage: Passage): Passage {
  if (selectedText(selection) !== passage.text) throw Error('The selected passage changed.')
  return { text: selection.text, start: selection.start + passage.start, end: selection.start + passage.end }
}

export function documentEdit(selection: Selection | undefined, edit: Edit): Edit {
  if (!selection) return edit
  if (selection.revision !== edit.revision || selectedText(selection) !== edit.before)
    throw Error('The selected passage changed. Review the document again.')
  const { text, start, end } = selection
  const after = text.slice(0, start) + edit.after + text.slice(end)
  if (after.length > 100000)
    throw Error('The change would exceed the document limit. Ask for a shorter revision.')
  return { ...edit, before: text, after }
}
