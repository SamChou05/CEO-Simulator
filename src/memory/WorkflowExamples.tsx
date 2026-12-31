import { useId } from 'react'
import type { Example, Excerpt, History, Saved, Workflow } from './WorkflowModel'

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sections = { inputs: 'Fresh inputs', steps: 'Steps', preferences: 'Preferences', checks: 'Checks' }

export function WorkflowDetails({ workflow }: { workflow: Workflow }) {
  return (
    <article className="workflow-details">
      <h3 dir="auto">{workflow.title}</h3>
      {(Object.keys(sections) as (keyof typeof sections)[]).map((key) => {
        const List = key === 'steps' ? 'ol' : 'ul'
        return (
          <div key={key}>
            <strong>{sections[key]}</strong>
            {workflow[key].length ? (
              <List>
                {workflow[key].map((line, i) => (
                  <li key={i} dir="auto">
                    {line}
                  </li>
                ))}
              </List>
            ) : (
              <p>None identified</p>
            )}
          </div>
        )
      })}
    </article>
  )
}

export function ExampleDetails({ example, source }: { example: Excerpt; source?: string }) {
  return (
    <dl>
      <dt>Request</dt>
      <dd dir="auto">{example.request}</dd>
      <dt>Result · {example.outcome}</dt>
      <dd dir="auto">{example.result}</dd>
      {example.correction && (
        <>
          <dt>Correction</dt>
          <dd dir="auto">{example.correction}</dd>
        </>
      )}
      {!!example.steps.length && (
        <>
          <dt>Recorded steps</dt>
          <dd>{example.steps.join(' → ')}</dd>
        </>
      )}
      {source && (
        <>
          <dt>Source trace</dt>
          <dd>{source}</dd>
        </>
      )}
    </dl>
  )
}

type Props = {
  snapshot: History
  busy: boolean
  selected: string[]
  select: (ids: string[]) => void
  enable: (enabled: boolean) => void
  correct: (example: Example) => void
  forget: (example?: Example) => void
  remove: (item: Saved) => void
  preview: () => void
}

export function WorkflowExamples({
  snapshot,
  busy,
  selected,
  select,
  enable,
  correct,
  forget,
  remove,
  preview,
}: Props) {
  const { examples, enabled, recording, saved, groups } = snapshot
  const first = examples.find((example) => selected.includes(example.id))
  const description = useId()
  const number = (id: string) => examples.findIndex((item) => item.id === id) + 1
  const sources = (ids: string[]) => ids.map(number).join(', ')
  return (
    <>
      <section className="memory-settings" aria-label="Workflow settings">
        <label>
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !recording}
            aria-label="Save workflow examples"
            aria-describedby={description}
            onChange={(e) => enable(e.target.checked)}
          />
          <span>
            Save workflow examples
            <small id={description}>
              Keep up to 600 characters each from new requests and replies on this device. Excerpts can
              contain private details. You choose what to send to Codex.
            </small>
          </span>
        </label>
        {!recording ? (
          <p>Turn on Record run traces first, then come back here to enable examples.</p>
        ) : (
          <p>
            Relay can capture completed chats, pane and linked plan requests, applied revisions and Coding
            tasks. Turning this off pauses capture and analysis. Examples and saved workflows expire with
            their source traces.
          </p>
        )}
      </section>
      {!!saved.length && (
        <section>
          <h2>Saved workflows · {saved.length}</h2>
          <p>For reference in this workspace only. Nothing runs automatically.</p>
          {saved.map((item) => (
            <details className="workflow-saved" key={item.id}>
              <summary>
                <bdi>{item.workflow.title}</bdi>
              </summary>
              <WorkflowDetails workflow={item.workflow} />
              <div className="memory-actions">
                <p>Examples {sources(item.ids)}</p>
                <button className="btn memory-danger" disabled={busy} onClick={() => remove(item)}>
                  Remove workflow
                </button>
              </div>
            </details>
          ))}
        </section>
      )}
      {!!examples.length && (
        <section>
          <div className="memory-row">
            <h2>Examples · {examples.length}</h2>
            <button className="btn memory-danger" disabled={busy} onClick={() => forget()}>
              Forget all examples
            </button>
          </div>
          <p>
            {enabled
              ? 'Choose 2–6 examples of the same task from one project.'
              : 'Turn on Save workflow examples to compare past work.'}
          </p>
          {enabled &&
            groups.map((group) => (
              <div className="workflow-group" key={group.ids.join('-')}>
                <div>
                  <strong>Examples {sources(group.ids)}</strong>
                  <p>{group.reason}</p>
                </div>
                <button className="btn" disabled={busy} onClick={() => select(group.ids)}>
                  Select group
                </button>
              </div>
            ))}
          {examples.map((example, i) => {
            const checked = selected.includes(example.id)
            const blocked =
              !checked && (selected.length >= 6 || (!!first && first.project !== example.project))
            return (
              <div key={example.id} className="workflow-example">
                {enabled && (
                  <input
                    type="checkbox"
                    aria-label={'Select example ' + (i + 1)}
                    checked={checked}
                    disabled={busy || blocked}
                    onChange={() =>
                      select(checked ? selected.filter((id) => id !== example.id) : [...selected, example.id])
                    }
                  />
                )}
                <details>
                  <summary>
                    <strong>
                      {i + 1}.{' '}
                      <bdi>
                        {example.request.slice(0, 100)}
                        {example.request.length > 100 && '…'}
                      </bdi>
                    </strong>
                    <small>
                      {stamp.format(example.at)} · {example.operation} · {example.provider}
                      {example.project && ' · Project ' + example.project.slice(0, 8)}
                      {example.correction && ' · Corrected'}
                    </small>
                  </summary>
                  <ExampleDetails example={example} source={example.id} />
                  <div className="memory-actions">
                    <button className="btn memory-danger" disabled={busy} onClick={() => forget(example)}>
                      Forget example
                    </button>
                    {enabled && (
                      <button className="btn" disabled={busy} onClick={() => correct(example)}>
                        {example.correction ? 'Edit correction' : 'Add correction'}
                      </button>
                    )}
                  </div>
                </details>
              </div>
            )
          })}
        </section>
      )}
      {!examples.length && enabled && (
        <div className="memory-empty">
          <h2>No examples yet</h2>
          <p>
            Complete two similar tasks, then refresh here. Relay skips incomplete runs and some sensitive
            content.
          </p>
        </div>
      )}
      {enabled && !!examples.length && (
        <div className="workflow-selection memory-actions">
          <p role="status">{selected.length} selected</p>
          {!!selected.length && (
            <button className="btn" disabled={busy} onClick={() => select([])}>
              Clear
            </button>
          )}
          <button className="btn primary" disabled={busy || selected.length < 2} onClick={preview}>
            Preview examples
          </button>
        </div>
      )}
    </>
  )
}
