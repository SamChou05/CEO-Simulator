// Escaped JSON is still parseable. Make invisible direction controls explicit
// so stored strings can't rearrange the review text.
export function visibleJSON(raw: string) {
  return raw.replace(
    /[\p{Bidi_Control}\u200b-\u200d\ufeff\u2028\u2029]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}
