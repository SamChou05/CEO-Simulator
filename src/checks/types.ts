import type { ProjectAction } from '../ProjectActions'

export type CheckRun = {
  id: string
  finalReview?: string
  finalAttempt?: string
  worker: string
  cwd: string
  branch: string
  revision: string
  name: string
  source: string
  status: 'running' | 'passed' | 'failed' | 'timedOut' | 'cancelled' | 'stale' | 'interrupted'
  startedAt: number
  endedAt?: number
  code?: number
  signal?: string
  reason?: string
  stdout?: { bytes: number; digest: string }
  stderr?: { bytes: number; digest: string }
}

export type CheckAction = ProjectAction & { purpose?: 'check' }

export type CheckPreview = {
  review: string
  finalReview?: string
  finalAttempt?: string
  worker: string
  cwd: string
  branch: string
  revision: string
  actions: CheckAction[]
  warnings: string[]
}
