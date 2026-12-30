import { declarations, shortcuts } from '../../server/design-spec.mjs'

// The worker is untrusted. Validate the whole returned tree before committing
// its new state, even for updates to a previously valid component.
const fields = {
  column: ['children'],
  row: ['children'],
  text: ['text'],
  heading: ['text'],
  button: ['id', 'text', 'disabled'],
  input: ['id', 'label', 'value', 'disabled'],
  checkbox: ['id', 'label', 'value', 'disabled'],
  select: ['id', 'label', 'value', 'options', 'disabled'],
  progress: ['label', 'value'],
  chart: ['label', 'values', 'variant'],
  link: ['text', 'command'],
}

function text(value, max) {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Bidi_Control}]/u.test(value)
  )
}

function label(value, max = 250) {
  return text(value, max) && !!value.trim()
}

export function viewStyle(css) {
  if (css === undefined) return undefined
  return Object.fromEntries(
    declarations(css, true).map(([key, value]) => [
      key.replace(/-([a-z])/g, (_, c) => c.toUpperCase()),
      value,
    ]),
  )
}

/** @returns {view is import('./ComponentView').ViewNode} */
export function validView(view, allowCommands = true) {
  const controls = new Set()
  let count = 0
  let visible = false
  function check(node, depth) {
    if (
      !node ||
      typeof node !== 'object' ||
      depth > 10 ||
      ++count > 240 ||
      Object.getPrototypeOf(node) !== Object.prototype ||
      typeof node.type !== 'string' ||
      !Object.hasOwn(fields, node.type)
    )
      return false
    const allowed = fields[node.type]
    if (!Object.keys(node).every((key) => key === 'type' || key === 'css' || allowed.includes(key)))
      return false
    if (node.css !== undefined) declarations(node.css, true)
    if (allowed.includes('id')) {
      if (!label(node.id, 100) || controls.has(node.id)) return false
      controls.add(node.id)
      if (node.disabled !== undefined && typeof node.disabled !== 'boolean') return false
    }
    if (allowed.includes('label') && !label(node.label)) return false
    if (node.type === 'row' || node.type === 'column') {
      return (
        Array.isArray(node.children) &&
        node.children.length <= 240 &&
        node.children.every((child) => check(child, depth + 1))
      )
    }
    visible ||= !['text', 'heading'].includes(node.type) || label(node.text, 8192)
    switch (node.type) {
      case 'text':
      case 'heading':
        return text(node.text, 8192)
      case 'button':
        return label(node.text)
      case 'input':
        return text(node.value, 4096) && !/[\n\r]/.test(node.value)
      case 'checkbox':
        return typeof node.value === 'boolean'
      case 'select':
        return (
          Array.isArray(node.options) &&
          node.options.length >= 1 &&
          node.options.length <= 100 &&
          node.options.every((option) => label(option)) &&
          new Set(node.options).size === node.options.length &&
          node.options.includes(node.value)
        )
      case 'progress':
        return Number.isFinite(node.value) && node.value >= 0 && node.value <= 100
      case 'chart':
        return (
          (node.variant === undefined || node.variant === 'bar' || node.variant === 'line') &&
          Array.isArray(node.values) &&
          node.values.length >= 1 &&
          node.values.length <= 120 &&
          node.values.every(Number.isFinite)
        )
      case 'link':
        return allowCommands && label(node.text) && shortcuts.includes(node.command)
      default:
        return false
    }
  }
  try {
    return check(view, 1) && visible
  } catch {
    return false
  }
}
