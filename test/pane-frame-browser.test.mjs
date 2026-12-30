import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:23373'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const tab = (root, name) => root.getByRole('tab', { name, exact: true })
const pane = (page, number) => page.getByRole('region', { name: 'Pane ' + number, exact: true })
const active = (page) => page.evaluate(() => window.activeLayout())
const commands = (page) => page.evaluate(() => window.paneCommands)

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'iife',
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { createRoot } from 'react-dom/client'
        import PaneFrame from './src/panes/PaneFrame'
        import Tool from './src/panes/Tool'
        import { applyCommand, freshLayout, panes } from './src/panes/layout'
        const root = createRoot(document.getElementById('root'))
        let layout = freshLayout('today')
        window.openLegacyProjects = () => {
          for (const name of ['First','Second']) layout = applyCommand(layout,{type:'project',name})
          layout.projects[1].name = layout.projects[2].name = 'Monthly facts'
          draw()
        }
        window.paneCommands = []
        window.paneActions = []
        window.contents = {}
        window.activeLayout = () => {
          const current = layout.projects.find(project => project.id === layout.current)
          return { ...current, panes: panes(current.root), collapsed: layout.collapsed }
        }
        window.dispatch = (command, onSaved) => {
          window.paneCommands.push(command)
          if (window.beforeRename && command.type === 'rename') {
            layout = applyCommand(layout, window.beforeRename)
            delete window.beforeRename
          }
          const commit = (local = true) => {
            const next = applyCommand(layout, command)
            if (local && next !== layout) onSaved?.(next)
            layout = next
            draw()
          }
          if (onSaved && window.delaySave) window.finishSave = commit
          else commit()
        }
        function render(tab, visible) {
          if (tab.kind === 'workspace') return <div data-workspace-slot="" data-content-visible={visible} />
          const content = window.contents[tab.id] ?? {tab:tab.id,revision:0,text:'',messages:[],url:''}
          return <Tool tab={tab} space={layout.space} content={content}
            navigate={() => {}}
            change={patch => {
              window.contents[tab.id] = {...content,...patch,revision:content.revision+1}
              draw()
            }}
          />
        }
        function draw() {
          root.render(<PaneFrame layout={layout} dispatch={window.dispatch}
            render={render}
            utilities={<><span role="status">Saved</span><button type="button"
              onClick={() => window.paneActions.push({type: 'undo'})}>Undo</button></>}
            popout={tab => window.paneActions.push({type: 'popout', tab: tab.id})}
            exit={() => window.paneActions.push({type: 'exit'})}
            review={() => window.paneActions.push({type: 'review'})}
          />)
        }
        draw()
      `,
    },
  })
  return {
    '/app.js': {
      contentType: 'text/javascript',
      body: outputFiles.find((file) => file.path.endsWith('.js')).text,
    },
    '/app.css': {
      contentType: 'text/css',
      body: outputFiles.find((file) => file.path.endsWith('.css')).text,
    },
  }
}

async function fixture(t, browser, assets) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 890 } })
  const errors = []
  context.on('weberror', (error) => errors.push(error.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>html,body,#root{height:100%;margin:0} :root{--surface:#fff;--bg:#f2f4f8;--muted:#52576b;--ink:#10213b;--line:#d2d7e0;--accent:#244b85;--hover:#e1e8f0;font:14px system-ui} button{font:inherit;border:0;background:none;cursor:pointer} *{box-sizing:border-box}</style>
      <link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>`,
      })
    return assets[url.pathname] ? route.fulfill(assets[url.pathname]) : route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7_000)
  await page.goto(origin)
  await tab(page, 'Workspace').waitFor()
  return page
}

test('pane frame controls work with the layout reducer in offline Chromium', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const assets = await bundle()

  await t.test(
    'opens, renames, restores and switches tabs and projects without duplicating the workspace',
    async (t) => {
      const page = await fixture(t, browser, assets)
      assert.equal(await button(page, 'Close Workspace').count(), 0)
      assert.equal(await button(page, 'Pop out Workspace').count(), 0)
      const open = async (name) => {
        await click(pane(page, 1), 'Open tab')
        await click(pane(page, 1).getByRole('group', { name: 'Open tab', exact: true }), name)
      }
      await open('Chat')
      await tab(page, 'Chat').waitFor()
      const opened = (await active(page)).panes[0].tabs.find(({ kind }) => kind === 'chat')
      await click(pane(page, 1), 'Tab actions')
      await click(pane(page, 1), 'Rename tab')
      const rename = page.getByRole('dialog', { name: 'Rename tab', exact: true })
      await rename.getByRole('textbox', { name: 'Tab name', exact: true }).fill('Launch notes')
      await click(rename, 'Rename')
      await tab(page, 'Launch notes').waitFor()
      await open('Document')
      await tab(page, 'Document').press('ArrowLeft')
      assert.equal(await tab(page, 'Launch notes').getAttribute('aria-selected'), 'true')
      assert.equal(await tab(page, 'Launch notes').evaluate((node) => document.activeElement === node), true)
      assert.equal(
        await pane(page, 1).getByRole('tabpanel').getAttribute('data-pane-id'),
        (await active(page)).focus,
      )
      await click(page, 'Pop out Launch notes')
      await click(page, 'Undo')
      await click(page, 'Ask across panes')
      await click(page, 'Return to workspace')
      assert.deepEqual(await page.evaluate(() => window.paneActions), [
        { type: 'popout', tab: opened.id },
        { type: 'undo' },
        { type: 'review' },
        { type: 'exit' },
      ])

      await click(page, 'Close Launch notes')
      await tab(page, 'Launch notes').waitFor({ state: 'hidden' })
      assert.equal((await active(page)).parked[0].id, opened.id)
      await click(page.getByRole('navigation', { name: 'Closed tabs', exact: true }), 'Restore Launch notes')
      await tab(page, 'Launch notes').waitFor()
      assert.deepEqual(
        (await active(page)).panes[0].tabs.find(({ id }) => id === opened.id),
        { ...opened, title: 'Launch notes' },
      )

      await click(page, 'Collapse sidebar')
      assert.equal(await page.getByRole('navigation', { name: 'Projects', exact: true }).count(), 0)
      await click(page, 'Expand sidebar')
      await click(page, 'New project')
      const create = page.getByRole('dialog', { name: 'New project', exact: true })
      await create.getByRole('textbox', { name: 'Project name', exact: true }).fill('Release review')
      await click(create, 'Create project')
      await tab(page, 'Chat').waitFor()
      assert.equal((await active(page)).name, 'Release review')
      assert.equal(await tab(page, 'Workspace').count(), 0)
      assert.equal(await tab(page, 'Launch notes').count(), 0)
      await click(page.getByRole('navigation', { name: 'Projects', exact: true }), 'Main')
      await tab(page, 'Launch notes').waitFor()
      assert.equal(await tab(page, 'Workspace').count(), 1)
    },
  )

  await t.test('keeps invalid project and tab names editable for keyboard correction', async (t) => {
    const page = await fixture(t, browser, assets)
    const create = button(page, 'New project')
    await create.press('Enter')
    const box = page.getByRole('dialog', { name: 'New project' })
    const name = box.getByRole('textbox', { name: 'Project name' })
    async function rejected(field, value, pattern, submit) {
      const before = await commands(page)
      await field.fill(value)
      if (submit) await click(page, submit)
      else await field.press('Enter')
      const alert = page.getByRole('alert')
      await alert.waitFor()
      assert.match(await alert.innerText(), pattern)
      assert.equal(await field.getAttribute('aria-invalid'), 'true')
      assert.equal(await field.getAttribute('aria-describedby'), await alert.getAttribute('id'))
      assert.equal(await field.evaluate((node) => document.activeElement === node), true)
      assert.equal(await field.inputValue(), value)
      assert.deepEqual(await commands(page), before)
    }
    await rejected(name, '  mAin  ', /already uses that name/)
    await rejected(name, '   ', /Enter a project name/)
    await rejected(name, 'Project\u202e', /control characters/)
    await rejected(name, 'x'.repeat(81), /80 characters/, 'Create project')
    await name.press('End')
    await name.press('Backspace')
    assert.equal(await page.getByRole('alert').count(), 0)
    await name.press('Enter')
    await box.waitFor({ state: 'detached' })
    assert.equal((await active(page)).name, 'x'.repeat(80))
    await click(page, 'Tab actions')
    await click(page, 'Rename tab')
    const field = page.getByRole('textbox', { name: 'Tab name' })
    await rejected(field, 'z'.repeat(161), /160 characters/)
    await field.fill('   New report   ')
    await field.press('Enter')
    await tab(page, 'New report').waitFor()
    await create.press('Enter')
    await rejected(name, 'x'.repeat(80), /already uses that name/)
    await name.press('Escape')
    await box.waitFor({ state: 'detached' })
    assert.equal(await create.evaluate((node) => document.activeElement === node), true)
    assert.equal((await commands(page)).filter((c) => c.type === 'project').length, 1)
  })

  await t.test('rechecks title and visibility when a queued rename runs', async (t) => {
    const page = await fixture(t, browser, assets)
    await click(page, 'Split right')
    const [first, second] = (await active(page)).panes
    const id = second.active
    await click(pane(page, 2), 'Tab actions')
    await click(page, 'Rename tab')
    const field = page.getByRole('textbox', { name: 'Tab name' })
    await field.fill('My pending name')
    const interleave = (action) =>
      page.evaluate((action) => {
        window.beforeRename = action
      }, action)
    const original = (await active(page)).id
    await interleave({ type: 'project', name: 'Other project' })
    await field.press('Enter')
    await page.getByRole('alert').waitFor()
    assert.equal((await active(page)).panes[0].tabs[0].title, 'Chat')
    assert.equal(await field.inputValue(), 'My pending name')
    await page.evaluate((project) => window.dispatch({ type: 'switch', project }), original)
    await page.getByRole('alert').waitFor({ state: 'detached' })
    await interleave({ type: 'maximize', pane: first.id })
    await field.press('Enter')
    await page
      .getByRole('alert')
      .filter({ hasText: /no longer visible/ })
      .waitFor()
    assert.equal((await active(page)).panes[1].tabs[0].title, 'Chat')
    assert.equal(await field.inputValue(), 'My pending name')
    await page.evaluate((tab) => window.dispatch({ type: 'activate', tab }), id)
    await page.getByRole('alert').waitFor({ state: 'detached' })
    await interleave({ type: 'rename', tab: id, title: 'Latest name' })
    await button(page, 'Rename').press('Enter')
    await button(page, 'Replace name').waitFor()
    await page.keyboard.press('Enter')
    assert.equal((await active(page)).panes[1].tabs[0].title, 'Latest name')
    assert.equal(await field.inputValue(), 'My pending name')
    await interleave({ type: 'close', tab: id })
    await button(page, 'Replace name').press('Enter')
    await page
      .getByRole('alert')
      .filter({ hasText: /no longer visible/ })
      .waitFor()
    assert.equal((await active(page)).parked[0].title, 'Latest name')
    assert.equal(await field.inputValue(), 'My pending name')
    await field.press('Escape')
    await click(page, 'Restore Latest name')
    await tab(page, 'Latest name').waitFor()
  })

  await t.test('distinguishes older projects with matching names without touching either chat', async (t) => {
    const page = await fixture(t, browser, assets)
    await page.evaluate(() => window.openLegacyProjects())
    const nav = page.getByRole('navigation', { name: 'Projects' })
    const chat = page.getByRole('textbox', { name: 'Message', exact: true })
    await chat.fill('Second project draft')
    const second = await active(page)
    await button(nav, '1 of 2 · Monthly facts').press('Enter')
    assert.equal(await chat.inputValue(), '')
    await chat.fill('First project draft')
    const first = await active(page)
    assert.equal(first.name, second.name)
    assert.notEqual(first.id, second.id)
    await click(nav, '2 of 2 · Monthly facts')
    assert.equal(await chat.inputValue(), 'Second project draft')
    assert.equal((await active(page)).id, second.id)
    await click(nav, '1 of 2 · Monthly facts')
    assert.equal(await chat.inputValue(), 'First project draft')
  })

  await t.test('splits, resizes with pointer and keyboard, moves tabs, and maximizes a pane', async (t) => {
    const page = await fixture(t, browser, assets)
    await click(pane(page, 1), 'Split right')
    const vertical = page.getByRole('separator', { name: 'Resize side-by-side panes', exact: true })
    await vertical.waitFor()
    assert.equal(await vertical.getAttribute('aria-orientation'), 'vertical')
    const grip = await vertical.boundingBox()
    const x = grip.x + grip.width / 2
    const y = grip.y + grip.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 120, y, { steps: 3 })
    assert.ok(Number(await vertical.getAttribute('aria-valuenow')) > 50)
    assert.equal((await commands(page)).filter(({ type }) => type === 'resize').length, 0)
    await page.mouse.up()
    assert.equal((await commands(page)).filter(({ type }) => type === 'resize').length, 1)
    assert.ok((await active(page)).root.ratio > 0.5)
    await vertical.press('End')
    assert.equal(await vertical.getAttribute('aria-valuenow'), '85')
    await vertical.press('Home')
    assert.equal(await vertical.getAttribute('aria-valuenow'), '15')
    await vertical.press('ArrowRight')
    assert.equal(await vertical.getAttribute('aria-valuenow'), '20')

    await click(pane(page, 2), 'Split below')
    const horizontal = page.getByRole('separator', { name: 'Resize stacked panes', exact: true })
    await horizontal.press('ArrowDown')
    assert.equal(await horizontal.getAttribute('aria-valuenow'), '55')
    assert.equal(await horizontal.getAttribute('aria-orientation'), 'horizontal')
    const { panes } = await active(page)
    const mover = panes[2].tabs[0]
    assert.notEqual(mover.threadId, panes[1].tabs[0].threadId)
    await click(pane(page, 3), 'Tab actions')
    await click(pane(page, 3), 'Move to pane 1 · Workspace')
    assert.deepEqual((await active(page)).panes[0].tabs.at(-1), mover)
    assert.equal((await active(page)).panes.length, 2)

    await tab(pane(page, 1), 'Chat').dragTo(pane(page, 2).getByRole('tabpanel'))
    assert.deepEqual((await active(page)).panes[1].tabs.at(-1), mover)
    await click(pane(page, 2), 'Maximize pane')
    assert.equal(await pane(page, 1).count(), 0)
    assert.equal(await pane(page, 2).count(), 1)
    assert.equal(await page.locator('[data-workspace-slot]').count(), 0)
    await click(pane(page, 2), 'Restore panes')
    await tab(pane(page, 1), 'Workspace').waitFor()
    assert.equal(
      await page
        .locator(`[data-pane-id="${panes[0].id}"] [data-content-visible]`)
        .getAttribute('data-content-visible'),
      'true',
    )
  })

  for (const kind of ['chat', 'document']) {
    await t.test(`keyboard move, close and restore keep focus with the intended ${kind} draft`, async (t) => {
      const page = await fixture(t, browser, assets)
      await page.setViewportSize({ width: 840, height: 560 })
      const from = pane(page, 2)
      const to = pane(page, 1)
      const editor = (root) =>
        root.getByRole('textbox', { name: kind === 'chat' ? 'Message' : 'Document text' })
      const focused = async (target) => {
        await target.and(page.locator(':focus-visible')).waitFor()
        assert.equal(
          await target.evaluate((el) => el.closest('[data-frame-pane]').hasAttribute('data-focused')),
          true,
        )
      }
      await page.evaluate((kind) => {
        window.dispatch({ type: 'split', pane: window.activeLayout().focus, axis: 'row', kind })
      }, kind)
      await editor(from).fill('Maple')
      await page.evaluate((kind) => {
        window.dispatch({ type: 'add', pane: window.activeLayout().focus, kind })
      }, kind)
      const moved = (await active(page)).panes[1].active
      await editor(from).fill('Cedar')
      const key = (key) => page.keyboard.press(key)
      await key('Shift+Tab')
      await focused(button(from, 'Tab actions'))
      await key('Enter')
      await key('Tab')
      await key('Tab')
      await focused(button(from, 'Move to pane 1 · Workspace'))
      await key('Enter')
      await focused(button(to, 'Tab actions'))
      assert.equal((await active(page)).panes[0].active, moved)
      await key('Tab')
      await focused(editor(to))
      await key('x')
      assert.equal(await editor(to).inputValue(), 'Cedarx')
      assert.equal(await editor(from).inputValue(), 'Maple')
      const title = kind === 'chat' ? 'Chat' : 'Document'
      await button(to, 'Close ' + title).press('Enter')
      await focused(tab(to, 'Workspace'))
      await button(page, 'Restore ' + title).press('Enter')
      await focused(editor(to))
      await key('y')
      assert.equal(await editor(to).inputValue(), 'Cedarxy')
      assert.equal(await editor(from).inputValue(), 'Maple')
      assert.equal((await active(page)).panes[0].active, moved)
    })
  }

  for (const interaction of ['keyboard', 'pointer']) {
    await t.test(
      `a remote close cannot retarget a pending ${interaction} action to another chat draft`,
      async (t) => {
        const page = await fixture(t, browser, assets)
        await page.setViewportSize({ width: 840, height: 560 })
        const source = pane(page, 2)
        await click(pane(page, 1), 'Split right')
        const message = source.getByRole('textbox', { name: 'Message' })
        await message.fill('Private agenda')
        const first = (await active(page)).panes[1].active
        await click(source, 'Open tab')
        await click(source.getByRole('group', { name: 'Open tab', exact: true }), 'Chat')
        await tab(source, 'Chat').nth(1).waitFor()
        await message.fill('Release notes')
        const second = (await active(page)).panes[1].active
        const trigger = button(source, 'Tab actions')
        const move = button(source, 'Move to pane 1 · Workspace')
        if (interaction === 'keyboard') {
          await trigger.press('Enter')
          await move.focus()
        } else {
          await trigger.click()
          await move.hover()
          await page.mouse.down()
        }
        // A second window closes the selected chat. Its replacement has the
        // same title and appears in the same pane with the same move options.
        await page.evaluate((tab) => window.dispatch({ type: 'close', tab }), second)
        await page.waitForFunction((id) => window.activeLayout().panes[1].active === id, first)
        await page.waitForFunction(() => document.querySelector('textarea')?.value === 'Private agenda')
        if (interaction === 'keyboard') await page.keyboard.press('Enter')
        else await page.mouse.up()
        assert.deepEqual(
          (await commands(page)).filter((command) => command.type === 'move'),
          [],
        )
        assert.equal((await active(page)).panes[1].active, first)
        assert.equal(await message.inputValue(), 'Private agenda')
        if (interaction === 'keyboard') {
          assert.ok(await trigger.evaluate((el) => el === document.activeElement))
          await page.keyboard.press('Escape')
        }
        await button(page, 'Restore Chat').press('Enter')
        await message.and(page.locator(':focus-visible')).waitFor()
        assert.equal(await message.inputValue(), 'Release notes')
        assert.equal((await active(page)).panes[1].active, second)
      },
    )
  }

  await t.test('keyboard splits focus the new chat and keep its draft through a nested move', async (t) => {
    const page = await fixture(t, browser, assets)
    await page.setViewportSize({ width: 840, height: 560 })
    const message = (n) => pane(page, n).getByRole('textbox', { name: 'Message', exact: true })
    const focused = (el) => el.and(page.locator(':focus-visible')).waitFor()
    await button(pane(page, 1), 'Split right').press('Enter')
    await focused(message(2))
    await page.keyboard.type('Catering')
    // The previous pane's focus save can finish before the split's own write.
    await page.evaluate(() => {
      window.delaySave = true
    })
    await button(pane(page, 2), 'Split below').press('Space')
    await page.evaluate(() => window.dispatch({ type: 'focus', pane: window.activeLayout().panes[0].id }))
    await pane(page, 1).and(page.locator('[data-focused]')).waitFor()
    await page.evaluate(() => {
      window.delaySave = false
      window.finishSave()
    })
    await focused(message(3))
    await page.keyboard.type('Pergola')
    assert.equal(await message(2).inputValue(), 'Catering')
    const moved = (await active(page)).panes[2].active
    await button(pane(page, 3), 'Tab actions').press('Enter')
    await button(pane(page, 3), 'Move to pane 1 · Workspace').press('Enter')
    await focused(button(pane(page, 1), 'Tab actions'))
    await page.keyboard.press('Tab')
    await focused(message(1))
    await page.keyboard.type('!')
    assert.equal((await active(page)).panes[0].active, moved)
    assert.equal(await message(1).inputValue(), 'Pergola!')
    assert.equal(await message(2).inputValue(), 'Catering')
  })

  await t.test('a delayed keyboard split leaves later navigation alone', async (t) => {
    const page = await fixture(t, browser, assets)
    await page.evaluate(() => {
      window.delaySave = true
    })
    await button(pane(page, 1), 'Split right').press('Enter')
    const later = button(page, 'Return to workspace')
    await later.focus()
    await page.evaluate(() => window.finishSave())
    await pane(page, 2).getByRole('textbox', { name: 'Message' }).waitFor()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
    assert.ok(await later.evaluate((el) => el === document.activeElement))
  })

  await t.test('keyboard focus follows a move or close that removes its source pane', async (t) => {
    const page = await fixture(t, browser, assets)
    const left = pane(page, 1)
    const right = pane(page, 2)
    await click(left, 'Split right')
    await button(right, 'Tab actions').press('Enter')
    await button(right, 'Move to pane 1 · Workspace').press('Enter')
    await button(left, 'Tab actions').and(page.locator(':focus-visible')).waitFor()
    assert.equal(await right.count(), 0)
    await page.keyboard.press('Tab')
    await left.getByRole('textbox', { name: 'Message' }).and(page.locator(':focus-visible')).waitFor()
    await click(left, 'Split right')
    await button(right, 'Close Chat').press('Enter')
    await tab(left, 'Chat').and(page.locator(':focus-visible')).waitFor()
    assert.equal(await right.count(), 0)
  })

  await t.test('pending keyboard moves do not take focus after navigation or a remote save', async (t) => {
    for (const local of [true, false]) {
      const page = await fixture(t, browser, assets)
      await click(pane(page, 1), 'Split right')
      await page.evaluate(() => {
        window.dispatch({ type: 'add', pane: window.activeLayout().focus, kind: 'document' })
        window.delaySave = true
      })
      const source = pane(page, 2)
      await tab(source, 'Document').and(page.locator('[aria-selected="true"]')).waitFor()
      await button(source, 'Tab actions').press('Enter')
      await button(source, 'Move to pane 1 · Workspace').press('Enter')
      const trigger = button(source, 'Tab actions')
      assert.equal(await trigger.evaluate((el) => el === document.activeElement), true)
      const later = button(page, 'Return to workspace')
      if (local) await later.focus()
      await page.evaluate((local) => window.finishSave(local), local)
      await tab(pane(page, 1), 'Document').waitFor()
      assert.equal(await (local ? later : trigger).evaluate((el) => el === document.activeElement), true)
    }
  })

  await t.test(
    'keyboard Open tab accepts the first keystroke in the new draft on a crowded laptop',
    async (t) => {
      const page = await fixture(t, browser, assets)
      await page.setViewportSize({ width: 840, height: 560 })
      const left = pane(page, 1)
      await page.evaluate(() => {
        const pane = window.activeLayout().focus
        for (let i = 1; i <= 24; i++) {
          window.dispatch({
            type: 'add',
            pane,
            kind: 'document',
            title: 'Launch forecast by territory — ' + i,
          })
        }
      })
      const draft = left.getByRole('textbox', { name: 'Document text' })
      await draft.fill('Original forecast')
      await button(left, 'Split right').press('Enter')
      const message = pane(page, 2).getByRole('textbox', { name: 'Message' })
      await message.fill('Unsent')
      for (const [kind, field, text] of [
        ['Document', 'Document text', 'Revised'],
        ['Chat', 'Message', 'Compare'],
      ]) {
        await button(left, 'Open tab').press('Enter')
        await button(left, kind).press('Enter')
        await tab(left, kind).and(page.locator('[aria-selected="true"]')).waitFor()
        await page.keyboard.type(text)
        assert.equal(await left.getByRole('textbox', { name: field }).inputValue(), text)
      }
      await tab(left, 'Chat').press('ArrowLeft')
      assert.equal(await draft.inputValue(), 'Revised')
      await page.keyboard.press('ArrowLeft')
      assert.equal(await draft.inputValue(), 'Original forecast')
      assert.equal(await message.inputValue(), 'Unsent')
      await page.evaluate(() => {
        window.delaySave = true
      })
      await button(left, 'Open tab').press('Enter')
      await button(left, 'Chat').press('Space')
      await message.focus()
      await page.evaluate(() => window.finishSave())
      await left.getByRole('textbox', { name: 'Message' }).waitFor()
      assert.ok(await message.evaluate((el) => el === document.activeElement))
    },
  )

  await t.test(
    'keyboard users can read the distinguishing end of long sidebar names before opening a tab',
    async (t) => {
      const page = await fixture(t, browser, assets)
      await page.setViewportSize({ width: 840, height: 560 })
      const titles = ['Cedar', 'Maple'].map(
        (client) => 'LaunchForecastBySalesTerritoryForNextQuarter_' + client,
      )
      await page.evaluate((titles) => {
        const pane = window.activeLayout().focus
        for (const title of titles) window.dispatch({ type: 'add', pane, kind: 'document', title })
      }, titles)
      const open = page.getByRole('navigation', { name: 'Open tabs' })
      await button(open, 'Workspace').press('Tab')
      const hint = page.locator('.pane-focus-title')
      const readable = async (title) => {
        await hint.waitFor()
        assert.equal(await hint.innerText(), title)
        assert.ok(
          await hint.evaluate((el) => {
            const rect = el.getBoundingClientRect()
            return el.scrollWidth <= el.clientWidth && rect.right <= innerWidth && rect.bottom <= innerHeight
          }),
        )
      }
      await readable(titles[0])
      await click(open, titles[1])
      assert.ok(await button(open, titles[1]).evaluate((el) => el === document.activeElement))
      await button(open, titles[1]).press('Shift+Tab')
      await page.keyboard.press('Tab')
      await readable(titles[1])
      await button(page, 'Close ' + titles[1]).press('Enter')
      await readable(titles[0])
      const revised = titles[0] + '_Revision'
      await page.evaluate((title) => {
        window.dispatch({ type: 'rename', tab: window.activeLayout().panes[0].active, title })
      }, revised)
      await tab(page, revised).waitFor()
      await readable(revised)
      await page.keyboard.press('Escape')
      assert.equal(await hint.count(), 0)
      await button(open, revised).press('Tab')
      await readable('Restore ' + titles[1])
    },
  )

  await t.test('keeps nested split controls and selected tabs reachable on a small laptop', async (t) => {
    const page = await fixture(t, browser, assets)
    await page.setViewportSize({ width: 1024, height: 640 })
    const visibleTabs = async (count) => {
      const sizes = await page.locator('.pane-frame-pane:visible').evaluateAll((panes) =>
        panes.map((pane) => {
          const strip = pane.querySelector('[role="tablist"]').getBoundingClientRect()
          const tab = pane.querySelector('[data-selected]').getBoundingClientRect()
          const controls = pane.querySelectorAll('.pane-frame-tools button')
          return {
            width: pane.clientWidth,
            shown: tab.left >= strip.left - 1 && tab.right <= strip.right + 1,
            clickable: Array.from(controls).every((button) => {
              const { x, y, width, height } = button.getBoundingClientRect()
              return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
            }),
          }
        }),
      )
      assert.equal(sizes.length, count)
      for (const size of sizes) {
        assert.ok(size.width >= 176, JSON.stringify(sizes))
        assert.ok(size.shown && size.clickable, JSON.stringify(sizes))
      }
    }
    for (let i = 1; i < 4; i++) {
      await click(pane(page, i), 'Split right')
      await pane(page, i + 1).waitFor()
      if (i >= 2) await visibleTabs(i + 1)
    }
    const divider = page.getByRole('separator').first()
    const start = await divider.boundingBox()
    await divider.press('ArrowRight')
    assert.ok((await divider.boundingBox()).x > start.x)
    await divider.press('ArrowLeft')
    const last = pane(page, 4)
    for (const name of ['Browser', 'Document']) {
      await click(last, 'Open tab')
      await click(last, name)
      await tab(last, name).waitFor()
      if (name === 'Browser') {
        const strip = last.getByRole('tablist')
        assert.ok(await strip.evaluate((node) => node.scrollWidth <= node.clientWidth))
      }
    }
    const title = 'Atlas Project — forecast for next week'
    await click(last, 'Tab actions')
    await click(last, 'Rename tab')
    await page.getByLabel('Tab name').fill(title)
    await click(page, 'Rename')
    await tab(last, title).waitFor()
    await visibleTabs(4)
    await tab(last, title).press('Home')
    await visibleTabs(4)
    await page.keyboard.press('End')
    await visibleTabs(4)
    const focused = (locator) => locator.evaluate((node) => node === document.activeElement)
    for (const label of [
      'Close ' + title,
      'Open tab',
      'Split right',
      'Split below',
      'Maximize pane',
      'Pop out ' + title,
      'Tab actions',
    ]) {
      await page.keyboard.press('Tab')
      assert.ok(await focused(button(last, label)), label)
    }
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    assert.ok(await focused(button(last, 'Rename tab')))
    await page.keyboard.press('Escape')
    assert.ok(await focused(button(last, 'Tab actions')))
    await page.setViewportSize({ width: 1366, height: 768 })
    await visibleTabs(4)
    await page.setViewportSize({ width: 1024, height: 640 })
    await click(last, 'Split below')
    await click(pane(page, 5), 'Open tab')
    const menu = await pane(page, 5).getByRole('group', { name: 'Open tab', exact: true }).boundingBox()
    assert.ok(menu.y >= 0 && menu.y + menu.height <= 640)
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 640)
    await click(pane(page, 5), 'Connected workspace')
    await tab(pane(page, 5), 'Connected app').waitFor()
    await visibleTabs(5)
  })

  await t.test(
    'preserves focus and a pending chat across splits, moves, hidden tabs and projects',
    async (t) => {
      const page = await fixture(t, browser, assets)
      const reply = Promise.withResolvers()
      t.after(() => reply.resolve())
      const prompts = []
      await page.route('**/api/desks/routine-assist', async (route) => {
        prompts.push(route.request().postDataJSON().prompt)
        await reply.promise
        await route.fulfill({ json: { result: { text: 'Reply for Main' } } })
      })
      const send = (command) => page.evaluate((command) => window.dispatch(command), command)
      await click(pane(page, 1), 'Split right')
      const main = await active(page)
      const chat = main.panes[1].active
      const message = page.getByRole('textbox', { name: 'Message', exact: true })
      await message.fill('First question')
      await click(pane(page, 2), 'Send')
      await button(page, 'Cancel request').waitFor()
      await message.fill('Keep this draft')
      await message.evaluate((node) => {
        window.editor = node
        node.setSelectionRange(2, 7)
      })
      async function retained() {
        await message.waitFor()
        assert.deepEqual(
          await message.evaluate((node) => [
            node === window.editor,
            node === document.activeElement,
            node.selectionStart,
            node.selectionEnd,
            node.value,
          ]),
          [true, true, 2, 7, 'Keep this draft'],
        )
      }
      await send({ type: 'split', pane: main.panes[1].id, axis: 'column', kind: 'document' })
      await tab(page, 'Document').waitFor()
      await retained()
      const third = (await active(page)).panes[2]
      await send({ type: 'maximize', pane: third.id })
      await message.waitFor({ state: 'detached' })
      await send({ type: 'maximize', pane: third.id })
      await retained()
      await send({ type: 'move', tab: chat, pane: third.id })
      await tab(pane(page, 2), 'Document').waitFor()
      await retained()
      await send({ type: 'activate', tab: third.active })
      await message.waitFor({ state: 'detached' })
      await send({ type: 'activate', tab: chat })
      await retained()
      await send({ type: 'project', name: 'Separate project' })
      await tab(page, 'Workspace').waitFor({ state: 'detached' })
      assert.equal(await page.locator('[data-workspace-slot]').count(), 0)
      assert.equal(await message.inputValue(), '')
      await message.fill('Second project draft')
      reply.resolve()
      await page.waitForFunction((id) => window.contents[id]?.messages.length === 2, chat)
      assert.equal(await page.getByText('Reply for Main').count(), 0)
      assert.equal(await message.inputValue(), 'Second project draft')
      assert.equal(await message.evaluate((node) => node === document.activeElement), true)
      await click(page.getByRole('navigation', { name: 'Projects' }), 'Main')
      await page.getByText('Reply for Main', { exact: true }).waitFor()
      assert.equal(await message.inputValue(), 'Keep this draft')
      assert.equal(await message.evaluate((node) => node === window.editor), true)
      assert.equal(await page.locator('[data-workspace-slot]').count(), 1)
      assert.deepEqual(prompts, ['First question'])
    },
  )

  await t.test('retains unsaved tool state and isolates focus without moveBefore', async (t) => {
    const page = await fixture(t, browser, assets)
    await page.evaluate(() => {
      Element.prototype.moveBefore = undefined
    })
    await click(pane(page, 1), 'Open tab')
    await click(pane(page, 1), 'Browser')
    await click(pane(page, 1), 'Split right')
    const address = page.getByRole('textbox', { name: 'Website URL' })
    await address.fill('https://example.invalid/main')
    const current = await active(page)
    assert.equal(current.focus, current.panes[0].id)
    await address.evaluate((node) => {
      window.address = node
      node.setSelectionRange(8, 15)
      const [from, to] = window.activeLayout().panes
      window.dispatch({ type: 'move', tab: from.active, pane: to.id })
    })
    await tab(pane(page, 2), 'Browser').waitFor()
    assert.deepEqual(
      await address.evaluate((node) => [
        node === window.address,
        node === document.activeElement,
        node.selectionStart,
        node.selectionEnd,
      ]),
      [true, true, 8, 15],
    )
    await tab(page, 'Chat').click()
    await address.waitFor({ state: 'detached' })
    await tab(page, 'Chat').press('ArrowRight')
    assert.equal(await address.inputValue(), 'https://example.invalid/main')
    assert.equal(await tab(page, 'Browser').evaluate((node) => node === document.activeElement), true)
    assert.equal(await page.locator('.pane-frame-tool-host').count(), 1)
    await click(pane(page, 2), 'Close Browser')
    await address.waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('textbox', { name: 'Message' }).count(), 1)
  })
})
