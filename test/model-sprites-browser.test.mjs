import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { ThreadActivity } from '../server/thread-activity.mjs'

test('speed reports stay on the matching connection, thread and model', () => {
  const activity = new ThreadActivity()
  activity.reportTier('a', { model: 'gpt-5', serviceTier: 'fast' })
  activity.reportTier('b', { model: 'gpt-5', serviceTier: 'priority' })
  assert.equal(activity.speed('a', 'gpt-5'), 'fast')
  assert.equal(activity.speed('a', 'gpt-6'), undefined)
  assert.equal(activity.speed('b', 'gpt-5'), 'fast')
  activity.clear((id) => id === 'a')
  assert.equal(activity.speed('a', 'gpt-5'), undefined)
  assert.equal(activity.speed('b', 'gpt-5'), 'fast')
  activity.observe({ method: 'thread/closed', params: { threadId: 'b' } })
  assert.equal(activity.speed('b', 'gpt-5'), undefined)
})

test('distinct portraits, reasoning and tier cues survive reduced motion, stale settings and old skins', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' })
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {portrait} from './src/modelSprites'
      const canvas = document.createElement('canvas')
      canvas.width = 32
      canvas.height = 27
      const ctx = canvas.getContext('2d', {willReadFrequently: true})
      window.frame = (model, effort, speed, phase) => {
        ctx.clearRect(0,0,32,27)
        portrait(ctx, model, effort, speed, phase)
        return new Uint32Array(ctx.getImageData(0,0,32,27).data.buffer)
      }
      import {Avatar,Desk} from './src/Avatar'
      import {SpriteRoster} from './src/SpriteRoster'
      const root = createRoot(document.getElementById('root'))
      window.paint = (props, disconnected=false) => {
        const worker={...props,chat:[],run:{turn:'current',settings:{model:props.model,effort:props.effort,speed:props.speed}}}
        const snapshot={projects:[{workers:[worker]}]}
        flushSync(()=>root.render(<SpriteRoster snapshot={snapshot} disconnected={disconnected}>
          <Avatar {...props}/><Desk {...props}/><Avatar agent={worker}/>
        </SpriteRoster>))
        return [...document.querySelectorAll('canvas')].map(el=>el.toDataURL())
      }`,
    },
  })
  await page.setContent('<div id="root"></div>')
  await page.addScriptTag({ content: outputFiles[0].text })
  const draw = (props, offline) =>
    page.evaluate(([props, offline]) => window.paint(props, offline), [props, offline])
  const models = [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-5.6-luna',
    'gpt-reserve',
    'gpt-4o',
    'gpt-5-mini',
    'gpt-oss-120b',
    'gpt-5.3-codex-spark',
    'deepseek-chat',
    'codestral',
    'gpt-5',
    'gpt-6',
    'gpt-5.3-codex',
    'o3',
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-3-5-haiku',
    'gemini-3-pro',
    'gemini-2.5-flash',
    'grok-4',
    'deepseek-ai/DeepSeek-R1',
    'meta-llama/Llama-4',
    'mistral-large',
    'Qwen/Qwen3',
    'kimi-k2',
    'glm-4.7',
    'command-r',
    'minimax-m2',
    'phi-4',
    'amazon.nova-pro',
    'gemma-3',
    'sonar-pro',
    'nvidia/nemotron',
    'ernie-4.5',
  ]
  const portraits = new Set()
  for (const model of models) {
    const [icon, desk, worker] = await draw({ model, effort: 'medium', skin: 1 })
    assert.equal(icon, worker, model)
    assert.deepEqual(await draw({ model, effort: 'medium', skin: 5 }), [icon, desk, worker], model)
    assert.ok(!portraits.has(icon), model)
    portraits.add(icon)
  }
  for (const [a, b] of [
    ['gpt-6.3-astra', 'gpt-6-astra'],
    ['gpt-6.2-sol', 'Sol'],
    ['GPT-6.1 Terra', 'terra'],
    ['gpt-5.6-luna', 'gpt-6-luna'],
  ]) {
    assert.deepEqual(await draw({ model: a }), await draw({ model: b }), a)
  }
  const settings = { model: 'gpt-5.3-codex', effort: 'high' }
  const levels = [undefined, 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
  const strip = await Promise.all(levels.map((effort) => draw({ ...settings, effort })))
  for (const index of [0, 1]) assert.equal(new Set(strip.map((row) => row[index])).size, levels.length)
  const count = await page.evaluate(
    ({ models, levels }) => {
      const seen = new Map()
      for (const model of models)
        for (const effort of levels)
          for (const speed of ['standard', 'fast', 'ultrafast', 'flex']) {
            const [icon, , worker] = window.paint({ model, effort, speed })
            if (icon !== worker) throw new Error('Worker disagrees with preview ' + model)
            const name = [model, effort, speed].join(' ')
            if (seen.has(icon)) throw new Error(name + ' matches ' + seen.get(icon))
            seen.set(icon, name)
          }
      return seen.size
    },
    { models, levels },
  )
  assert.equal(count, models.length * levels.length * 4)
  // Compare only the locations that change when switching speed. Neither
  // a different base portrait nor recoloring an identical trail is enough.
  await page.evaluate((models) => {
    for (const speed of ['flex', 'fast', 'ultrafast']) {
      const masks = new Map()
      for (const model of models) {
        const still = window.frame(model, 'low', 'standard', 0)
        const active = window.frame(model, 'low', speed, 0)
        const delta = active.map((pixel, i) => Number(pixel !== still[i])).join('')
        if (masks.has(delta)) throw new Error(speed + ': ' + model + ' matches ' + masks.get(delta))
        masks.set(delta, model)
      }
    }
    for (const model of models) {
      for (const speed of ['flex', 'standard', 'fast', 'ultrafast']) {
        const first = window.frame(model, 'persistent', speed, 0)
        if (
          ![1, 2, 3, 4].some((phase) =>
            window.frame(model, 'persistent', speed, phase).some((pixel, i) => pixel !== first[i]),
          )
        )
          throw new Error(model + ' stays motionless at ' + speed)
      }
    }
  }, models)
  const normal = await draw(settings)
  const fast = await draw({ ...settings, speed: 'fast' })
  const flex = await draw({ ...settings, speed: 'flex' })
  for (const index of [0, 1]) assert.equal(new Set([normal[index], fast[index], flex[index]]).size, 3)
  const blank = await draw({})
  const stale = await draw({ ...settings, speed: 'fast' }, true)
  assert.equal(stale[2], blank[0])
  assert.deepEqual(await draw({ model: 'openai/gpt-5.3-codex', effort: 'high' }), normal)
  assert.deepEqual(await draw({ model: 'gpt-5.3-codex', effort: 'unknown' }), strip[0])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const cadence = await page.evaluate(() => {
    const timer = window.setTimeout
    const steps = []
    window.setTimeout = (fn, delay, ...args) => {
      steps.push(delay)
      return timer(fn, delay, ...args)
    }
    try {
      const intervals = []
      for (const speed of ['fast', 'ultrafast', 'flex']) {
        steps.length = 0
        window.paint({ model: 'gpt-5', speed })
        intervals.push(steps[0])
      }
      steps.length = 0
      window.paint({ model: 'gpt-5', speed: 'standard' })
      return [...intervals, steps.length]
    } finally {
      window.setTimeout = timer
    }
  })
  assert.deepEqual(cadence, [80, 48, 215, 0])
})
