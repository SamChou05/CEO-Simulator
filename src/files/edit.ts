import { privateText } from '../../server/files/private.mjs'
import { contextLimit, fenced, sourceLines, type Excerpt } from './excerpts'
import { relativeFile } from './shortcuts'

export type Edit = { pick: Excerpt; text: string; remove: boolean; note: string; apply: boolean }
export type EditRow = { sign: ' ' | '-' | '+'; before?: number; after?: number; code: string; eof: boolean }
const maxLines = 500
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cs}\p{Bidi_Control}\u2028\u2029]/u

export function editWarning(pick: Excerpt) {
  if (pick.source.truncated) return 'Editing needs a complete file preview.'
  if (!relativeFile(pick.source.path) || controls.test(pick.snippet))
    return 'Cannot edit this path or text with hidden control characters.'
  if (pick.end - pick.start >= maxLines) return 'Select up to 500 lines for an edit.'
  return ''
}

export function changed(edit: Edit) {
  return edit.remove || edit.text !== edit.pick.snippet
}

// The reference contains only the reviewed range. Never put repository text
// in the user's instructions, even for a replacement copied from source.
export function editReference(edit: Edit) {
  const { pick, text, remove } = edit
  if (!changed(edit)) return pick.context
  const proposal = remove ? 'Proposed deletion of these lines' : 'Proposed replacement lines\n' + fenced(text)
  return pick.context + '\n\n' + proposal
}

export function problem(edit: Edit) {
  const { pick, text, note, remove } = edit
  const warning = editWarning(pick)
  if (warning) return warning
  if (!remove && (text.length > contextLimit || text.split('\n', maxLines + 1).length > maxLines))
    return 'Limit the replacement to 500 lines and 12,000 characters.'
  if (note.length > 2000) return 'Shorten your note to 2,000 characters.'
  if (controls.test(note) || (!remove && controls.test(text)))
    return 'Remove hidden control characters before continuing.'
  if (privateText(note) || (!remove && privateText(text)))
    return 'Possible credential detected. Remove private values before continuing.'
  if (editReference(edit).length > contextLimit)
    return 'Shorten the selection or replacement. Both must fit in a 12,000-character reference.'
  return ''
}

export function assignment(edit: Edit, goal?: string) {
  const mode = !changed(edit) ? 'suggest' : edit.apply ? 'apply' : 'review'
  const [title, expected] = {
    suggest: [
      'Suggest an edit to the selected lines',
      'Return suggested replacement code and explain the change. Do not edit files.',
    ],
    review: [
      'Review the proposed edit',
      'Check the proposed edit for regressions and suggest improvements. Do not edit files.',
    ],
    apply: [
      'Apply the proposed edit',
      'First verify the cited lines still match. If they differ, stop and report the conflict. Otherwise apply only the proposed edit, test it and report the result.',
    ],
  }[mode]
  return {
    title: goal || title,
    expected,
    context: edit.note.trim(),
    files: edit.pick.source.path,
    key: 'file-edit:' + mode,
  }
}

// Align unchanged lines even across several separate edits. The 500-line
// limit bounds the LCS table to about 0.5 MiB. Keep the final newline in
// each comparison so inserting at an unterminated EOF shows the actual diff.
export function editRows(edit: Edit): EditRow[] {
  const warning = problem(edit)
  if (warning) throw new Error(warning)
  const { pick, text, remove } = edit
  const eof = !/[\r\n]$/.test(pick.source.text) && pick.end === sourceLines(pick.source.text).length
  const lines = (snippet: string) =>
    snippet.split('\n').map((code, i, all) => code + (eof && i === all.length - 1 ? '' : '\n'))
  const a = lines(pick.snippet)
  const b = remove ? [] : lines(text)
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1])

  const rows: EditRow[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    const sign =
      a[i] === b[j] ? ' ' : j === b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1]) ? '-' : '+'
    const line = sign === '+' ? b[j] : a[i]
    rows.push({
      sign,
      before: sign === '+' ? undefined : pick.start + i++,
      after: sign === '-' ? undefined : pick.start + j++,
      code: line.replace(/\n$/, ''),
      eof: !line.endsWith('\n'),
    })
  }
  return rows
}

// The local patch includes surrounding context for git apply. The task
// never receives this context. Reject encodings the preview cannot reproduce.
export function editPatch(edit: Edit, rows: EditRow[]) {
  const { source, start, end } = edit.pick
  const { path, text } = source
  if (!changed(edit) || source.size !== new TextEncoder().encode(text).length) return
  const crlf = text.includes('\r')
  if (crlf && /[\r\n]/.test(text.replaceAll('\r\n', ''))) return
  const all = sourceLines(text)
  const first = Math.max(1, start - 3)
  const last = Math.min(all.length, end + 3)
  const oldCount = last - first + 1
  const newCount = oldCount - (end - start + 1) + rows.filter((row) => row.after).length
  const output = [
    '--- ' + JSON.stringify('a/' + path),
    '+++ ' + JSON.stringify('b/' + path),
    '@@ -' + first + ',' + oldCount + ' +' + (newCount ? first : 0) + ',' + newCount + ' @@',
  ]
  function emit(sign: string, code: string, eof: boolean) {
    output.push(sign + code + (crlf && !eof ? '\r' : ''))
    if (eof) output.push('\\ No newline at end of file')
  }
  for (let line = first; line < start; line++) emit(' ', all[line - 1], false)
  for (const row of rows) emit(row.sign, row.code, row.eof)
  for (let line = end + 1; line <= last; line++)
    emit(' ', all[line - 1], line === all.length && !text.endsWith('\n'))
  return output.join('\n') + '\n'
}
