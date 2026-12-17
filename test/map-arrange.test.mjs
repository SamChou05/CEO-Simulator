import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export * from './src/office/mapLayout'
      export * from './src/office/mapArrangeLayout'
      export * from './src/office/mapArrangeStore'
      export * from './src/office/mapPresets'
      export { mapVisitKey } from './src/office/mapVisit'
    `,
  },
  format: 'esm',
  bundle: true,
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
})
const {
  arrangedLayout,
  mapArrangeKey,
  mapVisitKey,
  mapLayout,
  mapRoutes,
  moveCard,
  nudgeCard,
  positions,
  presetPositions,
  validMapPosition,
} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

test('positions are scoped to the project and mission launch, including separate demo projects', () => {
  const key = (p, mission) => mapArrangeKey(mapVisitKey(p, mission && { mission }))
  const project = { id: 'A' }
  const mission = { id: 'B', at: 1 }
  const keys = [
    key(project),
    key({ id: 'A', demo: true }),
    key({ id: 'B' }),
    key(project, mission),
    key(project, { ...mission, at: 2 }),
  ]
  assert.equal(new Set(keys).size, keys.length)
  for (const value of [
    null,
    {},
    { x: 1, y: 1 },
    ...[NaN, Infinity, -1, 1.1, '1'].map((x) => ({ id: 'a', x, y: 0 })),
  ])
    assert.equal(validMapPosition(value), false)
})

function verify(layout) {
  const { nodes, width, height, w, h } = layout
  for (const [i, a] of nodes.entries()) {
    assert.ok(a.x >= w / 2 && a.x <= width - w / 2)
    assert.ok(a.y >= h / 2 + 12 && a.y <= height - h / 2)
    for (const b of nodes.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= w || Math.abs(a.y - b.y) >= h + 12)
      if (!layout.arranged) continue
      const [edge] = mapRoutes([{ links: [{ a: a.id, b: b.id }] }], layout)
      const coords = edge.route.d
        .split(/[MCL ]/)
        .filter(Boolean)
        .map(Number)
      assert.ok(coords.length >= 8)
      for (const [card, [x, y]] of [
        [a, coords],
        [b, coords.slice(-2)],
      ]) {
        const gap = Math.max(Math.abs(x - card.x) - w / 2, Math.abs(y - card.y) - h / 2)
        assert.ok(gap >= 2 && gap <= 6, 'arrow ports remain attached to each moved card')
      }
    }
  }
}

test('dragging clamps outside positions, avoids overlaps and swaps occupied slots on a full board', () => {
  for (const width of [300, 320, 437, 438, 620, 800, 1210]) {
    for (const count of [2, 3, 5, 8]) {
      const ids = Array.from({ length: count }, (_, i) => 'w' + i)
      const base = mapLayout(ids, { width, height: 640 })
      assert.equal(arrangedLayout(base, []), base)
      const [a, b] = base.nodes
      let board = moveCard(base, a.id, b)
      assert.deepEqual(board.nodes[0], { ...b, id: a.id })
      assert.deepEqual(board.nodes[1], { ...a, id: b.id })
      for (const point of [
        { x: -900, y: 200 },
        { x: 9999, y: 9999 },
        { x: b.x, y: b.y + 104 },
      ]) {
        board = moveCard(board, a.id, point)
        verify(board)
        const saved = positions(board)
        assert.ok(saved.every(validMapPosition))
        board = arrangedLayout(base, saved)
        assert.ok(board.arranged)
        verify(board)
      }
    }
  }
})

test('a narrow screen falls back to automatic placement without discarding the wider arrangement', () => {
  const ids = ['one', 'two']
  const wide = mapLayout(ids, { width: 1000, height: 700 })
  const phone = mapLayout(ids, { width: 320, height: 700 })
  const saved = positions(moveCard(wide, 'one', { x: 200, y: 280 }))
  assert.equal(arrangedLayout(phone, saved), phone)
  const restored = arrangedLayout(mapLayout(ids.reverse(), wide), saved)
  assert.equal(restored.nodes[1].x, 200)
  assert.equal(restored.nodes[1].y, 280)
})

test('compact maps adapt to available width, retaining standard phone sizing and manual rows', () => {
  const ids = Array.from({ length: 40 }, (_, i) => 'w' + i)
  const firstRow = (board) => board.nodes.filter((n) => n.y === board.nodes[0].y).length
  for (const width of [320, 437, 438, 644, 866, 1030, 1088, 1440]) {
    const size = { width, height: 600 }
    const regular = mapLayout(ids, size)
    const compact = mapLayout(ids, size, true)
    verify(compact)
    if (width < 438) {
      assert.deepEqual(compact, regular)
      continue
    }
    assert.ok(compact.height < regular.height)
    assert.ok(firstRow(compact) >= firstRow(regular))
    const saved = positions(nudgeCard(regular, 'w0', 1, 0, false))
    const restored = arrangedLayout(compact, saved)
    assert.ok(restored.arranged)
    const rows = presetPositions(compact, 'rows', undefined, [])
    const tidy = arrangedLayout(compact, rows)
    assert.ok(tidy.arranged)
    assert.ok(firstRow(tidy) >= firstRow(compact))
    assert.ok(firstRow(tidy) <= 5)
  }
})

test('a long connection bends around a card in the middle of its lane', () => {
  const board = mapLayout(['top', 'center', 'bottom'], { width: 320, height: 730 })
  const placed = arrangedLayout(board, [
    { id: 'top', x: 0.9, y: 0 },
    { id: 'center', x: 0.9, y: 0.5 },
    { id: 'bottom', x: 0.9, y: 1 },
  ])
  assert.ok(placed.arranged)
  const center = placed.nodes[1]
  for (const [a, b] of [
    ['top', 'bottom'],
    ['bottom', 'top'],
  ]) {
    const [{ route, badge }] = mapRoutes([{ links: [{ a, b }] }], placed)
    assert.ok(badge)
    assert.ok(Math.abs(route.x - center.x) > board.w / 2)
    assert.equal(route.y, center.y)
  }
})

test('keyboard users can swap positions even if two cards fill the entire row', () => {
  const base = mapLayout(['one', 'two', 'three', 'four'], { width: 320, height: 700 })
  const first = nudgeCard(base, 'one', 1, 0, true)
  const second = nudgeCard(first, 'one', 1, 0, true)
  assert.equal(second.nodes[0].x, base.nodes[1].x)
  assert.equal(second.nodes[0].y, base.nodes[1].y)
  verify(second)
})

test('crowded teams keep nearby labels for reviewers and short leaders for all-pairs traffic', () => {
  for (const count of [10, 20, 40]) {
    const ids = Array.from({ length: count }, (_, i) => 'w' + i)
    const base = mapLayout(ids, { width: 1030, height: 780 })
    const a = base.nodes[0]
    const moved = moveCard(base, a.id, { x: a.x + 54, y: a.y + 27 })
    const all = [],
      reviewers = []
    for (let i = 0; i < count; i++)
      for (let j = i + 1; j < count; j++) {
        const pair = { links: [{ a: ids[i], b: ids[j] }] }
        all.unshift(pair)
        if ([1, 4, count - 1, count - 4].includes(j - i)) reviewers.unshift(pair)
      }
    for (const layout of [base, moved]) {
      const medium = mapRoutes(reviewers, layout)
      assert.ok(
        medium.every((r) => r.badge),
        'label every reviewer at ' + count,
      )
      const dense = mapRoutes(all, layout)
      assert.equal(dense.length, (count * (count - 1)) / 2)
      for (const { route, badge } of dense) {
        if (!badge) continue
        assert.ok(Math.hypot(route.x - badge.x, route.y - badge.y) <= 38.001)
      }
    }
  }
})

test('starting arrangements fit the whole team and keep enough room when a card moves', () => {
  for (const width of [300, 320, 438, 658, 835, 1030, 1440]) {
    for (const n of [2, 3, 4, 5, 8, 13]) {
      const ids = Array.from({ length: n }, (_, i) => 'agent' + i)
      const base = mapLayout(ids, { width, height: 290 })
      const pairs = [{ links: [{ a: ids[0], b: ids[1] }] }]
      for (const kind of ['rows', 'lead', 'pairs']) {
        const settings = presetPositions(base, kind, ids.at(-1), pairs)
        assert.ok(settings.every(validMapPosition))
        const board = arrangedLayout(base, settings)
        assert.ok(board.arranged, kind + ' at ' + width + ' for ' + n)
        verify(board)
        assert.deepEqual(
          board.nodes.map((n) => n.id),
          ids,
        )
        if (kind === 'lead') {
          const lead = board.nodes.at(-1)
          assert.equal(lead.x, width / 2)
          assert.ok(board.nodes.slice(0, -1).every((n) => n.y > lead.y))
        }
        const swapped = moveCard(board, ids[0], board.nodes[1])
        const restored = arrangedLayout(base, positions(swapped))
        assert.equal(restored.height, board.height)
        assert.ok(restored.arranged)
      }
    }
  }
})

test('Pairs prioritizes the strongest links, ignores missing agents and leaves unpaired agents in roster order', () => {
  const base = mapLayout(['a', 'b', 'c', 'd', 'e'], { width: 800, height: 560 })
  const link = (a, b, count) => ({ links: Array.from({ length: count }, () => ({ a, b })) })
  const pairs = [link('a', 'c', 3), link('outside', 'a', 5), link('c', 'd', 4), link('e', 'b', 2)]
  const rows = presetPositions(base, 'pairs', undefined, pairs)
  assert.deepEqual(
    rows.map((p) => p.id),
    ['c', 'd', 'b', 'e', 'a'],
  )
  assert.equal(rows[0].y, rows[1].y)
  assert.equal(rows[2].y, rows[3].y)
  assert.equal(presetPositions(base, 'pairs', undefined, []), undefined)
  assert.equal(presetPositions(base, 'lead', undefined, pairs), undefined)
  assert.equal(presetPositions(base, 'lead', 'outside', pairs), undefined)
})

test('Flow aligns forked branches, uses the longest path to each join and leaves file-only peers below', () => {
  const ids = ['idle', 'join', 'root', 'blue', 'red', 'red-tail', 'blue-tail', 'files']
  const base = mapLayout(ids, { width: 1050, height: 680 })
  const arrow = (a, b, kind = 'dependency') => ({ links: [{ a, b, kind }] })
  const files = arrow('files', 'root', 'delegation')
  files.links[0].waits = [{ relation: 'Shared files' }]
  const ignored = [files, arrow('idle', 'root', 'files'), arrow('missing', 'red'), arrow('idle', 'idle')]
  assert.equal(presetPositions(base, 'flow', undefined, ignored), undefined)
  const pairs = [
    arrow('root', 'red', 'planned'),
    arrow('root', 'blue', 'handoff'),
    arrow('red', 'red-tail', 'message'),
    arrow('blue', 'blue-tail', 'delegation'),
    arrow('red-tail', 'join'),
    arrow('blue-tail', 'join'),
    arrow('root', 'join'),
    ...ignored,
  ]
  const saved = presetPositions(base, 'flow', undefined, pairs)
  assert.deepEqual(
    saved.map((p) => p.id),
    ['root', 'blue', 'red', 'blue-tail', 'red-tail', 'join', 'idle', 'files'],
  )
  assert.deepEqual(presetPositions(base, 'flow', 'red', [...pairs, ...pairs].reverse()), saved)
  const byId = Object.fromEntries(saved.map((n) => [n.id, n]))
  assert.equal(byId.blue.x, byId['blue-tail'].x)
  assert.equal(byId.red.x, byId['red-tail'].x)
  assert.ok(byId.root.y < byId.blue.y && byId.blue.y < byId['red-tail'].y && byId['red-tail'].y < byId.join.y)
  assert.ok(byId.join.y < byId.idle.y && byId.idle.y === byId.files.y)
  verify(arrangedLayout(base, saved))
})

test('Flow groups overlapping cycles without ordering peers inside them, even on compact and narrow maps', () => {
  const ids = ['end', 'root', 'a', 'b', 'c', 'd', 'e', 'f', 'spare']
  const message = (a, b) => ({ a, b, kind: 'message' })
  const pairs = [
    { links: [message('root', 'a')] },
    { links: [message('a', 'b'), message('b', 'a')] },
    ...[
      ['b', 'c'],
      ['c', 'd'],
      ['d', 'b'],
      ['a', 'e'],
      ['f', 'end'],
    ].map(([a, b]) => ({ links: [message(a, b)] })),
    { links: [message('f', 'e'), message('e', 'f')] },
  ]
  for (const width of [300, 320, 438, 764, 1100, 1915]) {
    for (const compact of [false, true]) {
      const base = mapLayout(ids, { width, height: 516 }, compact)
      const saved = presetPositions(base, 'flow', undefined, pairs)
      assert.ok(saved.every(validMapPosition))
      const board = arrangedLayout(base, saved)
      assert.ok(board.arranged)
      verify(board)
      const [end, root, a, b, c, d, e, f, spare] = board.nodes
      assert.ok(root.y < a.y && a.y < e.y && e.y < end.y && end.y < spare.y)
      assert.equal(new Set([a.y, b.y, c.y, d.y]).size, 1)
      assert.equal(e.y, f.y)
      assert.ok(a.x < b.x && b.x < c.x && c.x < d.x)
      const back = mapRoutes(pairs, board).find(({ links }) => links[0].a === 'd')
      assert.ok(back.route.y > c.y + board.h / 2, 'route the return below the middle card')
      const phone = arrangedLayout(mapLayout(ids, { width: 320, height: 526 }), saved)
      assert.ok(phone.arranged)
      verify(phone)
      const changed = moveCard(board, root.id, { x: 6 + board.w / 2, y: root.y })
      const restored = arrangedLayout(base, positions(changed))
      assert.ok(restored.arranged)
      assert.equal(restored.nodes[1].x, changed.nodes[1].x)
    }
  }
})

test('Flow respects every directed graph on four agents regardless of edge order', () => {
  const ids = ['a', 'b', 'c', 'd']
  const base = mapLayout(ids, { width: 660, height: 460 })
  const links = ids.flatMap((a) =>
    ids.filter((b) => b !== a).map((b) => ({ links: [{ a, b, kind: 'message' }] })),
  )
  for (let mask = 1; mask < 1 << links.length; mask++) {
    const pairs = links.filter((_, i) => mask & (1 << i))
    const reach = Object.fromEntries(ids.map((id) => [id, new Set()]))
    for (const {
      links: [{ a, b }],
    } of pairs)
      reach[a].add(b)
    for (const middle of ids)
      for (const from of ids) if (reach[from].has(middle)) for (const to of reach[middle]) reach[from].add(to)
    const saved = presetPositions(base, 'flow', undefined, pairs)
    assert.deepEqual(saved, presetPositions(base, 'flow', undefined, pairs.reverse()))
    const y = Object.fromEntries(saved.map((n) => [n.id, n.y]))
    for (const from of ids)
      for (const to of reach[from]) {
        if (reach[to].has(from)) assert.equal(y[from], y[to])
        else assert.ok(y[from] < y[to])
      }
  }
})
