// Only for imported turns. Publication is independent of permission to run
// the command. Preserve the original output for chat and peer reply checks.
export function splitImportedResult(text, attemptId) {
  if (!attemptId || typeof text !== 'string') return { result: text }
  const marker = 'RELAY_' + attemptId
  const prefix = marker + ' '
  const lines = text.trimEnd().split('\n')
  const last = lines.at(-1)
  if (last !== marker && !last.startsWith(prefix)) return { result: text }

  // A repeated command must not turn the previous copy into public prose.
  // Only the original final line goes to the existing parser and authority checks.
  const result = lines
    .filter((line) => !line.startsWith(prefix) && line !== marker)
    .join('\n')
    .trimEnd()
  return {
    result: result || 'Turn completed.',
    ...(last.startsWith(prefix) && { command: last.slice(prefix.length) }),
  }
}
