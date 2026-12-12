import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { chromium } from 'playwright'

const source = await readFile(new URL('../src/preview/screenshot.ts', import.meta.url), 'utf8')
const moduleUrl = 'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
const { prepareScreenshot, isScreenshot } = await import(moduleUrl)

function chunk(tag, data = Buffer.alloc(0)) {
  const result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length)
  result.write(tag, 4)
  data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), 8 + data.length)
  return result
}

function png(width = 1, height = 1, ...extra) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 6], 8)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...extra,
    chunk('IDAT', deflateSync(Buffer.from([0, 20, 80, 150, 255]))),
    chunk('IEND'),
  ])
}

test('stored screenshots must be nonempty PNG or JPEG blobs of at most 512 KiB', () => {
  const type = 'image/png'
  assert.ok(isScreenshot(new Blob([png()], { type })))
  assert.ok(isScreenshot(new Blob([new Uint8Array(524288)], { type: 'image/jpeg' })))
  assert.equal(isScreenshot(new Blob([new Uint8Array(524289)], { type })), false)
  assert.equal(isScreenshot(new Blob([], { type })), false)
  assert.equal(isScreenshot(new Blob(['abc'], { type: 'image/svg+xml' })), false)
  assert.equal(isScreenshot({ type, size: 1 }), false)
  assert.equal(isScreenshot(null), false)
})

test('preflight rejects bad signatures, malformed segments and oversized dimensions before decode', async (t) => {
  let calls = 0
  const previous = globalThis.createImageBitmap
  globalThis.createImageBitmap = () => {
    calls++
    throw new Error('private decoder detail')
  }
  t.after(() => {
    if (previous) globalThis.createImageBitmap = previous
    else delete globalThis.createImageBitmap
  })
  const file = (bytes, type = 'image/png') => new File([bytes], 'private', { type })
  const jpeg = 'image/jpeg'
  const damagedEnd = png()
  damagedEnd[damagedEnd.length - 1] ^= 1
  for (const input of [
    file(''),
    file('<svg><script>alert(1)</script></svg>'),
    file('<html><h1>private</h1></html>', jpeg),
    file(png(), 'image/svg+xml'),
    file(png(), jpeg),
    new File([png()], 'private.jpg', { type: 'image/png' }),
    file(damagedEnd),
    file(png(0, 1)),
    file(png().subarray(0, -1)),
    file(png(1, 1, chunk('acTL', Buffer.alloc(8)))),
    file(Buffer.from('ffd8ffe1ffffffd9', 'hex'), jpeg),
    file(Buffer.from('ffd8ffc0000200ffd9', 'hex'), jpeg),
  ])
    await assert.rejects(prepareScreenshot(input), /complete.*PNG or JPEG/)
  await assert.rejects(prepareScreenshot(file(new Uint8Array(8 * 1024 * 1024 + 1))), /8 MiB/)
  await assert.rejects(prepareScreenshot(file(png(8193, 1))), /8192 px/)
  await assert.rejects(prepareScreenshot(file(png(4096, 4097))), /pixels total/)
  // One grayscale component, height 1 and width 65535 in a baseline JPEG header.
  const wide = Buffer.from('ffd8ffc0000b080001ffff01011100ffda0008010100003f0001ffd9', 'hex')
  await assert.rejects(prepareScreenshot(file(wide, jpeg)), /8192 px/)
  assert.equal(calls, 0)
  await assert.rejects(prepareScreenshot(file(png())), /complete.*PNG or JPEG/)
  assert.equal(calls, 1)
})

test('isolated browser re-encodes pixels without source metadata and bounds large captures', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run screenshot checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests = []
  await page.route('**/*', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  const annotated = png(1, 1, chunk('tEXt', Buffer.from('Comment\0SECRET')))
  const results = await page.evaluate(
    async ({ moduleUrl, annotated }) => {
      const { prepareScreenshot } = await import(moduleUrl)
      async function inspect(input) {
        const result = await prepareScreenshot(new File([input], 'private', { type: input.type }))
        const image = await createImageBitmap(result)
        const { width, height } = image
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.drawImage(image, 0, 0)
        const pixel = [...ctx.getImageData(0, 0, 1, 1).data]
        image.close()
        return {
          width,
          height,
          pixel,
          type: result.type,
          bytes: result.size,
          secret: (await result.text()).includes('SECRET'),
        }
      }
      const pngImage = await inspect(new Blob([Uint8Array.from(annotated)], { type: 'image/png' }))
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      const blob = (type) => new Promise((resolve) => canvas.toBlob(resolve, type))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 300, 150)
      ctx.fillStyle = 'black'
      ctx.fillText('Save settings', 30, 60)
      const jpeg = await blob('image/jpeg')
      const withComment = new Blob(
        [jpeg.slice(0, 2), new Uint8Array([255, 254, 0, 8]), 'SECRET', jpeg.slice(2)],
        { type: 'image/jpeg' },
      )
      const jpegImage = await inspect(withComment)
      // Deterministic high-entropy pixels ensure lossless encoding exceeds the limit.
      canvas.width = 1536
      canvas.height = 1024
      const noise = ctx.createImageData(canvas.width, canvas.height)
      let seed = 123
      for (let i = 0; i < noise.data.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        noise.data[i] = i % 4 === 3 ? 255 : seed >>> 24
      }
      ctx.putImageData(noise, 0, 0)
      const large = await inspect(await blob('image/png'))
      return { pngImage, jpegImage, large }
    },
    { moduleUrl, annotated: [...annotated] },
  )
  const { pngImage, jpegImage, large } = results
  for (const image of Object.values(results)) {
    assert.equal(image.secret, false)
    assert.ok(image.bytes > 0 && image.bytes <= 512 * 1024)
  }
  assert.equal(pngImage.type, 'image/png')
  assert.deepEqual(pngImage.pixel, [20, 80, 150, 255])
  assert.deepEqual([pngImage.width, pngImage.height], [1, 1])
  assert.deepEqual([jpegImage.width, jpegImage.height], [300, 150])
  assert.equal(large.type, 'image/jpeg')
  assert.ok(large.width > 0 && large.width <= 1536)
  assert.ok(Math.abs(large.width - large.height * 1.5) <= 1)
  assert.deepEqual(requests, [])
})
