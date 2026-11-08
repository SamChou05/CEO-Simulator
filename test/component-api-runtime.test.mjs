import assert from 'node:assert/strict'
import test from 'node:test'
import { runHandler } from '../server/component-api-runtime.mjs'

const payload = {
  input: { extension: '.ts' },
  paths: ['guide.md', 'index.ts', 'lib/api.ts'],
  files: { 'guide.md': 'Title “🚦”\n' },
  history: [{ subject: 'docs' }],
  store: { visits: 4 },
}
const source = `function handle({input,paths,files,history,store}){
  store.visits++
  return {data:{matches:paths.filter(p=>p.endsWith(input.extension)),title:files['guide.md'].trim(),latest:history[0].subject},store}
}`

test('eight sequential API checks receive JSON copies in fresh contexts', async () => {
  const before = structuredClone(payload)
  for (let i = 0; i < 8; i++) {
    const reply = await runHandler(
      'if(globalThis.called)throw Error();globalThis.called=true;' + source,
      payload,
    )
    assert.deepEqual(reply, {
      data: { matches: ['index.ts', 'lib/api.ts'], title: 'Title “🚦”', latest: 'docs' },
      store: { visits: 5 },
    })
  }
  assert.deepEqual(payload, before)
})

test('no host globals, loaders, callbacks or persistent state cross the handler boundary', async () => {
  const reply = await runHandler(
    `function handle(props){
    const globals=['process','fetch','Deno','Worker','require','Buffer','WebSocket','parentPort','workerData','module','global','setTimeout','console','document','std','os']
    return {data:{exposed:globals.filter(name=>name in globalThis),keys:Object.keys(props)}}
  }`,
    { input: {} },
  )
  assert.deepEqual(reply, { data: { exposed: [], keys: ['input'] } })
  await assert.rejects(runHandler('import fs from "node:fs";' + source, payload), /syntax/)
  const noDump = (e) =>
    /failed/.test(e.message) && !e.message.includes('private-marker') && !e.message.includes('api.js')
  await assert.rejects(
    runHandler('function handle({input}){throw new Error(input)}', { input: 'private-marker' }),
    noDump,
  )
  await assert.rejects(runHandler('function handle(){throw {toString(){while(true){}}}}', {}), noDump)
})

test('execution, input, memory and serialization limits fail closed and recover', async () => {
  await assert.rejects(runHandler(' '.repeat(18001) + source, payload), /18,000/)
  await assert.rejects(runHandler(source, { input: 'x'.repeat(512001) }), /512,000/)
  await assert.rejects(runHandler('function other(){}', {}), /handle/)
  await assert.rejects(runHandler('while(true){};' + source, payload), /time limit/)
  await assert.rejects(runHandler('function handle(){for(;;){}}', {}), /time limit/)
  await assert.rejects(runHandler('function handle(){return new ArrayBuffer(32*1024*1024)}', {}), /failed/)
  await assert.rejects(runHandler("function handle(){return 'z'.repeat(64000)}", {}), /64,000/)
  for (const result of [
    'NaN',
    '{a:undefined}',
    '1n',
    'Promise.resolve({})',
    '(()=>{const a={};a.a=a;return a})()',
  ]) {
    await assert.rejects(runHandler('function handle(){return ' + result + '}', {}), /JSON result/)
  }
  assert.equal((await runHandler(source, payload)).store.visits, 5)
})

test('the concurrency limit includes workers being cancelled, then releases every slot', async () => {
  const controller = new AbortController()
  const runs = Array.from({ length: 4 }, () =>
    runHandler('function handle(){while(true){}}', {}, controller.signal),
  )
  const all = Promise.allSettled(runs)
  await assert.rejects(runHandler(source, payload), /Too many/)
  controller.abort(new Error('private-marker'))
  await assert.rejects(
    runHandler(source, payload, controller.signal),
    /^Error: The API request was cancelled\.$/,
  )
  for (const task of await all) {
    assert.equal(task.status, 'rejected')
    assert.equal(task.reason.message, 'The API request was cancelled.')
  }
  const results = await Promise.all(Array.from({ length: 4 }, () => runHandler(source, payload)))
  assert.ok(results.every((r) => r.store.visits === 5))
})
