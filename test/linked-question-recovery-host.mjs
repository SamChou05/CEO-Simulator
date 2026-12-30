import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { button } from './helpers/loopback-host.mjs'

const input = (p) => p.getByRole('textbox', { name: 'Ask about this workspace', exact: true })
const include = (p) => p.getByRole('checkbox', { name: 'Include Approve proofs' })
const canQuit = (p) =>
  p.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const resume = (p) => p.getByRole('button', { name: /^Resume question/ })
const settled = (p) =>
  p.waitForFunction(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const local = (p) =>
  p.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('relay-linked-questions', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const rows = []
    const tx = db.transaction('questions')
    const request = tx.objectStore('questions').openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      if (cursor.value !== null) rows.push([cursor.key, JSON.stringify(cursor.value)])
      cursor.continue()
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = reject
    })
    db.close()
    return rows
  })
async function failWrites(p, operation = 'put') {
  await p.evaluate((operation) => {
    const original = IDBObjectStore.prototype[operation]
    IDBObjectStore.prototype[operation] = function (...args) {
      if (this.transaction.db.name === 'relay-linked-questions')
        throw new DOMException('Full', 'QuotaExceededError')
      return original.apply(this, args)
    }
    window.restoreWrites = () => {
      IDBObjectStore.prototype[operation] = original
    }
  }, operation)
}
const contents = (p) => p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
async function open(p, label = 'April launch') {
  await p.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label })
  await p.locator('.linked-request textarea:not([readonly])').waitFor()
}
async function create(p, name) {
  await button(p, 'Import a plan').click()
  await p.getByLabel('Choose plan files').setInputFiles({
    name: name + '.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,body\nApprove proofs,Private print order\nUpdate writer,Unselected text'),
  })
  await button(p, 'Create workspace').click()
  await p.locator('.linked-request textarea:not([readonly])').waitFor()
}
async function launch(t) {
  const relay = relayServer('linked-questions', { built: true })
  let context
  t.after(() => relay.cleanup(context))
  const url = await relay.start()
  const sent = []
  const errors = []
  const start = async () => {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1024, height: 640 },
    })
    context.setDefaultTimeout(6000)
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route('**/*', async (r) => {
      const req = r.request()
      if (!req.url().startsWith(url + '/')) return r.abort()
      if (req.url() !== url + '/api/desks/linked-assist') return r.continue()
      const body = req.postDataJSON()
      sent.push(body)
      if (body.prompt === 'Failure') return r.fulfill({ status: 503, json: { error: 'Offline test' } })
      if (body.prompt === 'Wait here') return
      const [item] = body.items
      const changes = item
        ? [{ id: item.id, revision: item.revision, patch: { status: 'Ready' }, reason: 'Reviewed.' }]
        : []
      const citations = item ? [{ id: item.id, revision: item.revision, quote: item.body }] : []
      return r.fulfill({ json: { result: { answer: 'Ready for review.', changes, citations } } })
    })
    const page = context.pages()[0]
    await page.goto(url + '/#start')
    return page
  }
  const page = await start()
  await create(page, 'April launch')
  const restart = async () => {
    await context.close()
    await relay.stop()
    await relay.start()
    return start()
  }
  return { page, restart, sent, errors }
}

test('relaunch recovers only the chosen question and never reuses a proposal, approval or record scope', async (t) => {
  const { page, restart, sent, errors } = await launch(t)
  const draft = '  Which launch steps are still open?\nCheck the print deadline.  '
  await input(page).fill('Review the proof status')
  await include(page).check()
  await button(page, 'Ask Relay').click()
  await page.getByRole('checkbox', { name: 'Apply changes to Approve proofs' }).check()
  assert.equal(await button(page, 'Apply selected').isEnabled(), true)
  await settled(page)
  assert.deepEqual(await local(page), [])
  await input(page).fill(draft)
  await settled(page)
  const saved = await local(page)
  assert.equal(saved.length, 1)
  assert.deepEqual(Object.keys(JSON.parse(saved[0][1])).sort(), ['at', 'text'])
  assert.equal(JSON.parse(saved[0][1]).text, draft)
  await page.reload()
  await open(page)
  assert.equal(await input(page).inputValue(), draft)
  assert.deepEqual(await local(page), saved)
  assert.equal(await include(page).isChecked(), false)
  assert.equal(await button(page, 'Apply selected').count(), 0)
  await page.keyboard.press('Escape')
  await create(page, 'Separate campaign')
  assert.equal(await input(page).inputValue(), '')
  assert.equal(await resume(page).count(), 0)
  await page.keyboard.press('Escape')
  await open(page)
  assert.equal(await input(page).inputValue(), draft)
  assert.equal((await local(page)).length, 1)

  const next = await restart()
  await open(next, 'Separate campaign')
  assert.equal(await resume(next).count(), 0)
  await next.keyboard.press('Escape')
  await open(next)
  await resume(next).waitFor()
  assert.equal(await input(next).inputValue(), '')
  assert.ok(!(await next.locator('body').innerText()).includes('print deadline'))
  await include(next).check()
  await resume(next).click()
  await next.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(next).inputValue(), draft)
  assert.equal(await include(next).isChecked(), false)
  assert.equal(await button(next, 'Apply selected').count(), 0)
  assert.equal(sent.length, 1)
  await button(next, 'Ask Relay').click()
  await next.getByText('Ready for review.', { exact: true }).waitFor()
  assert.deepEqual(sent[1].items, [])
  await settled(next)
  assert.deepEqual(await local(next), [])
  assert.deepEqual(errors, [])
})

test('duplicate windows cannot read, replace or clear an active question', async (t) => {
  const { page, sent, errors } = await launch(t)
  await input(page).fill('Window one')
  const popup = page.waitForEvent('popup')
  await page.evaluate(() => {
    window.open('/#personal', '_blank')
  })
  const other = await popup
  await open(other)
  assert.equal(await input(other).inputValue(), '')
  assert.equal(await resume(other).count(), 0)
  await input(other).fill('Window two')
  await settled(other)
  await page.keyboard.press('Escape')
  await other.reload()
  await open(other)
  assert.equal(await input(other).inputValue(), 'Window two')
  await input(other).fill('')
  await settled(other)
  assert.equal(await resume(other).count(), 0)
  await open(page)
  assert.equal(await input(page).inputValue(), 'Window one')
  assert.equal((await local(page)).length, 1)
  await settled(page)
  await page.close()
  await other.keyboard.press('Escape')
  await open(other)
  await resume(other).click()
  await other.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(other).inputValue(), 'Window one')
  await input(other).fill('')
  await settled(other)
  assert.deepEqual(await local(other), [])
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('sensitive questions stay in memory, failed storage and interrupted requests keep the editor recoverable', async (t) => {
  const { page, sent, errors } = await launch(t)
  await input(page).fill('Initial wording')
  await settled(page)
  for (const text of [
    'The password is EXAMPLE_ONLY',
    'passphrase: EXAMPLE_ONLY',
    'https://example.invalid/signed?token=EXAMPLE_ONLY',
  ]) {
    await input(page).fill(text)
    await page.getByText(/Remove credentials/).waitFor()
    assert.equal(await button(page, 'Ask Relay').isDisabled(), true)
    assert.equal((await contents(page)).includes('EXAMPLE_ONLY'), false)
    assert.deepEqual(await local(page), [])
    assert.equal(await canQuit(page), false)
  }
  await page.keyboard.press('Escape')
  assert.equal(await canQuit(page), false)
  await open(page)
  assert.match(await input(page).inputValue(), /EXAMPLE_ONLY/)
  await input(page).fill('')
  await settled(page)
  await failWrites(page)
  await input(page).fill('Keep in memory')
  await page.getByText(/may be lost on restart/).waitFor()
  await page.keyboard.press('Escape')
  await open(page)
  assert.equal(await input(page).inputValue(), 'Keep in memory')
  assert.equal(await canQuit(page), false)
  await page.evaluate(() => window.restoreWrites())
  await button(page, 'Retry').click()
  await settled(page)
  assert.equal((await local(page)).length, 1)
  assert.deepEqual(sent, [])
  await input(page).fill('Failure')
  await button(page, 'Ask Relay').click()
  await page.getByText('Offline test').waitFor()
  assert.equal(await input(page).inputValue(), 'Failure')
  await input(page).fill('Wait here')
  await button(page, 'Ask Relay').click()
  await button(page, 'Stop').click()
  assert.equal(await input(page).inputValue(), 'Wait here')
  await page.reload()
  await open(page)
  assert.equal(await input(page).inputValue(), 'Wait here')
  await input(page).fill('')
  await settled(page)
  assert.deepEqual(await local(page), [])
  assert.deepEqual(errors, [])
})

test('a failed read, stale choice and competing resume leave the newest closed question recoverable', async (t) => {
  const { page, restart, sent, errors } = await launch(t)
  await input(page).fill('Original deadline')
  await settled(page)
  const [[key]] = await local(page)
  const first = await restart()
  await open(first)
  await resume(first).waitFor()
  const another = async () => {
    const p = await first.context().newPage()
    await p.goto(first.url())
    await open(p)
    await resume(p).waitFor()
    return p
  }
  const other = await another()
  const stale = await another()
  const held = async () =>
    first.evaluate(async (key) => (await navigator.locks.query()).held.some((lock) => lock.name === key), key)
  await first.evaluate((key) => {
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (name) {
      if (name === key) throw new DOMException('Unavailable', 'SecurityError')
      return get.call(this, name)
    }
    window.restoreReads = () => {
      IDBObjectStore.prototype.get = get
    }
  }, key)
  await resume(first).click()
  await first.getByText(/Could not open the saved question/).waitFor()
  await first.evaluate(() => window.restoreReads())
  assert.equal(await held(), false)
  await resume(other).click()
  await other.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(other).inputValue(), 'Original deadline')
  await resume(first).click()
  await first.getByText(/changed or is open in another window/).waitFor()
  assert.equal(await input(first).inputValue(), '')
  await input(other).fill('Latest deadline')
  await settled(other)
  await other.close()
  await resume(stale).click()
  await stale.getByText(/changed or is open in another window/).waitFor()
  assert.equal(await held(), false)
  await button(stale, 'Retry').click()
  await resume(stale).click()
  await stale.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(stale).inputValue(), 'Latest deadline')
  assert.equal((await local(first)).length, 1)
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('an outdated tab fallback branches without replacing a later saved question', async (t) => {
  const { page, sent, errors } = await launch(t)
  await input(page).fill('Before storage filled')
  await settled(page)
  await failWrites(page)
  await input(page).fill('Session fallback')
  await page.getByText(/may be lost on restart/).waitFor()
  const session = await page.evaluate(() =>
    Object.entries(sessionStorage).find(([name]) => name.startsWith('relay:linked-prompt:')),
  )
  await page.evaluate(() => window.restoreWrites())
  await input(page).fill('Latest durable version')
  await settled(page)
  await page.evaluate(([name, raw]) => sessionStorage.setItem(name, raw), session)
  await page.reload()
  await open(page)
  assert.equal(await input(page).inputValue(), 'Session fallback')
  await settled(page)
  assert.deepEqual((await local(page)).map(([, value]) => JSON.parse(value).text).sort(), [
    'Latest durable version',
    'Session fallback',
  ])
  await input(page).fill('')
  await resume(page).click()
  await page.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(page).inputValue(), 'Latest durable version')
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('only the newest strict commit releases quit, including after closing the editor', async (t) => {
  const { page, errors, sent } = await launch(t)
  await page.evaluate(() => {
    window.confirmations = []
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = original.apply(this, args)
      if (this.name === 'relay-linked-questions' && tx.mode === 'readwrite') {
        if (tx.durability !== 'strict') throw Error('Missing strict durability')
        tx.addEventListener('complete', (event) => {
          event.stopImmediatePropagation()
          window.confirmations.push(() => tx.oncomplete(event))
        })
      }
      return tx
    }
  })
  const confirm = async () => {
    await page.waitForFunction(() => window.confirmations.length === 1)
    assert.equal(await canQuit(page), false)
    await page.evaluate(() => window.confirmations.shift()())
  }
  await input(page).fill('First wording')
  await page.waitForFunction(() => window.confirmations.length === 1)
  await input(page).fill('Superseded')
  await input(page).fill('Latest wording')
  await page.keyboard.press('Escape')
  await confirm()
  await confirm()
  await settled(page)
  const [[, raw]] = await local(page)
  assert.equal(JSON.parse(raw).text, 'Latest wording')
  await open(page)
  await input(page).fill('')
  await confirm()
  await settled(page)
  assert.deepEqual(await local(page), [])
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('failed deletion or unavailable storage stays guarded with a working retry', async (t) => {
  const { page, sent, errors } = await launch(t)
  await input(page).fill('Old question')
  await settled(page)
  await failWrites(page, 'delete')
  await input(page).fill('')
  await page.getByText(/Could not clear a saved copy/).waitFor()
  assert.equal(await canQuit(page), false)
  assert.equal((await local(page)).length, 1)
  await page.evaluate(() => window.restoreWrites())
  await button(page, 'Retry').click()
  await settled(page)
  assert.deepEqual(await local(page), [])
  await page.evaluate(() => {
    const original = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (...args) {
      if (args[0] === 'relay-linked-questions') throw new DOMException('Unavailable', 'SecurityError')
      return original.apply(this, args)
    }
    window.restoreDB = () => {
      IDBFactory.prototype.open = original
    }
  })
  await input(page).fill('Keep this through a failure')
  await page.getByText(/may be lost on restart/).waitFor()
  assert.equal(await canQuit(page), false)
  await page.evaluate(() => window.restoreDB())
  await button(page, 'Retry').click()
  await settled(page)
  assert.equal(JSON.parse((await local(page))[0][1]).text, 'Keep this through a failure')
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('legacy session and v2 copies migrate without reviving a cleared or edited question', async (t) => {
  const { page, restart, sent, errors } = await launch(t)
  await input(page).fill('Find the workspace key')
  await settled(page)
  const [[id]] = await local(page)
  const old = id.replace(':v3:', ':v2:')
  const session = await page.evaluate(() =>
    Object.keys(sessionStorage).find((k) => k.startsWith('relay:linked-prompt:')),
  )
  await input(page).fill('')
  await settled(page)
  await page.evaluate((name) => sessionStorage.setItem(name, JSON.stringify('Session only')), session)
  await page.reload()
  await open(page)
  assert.equal(await input(page).inputValue(), 'Session only')
  await settled(page)
  assert.equal(JSON.parse((await local(page))[0][1]).text, 'Session only')
  await input(page).fill('')
  await settled(page)
  const seed = (p) =>
    p.evaluate((old) => {
      localStorage.setItem(old, JSON.stringify({ text: 'Older local copy', at: Date.now() }))
      localStorage.setItem(
        old.slice(0, -36) + crypto.randomUUID(),
        JSON.stringify({ text: 'password: EXAMPLE_ONLY', at: Date.now() }),
      )
    }, old)
  await seed(page)
  const other = await restart()
  await open(other)
  await resume(other).click()
  await other.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(other).inputValue(), 'Older local copy')
  await input(other).fill('Migrated question')
  await settled(other)
  assert.equal(await other.evaluate((key) => localStorage.getItem(key), old), null)
  assert.equal(JSON.parse((await local(other))[0][1]).text, 'Migrated question')
  await seed(other)
  const again = await restart()
  await open(again)
  await resume(again).click()
  await again.locator('.linked-request textarea:not([readonly])').waitFor()
  assert.equal(await input(again).inputValue(), 'Migrated question')
  await input(again).fill('')
  await settled(again)
  await seed(again)
  const last = await restart()
  await open(last)
  await button(last, 'Ask Relay').waitFor()
  assert.deepEqual(await local(last), [])
  assert.equal(await resume(last).count(), 0)
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})

test('a failed restore releases its lock and retries the same session without creating a second draft', async (t) => {
  const { page, sent, errors } = await launch(t)
  await input(page).fill('Recover this exact question')
  await settled(page)
  const saved = await local(page)
  const [[key]] = saved
  await page.addInitScript((key) => {
    const original = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (id) {
      if (id === key) throw new DOMException('Read failed', 'SecurityError')
      return original.call(this, id)
    }
    window.restoreReads = () => {
      IDBObjectStore.prototype.get = original
    }
  }, key)
  await page.reload()
  await open(page)
  await page.getByText(/Could not restore this question/).waitFor()
  assert.equal(
    await page.evaluate(async (key) => (await navigator.locks.query()).held.some((l) => l.name === key), key),
    false,
  )
  await page.evaluate(() => window.restoreReads())
  await button(page, 'Retry').click()
  await page.locator('.linked-request textarea:not([readonly])').waitFor()
  await settled(page)
  assert.equal(await input(page).inputValue(), 'Recover this exact question')
  assert.deepEqual(await local(page), saved)
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
})
