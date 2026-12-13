import { useEffect, useState } from 'react'
import { replyDigest } from '../digest'
import type { Project, Task } from '../types'
import { resultSource } from './resultHandoff'

// Check both identities and the stored slice on every snapshot. Only the
// full-text digest can be reused, so unrelated updates don't disturb focus.
export function useResultSource(projects: Project[], task?: Task) {
  const original = task && resultSource(projects, task)
  const text = original?.task.result
  const digest = task?.handoff?.source?.digest
  const valid = useDigestMatch(text, digest, replyDigest)
  if (!original) return
  return valid === 'checking' ? valid : valid ? original : undefined
}

export function useDigestMatch(
  text: string | undefined,
  digest: string | undefined,
  compute: typeof replyDigest,
) {
  const [proof, setProof] = useState<{ text: string; digest: string; valid: boolean }>()
  const checking =
    text !== undefined && !!digest && (!proof || proof.text !== text || proof.digest !== digest)
  useEffect(() => {
    if (!checking) return
    let current = true
    const finish = (valid = false) => {
      if (current) setProof({ text, digest, valid })
    }
    compute(text).then(
      (hash) => finish(hash === digest),
      () => finish(),
    )
    return () => {
      current = false
    }
  }, [checking, text, digest, compute])
  if (!digest || text === undefined) return
  return checking ? ('checking' as const) : proof?.valid
}
