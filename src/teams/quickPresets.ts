import { useMemo } from 'react'
import { useLocalText } from '../localDrafts'
import type { Project } from '../types'
import { readPresets, starters, type Preset } from './presets.mjs'

export type PresetPreview = { preset: Preset; scope: string }
export const presetKey = (p: Project) => (p.demo ? 'relay:teams:v1:demo' : 'relay:teams:v1')
export const previewScope = (p: Project) => JSON.stringify([p.id, p.cwd, !!p.demo])

export function useQuickPresets(project: Project, enabled: boolean) {
  const { text } = useLocalText(presetKey(project))
  return useMemo(() => (enabled ? readPresets(text, true) : []), [text, enabled])
}

// Search the displayed preset name and category only. A rule note, an agent’s
// instructions or the current project name must not surface a private preset.
export function quickPresets(saved: Preset[], q: string, terms: string[]) {
  const category = terms.some((word) =>
    ['template', 'templates', 'preset', 'presets', 'built-in'].includes(word),
  )
  const rows = []
  for (const preset of [...saved, ...starters]) {
    const builtin = starters.includes(preset)
    const name = preset.name.toLowerCase()
    if (builtin && !category && q !== name) continue
    const team = preset.kind === 'team'
    const kind = team ? 'team template' : 'role preset'
    const label = (builtin ? 'Built-in ' : 'Saved ') + kind
    const source = label.toLowerCase() + 's presets'
    const corpus = category ? name + ' ' + source : name
    if (q && !terms.every((word) => corpus.includes(word))) continue
    const count = preset.members.length
    const rules = preset.rules?.length || 0
    const size = count === 1 ? '1 agent' : count + ' agents'
    const detail = team
      ? label + ' · ' + size + (rules ? ' · ' + rules + (rules === 1 ? ' rule' : ' rules') : '')
      : label
    rows.push({ preset, detail, source })
  }
  return rows
}
