import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { demo } from '../server/demo.mjs'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents:
      "export * from './src/office/mapLayout'; export { connections, connectionOrder } from './src/office/connections'",
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { mapLayout, mapRoutes, connections, connectionOrder } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const agents = (n) => Array.from({ length: n }, (_, i) => 'worker-' + i)
const pair = (a, b) => ({ key: JSON.stringify([a, b].sort()), links: [{ kind: 'message', a, b }] })

// Include control points so the entire curve is bounded. Horizontal and
// vertical segments inherit one coordinate from the preceding command.
function pathPoints(d) {
  assert.match(d, /^M/)
  assert.doesNotMatch(d, /NaN|Infinity|undefined/)
  const points = []
  for (const [, cmd, coords] of d.matchAll(/([A-Z])([^A-Z]+)/g)) {
    const values = coords.trim().split(/[ ,]+/).map(Number)
    if (cmd === 'H') values.push(points.at(-1).y)
    if (cmd === 'V') values.unshift(points.at(-1).x)
    assert.equal(values.length, { M: 2, V: 2, H: 2, L: 2, C: 6, Q: 4 }[cmd], d)
    for (let i = 0; i < values.length; i += 2) points.push({ x: values[i], y: values[i + 1] })
  }
  return points
}

function verify(layout, pairs) {
  const { width, height, w, h, nodes } = layout
  const context = nodes.length + ' agents at ' + width + '×' + height
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const occupied = []
  function inside({ x, y }, dx = 0, dy = 0) {
    assert.ok(
      x >= dx && x <= width - dx && y >= dy && y <= height - dy,
      context + ' outside at ' + x + ',' + y,
    )
  }
  function reserve(point, dx, dy) {
    inside(point, dx, dy)
    for (const box of occupied)
      assert.ok(
        Math.abs(box.x - point.x) >= dx + box.dx || Math.abs(box.y - point.y) >= dy + box.dy,
        context + ' overlap at ' + point.x + ',' + point.y,
      )
    occupied.push({ x: point.x, y: point.y, dx, dy })
  }
  function port(node, tip, neighbor) {
    const x = tip.x - node.x,
      y = tip.y - node.y
    const distance = Math.max(Math.abs(x) - w / 2, Math.abs(y) - h / 2)
    assert.ok(distance >= 0 && distance < 10, context + ' detached from ' + node.id)
    // Travelling away from either endpoint must initially lead away from
    // its card. At the destination this checks the SVG arrowhead tangent.
    assert.ok(x * (neighbor.x - tip.x) + y * (neighbor.y - tip.y) > 0, context + ' wrong end at ' + node.id)
  }
  assert.ok([width, height, w, h, layout.step, layout.dy].every(Number.isFinite), context)
  for (const node of nodes) reserve(node, w / 2, h / 2)
  const routes = mapRoutes(pairs, layout)
  assert.equal(routes.length, pairs.length)
  for (const [i, { route, badge, links }] of routes.entries()) {
    assert.deepEqual(links, pairs[i].links)
    inside(route)
    const points = pathPoints(route.d)
    for (const point of points) inside(point)
    const [{ a, b }] = links
    port(byId.get(a), points[0], points[1])
    port(byId.get(b), points.at(-1), points.at(-2))
    if (badge) {
      assert.ok(badge.half >= 18, context)
      reserve(badge, badge.half, 15)
    }
  }
  return routes
}

test('team cards and visible badges fit at phone, desktop and column breakpoints in both directions', () => {
  for (let n = 0; n <= 15; n++) {
    const ids = agents(n)
    const dense = ids.flatMap((a, i) => ids.slice(i + 1).map((b) => pair(a, b)))
    const reverse = dense.map(({ links: [{ a, b }] }) => pair(b, a))
    for (const width of [0, 300, 320, 390, 437, 438, 579, 600, 792, 793, 840, 960, 1200, 1680]) {
      // Before the initial ResizeObserver callback both dimensions are zero.
      const height = width === 0 ? 0 : width < 600 ? 388 : 810
      const layout = mapLayout(ids, { width, height })
      assert.deepEqual(
        layout.nodes.map((node) => node.id),
        ids,
      )
      assert.equal(layout.width, Math.max(300, width))
      assert.ok(layout.height >= height)
      verify(layout, dense)
      verify(layout, reverse)
    }
  }
})

test('the Orbit demo keeps all six connections labeled on a 320px phone and desktop', () => {
  const p = demo()
  const ids = p.workers.map((w) => w.id)
  const links = connections(p).sort((a, b) => connectionOrder(a.links[0], b.links[0]))
  assert.equal(links.length, 6)
  for (const [width, height] of [
    [320, 388],
    [320, 720],
    [960, 760],
    [1440, 900],
  ]) {
    const routes = verify(mapLayout(ids, { width, height }), links)
    for (const item of routes) assert.ok(item.badge, width + ' missing ' + item.key)
  }
})

test('a short two-agent viewport and a single same-row route in a five-agent diamond retain a badge', () => {
  for (const [n, width, height, left] of [
    [2, 579, 160, 0],
    [2, 599, 200, 0],
    [5, 320, 388, 1],
    [5, 438, 388, 3],
  ]) {
    const ids = agents(n)
    const layout = mapLayout(ids, { width, height })
    const [route] = verify(layout, [pair(ids[left], ids[left + 1])])
    assert.ok(route.badge, width + ' missing ' + route.key)
  }
})

test('the latest directed message controls the arrow even when the same pair has opposite traffic', () => {
  const ids = agents(15)
  const [a] = ids,
    b = ids.at(-1)
  const message = (from, to, at) => ({
    id: String(at),
    from,
    to,
    at,
    text: 'Update',
    state: 'sent',
    kind: 'message',
  })
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    const p = {
      workers: ids.map((id) => ({ id, name: id })),
      tasks: [],
      issues: [],
      messages: [message(to, from, 1), message(from, to, 2)],
    }
    const pairs = connections(p)
    assert.equal(pairs.length, 1)
    assert.deepEqual(
      pairs[0].links.map((l) => [l.a, l.b]),
      [
        [from, to],
        [to, from],
      ],
    )
    for (const width of [320, 1190]) verify(mapLayout(ids, { width, height: 400 }), pairs)
  }
})

test('larger teams grow vertically without shrinking cards or dropping long routes', () => {
  const ids = agents(120)
  const chain = ids.slice(1).map((id, i) => (i % 2 ? pair(id, ids[i]) : pair(ids[i], id)))
  chain.push(pair(ids.at(-1), ids[0]))
  for (const width of [320, 1440]) {
    const layout = mapLayout(ids, { width, height: 580 })
    assert.equal(layout.width, width)
    assert.equal(layout.nodes.length, ids.length)
    assert.ok(layout.w >= 134 && layout.h >= 130)
    assert.ok(layout.height > 580 && layout.height < ids.length * 200)
    verify(layout, chain)
  }
})
