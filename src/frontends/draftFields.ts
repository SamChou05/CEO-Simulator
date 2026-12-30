import type { Node } from './protocol'

export type DraftControl = {
  id: number
  key: string
  label: string
  kind: string
  value: string
  checked?: boolean
  options?: string[]
  maxLength?: number
  // Visible only while choosing the destination. Never add card text to a saved field.
  container?: string
  // Draft restoration can only update fields controlled by the guest.
  editable: boolean
}

type Element = Exclude<Node, string>
type DraftValue = { kind: string; value: string; checked?: boolean }
type NamedDraft = DraftValue & { key: string; label: string }

const controlTags = new Set(['input', 'textarea', 'select'])
const textKinds = new Set(['text', 'search', 'textarea'])
const labelTags = new Set(['span', 'strong', 'em', 'small', 'b', 'i'])
const localKey = 'control:'
function cleanLabel(value: unknown) {
  if (typeof value !== 'string') return ''
  const label = value.replace(/\s+/g, ' ').trim()
  return /[\p{Cc}\p{Bidi_Control}]/u.test(label) ? '' : label
}
const labelName = (label: string) => cleanLabel(label).normalize('NFC').toLowerCase()

function wrappingLabel(label: Element) {
  let target: number | undefined
  let ambiguous = false
  const before: string[] = []
  const after: string[] = []
  function visit(node: Node, textAllowed: boolean) {
    if (typeof node === 'string') {
      if (textAllowed) (target === undefined ? before : after).push(node)
      return
    }
    if (controlTags.has(node.tag)) {
      if (target === undefined) target = node.id
      else ambiguous = true
      return
    }
    if (node.tag === 'label') return
    const { props } = node
    const inline =
      textAllowed &&
      labelTags.has(node.tag) &&
      props['aria-hidden'] !== true &&
      props['aria-hidden'] !== 'true' &&
      !props['aria-live'] &&
      !['status', 'alert', 'progressbar'].includes(String(props.role))
    for (const child of node.children) visit(child, inline)
  }
  for (const child of label.children) visit(child, true)
  if (!ambiguous && target !== undefined)
    return { id: target, text: cleanLabel(before.join('')) || cleanLabel(after.join('')) }
}

function childText(node: Node): string {
  return typeof node === 'string' ? node : node.children.map(childText).join('')
}

function selectOptions(children: Node[]) {
  const all = children.filter((node): node is Element => typeof node !== 'string' && node.tag === 'option')
  const values = all.map((option) =>
    String(
      option.props.value ??
        childText(option)
          .replace(/[\t\n\f\r ]+/g, ' ')
          .replace(/^ | $/g, ''),
    ),
  )
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  const enabled = values.filter((_, index) => !all[index].props.disabled)
  return { first: enabled[0] ?? '', options: enabled.filter((value) => counts.get(value) === 1) }
}

function textLimit(value: unknown) {
  const digits = /^[ \t\n\f\r]*\+?(\d+)/.exec(String(value))
  if (!digits) return undefined
  const limit = Number(digits[1])
  if (limit <= 2147483647) return limit
}

export function draftControls(tree: Node[], usesRecords = false): DraftControl[] {
  const controls: DraftControl[] = []
  const names = new Map<string, number>()
  function visit(
    node: Node,
    wrapped?: ReturnType<typeof wrappingLabel>,
    disabled = false,
    container?: string,
  ) {
    if (typeof node === 'string') return
    const { id, tag, props, children } = node
    if (tag === 'li' || tag === 'tr' || tag === 'article') {
      const heading = children.find(
        (child): child is Element => typeof child !== 'string' && /^(h[1-5]|th)$/.test(child.tag),
      )
      container =
        cleanLabel(props['aria-label']) ||
        (heading && cleanLabel(heading.children.filter((child) => typeof child === 'string').join(' '))) ||
        ''
    }
    if (controlTags.has(tag)) {
      const kind = tag === 'input' ? String(props.type ?? 'text') : tag
      const label =
        cleanLabel(props['aria-label']) || (wrapped?.id === id ? wrapped.text : '') || cleanLabel(props.title)
      const name = labelName(label)
      if (name) names.set(name, (names.get(name) ?? 0) + 1)
      const select = kind === 'select' ? selectOptions(children) : undefined
      const fallback = select?.first ?? (kind === 'textarea' ? childText(node) : '')
      const maxLength = textKinds.has(kind) ? textLimit(props.maxLength) : undefined
      const controlled = Object.hasOwn(props, kind === 'checkbox' ? 'checked' : 'value')
      controls.push({
        id,
        key: localKey + id,
        container,
        label,
        kind,
        value: String(props.value ?? props.defaultValue ?? fallback),
        ...(kind === 'checkbox' && { checked: !!(props.checked ?? props.defaultChecked) }),
        ...(select && { options: select.options }),
        ...(maxLength !== undefined && { maxLength }),
        editable: controlled && props.onChange === true && !disabled && !props.disabled && !props.readOnly,
      })
    }
    const nextLabel = tag === 'label' ? wrappingLabel(node) : wrapped
    const disabledFieldset = tag === 'fieldset' && !!props.disabled
    const firstLegend = disabledFieldset
      ? children.find((child) => typeof child !== 'string' && child.tag === 'legend')
      : undefined
    for (const child of children)
      visit(child, nextLabel, disabled || (disabledFieldset && child !== firstLegend), container)
  }
  for (const node of tree) visit(node)
  for (const control of controls) {
    const name = labelName(control.label)
    // Only an ordinary form can use a unique label as a cross-session hint.
    // A local node number never establishes identity across app sessions.
    if (!usesRecords && control.container === undefined && names.get(name) === 1) control.key = 'name:' + name
  }
  return controls
}

export function acceptsDraftField(field: DraftValue, control: DraftControl): boolean {
  if (!control.editable) return false
  const { kind, maxLength } = control
  const { value } = field
  if (kind === 'checkbox') return field.kind === kind && typeof field.checked === 'boolean'
  if (textKinds.has(kind)) {
    return (
      textKinds.has(field.kind) &&
      (maxLength === undefined || value.length <= maxLength) &&
      (kind === 'textarea' ? !value.includes('\r') : !/[\r\n]/.test(value))
    )
  }
  if (kind !== field.kind) return false
  if (kind === 'select') return control.options?.includes(value) === true
  // A different range can clamp or round the same value using different constraints.
  if (kind === 'range') return false
  return true
}

export function matchDraftField(field: NamedDraft, controls: DraftControl[]): DraftControl | undefined {
  const name = labelName(field.label)
  if (!name || field.key.startsWith(localKey)) return
  const matches = controls.filter((control) => labelName(control.label) === name)
  if (matches.length === 1 && !matches[0].key.startsWith(localKey) && acceptsDraftField(field, matches[0]))
    return matches[0]
}
