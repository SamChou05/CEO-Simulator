import { rejectDuplicateFields } from './rejectDuplicateFields'
import { validDesign } from '../../../server/design-spec.mjs'
import type { Design } from '../WorkspaceDesign'

const format = 'relay-workspace-template'
// A compact design is capped at 80,000 UTF-16 code units by validDesign.
// Three UTF-8 bytes per code unit leaves room for the envelope.
export const templateByteLimit = 256 * 1024
const workspaceLabels = {
  coding: 'Coding',
  today: 'Today',
  content: 'Content',
  operations: 'Operations',
  custom: 'Custom',
}
type WorkspaceKind = keyof typeof workspaceLabels
type ToolTemplate = { format: typeof format; version: 1; workspace: WorkspaceKind; design: Design }

function workspaceKind(space?: string): WorkspaceKind {
  if (space === undefined) return 'coding'
  if (space.startsWith('custom-')) return 'custom'
  if (space === 'today' || space === 'content' || space === 'operations') return space
  throw new Error('This workspace does not support tool templates.')
}

export function encodeToolTemplate(design: Design, space?: string) {
  if (!validDesign(design, space)) throw new Error('The saved design is invalid and cannot be exported.')
  const template: ToolTemplate = { format, version: 1, workspace: workspaceKind(space), design }
  return JSON.stringify(template)
}

export function decodeToolTemplate(text: string, space?: string) {
  let value: Partial<ToolTemplate> | null
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('The file must contain valid JSON.')
  }
  if (
    !value ||
    Object.keys(value).length !== 4 ||
    !['format', 'version', 'workspace', 'design'].every((key) => Object.hasOwn(value, key)) ||
    value.format !== format ||
    value.version !== 1 ||
    typeof value.workspace !== 'string' ||
    !Object.hasOwn(workspaceLabels, value.workspace)
  )
    throw new Error('Choose a Relay workspace template in the supported format.')
  const workspace = workspaceKind(space)
  if (value.workspace !== workspace)
    throw new Error(
      `This template is for ${workspaceLabels[value.workspace]}. Choose a template for ${workspaceLabels[workspace]}.`,
    )
  if (!value.design || !validDesign(value.design, space))
    throw new Error('The template contains invalid design definitions.')
  rejectDuplicateFields(text, value)
  return value.design
}

// Compare JSON definitions by value. Property order can change when a
// template is formatted by an editor.
function definition(value: unknown) {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  )
}

export function addTemplateDesign(current: Design | null, imported: Design, space?: string) {
  if (!current) return imported

  const components = [...(current.components ?? [])]
  for (const component of imported.components ?? []) {
    const existing = components.find(({ id }) => id === component.id)
    if (!existing) components.push(component)
    else if (definition(existing) !== definition(component))
      throw new Error(`Component ID "${component.id}" is already used in this workspace.`)
  }

  const savedTargets = new Set(current.rules.map(({ target }) => target))
  for (const target of new Set(imported.rules.map((rule) => rule.target))) {
    if (
      savedTargets.has(target) &&
      definition(current.rules.filter((rule) => rule.target === target)) !==
        definition(imported.rules.filter((rule) => rule.target === target))
    )
      throw new Error(`The workspace already has different styles for "${target}".`)
  }
  const rules = [...current.rules, ...imported.rules.filter(({ target }) => !savedTargets.has(target))]

  const panels = [...current.panels]
  const savedPanels = new Set(current.panels.map(definition))
  panels.push(...imported.panels.filter((panel) => !savedPanels.has(definition(panel))))

  if (
    components.length === (current.components?.length ?? 0) &&
    rules.length === current.rules.length &&
    panels.length === current.panels.length
  )
    throw new Error('This workspace already includes these definitions.')

  const next = { ...current, components, rules, panels }
  if (!validDesign(next, space))
    throw new Error('This template and the saved design together exceed Relay’s design limits.')
  return next
}
