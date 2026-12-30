import { validApiInput, type ApiDefinition } from '../../server/component-api-spec.mjs'
import { validOperation, type Operation } from '../../server/component-contract.mjs'
import type { ViewNode } from './ComponentView'
import { validView } from './component-view-spec.mjs'
import { createComponentRuntime } from './runtime'
import {
  ComponentCheckError,
  componentHost,
  encodeState,
  projectData,
  stateKey,
  type ComponentSource,
  type ComponentEvent,
  type Values,
} from './componentData'
import type { Project } from '../types'

export async function evaluate(
  runtime: ReturnType<typeof createComponentRuntime>,
  source: string,
  project: ReturnType<typeof projectData> | string,
  state: string,
  event: ComponentEvent | null,
  access?: { button: boolean; permissions?: string[]; apis?: ApiDefinition[] },
) {
  const desk = typeof project === 'string'
  const result = await runtime.run(source, {
    ...(desk ? { space: project } : { project }),
    state: JSON.parse(state),
    event,
    now: Date.now(),
  })
  if (
    !result ||
    typeof result !== 'object' ||
    !('view' in result) ||
    !('state' in result) ||
    Object.keys(result).some((key) => !['state', 'view', 'request'].includes(key))
  )
    throw new Error('render must return { state, view } and optionally a request.')
  let request: Operation | undefined
  if ('request' in result && result.request != null) {
    if (!event || event.result || !access?.button)
      throw new Error(
        'Only a button event may request an operation. Handle event.result without requesting again.',
      )
    if (!validOperation(result.request))
      throw new Error('Invalid component operation. Check the kind and required fields.')
    request = result.request as Operation
    if (desk && request.kind !== 'api')
      throw new Error('Only declared API handlers are available in this workspace.')
    if (!access.permissions?.includes(request.kind))
      throw new Error('The component must declare each requested permission.')
    if (request.kind === 'api') {
      const { id, input } = request
      const matches = access.apis?.filter((api) => api.id === id)
      if (matches?.length !== 1 || !validApiInput(matches[0], input))
        throw new Error(
          'The API call must use a declared handler ID and match its exact input fields and types.',
        )
    }
  }
  if (!validView(result.view, !desk))
    throw new Error('The component returned an invalid view. Check its controls, labels and styles.')
  return { state: encodeState(result.state), view: result.view, request }
}

// Only definitions and synthetic inputs go to this isolated preflight path.
// Never call it with an event derived from live project data or stored state.
export async function testHandler(
  api: ApiDefinition,
  signal: AbortSignal,
  example?: { input: unknown; store: unknown },
) {
  const res = await fetch('/api/component-api/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ api, ...example }),
  })
  const body = await res.json()
  if (!res.ok || !body.result?.data)
    throw new Error('API ' + api.id + ' failed. ' + (body.error || 'Check its handler.'))
  return body.result as { data: Record<string, unknown>; store?: Record<string, unknown> }
}

export function sampleResult(op: Operation) {
  switch (op.kind) {
    case 'readFile':
      return { path: op.path, text: 'Example', truncated: false }
    case 'gitDiff':
      return { path: op.path ?? '', diff: '-old\n+new', truncated: false }
    case 'githubIssues':
      return {
        repo: 'example/project',
        items: [{ kind: 'issue', number: 1, title: 'Example', author: 'sam' }],
        truncated: false,
      }
    case 'createTask':
      return { task: 'task', worker: op.worker }
    case 'launchAgent':
      return { worker: 'worker' }
  }
}

function* controls(node: ViewNode): Generator<{ event: ComponentEvent; button: boolean }> {
  if ('children' in node) {
    for (const child of node.children) yield* controls(child)
  } else if ('id' in node && !node.disabled) {
    const id = node.id
    switch (node.type) {
      case 'button':
        yield { event: { id, value: true }, button: true }
        break
      case 'checkbox':
        yield { event: { id, value: !node.value }, button: false }
        break
      case 'input':
        yield { event: { id, value: '1' }, button: false }
        break
      case 'select':
        yield {
          event: { id, value: node.options.find((option) => option !== node.value) ?? node.value },
          button: false,
        }
    }
  }
}

// Test hidden slots too. Probe controls against private copies of state.
// A probe never navigates, commits data, or invokes application commands.
export async function checkComponents(
  components: ComponentSource[],
  project: Project | undefined,
  values: Values,
  signal: AbortSignal,
  space?: string,
) {
  const views: { component: ComponentSource; view: ViewNode }[] = []
  const { key, data } = componentHost(project, space)
  const runtime = createComponentRuntime()
  const cancel = () => runtime.dispose()
  signal.addEventListener('abort', cancel)
  try {
    for (const component of components) {
      signal.throwIfAborted()
      try {
        const examples = new Map<string, unknown>()
        for (const api of component.apis ?? []) examples.set(api.id, (await testHandler(api, signal)).data)
        const initial = component.apis?.length ? '{}' : (values[stateKey(key, component.id)] ?? '{}')
        const first = await evaluate(runtime, component.source, data, initial, null)
        signal.throwIfAborted()
        await evaluate(runtime, component.source, data, first.state, null)
        views.push({ component, view: first.view })
        let probes = 0
        for (const { event, button } of controls(first.view)) {
          if (++probes > 8) break
          signal.throwIfAborted()
          const response = await evaluate(runtime, component.source, data, first.state, event, {
            button,
            permissions: component.permissions,
            apis: component.apis,
          })
          if (response.request) {
            // Probe both branches with synthetic data. Only LiveComponent
            // may request approval of a real operation.
            signal.throwIfAborted()
            await evaluate(runtime, component.source, data, response.state, {
              ...event,
              result: { ok: false, error: 'Permission denied.' },
            })
            signal.throwIfAborted()
            await evaluate(runtime, component.source, data, response.state, {
              ...event,
              result: {
                ok: true,
                data:
                  response.request.kind === 'api'
                    ? examples.get(response.request.id)
                    : sampleResult(response.request),
              },
            })
          }
        }
      } catch (error) {
        throw new ComponentCheckError(
          component.name +
            ' failed its preview check. ' +
            (error instanceof Error ? error.message.slice(0, 250) : 'Check the component code.'),
        )
      }
    }
    return views
  } finally {
    signal.removeEventListener('abort', cancel)
    runtime.dispose()
  }
}
