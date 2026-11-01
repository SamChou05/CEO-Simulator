import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../../server/demo.mjs'

export async function mapBoard(t, { motion = false } = {}) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Team Map')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {TeamMap} from './src/office/TeamMap'
        import {missionScope} from './src/missions/scope'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, mission]) => flushSync(() => root.render(
          <TeamMap p={p} scope={missionScope(p, mission)} motion={${!!motion}} open={panel=>window.opened.push(panel)}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 1200, height: 840 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
    }),
  )
  const project = demo()
  project.missions = [
    { id: 'audit', name: 'Audit', at: 1, steps: project.tasks.map((task) => ({ task: task.id })) },
  ]
  const show = (p = project, mission) => page.evaluate((args) => window.show(args), [p, mission])
  async function load() {
    await page.goto('http://fixture.invalid/')
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await show()
  }
  await load()
  const button = (name) => page.getByRole('button', { name, exact: true })
  return { page, project, show, load, button, errors }
}
