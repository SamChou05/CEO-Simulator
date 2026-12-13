// Opt in with node --test test/task-history.mjs. Offline production Details, no timing thresholds.
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Details} from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        const open = panel => window.opened.push(panel)
        const act = async (type,data) => window.actions.push({type,data})
        window.flush = flushSync
        window.draw = p => root.render(p && <Details p={p} panel={{kind:'task',id:'guide'}}
          snapshot={{projects:[p],online:true,signedIn:true}} open={open} act={act} close={()=>{}}/>)
      `,
    },
    jsx: 'automatic',
    write: false,
    bundle: true,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: 'memory',
  })
  return (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
}

// Run in the page. Each batch answers questions from the preceding run.
function measure({ total, pairs }) {
  const verify = (v, name) => {
    if (!v) throw Error(name)
  }
  const p = {
    id: 'p',
    name: 'Endpoints',
    cwd: 'fixture',
    branch: 'main',
    notes: [],
    issues: [],
    events: [],
    messages: [],
    workers: ['owner', 'api', 'next', 'other'].map((id, skin) => ({
      id,
      name: id,
      role: 'Engineer',
      skin,
      missionVersion: id + 'v1',
      codex: id,
      chat: [],
    })),
  }
  const ask = { id: 'ask', worker: 'owner', turn: 'one', startedAt: 1, endedAt: 3, status: 'completed' }
  const task = {
    id: 'guide',
    worker: 'owner',
    assignmentVersion: 'v1',
    title: 'Implement endpoint',
    at: 1,
    deps: [],
    status: 'interrupted',
    attempts: [ask],
  }
  p.tasks = [task]
  for (let j = 0; j < pairs; j += 8) {
    const i = j / 8,
      time = i * 10
    const run = {
      id: 'batch' + i,
      worker: 'owner',
      turn: 'native' + i,
      startedAt: time + 6,
      endedAt: time + 9,
      status: j + 8 >= pairs ? 'interrupted' : 'completed',
      deliveries: [],
    }
    const prior = task.attempts.at(-1)
    for (let k = j; k < Math.min(j + 8, pairs); k++) {
      const q = {
        id: 'q' + k,
        kind: 'question',
        from: 'owner',
        to: 'api',
        task: 'guide',
        text: 'Which route ' + k + '?',
        state: 'acted',
        actedByUser: true,
        result: 'Use /coral-' + k,
        at: i ? time - 2 : 2,
        actedAt: time + 5,
        senderAttempt: prior.id,
      }
      const r = {
        id: 'answer-' + k,
        kind: 'message',
        from: 'api',
        to: 'owner',
        text: q.result,
        replyTo: q.id,
        resume: 'guide',
        state: 'received',
        attempt: run.id,
        receivedAt: time + 7,
        createdByUser: true,
        at: time + 5,
      }
      p.messages.push(q, r)
      p.issues.push({
        id: 'issue' + k,
        kind: 'question',
        peerQuestion: true,
        worker: 'owner',
        task: 'guide',
        title: q.text,
        message: q.id,
        closed: r.text,
        peerReply: { id: r.id, decision: null },
        at: time + 4,
      })
      run.deliveries.push(r.id)
    }
    task.attempts.push(run)
  }
  for (let i = p.messages.length; i < total; i++)
    p.messages.push({
      id: 'm' + i,
      kind: 'message',
      from: 'api',
      to: 'owner',
      state: 'acted',
      at: i,
      receivedAt: i + 1,
      actedAt: i + 2,
      text: 'General follow-up ' + i,
    })
  p.messages.sort((a, b) => b.at - a.at)
  window.actions = []
  window.opened = []
  // Include the React commit and forced layout, excluding fixture creation and transport.
  const modal = document.querySelector('.modal')
  const ms = (fn) => {
    const t = performance.now()
    window.flush(fn)
    void modal.scrollHeight
    return performance.now() - t
  }
  ms(() => window.draw(null))
  const opening = ms(() => window.draw(p))
  const checkCollapsed = () => {
    const d = [...modal.querySelectorAll('summary')].filter((e) =>
      /Run history|Correspondence/.test(e.textContent),
    )
    verify(
      d.length === 2 && d.every((e) => !e.parentElement.open),
      'collapsed ' + d.map((e) => e.textContent),
    )
    verify(
      d.some((e) => e.textContent.includes('Correspondence (' + pairs * 2 + ')')),
      'correspondence size',
    )
  }
  checkCollapsed()
  const button = (label) => [...modal.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
  ms(() => button('Reassign').click())
  const select = [...modal.querySelectorAll('label')].find((el) =>
    el.textContent.includes('Reassign to'),
  ).control
  const pick = (value) => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const selectMs = ms(() => pick('next'))
  const editor = () => {
    const d = modal.querySelector('details.rd-continuation')
    verify(d, 'missing continuation')
    if (!d.open) d.querySelector('summary').click()
    const box = modal.querySelector('textarea[aria-label="Remaining work"]')
    box.focus()
    return box
  }
  const box = editor()
  const type = (str, input, refresh) =>
    [...str].map((c, i) => {
      const copy = refresh ? structuredClone(p) : null
      if (copy)
        copy.events.push({ id: 'e' + i, kind: 'reply', at: 10000 + i, worker: 'api', text: 'Update ' + i })
      const duration = ms(() => {
        if (copy) window.draw(copy)
        verify(document.execCommand('insertText', false, c), 'insert')
      })
      verify(input === document.activeElement, 'lost focus')
      return duration
    })
  const edit = type('review', box, false)
  verify(box.value === 'review', 'first note')
  const change = ms(() => pick('other'))
  const target = editor()
  verify(target.value === '' && select.value === 'other', 'recipient reset')
  const fresh = type('retest', target, true)
  verify(
    target.value === 'retest' && select.value === 'other' && !window.actions.length,
    'fresh note or actions',
  )
  checkCollapsed()

  // Inspect links only after the timed path. Test both the full list and a paged presentation.
  const group = modal.querySelector('[aria-label="Reply-only answers"]')
  verify(group.textContent.includes(pairs + ' reply-only answers'), 'missing total')
  const links = () =>
    [...group.querySelectorAll('button')].filter((b) => b.textContent.includes('Review your answer'))
  const initial = links().length
  const more = [...group.querySelectorAll('button')].find((b) => b.textContent.includes('Show more answers'))
  verify(initial === Math.min(5, pairs) && !!more === pairs > 5, 'incorrect initial answer page')
  if (more) {
    window.flush(() => more.click())
    verify(links().length > initial, 'missing next page')
  }
  const shown = links()
  verify(!window.opened.length && shown.length <= pairs, 'unexpected navigation or extra links')
  for (const [i, link] of shown.entries()) {
    link.click()
    const panel = window.opened.at(-1)
    verify(
      window.opened.length === i + 1 &&
        panel?.kind === 'message' &&
        panel.id === 'answer-' + (pairs - shown.length + i) &&
        panel.returnToMove === true,
      'wrong receipt ' + i,
    )
  }
  verify(!window.actions.length && target.value === 'retest', 'inspection changed draft or sent request')
  ms(() => button('Reassign task').click())
  return {
    times: { open: opening, select: selectMs, edit, switch: change, editSnapshot: fresh },
    initial,
    sent: window.actions,
    attempt: task.attempts.at(-1).id,
  }
}

test('interrupted task with collapsed history keeps reply receipts and reassignment drafts scoped', async (t) => {
  const assets = await bundle()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 810 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<div class="app"><div class="shade panel-task"><div class="modal"></div></div></div>',
  )
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  async function sample(total, pairs) {
    const { times, initial, sent, attempt } = await page.evaluate(measure, { total, pairs })
    assert.deepEqual(sent, [
      {
        type: 'reassign',
        data: {
          id: 'guide',
          expectedWorker: 'owner',
          expectedAssignmentVersion: 'v1',
          expectedStatus: 'interrupted',
          expectedTurnId: null,
          worker: 'other',
          expectedOwner: 'otherv1',
          moveNote: { remaining: 'retest', attempt },
        },
      },
    ])
    assert.deepEqual(errors, [])
    return { times, initial }
  }
  await sample(100, 2)
  for (const total of [500, 5000])
    for (const pairs of [2, 80, total / 2]) {
      const runs = []
      for (let i = 0; i < 3; i++) runs.push(await sample(total, pairs))
      const medians = {}
      for (const key of Object.keys(runs[0].times)) {
        const values = runs.flatMap((r) => r.times[key]).sort((a, b) => a - b)
        const mid = Math.floor(values.length / 2)
        medians[key] = +((values[mid] + values[values.length - 1 - mid]) / 2).toFixed(2)
      }
      t.diagnostic('task-history ' + JSON.stringify({ total, pairs, initial: runs[0].initial, medians }))
    }
})
