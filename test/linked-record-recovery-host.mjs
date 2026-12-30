import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const record = (p) => p.locator('dialog.linked-record[open]')
const notes = (p) => record(p).getByRole('textbox', { name: 'Notes', exact: true })
const copies = (p) => p.locator('.lk-canvas .lk-edits button')
const canQuit = (p) =>
  p.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const saved = (p) => record(p).getByText('Draft on this device', { exact: true }).waitFor()
const open = (p) => button(p, 'Open Send proof').click()
async function discard(p) {
  await button(p, 'Discard draft').click()
  await button(p, 'Discard changes').click()
}

async function fixture(t) {
  const relay = relayServer('record-drafts', { built: true })
  const url = await relay.start()
  let context
  const errors = []
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(errors, [])
  })
  async function start() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 940, height: 650 },
    })
    context.setDefaultTimeout(7000)
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route('**/*', (r) => {
      if (
        !r
          .request()
          .url()
          .startsWith(url + '/') ||
        r.request().url().includes('assist')
      ) {
        errors.push('Unexpected external or assistant request')
        return r.abort()
      }
      return r.continue()
    })
  }
  async function visit(create = false) {
    const page = await context.newPage()
    await page.goto(url + '/#start')
    if (create) {
      await button(page, 'Import a plan').click()
      await page.getByLabel('Choose plan files').setInputFiles({
        name: 'Orchid.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('title,body\nSend proof,Original text\nSend invite,Other text'),
      })
      await button(page, 'Create workspace').click()
    } else {
      await page.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: 'Orchid' })
    }
    await page
      .getByRole('button', { name: /^Open .*Send proof$/ })
      .first()
      .waitFor()
    return page
  }
  await start()
  const page = await visit(true)
  async function restart() {
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    await start()
    return visit()
  }
  return { page, visit, restart }
}

async function rows(p) {
  return p.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('relay-linked-edits', 1)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const read = db.transaction('edits').objectStore('edits').getAll()
    db.close()
    return new Promise((resolve, reject) => {
      read.onsuccess = () => resolve(read.result.filter((row) => row.values))
      read.onerror = () => reject(read.error)
    })
  })
}

async function fail(p, op) {
  await p.evaluate((op) => {
    const original = IDBObjectStore.prototype[op]
    IDBObjectStore.prototype[op] = function (...args) {
      if (this.transaction.db.name === 'relay-linked-edits')
        throw new DOMException('Full', 'QuotaExceededError')
      return original.apply(this, args)
    }
    window.restore = () => {
      IDBObjectStore.prototype[op] = original
    }
  }, op)
}

test('pending record text and deletion guard quit until the final strict transaction completes', async (t) => {
  const { page } = await fixture(t)
  await open(page)
  await page.evaluate(() => {
    window.commits = []
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = original.apply(this, args)
      if (this.name === 'relay-linked-edits' && tx.mode === 'readwrite') {
        if (tx.durability !== 'strict') throw Error('Expected strict durability')
        tx.addEventListener('complete', (event) => {
          event.stopImmediatePropagation()
          window.commits.push(() => tx.oncomplete(event))
        })
      }
      return tx
    }
  })
  const ack = async () => {
    await page.waitForFunction(() => window.commits.length === 1)
    assert.equal(await canQuit(page), false)
    assert.equal(await record(page).getByText('Draft on this device').count(), 0)
    await page.evaluate(() => window.commits.shift()())
  }
  await notes(page).fill('Before')
  await page.waitForFunction(() => window.commits.length === 1)
  await notes(page).fill('Intermediate')
  await notes(page).fill('After')
  await ack()
  await ack()
  await saved(page)
  assert.equal(await canQuit(page), true)
  assert.deepEqual(
    (await rows(page)).map((e) => e.values.body),
    ['After'],
  )
  await discard(page)
  await ack()
  await record(page).waitFor({ state: 'hidden' })
  assert.equal(await canQuit(page), true)
  assert.deepEqual(await rows(page), [])
})

test('a failed draft blocks competing undo before any durable copy exists and retries in place', async (t) => {
  const { page, visit } = await fixture(t)
  await open(page)
  await notes(page).fill('Saved copy')
  await button(page, 'Save changes').click()
  await button(page, 'Undo last change').click()
  const other = await visit()
  await open(other)
  await fail(other, 'add')
  await notes(other).fill('Pending after quota failure')
  await other.getByText(/Local storage is full/).waitFor()
  assert.equal(await canQuit(other), false)
  assert.deepEqual(await rows(other), [])
  await button(page, 'Confirm undo').click()
  await page.getByText(/Undo is blocked by an unfinished draft/).waitFor()
  await other.keyboard.press('Escape')
  assert.equal(await notes(other).inputValue(), 'Pending after quota failure')
  await other.evaluate(() => window.restore())
  await button(other, 'Retry saving draft').click()
  await saved(other)
  assert.equal(await canQuit(other), true)
  await fail(other, 'delete')
  await notes(other).fill('Next revision')
  await other.getByText(/Local storage is full/).waitFor()
  // A synchronous failure after add rolls back both sides of the replacement.
  assert.deepEqual(
    (await rows(other)).map((e) => e.values.body),
    ['Pending after quota failure'],
  )
  await other.evaluate(() => window.restore())
  await button(other, 'Retry saving draft').click()
  await saved(other)
  await fail(other, 'delete')
  await discard(other)
  await button(other, 'Retry removal').waitFor()
  assert.equal(await canQuit(other), false)
  assert.deepEqual(
    (await rows(other)).map((e) => e.values.body),
    ['Next revision'],
  )
  await other.evaluate(() => window.restore())
  await button(other, 'Retry removal').click()
  await record(other).waitFor({ state: 'hidden' })
  assert.equal(await canQuit(other), true)
  await poll(async () => (await copies(page).count()) === 0, 'remote draft removal')
  await button(page, 'Confirm undo').click()
  await page.getByText('Last change undone.').waitFor()
})

test('two windows branching the same version recover both revisions and delete only the chosen copy', async (t) => {
  const { page, visit, restart } = await fixture(t)
  await open(page)
  await notes(page).fill('Before branching')
  await saved(page)
  await button(page, 'Close record').click()
  const other = await visit()
  await Promise.all([copies(page).click(), copies(other).click()])
  const a = '  First café proof.\n  ',
    b = 'Second proof\n確認が必要です。'
  await Promise.all([notes(page).fill(a), notes(other).fill(b)])
  await Promise.all([saved(page), saved(other)])
  const read = await restart()
  await poll(async () => (await copies(read).count()) === 2, 'both versions')
  assert.deepEqual((await rows(read)).map((e) => e.values.body).sort(), [a, b])
  const labels = await copies(read).allInnerTexts()
  const references = labels.map((label) => label.match(/#([a-f0-9-]{8,})/)?.[1])
  assert.ok(references.every(Boolean))
  assert.equal(new Set(references).size, 2)
  await copies(read).first().click()
  const removed = await notes(read).inputValue()
  assert.ok([a, b].includes(removed))
  await discard(read)
  await record(read).waitFor({ state: 'hidden' })
  const last = await restart()
  await copies(last).click()
  assert.equal(await notes(last).inputValue(), removed === a ? b : a)
})

test('legacy cleanup failure cannot duplicate or resurrect an edited or discarded version', async (t) => {
  const { page, restart } = await fixture(t)
  await open(page)
  await notes(page).fill('Legacy wording')
  await saved(page)
  const [one] = await rows(page)
  await discard(page)
  await record(page).waitFor({ state: 'hidden' })
  const old = { ...one, key: one.key.replace(':v2:', ':v1:') }
  await page.evaluate((old) => localStorage.setItem(old.key, JSON.stringify(old)), old)
  const next = await restart()
  await copies(next).click()
  assert.equal(await notes(next).inputValue(), 'Legacy wording')
  await next.evaluate((key) => {
    const original = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (k) {
      if (k === key) throw new DOMException('Blocked', 'SecurityError')
      return original.call(this, k)
    }
    window.restore = () => {
      Storage.prototype.removeItem = original
    }
  }, old.key)
  await notes(next).fill('Migrated version')
  await saved(next)
  await button(next, 'Close record').click()
  await next.getByText(/older copy could not be removed/).waitFor()
  assert.equal(await copies(next).count(), 1)
  await next.evaluate(() => window.restore())
  await button(next, 'Retry drafts').click()
  await button(next, 'Retry drafts').waitFor({ state: 'hidden' })
  assert.deepEqual(
    (await rows(next)).map((e) => e.values.body),
    ['Migrated version'],
  )
  assert.equal(await next.evaluate((key) => localStorage.getItem(key), old.key), null)
  await copies(next).click()
  await discard(next)
  await record(next).waitFor({ state: 'hidden' })
  await next.evaluate((old) => localStorage.setItem(old.key, JSON.stringify(old)), old)
  const last = await restart()
  await poll(
    async () => !(await last.evaluate((key) => localStorage.getItem(key), old.key)),
    'cleanup after restart',
  )
  assert.equal(await copies(last).count(), 0)
  assert.deepEqual(await rows(last), [])
})

test('discarding a shared draft elsewhere keeps the open copy durable and blocks undo', async (t) => {
  const { page, visit, restart } = await fixture(t)
  await open(page)
  await notes(page).fill('Saved report')
  await saved(page)
  await button(page, 'Save changes').click()
  await record(page).waitFor({ state: 'hidden' })
  const other = await visit()
  await button(other, 'Undo last change').click()
  await open(page)
  const text = '  Private proof by A\n確認中。  '
  await notes(page).fill(text)
  await saved(page)
  await copies(other).click()
  assert.equal(await notes(other).inputValue(), text)
  await other.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage
    BroadcastChannel.prototype.postMessage = function (value) {
      if (!this.name.startsWith('relay:linked')) return post.call(this, value)
    }
  })
  await discard(other)
  await record(other).waitFor({ state: 'hidden' })
  assert.deepEqual(
    (await rows(page)).map((row) => row.values.body),
    [text],
  )
  await button(other, 'Confirm undo').click()
  await other
    .locator('.lk-feedback')
    .filter({ hasText: /Undo is blocked|Last change undone/ })
    .waitFor()
  assert.match(await other.locator('.lk-feedback').innerText(), /Undo is blocked/)
  await saved(page)
  assert.equal(await canQuit(page), true)
  const next = await restart()
  await copies(next).click()
  assert.equal(await notes(next).inputValue(), text)
  await discard(next)
  await record(next).waitFor({ state: 'hidden' })
  await button(next, 'Undo last change').click()
  await button(next, 'Confirm undo').click()
  await next.getByText('Last change undone.').waitFor()
  await open(next)
  assert.equal(await notes(next).inputValue(), 'Original text')
})

test('discard warns when the browser cannot check other windows', async (t) => {
  const { page } = await fixture(t)
  await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  await open(page)
  await notes(page).fill('Keep the release date')
  await saved(page)
  await button(page, 'Discard draft').click()
  await record(page)
    .getByText(/can’t check whether this copy is open/)
    .waitFor()
  await button(page, 'Cancel').click()
  assert.equal(await notes(page).inputValue(), 'Keep the release date')
  assert.equal((await rows(page)).length, 1)
})

test('editing a shared draft preserves the other open copy through restart', async (t) => {
  const { page, visit, restart } = await fixture(t)
  await open(page)
  await notes(page).fill('First text')
  await saved(page)
  const other = await visit()
  await copies(other).click()
  await notes(other).fill('New text in the other window')
  await saved(other)
  await button(page, 'Close record').click()
  const read = await restart()
  assert.deepEqual((await rows(read)).map((row) => row.values.body).sort(), [
    'First text',
    'New text in the other window',
  ])
})

test('a missing copy cannot be silently saved, and the editor can recover it after a missed update', async (t) => {
  const { page, visit, restart } = await fixture(t)
  await open(page)
  await notes(page).fill('First text')
  await saved(page)
  const other = await visit()
  // Simulate a peer on an older build removing the exact key without a broadcast.
  const [copy] = await rows(other)
  await other.evaluate(async (key) => {
    const request = indexedDB.open('relay-linked-edits', 1)
    await new Promise((resolve, reject) => {
      request.onsuccess = resolve
      request.onerror = reject
    })
    const db = request.result
    const tx = db.transaction('edits', 'readwrite')
    tx.objectStore('edits').delete(key)
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = reject
    })
    db.close()
  }, copy.key)
  await button(page, 'Save changes').click()
  await record(page)
    .getByRole('alert')
    .filter({ hasText: /another window/i })
    .waitFor()
  assert.equal(await notes(page).inputValue(), 'First text')
  assert.equal(await canQuit(page), false)
  await page.keyboard.press('Escape')
  assert.equal(await notes(page).inputValue(), 'First text')
  await button(page, 'Keep as separate draft').click()
  await saved(page)
  assert.equal(await canQuit(page), true)
  const read = await restart()
  await open(read)
  assert.equal(await notes(read).inputValue(), 'Original text')
  await button(read, 'Close record').click()
  await copies(read).click()
  assert.equal(await notes(read).inputValue(), 'First text')
})

test('a long insertion survives restart in full without saving a truncated same-name record', async (t) => {
  const { page, visit, restart } = await fixture(t)
  const other = await visit()
  await open(page)
  await button(other, 'Open Send invite').click()
  await record(other).getByRole('textbox', { name: 'Title' }).fill('Send proof')
  await saved(other)
  await button(other, 'Save changes').click()
  await record(other).waitFor({ state: 'hidden' })

  const long = 'Launch notes\n' + 'a'.repeat(15987) + '\nDo not publish yet.'
  await notes(page).selectText()
  await page.keyboard.insertText(long)
  await saved(page)
  assert.equal((await notes(page).inputValue()).length, long.length)
  assert.equal(await notes(page).inputValue(), long)
  assert.ok(await button(page, 'Save changes').isDisabled())
  await record(page)
    .getByRole('alert')
    .filter({ hasText: /16,000/ })
    .waitFor()
  await button(page, 'Close record').click()

  const read = await restart()
  await copies(read).filter({ hasText: 'Line 2' }).click()
  assert.equal(await notes(read).inputValue(), long)
  assert.ok(await button(read, 'Save changes').isDisabled())
  const shortened = long.slice(0, 15980) + long.slice(16000)
  assert.equal(shortened.length, 16000)
  await notes(read).fill(shortened)
  await saved(read)
  await button(read, 'Save changes').click()
  await record(read).waitFor({ state: 'hidden' })
  await read.getByRole('button', { name: /Open .*Line 2 · Send proof/ }).click()
  assert.equal(await notes(read).inputValue(), shortened)
  await button(read, 'Close record').click()
  await read.getByRole('button', { name: /Open .*Line 3 · Send proof/ }).click()
  assert.equal(await notes(read).inputValue(), 'Other text')
})

test('title, status and owner retain inserted endings and identify each field over its limit', async (t) => {
  const { page } = await fixture(t)
  await open(page)
  for (const [name, limit] of [
    ['Title', 160],
    ['Status', 100],
    ['Owner', 100],
  ]) {
    const input = record(page).getByRole('textbox', { name, exact: true })
    const text = 'x'.repeat(limit) + ' signed'
    await input.selectText()
    await page.keyboard.insertText(text)
    await saved(page)
    assert.equal(await input.inputValue(), text)
    assert.equal(await input.getAttribute('aria-invalid'), 'true')
    assert.ok(await button(page, 'Save changes').isDisabled())
    await input.fill(text.slice(-limit))
    await saved(page)
    assert.ok(await button(page, 'Save changes').isEnabled())
    assert.equal(await record(page).getByRole('alert').count(), 0)
  }
})

const owner = (page) => record(page).getByRole('textbox', { name: 'Owner', exact: true })
const status = (page) => record(page).getByRole('textbox', { name: 'Status', exact: true })
async function commit(page) {
  await saved(page)
  await button(page, 'Save changes').click()
  await record(page).waitFor({ state: 'hidden' })
}

test('updating a restarted draft preserves a newer owner through save and undo', async (t) => {
  const { page, visit, restart } = await fixture(t)
  const peer = await visit()
  await open(peer)
  await open(page)
  const text = '  Check sizes before ordering.\n    Café windows.  '
  await notes(page).fill(text)
  await saved(page)
  await owner(peer).fill('Anya')
  await commit(peer)
  const read = await restart()
  await copies(read).click()
  assert.equal(await notes(read).inputValue(), text)
  assert.equal(await button(read, 'Save changes').isDisabled(), true)
  await button(read, 'Update draft').click()
  await saved(read)
  assert.equal(await owner(read).inputValue(), 'Anya')
  assert.equal(await notes(read).inputValue(), text)
  await commit(read)
  await open(read)
  assert.equal(await owner(read).inputValue(), 'Anya')
  assert.equal(await notes(read).inputValue(), text)
  await button(read, 'Close record').click()
  await button(read, 'Undo last change').click()
  await button(read, 'Confirm undo').click()
  await read.getByText('Last change undone.').waitFor()
  await open(read)
  assert.equal(await owner(read).inputValue(), 'Anya')
  assert.equal(await notes(read).inputValue(), 'Original text')
})

test('a second peer save resets field decisions and a failed update retains the prior draft', async (t) => {
  const { page, visit, restart } = await fixture(t)
  const peer = await visit()
  await page.setViewportSize({ width: 840, height: 560 })
  await open(page)
  await open(peer)
  const local = 'Private → hold for the artist\n  No delivery yet.  '
  await notes(page).fill(local)
  await status(page).fill('In progress')
  await saved(page)
  await notes(peer).fill('Ready for review')
  await owner(peer).fill('Jun')
  await status(peer).fill('Pending')
  await commit(peer)
  const merge = button(page, 'Update draft')
  const choose = (field, version) =>
    record(page).getByRole('group', { name: field, exact: true }).getByRole('radio', { name: version })
  const mine = choose('Notes', 'My draft')
  const theirs = choose('Status', 'Latest saved')
  await mine.press('Space')
  assert.ok(await merge.isDisabled())
  await theirs.press('Space')
  assert.ok(await merge.isEnabled())
  await open(peer)
  await status(peer).fill('Revised again')
  await commit(peer)
  await record(page).getByText('Revised again', { exact: true }).waitFor()
  assert.ok(await merge.isDisabled())
  assert.ok(!(await mine.isChecked()))
  assert.ok(!(await theirs.isChecked()))
  await mine.check()
  await theirs.check()
  await fail(page, 'add')
  await merge.press('Enter')
  await record(page)
    .getByText(/Local storage is full/)
    .waitFor()
  assert.equal(await canQuit(page), false)
  assert.equal(await notes(page).inputValue(), local)
  assert.equal(await owner(page).inputValue(), 'Jun')
  assert.equal(await status(page).inputValue(), 'Revised again')
  const [old] = await rows(page)
  assert.equal(old.values.body, local)
  assert.equal(old.values.status, 'In progress')
  await page.evaluate(() => window.restore())
  await button(page, 'Retry saving draft').click()
  await saved(page)
  const read = await restart()
  await copies(read).click()
  assert.equal(await notes(read).inputValue(), local)
  assert.equal(await owner(read).inputValue(), 'Jun')
  assert.equal(await status(read).inputValue(), 'Revised again')
  await commit(read)
  await open(read)
  assert.equal(await notes(read).inputValue(), local)
  assert.equal(await owner(read).inputValue(), 'Jun')
  assert.equal(await status(read).inputValue(), 'Revised again')
})

test('legacy drafts require a choice for every difference and show the first changed passage', async (t) => {
  const { page, restart } = await fixture(t)
  await open(page)
  const shared = '  Inspect the paper proof at the venue.\n'.repeat(200)
  const local = shared + 'Ask Noah before sending.  '
  const latest = shared + 'Ask Emma before sending.  '
  await notes(page).fill(local)
  await saved(page)
  const [old] = await rows(page)
  await discard(page)
  await record(page).waitFor({ state: 'hidden' })
  await open(page)
  await notes(page).fill(latest)
  await owner(page).fill('Jo')
  await commit(page)
  delete old.originals
  old.key = old.key.replace(':v2:', ':v1:')
  await page.evaluate((old) => localStorage.setItem(old.key, JSON.stringify(old)), old)
  const read = await restart()
  await read.setViewportSize({ width: 840, height: 560 })
  await copies(read).click()
  const conflict = record(read).getByRole('region', { name: 'Review newer changes' })
  assert.equal(await conflict.getByRole('radio').count(), 4)
  assert.equal(await conflict.locator(':checked').count(), 0)
  for (const [label, text, mark] of [
    ['My draft', local, 'Noah'],
    ['Latest saved', latest, 'Emma'],
  ]) {
    const box = conflict.getByRole('group', { name: label, exact: true })
    assert.equal(await box.textContent(), text)
    const diff = box.locator('del, ins').filter({ hasText: mark })
    await poll(
      () =>
        diff.evaluate((node) => {
          const { top, bottom } = node.getBoundingClientRect()
          const region = node.closest('pre').getBoundingClientRect()
          return top >= region.top && bottom <= region.bottom
        }),
      'first changed passage in ' + label,
    )
  }
  await conflict.getByRole('group', { name: 'Owner' }).getByRole('radio', { name: 'Latest saved' }).check()
  assert.ok(await button(read, 'Update draft').isDisabled())
  await conflict.getByRole('group', { name: 'Notes' }).getByRole('radio', { name: 'My draft' }).check()
  await button(read, 'Update draft').click()
  await saved(read)
  assert.equal(await notes(read).inputValue(), local)
  assert.equal(await owner(read).inputValue(), 'Jo')
  assert.equal((await rows(read)).length, 1)
})

test('refreshing an untouched record does not create a draft or block undo', async (t) => {
  const { page, visit } = await fixture(t)
  const peer = await visit()
  await open(page)
  await open(peer)
  await owner(peer).fill('Alex')
  await commit(peer)
  await button(page, 'Show latest version').press('Enter')
  assert.equal(await owner(page).inputValue(), 'Alex')
  await button(page, 'Close record').click()
  assert.deepEqual(await rows(page), [])
  await button(page, 'Undo last change').click()
  await button(page, 'Confirm undo').click()
  await page.getByText('Last change undone.').waitFor()
})
