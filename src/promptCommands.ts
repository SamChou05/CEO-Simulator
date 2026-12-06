import {
  Activity,
  ArrowRight,
  BookOpen,
  SquareSlash,
  Sparkles,
  ChartNoAxesColumn,
  CircleHelp,
  LayoutTemplate,
  ListOrdered,
  MessageSquare,
  Plus,
  Send,
  Target,
  UserRound,
  Workflow,
} from 'lucide-react'
import { readLocalText } from './localDrafts'

export const actions = [
  ['goal', 'Edit the agent’s goal', Target],
  ['task', 'Plan a new assignment', Plus],
  ['template', 'Choose a task template', LayoutTemplate],
  ['message', 'Write to a teammate', MessageSquare],
  ['ask', 'Ask a teammate a question', CircleHelp],
  ['tell', 'Send a teammate an update', Send],
  ['handoff', 'Pass work to a teammate', ArrowRight],
  ['connect', 'Review a completion rule', Workflow],
  ['queue', 'See tasks and queue order', ListOrdered],
  ['activity', 'Inspect recent activity', Activity],
  ['brief', 'Open the project brief', BookOpen],
  ['usage', 'Check usage and limits', ChartNoAxesColumn],
  ['prompts', 'Browse and save prompts', SquareSlash],
  ['ui', 'Customize Relay with Codex', Sparkles],
  ['profile', 'Edit this agent', UserRound],
] as const

export type SavedPrompt = {
  id: string
  name: string
  body: string
  favorite: boolean
  fields: boolean
}

export const promptKey = 'relay:prompts:v1'
export const commandName = (text: string) => text.trim().replace(/^\//, '').toLowerCase()
export function nameError(name: string) {
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name))
    return 'Start with a letter. Use up to 48 letters, numbers, hyphens or underscores.'
  // /ui is also available in Quick search. Existing saved /ui prompts keep priority in chat.
  if (name !== 'ui' && actions.some(([builtin]) => builtin === name))
    return 'Relay already uses /' + name + '. Choose another name.'
}

// Reject ambiguous libraries rather than picking one of two command bodies.
export function readPrompts(raw: string): SavedPrompt[] | undefined {
  if (!raw) return []
  try {
    const items = JSON.parse(raw)
    const names = new Set<string>()
    const ids = new Set<string>()
    if (!Array.isArray(items)) return
    for (const entry of items) {
      if (
        typeof entry?.id !== 'string' ||
        !entry.id ||
        typeof entry.name !== 'string' ||
        nameError(entry.name) ||
        typeof entry.body !== 'string' ||
        !entry.body.trim() ||
        typeof entry.fields !== 'boolean' ||
        typeof entry.favorite !== 'boolean' ||
        names.has(entry.name) ||
        ids.has(entry.id)
      )
        return
      ids.add(entry.id)
      names.add(entry.name)
    }
    return items
  } catch {
    return
  }
}

export function sortedPrompts(rows: SavedPrompt[]) {
  return [...rows].sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name))
}
export const availablePrompts = () => sortedPrompts(readPrompts(readLocalText(promptKey)) ?? [])
export const currentPrompt = (prompt: SavedPrompt) =>
  availablePrompts().some((row) => JSON.stringify(row) === JSON.stringify(prompt))

// Named, plain-text substitutions only. Never interpret a pasted prompt as code.
const token = /\{\{\s*([a-zA-Z][a-zA-Z0-9_-]*)\s*\}\}/g
export function fieldNames(body: string) {
  return [...new Set(Array.from(body.matchAll(token), (match) => match[1]))]
}
export function expandPrompt(row: SavedPrompt, values: Map<string, string>, argument = '') {
  if (row.fields && fieldNames(row.body).length)
    return row.body.replace(token, (full, name) => values.get(name) || full)
  return row.body + (argument ? '\n\n' + argument : '')
}
