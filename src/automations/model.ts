export type Observation = {
  id: string
  revision: number
  createdAt: number
  title: string
  correction: string
}
export type Learning = { enabled: boolean; observations: Observation[] }
export type Suggestion = {
  id: string
  revision: number
  exampleIds: string[]
  instructions: string
  preference: string
  reason: string
}
export type Plan = { instructions: string; preference: string; inputs: string[]; account: string }
export type ReportDecision = 'accepted' | 'declined' | 'pending'
export type Run = {
  id: string
  at: number
  status: 'running' | 'complete' | 'failed' | 'cancelled'
  title: string
  output: string
  error: string
  review?: { decision: ReportDecision; version: number }
}
export type Job = {
  id: string
  reviewId?: string
  generation: number
  revision: number
  plan: Plan
  dueAt: number | null
  status: 'scheduled' | 'paused' | 'disabled' | 'needs-input' | Run['status']
  runs: Run[]
}
export type State = { learning: Learning; suggestion: Suggestion | null; jobs: Job[] }
export type Action =
  | { action: 'inspect' }
  | { action: 'review-report'; id: string; runId: string; expected: number; decision: ReportDecision }
  | { action: 'learning'; enabled: boolean }
  | { action: 'forget'; id: string }
  | { action: 'correct'; id: string; correction: string; expected: string }
  | { action: 'dismiss'; id: string }
  | {
      action: 'once' | 'schedule'
      id: string
      reviewId: string
      revision: number
      plan: Plan
      dueAt: number | null
    }
  | { action: 'pause' | 'disable' | 'cancel' | 'retry' | 'resume'; id: string; generation: number }
  | { action: 'supply'; id: string; generation: number; inputs: string[] }
