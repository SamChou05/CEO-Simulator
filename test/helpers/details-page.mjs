import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Exercise production panels in an isolated, offline browser. Each test
// controls which snapshot is visible and collects navigation and actions.
export async function detailsPage(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the detail panel tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Details} from './src/Details'
        const root=createRoot(document.querySelector('.modal'))
        window.events=[]
        const open=panel=>window.events.push(panel)
        const act=async(type,data)=>{
          const count=window.events.push({type,data})
          return window.responses?.[type] ?? count
        }
        window.show=([p,panel,snapshot])=>flushSync(()=>root.render(
          <Details p={p} panel={panel} snapshot={snapshot} open={open} act={act} close={()=>{}}/>
        ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent(
    '<div class="app"><div class="shade panel-issue"><div class="modal"></div></div></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return { page, errors }
}
