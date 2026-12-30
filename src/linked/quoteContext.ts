import { excerpt } from '../quoteExcerpt'
import type { Fields } from './model'

const labels = { title: 'Title', body: 'Notes', date: 'Date', owner: 'Owner', status: 'Status' }
const fields = Object.keys(labels) as (keyof Fields)[]

export function quoteContext(item: Fields, quote: string): string {
  if (!quote.trim()) return ''
  const matches: string[] = []
  const sources = fields.filter((field) => item[field].includes(quote))
  for (const field of sources) {
    const text = item[field]
    const context =
      text.length <= 240 ? text : excerpt(text, text.indexOf(quote), text.lastIndexOf(quote), quote.length)
    matches.push(sources.length > 1 ? labels[field] + ' · ' + context : context)
  }
  return matches.join('\n')
}

// A citation identifies exact text but does not say which occurrence.
// Keep overlapping matches in field order and let the reader inspect each.
export function quoteMatches(item: Fields, quote: string) {
  const matches: { field: keyof Fields; start: number }[] = []
  if (!quote.trim()) return matches
  for (const field of fields) {
    const text = item[field]
    for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1))
      matches.push({ field, start })
  }
  return matches
}
