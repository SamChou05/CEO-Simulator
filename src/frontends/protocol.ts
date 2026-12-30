import type { ApiDefinition } from '../../server/component-api-spec.mjs'
import { validApiInput } from '../../server/component-api-spec.mjs'
import { validOperation } from '../../server/component-contract.mjs'
import { validCheckpoint } from './checkpoint'
export type Frontend = { name: string; summary: string; source: string; apis: ApiDefinition[] }
export type Action = { kind: 'api'; id: string; input: Record<string, string | boolean | number> }
export type Node = string | { id: number; tag: string; props: Record<string, unknown>; children: Node[] }
export type Frame = { tree: Node[]; request: Action | null; checkpoint?: string; usesRecords?: true }
export type Control = { id: number; type: 'onClick' | 'onChange'; value: string; checked?: boolean }
const tags = new Set(
  'div section main aside header footer nav article h1 h2 h3 h4 h5 p span strong em small b i pre code blockquote time hr br ul ol li dl dt dd table caption thead tbody tfoot tr th td details summary label button input textarea select option progress meter fieldset legend svg g path rect circle line polyline polygon text'.split(
    ' ',
  ),
)
const properties = new Set(
  'title aria-label aria-hidden aria-pressed aria-expanded aria-selected aria-live aria-current disabled readOnly required placeholder value defaultValue checked defaultChecked max min step maxLength rows cols colSpan rowSpan scope open type viewBox width height fill stroke strokeWidth strokeLinecap strokeLinejoin d points x y x1 y1 x2 y2 cx cy rx ry r textAnchor dominantBaseline transform opacity fontSize fontWeight preserveAspectRatio'.split(
    ' ',
  ),
)
const styles = new Set(
  'color background backgroundColor backgroundImage backgroundSize backgroundPosition font fontFamily fontSize fontStyle fontWeight lineHeight letterSpacing textAlign textDecoration textTransform textOverflow whiteSpace overflowWrap wordBreak direction verticalAlign display flex flexGrow flexShrink flexBasis flexDirection flexWrap alignItems alignSelf alignContent justifyContent justifyItems justifySelf placeItems placeContent gridTemplateColumns gridTemplateRows gridColumn gridRow gridAutoFlow gridAutoRows gridAutoColumns order gap rowGap columnGap width height minWidth minHeight maxWidth maxHeight aspectRatio boxSizing overflow overflowX overflowY padding margin paddingInline paddingBlock marginInline marginBlock border borderWidth borderColor borderStyle borderRadius boxShadow textShadow opacity cursor listStyleType objectFit borderCollapse borderSpacing position inset top left right bottom zIndex transform transformOrigin transition accentColor outline outlineOffset'.split(
    ' ',
  ),
)
for (const edge of ['Top', 'Left', 'Right', 'Bottom']) {
  for (const prefix of ['padding', 'margin', 'border']) styles.add(prefix + edge)
  for (const suffix of ['Color', 'Width', 'Style']) styles.add('border' + edge + suffix)
}
function css(v: unknown) {
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= 100000
  return (
    typeof v === 'string' &&
    v.length <= 600 &&
    !/[\\;{}@\u0000-\u001f]|\/\*|(?:url|image|image-set|element|paint|attr|var|env|src)\s*\(/i.test(v)
  )
}
const plain = (v: unknown) =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
export function parseFrame(json: string, app: Frontend, click: boolean): Frame {
  if (typeof json !== 'string' || json.length > 512000) throw Error('Workspace output is too large.')
  const frame = JSON.parse(json)
  const ids = new Set<number>()
  let total = 0
  function validate(node: Node, depth: number) {
    if (++total > 1800 || depth > 40) throw Error('Use a smaller page or paginate the results.')
    if (typeof node === 'string') return
    if (
      !plain(node) ||
      !tags.has(node.tag) ||
      !Number.isSafeInteger(node.id) ||
      ids.has(node.id) ||
      !plain(node.props) ||
      !Array.isArray(node.children)
    )
      throw Error('Use supported native HTML or SVG elements.')
    ids.add(node.id)
    for (const [key, v] of Object.entries(node.props)) {
      if (key === 'style' && plain(v)) {
        for (const [property, value] of Object.entries(v as object)) {
          // Generated lists often use the shorthand only once their first
          // item appears. Accept plain markers without permitting images.
          if (
            property === 'listStyle' &&
            typeof value === 'string' &&
            /^(?:none|disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman)(?: (?:inside|outside))?$/.test(
              value,
            )
          )
            continue
          if (
            !styles.has(property) ||
            !css(value) ||
            (property === 'position' && !['relative', 'static', 'absolute', 'sticky'].includes(String(value)))
          )
            throw Error('Unsupported style: ' + property.slice(0, 45))
        }
        continue
      }
      if (
        key === 'role' &&
        typeof v === 'string' &&
        [
          'alert',
          'status',
          'group',
          'region',
          'list',
          'listitem',
          'navigation',
          'tablist',
          'tab',
          'tabpanel',
          'presentation',
          'img',
          'note',
          'progressbar',
        ].includes(v)
      )
        continue
      if (key === 'onClick' && node.tag === 'button' && v === true) continue
      if (key === 'onChange' && ['input', 'textarea', 'select'].includes(node.tag) && v === true) continue
      if (!properties.has(key) || !['string', 'number', 'boolean'].includes(typeof v))
        throw Error('Unsupported attribute: ' + key.slice(0, 45))
      if ((key === 'fill' || key === 'stroke') && !css(v)) throw Error('Use plain fill and stroke colors.')
      if (
        key === 'type' &&
        !(
          (node.tag === 'button' && v === 'button') ||
          (node.tag === 'input' &&
            ['number', 'range', 'checkbox', 'text', 'search', 'date', 'time'].includes(String(v)))
        )
      )
        throw Error('Unsupported input type.')
    }
    if (['input', 'br', 'hr'].includes(node.tag) && node.children.length) throw Error('Invalid children.')
    node.children.forEach((child) => validate(child, depth + 1))
  }
  if (!plain(frame) || !Array.isArray(frame.tree) || !frame.tree.length)
    throw Error('Workspace returned no content.')
  frame.tree.forEach((node: Node) => validate(node, 0))
  const op = frame.request
  if (op !== null) {
    const api = app.apis.find((a) => a.id === op?.id)
    if (!click || !validOperation(op) || op.kind !== 'api' || !api || !validApiInput(api, op.input))
      throw Error('Use a declared API with matching inputs from a button click.')
  }
  // A malformed checkpoint should not prevent a valid app frame from rendering.
  const data = frame.checkpoint
  const result: Frame = { tree: frame.tree, request: op }
  if (validCheckpoint(data)) result.checkpoint = data
  if (frame.usesRecords === true) result.usesRecords = true
  return result
}
