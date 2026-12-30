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
