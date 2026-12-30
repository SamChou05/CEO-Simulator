const textLimit = 100_000
// A UTF-16 code unit needs at most three UTF-8 bytes, plus an optional BOM.
const byteLimit = 3 * textLimit + 3
const copyNameLimit = 200
export const outputNameByteLimit = 255
const extension = /\.(txt|md|markdown)$/i
const outputExtension = /\.[a-z][a-z0-9]{0,9}$/i
const unsafeName = /[/\\:\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u
const unsafeStem = /[/\\:*?"<>|\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]+/gu
const binaryControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u
const unavailable = 'Relay couldn’t read this file. Choose it again or try another file.'
const tooLarge = 'This file is too large. Choose a text file with up to 100,000 characters.'

export async function readDraftFile(file: File): Promise<{ name: string; text: string }> {
  const name = file?.name
  if (typeof name !== 'string' || name.length > 255 || !name.trim() || unsafeName.test(name))
    throw new Error('Rename the file to use a plain filename up to 255 characters, then try again.')
  if (!extension.test(name)) throw new Error('Choose one .txt, .md, or .markdown file.')
  const size = file.size
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(unavailable)
  if (size > byteLimit) throw new Error(tooLarge)
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new Error(unavailable)
  }
  if (bytes?.byteLength > byteLimit) throw new Error(tooLarge)
  if (bytes?.byteLength !== size) throw new Error(unavailable)
  let text: string
  try {
    // By default the decoder consumes one initial UTF-8 BOM.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('This file isn’t valid UTF-8 text. Save it as UTF-8 and try again.')
  }
  if (binaryControls.test(text))
    throw new Error(
      'This file contains binary data or control characters. Choose a plain-text or Markdown file.',
    )
  if (text.length > textLimit) throw new Error(tooLarge)
  return { name, text }
}

export function draftCopyName(name: string): string {
  const basename = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1).trim()
  const match = extension.exec(basename)
  const suffix = match && match[1].toLowerCase() !== 'txt' ? '-copy.md' : '-copy.txt'
  const stem = (match ? basename.slice(0, match.index) : basename)
    .replace(unsafeStem, ' ')
    .replace(/^[.\s]+/u, '')
    .slice(0, copyNameLimit - suffix.length)
    // Trimming to the length limit can split an otherwise valid pair.
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[.\s]+$/u, '')
  return (stem || 'draft') + suffix
}

export function routineOutputName(title: string): string {
  const name = title.trim()
  const suffix = /\.txt$/i.test(name) ? '.txt' : '.md'
  const stem = name
    .replace(outputExtension, '')
    .replace(unsafeStem, ' ')
    .replace(/^[.\s]+/u, '')
    .replace(/ {2,}/g, ' ')
  // Reserve room for the extension and respect the desktop UTF-16 limit too.
  const bytes = new Uint8Array(outputNameByteLimit - suffix.length)
  const { read } = new TextEncoder().encodeInto(stem, bytes)
  const shortened = stem
    .slice(0, Math.min(read, copyNameLimit - suffix.length))
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[.\s]+$/u, '')
  return (shortened || 'Relay output') + suffix
}
