import { createHash, createHmac, randomBytes } from 'node:crypto'

// No search history or source text is kept on the server. A cursor only
// resumes the same literal request and ordered, freshly enumerated paths.
const key = randomBytes(32)
export const stale = 'Search results changed or expired. Run the search again.'
const digest = (text) => createHash('sha256').update(text).digest('base64url')

export function pages(paths, request, cursor) {
  let identity
  function sign(position) {
    identity ??= createHash('sha256')
      .update(JSON.stringify(request))
      .update('\0')
      .update(paths.join('\0'))
      .digest()
    return createHmac('sha256', key).update(identity).update(position).digest('base64url')
  }
  function next(index, resume) {
    const position = resume
      ? [index, resume.line, resume.start, digest(resume.text)].join(':')
      : String(index)
    return position + '.' + sign(position)
  }

  if (cursor === undefined) return { index: 0, next }
  const [position, tag, extra] = cursor.split('.')
  if (extra !== undefined || tag !== sign(position)) throw new Error(stale)
  const [index, line, start, hash] = position.split(':')
  const resume = hash && {
    line: Number(line),
    start: Number(start),
    unchanged: (file) => typeof file?.text === 'string' && digest(file.text) === hash,
  }
  return { index: Number(index), resume, next }
}
