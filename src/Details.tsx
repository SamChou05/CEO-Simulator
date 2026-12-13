import { useLayoutEffect, useRef, useState } from 'react'
import { clearSentDraft } from './localDrafts'
import { by as byId } from './model'
import type { DetailProps } from './types'
import { taskReceipt } from './useTaskDraft'
import { type Scope, Context, usePanel } from './details/context'
import { Missing } from './details/Panel'
import { CodeReview } from './details/CodeReview'
import { IncomingContext } from './details/IncomingContext'
import { ShareNote } from './details/ShareNote'
import { SendResult } from './details/SendResult'
import { TaskPanel } from './details/TaskPanel'
import { WorkerForm } from './details/WorkerForm'
import { ThreadDiscovery } from './details/ThreadDiscovery'
import { ComposeMessage, MessageDetail } from './details/Messages'
import { IssueDetail } from './details/IssueDetail'
import { Brief } from './details/Brief'
import { Thread } from './details/Thread'
import './details.css'
import './details/attempt-commands.css'

function Content() {
  const { p, panel } = usePanel()
  switch (panel.kind) {
    case 'thread': {
      const w = byId(p, panel.id)
      return w ? <Thread w={w} /> : <Missing />
    }
    case 'codeReview':
      return <CodeReview />
    case 'incoming':
      return <IncomingContext />
    case 'shareNote':
      return <ShareNote />
    case 'sendResult':
      return <SendResult />
    case 'task':
      return <TaskPanel />
    case 'worker':
      return <WorkerForm />
    case 'discover':
      return <ThreadDiscovery key={p.cwd} />
    case 'message': {
      const m = p.messages.find((x) => x.id === panel.id)
      return m ? <MessageDetail m={m} /> : panel.id ? <Missing /> : <ComposeMessage />
    }
    case 'issue': {
      const i = p.issues.find((x) => x.id === panel.id)
      return i ? <IssueDetail i={i} /> : <Missing />
    }
    case 'brief':
      return <Brief />
    default:
      return <Missing />
  }
}

function DetailView(props: DetailProps) {
  const { panel, act } = props
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const live = useRef(true)
  const foreground = useRef(true)
  useLayoutEffect(() => {
    live.current = true
    foreground.current = props.foreground !== false
    return () => {
      live.current = false
    }
  }, [props.foreground])
  const drawer = panel.kind === 'thread' || panel.kind === 'brief'
  const run: Scope['run'] = async (type, data, done) => {
    if (lock.current) return false
    lock.current = true
    setBusy(true)
    try {
      const creating = panel.kind === 'task' && type === 'task'
      const accept = creating && taskReceipt(props.parentPanel, panel)
      const result = await act(type, data)
      if (accept) accept()
      const evidence = data?.evidence
      if (
        creating &&
        typeof result === 'string' &&
        panel.previewCheck &&
        evidence &&
        typeof evidence === 'object' &&
        'kind' in evidence &&
        evidence.kind === 'preview'
      ) {
        // An unavailable local attachment must not make a saved assignment
        // appear to have failed or invite the user to launch it again.
        try {
          await panel.previewCheck.created(result)
        } catch {
          /* best effort browser link */
        }
      }
      if (typeof data?.worker === 'string') {
        const sent =
          type === 'chat' ? data.text : type === 'task' && panel.kind === 'thread' ? data.title : null
        if (typeof sent === 'string')
          clearSentDraft(props.p.id, data.worker, sent, typeof data.key === 'string' ? data.key : undefined)
      }
      if (creating) {
        try {
          panel.reviewDraft?.created?.()
        } catch {
          // A browser storage restriction does not affect the saved task.
        }
      }
      // The request can succeed after this panel has closed. Report the
      // acknowledgement separately from the live panel's navigation.
      if (!live.current) return true
      if (!foreground.current && (creating || type === 'editTask')) props.retire?.()
      else done?.(result)
      return true
    } catch {
      /* The app presents API errors in a toast. */
      return false
    } finally {
      lock.current = false
      if (live.current) setBusy(false)
    }
  }
  return (
    <Context.Provider value={{ ...props, busy, run }}>
      <div className={'rd ' + (drawer ? 'rd-drawer' : 'rd-modal')}>
        <Content />
      </div>
    </Context.Provider>
  )
}

export function Details(props: DetailProps) {
  const { panel, p } = props
  return (
    <DetailView
      key={[
        p.id,
        panel.kind,
        panel.id,
        panel.worker,
        panel.source,
        panel.tab,
        panel.task,
        panel.file,
        panel.contextDraft,
        panel.evidenceKind,
        panel.importThread &&
          JSON.stringify([
            panel.importThread.id,
            panel.importThread.cwd,
            panel.importThread.accountId ?? 'default',
          ]),
        panel.replySource && JSON.stringify(panel.replySource),
        panel.github?.repo,
        panel.github?.kind,
        panel.github?.number,
        panel.reviewDraft?.key,
        panel.reviewDraft?.context,
      ].join('|')}
      {...props}
    />
  )
}
