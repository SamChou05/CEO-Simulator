// Adapted from T3 Code's AntigravityConfig, AntigravityProvider and
// AntigravityAcpSupport (MIT). See NOTICE.md and LICENSE.
import { failure } from './stdio.mjs'

function choices(option) {
  if (option?.type !== 'select' || !Array.isArray(option.options)) return []
  return option.options.flatMap((entry) => ('value' in entry ? [entry] : (entry.options ?? [])))
}

function models(options) {
  return choices(options.find((option) => option.id === 'model'))
}

function thinking(options) {
  const option = options.find((item) => item.category === 'thought_level')
  return option?.type === 'select' ? option : undefined
}

// Combine only variants advertised for this particular family. Never copy
// the current model's thinking levels onto a different family.
export function geminiCatalog(setup) {
  const options = setup.configOptions ?? []
  const families = models(options)
  const current = options.find((o) => o.id === 'model')?.currentValue
  const seen = new Set()
  const names = new Set()
  return families.flatMap(({ value, name }) => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,120}$/.test(value) || seen.has(value)) return []
    seen.add(value)
    const base = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : value
    const label = names.has(base) ? base + ' (' + value + ')' : base
    names.add(base)
    const levels =
      current === value
        ? choices(thinking(options)).map((o) => o.value)
        : (setup.models?.availableModels ?? [])
            .filter((o) => o.modelId?.startsWith(value + '-'))
            .map((o) => o.modelId.slice(value.length + 1))
    const efforts = [...new Set(levels.filter((level) => /^[a-z]{1,16}$/.test(level)))]
    return { id: value, name: label, efforts }
  })
}

export async function selectGemini(setup, model, effort, apply) {
  if (!models(setup.configOptions ?? []).some((o) => o.value === model)) throw failure('unsupported')
  // Even the reported default can be unbound in a new agy session.
  let options = await apply('model', model)
  const level = thinking(options)
  if (effort !== undefined) {
    if (!choices(level).some((o) => o.value === effort)) throw failure('unsupported')
    if (level.currentValue !== effort) options = await apply(level.id, effort)
  }
  if (
    options.find((o) => o.id === 'model')?.currentValue !== model ||
    (effort !== undefined && thinking(options)?.currentValue !== effort)
  )
    throw failure('binding')
  return options
}
