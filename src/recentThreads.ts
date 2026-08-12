import type { Project, Worker } from './types'

const key = 'relay:recent-threads:v1'
const limit = 20
export type ThreadRef = { project: string; worker: string; demo: boolean }
export type RecentThread = { project: Project; worker: Worker; current?: boolean }

const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id

// Whitelist identifiers at both storage boundaries. Keep separate budgets
// so exploring the demo cannot displace a developer's recent threads.
function bounded(values: unknown): ThreadRef[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const refs: ThreadRef[] = []
  let demoSlots = limit,
    liveSlots = limit
  for (const item of values) {
    if (!validId(item?.project) || !validId(item?.worker) || typeof item.demo !== 'boolean') continue
    const { project, worker, demo } = item
    const id = JSON.stringify([project, worker, demo])
    if (seen.has(id) || !(demo ? demoSlots : liveSlots)) continue
    seen.add(id)
    refs.push({ project, worker, demo })
    if (demo) demoSlots--
    else liveSlots--
    if (!demoSlots && !liveSlots) break
  }
  return refs
}

export function readThreads() {
  try {
    const raw = sessionStorage.getItem(key)
    return raw && raw.length <= 65536 ? bounded(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function writeThreads(refs: ThreadRef[]) {
  try {
    const safe = bounded(refs)
    if (safe.length) sessionStorage.setItem(key, JSON.stringify(safe))
    else sessionStorage.removeItem(key)
  } catch {
    // Continue with the in-memory list when tab storage is unavailable.
  }
}

export function rememberThread(refs: ThreadRef[], target: ThreadRef) {
  return bounded([target, ...refs])
}

export function resolveThread(projects: Project[], ref: ThreadRef): RecentThread | undefined {
  const matches = projects.filter((p) => p.id === ref.project)
  if (matches.length !== 1 || !!matches[0].demo !== ref.demo) return
  const project = matches[0]
  const workers = project.workers.filter((w) => w.id === ref.worker)
  if (workers.length !== 1 || workers[0].archived) return
  return { project, worker: workers[0] }
}

export function pruneThreads(refs: ThreadRef[], projects: Project[]) {
  return bounded(refs).filter((ref) => resolveThread(projects, ref))
}
