import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function fixture() {
  const long = 'LongUnbrokenReviewContext'.repeat(24)
  const workers = ['Ada', 'Bo', 'Cy'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Engineer',
    lead: !skin,
    chat: [],
  }))
  const steps = ['Design', 'Verify'].map((title, i) => ({
    id: 's' + i,
    title,
    worker: workers[i + 1].id,
    context: i ? long : 'Plan the changes',
    expected: 'Check the result',
    files: 'form.ts',
    deps: i ? ['s0'] : [],
    codeDeps: [],
    review: false,
  }))
  const proposal = {
    id: 'proposal',
    goal: 'Build form',
    worker: 'Ada',
    at: 10,
    attempt: 'run',
    steps,
    specialist: {
      stage: 's1',
      name: 'Rae',
      role: 'Tester',
      reason: 'Check small screens',
      instructions: 'Verify the form',
    },
  }
  return {
    id: 'forms',
    name: 'Forms',
    branch: 'main',
    workers,
    messages: [],
    notes: [],
    events: [],
    tasks: [
      {
        id: 'planning',
        title: 'Plan form',
        worker: 'Ada',
        status: 'blocked',
        planOnly: true,
        deps: [],
        proposal,
      },
    ],
    issues: [
      {
        id: 'review',
        kind: 'review',
        task: 'planning',
        proposalId: 'proposal',
        worker: 'Ada',
        title: 'Review plan',
      },
    ],
  }
}

async function checkFocus(field) {
  assert.ok(
    await field.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        el === document.activeElement &&
        document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === el
      )
    }),
    'Tab should focus a visible field clear of toolbars and the footer: ' + field,
  )
}

test('expanded specialist review leaves the real mission stages reachable', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
    import {createRoot} from 'react-dom/client'
    import './src/style.css'
    import './src/workspace.css'
    import './src/themes.css'
    import Missions from './src/missions/Missions'
    const root=createRoot(document.querySelector('.modal'))
    window.calls=[]
    window.show=p=>root.render(<Missions p={p} snapshot={{online:true,signedIn:true,projects:[p]}}
      panel={{kind:'missions',proposal:{task:'planning',id:'proposal'}}}
      act={async type=>calls.push(type)} open={()=>{}} close={()=>{}}/>)
  `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  for (const [width, height] of [
    [1366, 900],
    [1024, 620],
    [780, 680],
    [761, 571],
    [390, 844],
    [320, 640],
    [844, 390],
  ]) {
    await t.test(width + ' × ' + height, async (t) => {
      const page = await browser.newPage({ offline: true, viewport: { width, height } })
      t.after(() => page.close())
      page.setDefaultTimeout(2000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', (r) =>
        r.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html data-theme="dark"><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div></html>',
        }),
      )
      await page.goto('https://relay.test/')
      await page.addStyleTag({ content: code('.css') })
      await page.addScriptTag({ content: code('.js') })
      await page.evaluate((p) => window.show(p), fixture())
      const button = (name) => page.getByRole('button', { name, exact: true })
      const title = page.locator('.ms-editor [name="title"]')
      const owner = page.locator('.ms-editor [name="worker"]')
      const review = page.locator('.ms-specialist-body')
      await button('Review specialist').press('Enter')
      await review.waitFor()
      const sizes = await page.evaluate(() => {
        const get = (s) => document.querySelector(s)
        return {
          editor: get('.ms-editor').clientHeight,
          graph: get('.ms-graph').clientHeight,
          review: get('.ms-specialist-body').clientHeight,
          overflow: ['.missions', '.ms-plan', '.ms-specialist', '.ms-specialist-body', '.ms-editor'].filter(
            (s) => get(s).scrollWidth > get(s).clientWidth + 1,
          ),
        }
      })
      assert.deepEqual(sizes.overflow, [])
      if (width > 760 && height > 570) {
        assert.ok(sizes.editor >= 250)
        assert.ok(sizes.review >= 150)
        assert.ok(sizes.graph >= 100)
      }
      await button('Choose existing').click()
      await page.getByLabel('Existing agent').selectOption('Bo')
      await button('New specialist').click()
      await page.getByLabel('Agent name').click()
      await page.keyboard.press('Tab')
      await checkFocus(page.getByLabel('Role or purpose'))
      await page.keyboard.press('Tab')
      await checkFocus(page.getByLabel('Custom instructions'))
      await page.locator('.ms-node[title="Verify"]').click()
      assert.equal(await title.inputValue(), 'Verify')
      await title.click()
      await title.fill('Verify narrow layout')
      await page.keyboard.press('Tab')
      await checkFocus(owner)
      await button('Launch preview').click()
      await button('List').click()
      await page.locator('.ms-node[title="Design"]').click()
      assert.equal(await title.inputValue(), 'Design')
      await button('Close review').click()
      assert.equal(await review.count(), 0)
      assert.deepEqual(await page.evaluate(() => window.calls), [])
      assert.deepEqual(errors, [])
    })
  }
})
