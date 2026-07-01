import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

// The minimum supported Node version needs explicit TypeScript stripping.
const source = await readFile(new URL('../src/preview/url.ts', import.meta.url), 'utf8')
const { validatePreviewUrl } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)
const relay = 'http://127.0.0.1:4321/'

test('preview canonicalizes loopback HTTP(S) URLs and retains the route, query and fragment', () => {
  for (const [input, url] of [
    [' HTTP://LOCALHOST:5173 ', 'http://localhost:5173/'],
    ['https://localhost:443/foo/../app?q=x%20y#test', 'https://localhost/app?q=x%20y#test'],
    ['http://127.0.0.1:80?user=a@b', 'http://127.0.0.1/?user=a@b'],
    ['https://127.0.0.2:65535/', 'https://127.0.0.2:65535/'],
    ['https://[::1]:3000/#/settings', 'https://[::1]:3000/#/settings'],
    ['http://[::1]', 'http://[::1]/'],
  ]) {
    assert.deepEqual(validatePreviewUrl(input, relay), { url }, input)
    assert.deepEqual(validatePreviewUrl(url, relay), { url }, 'bookmark round trip')
  }
})

test('preview reserves the active Relay port across aliases, schemes and omitted defaults', () => {
  for (const [input, here] of [
    ['http://localhost:4321', relay],
    ['https://[::1]:4321/settings', relay],
    ['https://127.0.0.2:4321/', relay],
    ['http://127.0.0.1:3000/api/state', 'http://localhost:3000/project'],
    ['http://localhost/', 'http://127.0.0.1:80/'],
    ['https://127.0.0.1:80/', 'http://localhost/'],
    ['http://localhost:443/', 'https://[::1]/'],
    ['https://[::1]', 'https://localhost:443/'],
  ]) {
    assert.match(validatePreviewUrl(input, here).error, /Relay/, input)
  }
  for (const here of ['', 'invalid', 'file:///tmp/page', 'about:blank']) {
    assert.ok(validatePreviewUrl('http://localhost:5173', here).error)
  }
})

test('preview rejects external addresses, credentials and ambiguous host or port spellings', () => {
  for (const input of [
    null,
    {},
    '',
    '/app',
    '//localhost:3000/',
    'localhost:3000',
    'http:localhost',
    'http:///localhost/',
    'javascript:alert(1)',
    'file://localhost/',
    'ws://localhost/',
    'https://example.com/',
    'http://192.168.0.1:8080/',
    'http://0.0.0.0/',
    'http://[::]/',
    'http://[::ffff:7f00:1]/',
    'http://localhost.example.com:3000/',
    'http://127.0.0.1.example.com/',
    'https://sub.localhost/',
    'http://localhost./',
    'http://%6cocalhost/',
    'http://localhoſt/',
    'http://127.1/',
    'http://127.0.00.1/',
    'http://0177.0.0.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://127.0.0.256/',
    'http://localhost:3000@example.com/',
    'http://user:secret@localhost:3000/',
    'http://@localhost/',
    'http://localhost:\\@example.com/',
    'http://localhost\\evil/',
    'http://localhost:0/',
    'http://localhost:/',
    'http://localhost:03000/',
    'http://localhost:65536/',
    'http://local\thost/',
    'http://localhost/path\r\n',
    'http://localhost/\u202eabc',
    'http://localhost/a b',
    'http://localhost/%xy',
  ]) {
    const result = validatePreviewUrl(input, relay)
    assert.ok(result.error && !('url' in result), String(input))
  }
})
