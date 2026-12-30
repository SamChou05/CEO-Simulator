// JSON.parse keeps only the last occurrence. Once the parsed template is
// validated and bounded, compare the number of keys before and after parsing.
// Colons inside strings (including user-written source) are not separators.
export function rejectDuplicateFields(text: string, value: unknown) {
  const fieldCount = (source: string) => source.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length
  if (fieldCount(text) !== fieldCount(JSON.stringify(value)))
    throw new Error('Duplicate JSON fields are not allowed.')
}
