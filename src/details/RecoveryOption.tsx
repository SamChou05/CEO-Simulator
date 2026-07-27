import Recovery from '../recovery/Recovery'
import { by as byId } from '../model'
import type { Task, Message } from '../types'
import { usePanel } from './context'

export function RecoveryOption({
  task,
  message,
  onHold,
}: {
  task?: Task
  message?: Message
  onHold?: (hold: boolean) => void
}) {
  const { p, act } = usePanel()
  if (p.demo) return null
  const attempt = (task || message)?.attempts?.at(-1)
  if (!attempt || !['failed', 'interrupted'].includes(attempt.status)) return null
  if (task && (task.worker !== attempt.worker || !['failed', 'interrupted'].includes(task.status)))
    return null
  if (message && (message.to !== attempt.worker || message.dismissed || message.attempt !== attempt.id))
    return null
  const owner = byId(p, attempt.worker)
  if (!owner || owner.archived || owner.run || attempt.cwd !== (owner.cwd || p.cwd)) return null
  return (
    <Recovery
      key={attempt.id}
      act={act}
      onHold={onHold}
      attempt={attempt}
      worker={owner.id}
      task={task?.id}
      message={message?.id}
    />
  )
}
