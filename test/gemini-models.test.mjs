import assert from 'node:assert/strict'
import test from 'node:test'
import { geminiCatalog, selectGemini } from '../server/providers/antigravity/models.mjs'

// Grouped ACP options and resend-current case adapted from T3 Code. See
// server/providers/antigravity/NOTICE.md and the accompanying MIT license.
const model = {
  type: 'select',
  id: 'model',
  currentValue: 'fast',
  options: [
    { value: 'fast', name: 'Gemini' },
    {
      options: [
        { value: 'deep', name: 'Gemini' },
        { value: 'fast', name: 'duplicate' },
      ],
    },
  ],
}
const thinking = {
  type: 'select',
  category: 'thought_level',
  id: 'level',
  currentValue: 'high',
  options: [{ value: 'low' }, { value: 'high' }],
}
const setup = { configOptions: [model, thinking], models: { availableModels: [{ modelId: 'deep-xhigh' }] } }
test('deduplicate grouped models and never copy current thinking levels onto other models', () => {
  assert.deepEqual(geminiCatalog(setup), [
    { id: 'fast', name: 'Gemini', efforts: ['low', 'high'] },
    { id: 'deep', name: 'Gemini (deep)', efforts: ['xhigh'] },
  ])
})
test('rebind the current model, verify both settings and refuse a changed catalog', async () => {
  const requests = []
  await selectGemini(setup, 'fast', 'low', async (k, v) => {
    requests.push([k, v])
    return [model, { ...thinking, currentValue: k === 'level' ? v : 'high' }]
  })
  assert.deepEqual(requests, [
    ['model', 'fast'],
    ['level', 'low'],
  ])
  await assert.rejects(
    selectGemini(setup, 'unknown', 'high', () => assert.fail()),
    { code: 'unsupported' },
  )
  await assert.rejects(
    selectGemini(setup, 'fast', 'xhigh', () => setup.configOptions),
    { code: 'unsupported' },
  )
  await assert.rejects(
    selectGemini(setup, 'fast', 'low', () => setup.configOptions),
    { code: 'binding' },
  )
  await assert.rejects(
    selectGemini(setup, 'deep', 'high', () => setup.configOptions),
    { code: 'binding' },
  )
})
