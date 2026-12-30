import type { ViewNode } from './ComponentView'
import { ComponentCheckError, componentHost, type ComponentSource } from './componentData'
import { createComponentRuntime } from './runtime'
import { evaluate, sampleResult, testHandler } from './evaluate'

const fixture = {
  name: 'Sample',
  branch: 'main',
  agents: [{ id: 'agent-1', name: 'Alex', role: 'Engineer', running: false }],
  tasks: [{ id: 'task-1', title: 'Sample task', worker: 'agent-1', status: 'queued' as const }],
  openIssues: 0,
  stale: false,
  truncated: false,
}
function* leaves(node: ViewNode): Generator<Exclude<ViewNode, { children: ViewNode[] }>> {
  if ('children' in node) {
    for (const child of node.children) yield* leaves(child)
  } else yield node
}
function content(view: ViewNode) {
  return Array.from(leaves(view), (node) => {
    if ('text' in node) return node.text
    if ('value' in node) return node.label + ' ' + String(node.value) + (node.type === 'progress' ? '%' : '')
    return node.label
  }).join(' ')
}

// Replay the generated acceptance examples in order, starting from an
// empty project-local state. Never substitute live files or authorization.
export async function checkScenarios(components: ComponentSource[], signal: AbortSignal, space?: string) {
  if (!components.some((c) => c.checks?.length || c.apis?.length)) return
  const runtime = createComponentRuntime()
  const cancel = () => runtime.dispose()
  signal.addEventListener('abort', cancel)
  try {
    for (const component of components) {
      if (!component.checks?.length && !component.apis?.length) continue
      const stores = new Map<string, Record<string, unknown>>()
      const project = space === undefined ? structuredClone(fixture) : componentHost(undefined, space).data
      let step = 0
      try {
        signal.throwIfAborted()
        let current = await evaluate(runtime, component.source, project, '{}', null)
        for (const check of component.checks ?? []) {
          step++
          signal.throwIfAborted()
          const control = Array.from(leaves(current.view)).find(
            (node) => 'id' in node && node.id === check.id,
          )
          if (!control || !('id' in control) || control.disabled)
            throw new Error('Control is missing or disabled.')
          if (control.type === 'select' && !control.options.includes(check.value))
            throw new Error('Choice is unavailable.')
          const event = {
            id: control.id,
            value:
              control.type === 'button'
                ? true
                : control.type === 'checkbox'
                  ? check.value === 'true'
                  : check.value,
          }
          current = await evaluate(runtime, component.source, project, current.state, event, {
            button: control.type === 'button',
            permissions: component.permissions,
            apis: component.apis,
          })
          if ((current.request?.kind ?? '') !== check.operation)
            throw new Error('The action differs from the expected operation.')
          if (current.request) {
            const op = current.request
            let data: unknown = sampleResult(op)
            if (op.kind === 'api') {
              const api = component.apis!.find((a) => a.id === op.id)!
              const result = await testHandler(api, signal, {
                input: op.input,
                store: stores.get(op.id) ?? {},
              })
              stores.set(op.id, result.store ?? stores.get(op.id) ?? {})
              data = result.data
            }
            // A successful write also refreshes the live project snapshot.
            // Model that refresh so dependent controls are tested in order.
            if (typeof project !== 'string' && op.kind === 'launchAgent') {
              const id = 'agent-' + (project.agents.length + 1)
              project.agents.push({ id, name: op.name, role: op.role, running: false })
              data = { worker: id }
            } else if (typeof project !== 'string' && op.kind === 'createTask') {
              if (!project.agents.some((a) => a.id === op.worker))
                throw new Error('The task must target an existing agent.')
              const id = 'task-' + (project.tasks.length + 1)
              project.tasks.push({ id, title: op.title, worker: op.worker, status: 'queued' })
              data = { task: id, worker: op.worker }
            }
            current = await evaluate(runtime, component.source, project, current.state, {
              ...event,
              result: { ok: true, data },
            })
            if (op.kind === 'launchAgent' || op.kind === 'createTask') {
              current = await evaluate(runtime, component.source, project, current.state, null)
            }
          }
          if (check.expect && !content(current.view).includes(check.expect))
            throw new Error('Expected text was missing after this step.')
        }
        for (const api of component.apis ?? []) {
          if (!stores.has(api.id))
            throw new Error('Include a button check that actually calls API ' + api.id + '.')
        }
      } catch (error) {
        signal.throwIfAborted()
        throw new ComponentCheckError(
          component.name +
            ' failed interaction check ' +
            step +
            '. ' +
            (error instanceof Error ? error.message : 'Check the interaction.'),
        )
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    runtime.dispose()
  }
}
