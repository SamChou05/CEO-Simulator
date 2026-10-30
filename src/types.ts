export type Status =
  'queued' | 'working' | 'waiting' | 'blocked' | 'completed' | 'interrupted' | 'failed' | 'cancelled' | 'idle'
export type TurnSettings = { model?: string; effort?: string }
export type WorkerGoal = import('../server/worker-goals.mjs').WorkerGoal
export type Worker = {
  imported?: boolean
  specialistFor?: { task: string; proposal: string; stage: string }
  accountId?: string
  provider?: Account['provider']
  textAssignmentHold?: 'new-worker' | 'unverified'
  forkPoint?: { worker: string; turn: string; item: string; digest: string; at: number }
  profileRevision?: number
  missionVersion?: string
  threadAccountMismatch?: true
  scheduleVersion?: string
  receiveDelegation?: boolean
  queuePaused?: boolean
  /** Snapshot of pending work. The next delivery can still be held by dispatch checks. */
  resumeQueue?: { tasks: string[]; messages: string[]; deferred: string[]; next?: string[] }
  queueRevision?: number
  goal?: WorkerGoal
  nextSettings?: TurnSettings
  effortHold?: string
  id: string
  name: string
  role: string
  skin: number
  model?: string
  effort?: string
  instructions?: string
  cwd?: string
  branch?: string
  lead?: boolean
  archived?: boolean
  codex?: string
  managedDelegation?: boolean
  chat: {
    planningReply?: boolean
    completedReply?: boolean
    role: string
    text: string
    id: string
    at: number
  }[]
  run?: {
    activity?: {
      kind: 'command' | 'file' | 'tool' | 'search' | 'message' | 'lookup'
      count: number
      since: number
    }[]
    key?: string
    planning?: boolean
    delivery?: string
    goal?: WorkerGoal
    planningMessage?: string
    deliveries?: string[]
    settings?: TurnSettings
    turn?: string
    task?: string
    stop?: string
    stopIssue?: string
    checkingStop?: boolean
    reservingQuestion?: boolean
    checking?: boolean
    finishing?: boolean
  }
  pos?: { x: number; y: number }
}
export type Revision = {
  branch?: string
  revision?: string
  dirty?: boolean
  error?: string
}
export type GitHubRef = { repo: string; kind: 'issue' | 'pr'; number: number }
export type DecisionRef = { id: string; revision: number }
export type MoveNote = {
  holdForBrief?: true
  confirmedBrief?: { revision: number; decisions: DecisionRef[] }
  atMove?: { revision: number; decisions: DecisionRef[] }
  previewMatched?: true
  omitResults?: string[]
  skipDeferred?: true
  onlyDeferred?: string[]
  evidence?: import('../server/move-evidence.mjs').MoveEvidence[]
  attempt: string
  worker: string
  completed?: string
  remaining?: string
  caution?: string
}
export type BriefReceipt = { revision: number; decisions: DecisionRef[] }
export type ResultBrief = {
  worker: string
  intent: string
  atReview: BriefReceipt
  confirmedBrief?: BriefReceipt
}
export type ResultFilter = {
  worker: string
  intent: string
  skipDeferred?: true
  onlyDeferred?: string[]
}
export type TokenBreakdown = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
}
export type Attempt = {
  planning?: boolean
  recovery?: { task: string; thread: string; version: string; revision?: string; moveSubmission?: string }
  provider?: Account['provider']
  resultBrief?: ResultBrief
  resultFilter?: ResultFilter
  moveNote?: MoveNote
  accountId?: string
  recoveredAt?: number
  recoveredItem?: string
  meter?: {
    tokens?: number
    breakdown?: TokenBreakdown
    partial?: boolean
    elapsedMs?: number
    timePartial?: boolean
  }
  brief?: BriefReceipt
  goal?: WorkerGoal
  deferred?: string[]
  deferredAuthors?: { message: string; from: string; name: string }[]
  skippedDeferred?: number
  checkRunId?: string
  deliveries?: string[]
  decisionRefs?: DecisionRef[]
  settings?: TurnSettings
  id: string
  worker: string
  cwd: string
  turn?: string
  startedAt: number
  endedAt?: number
  status: string
  before?: Revision
  after?: Revision
  shared: boolean
  concurrent?: boolean
  reason?: string
  moveCommit?: { attempt: string; revision: string; base: string; branch: string }
  verified?: { task: string; revision: string }[]
  inputReports?: { id: string; task: string; worker: string; attempt: string; truncated: boolean }[]
  delegatedReports?: { task: string; worker: string; attempt: string }[]
}
export type MissionProposal = {
  specialist?: { stage: string; name: string; role: string; instructions: string; reason: string }
  message?: string
  id: string
  at: number
  attempt: string
  worker: string
  goal: string
  steps: import('./missions/plan').Step[]
  mission?: string
  declinedAt?: number
}
export type TaskEvidence = import('../server/evidence.mjs').TaskEvidence
export type ResultSource = {
  project: string
  task: string
  worker: string
  attempt: string
  version: string
  digest: string
  start: number
  end: number
}
export type Delegation =
  | { mode: 'project' | 'existing' | 'off'; limit?: number }
  | { mode: 'shortlist'; recipients: string[]; limit?: number }
export type Task = {
  resumeQueueVersion?: string
  pendingReplyVersion?: string
  resultBrief?: ResultBrief
  resultFilter?: ResultFilter
  moveCommit?: NonNullable<Attempt['moveCommit']> & { worker: string; files: string[]; count: number }
  moveNote?: MoveNote
  continuation?: string
  delegation?: Delegation
  delegatedByLead?: boolean
  delegationOrigin?: { from: string; to: string; reassigned?: boolean }
  handoff?: { source: ResultSource; to: string; at: number; intent: string; hash: string }
  evidence?: TaskEvidence | null
  planOnly?: boolean
  proposal?: MissionProposal
  assignmentVersion?: string
  checkAfterDelegation?: boolean
  checkWaitingForReports?: boolean
  requireCheck?: boolean
  checkGeneration?: string
  checkRuns?: import('./checks/types').CheckRun[]
  checkReason?: string
  github?: GitHubRef | null
  id: string
  title: string
  worker: string
  context: string
  expected: string
  files?: string
  status: Status
  at: number
  deps: string[]
  codeDeps?: string[]
  decisionRefs?: DecisionRef[]
  delegatedWait?: { task: string; worker: string }
  waitReason?: string
  attempts?: Attempt[]
  result?: string
  parent?: string
  review?: boolean
}
export type Issue = {
  peerReply?: { id: string; decision: string | null }
  other?: string
  answerVersion?: string
  recoveredReview?: string
  cancelledPrerequisites?: string[]
  cancellationReceipt?: {
    at: number
    task: string
    title: string
    entries: { id: string; title: string; code: boolean }[]
  }
  requestActor?: { project: string; name: string; role: string; checkout: string }
  turn?: string
  stopRevision?: number
  stop?: {
    kind: string
    move?: string
    questions: string[]
    active?: boolean
    attempt?: string
    turn?: string
    thread?: string
    reviewBrief?: true
  }
  proposalId?: string
  deliveries?: string[]
  id: string
  worker: string
  task?: string
  title: string
  reason?: string
  kind: string
  at: number
  closed?: string
  result?: string
  reviewChanges?: DecisionRef[]
  revisionReceipt?: {
    at: number
    expected: string
    attempt?: string
    turn?: string
  }
  acceptance?: {
    at: number
    attempt?: string
    revision?: string
    decisions: {
      id: string
      pinnedRevision: number
      currentRevision?: number
      reason: 'current' | 'revised' | 'withdrawn' | 'missing'
    }[]
  }
  recommendation?: string
  questions?: {
    id: string
    header: string
    question: string
    options?: { label: string; description: string }[]
  }[]
  message?: string
}
export type Message = {
  missionQuestion?: string
  noteSource?: {
    project: string
    note: string
    at: number
    revision: number
    decision: boolean
    start: number
    end: number
  }
  updateId?: string
  /** Read-only assignment reservation derived from a pending handoff. */
  reservedFor?: string
  deliveryHold?: 'cancelled' | 'ambiguous'
  canWithdraw?: boolean
  withdrawalVersion?: string
  /** Assignment that will receive this reply, distinct from the sender's task. */
  resume?: string
  resumeVersion?: string
  withdrawnAt?: number
  defer?: boolean
  id: string
  from?: string
  to: string
  at: number
  text: string
  kind: string
  files?: string
  remaining?: string
  state: 'sent' | 'received' | 'acted'
  result?: string
  receivedAt?: number
  actedAt?: number
  failed?: boolean
  task?: string
  replyTo?: string
  attempt?: string
  dismissed?: boolean
  dismissReason?: string
  createdByUser?: boolean
  actedByUser?: boolean
  attempts?: Attempt[]
}
export type GuidanceSource = { id: string; revision: number; at: number }
export type Note = {
  suggestedGuidance?: string
  guidanceSource?: GuidanceSource
  sourceAt?: number
  sourceRole?: string
  sourceDigest?: string
  id: string
  worker?: string
  text: string
  at: number
  source?: string
  decision?: boolean
  revision?: number
  withdrawn?: boolean
  updatedAt?: number
  history?: { revision: number; text: string; at: number; guidanceSource?: GuidanceSource }[]
  issue?: string
  sources?: { worker: string; issue: string; source: string }[]
}
export type Log = {
  lookupOwner?: { task: string; attempt: string; turn: string; accountId: string }
  lookup?: {
    project: string
    entries: {
      id: string
      at: number
      revision: number
      kind: 'decision' | 'finding'
      truncated: boolean
      range?: { start: number; end: number }
    }[]
  }
  startedAttempt?: string
  usage?: { action: 'hold' | 'usageLimits' | 'usageRenew' | 'usageMissionIncrease'; root?: string }
  id: string
  worker?: string
  kind: string
  text: string
  at: number
  ref?: string
  detail?: string
}
export type Project = {
  /** Last agent granted a slot under the workspace limit, for live queue previews. */
  dispatchAfter?: string
  /** Local to the browser when its update stream is interrupted. */
  activityStale?: boolean
  storageHold?: { id: string; since: number }
  missionSchedules?: import('../server/missions/schedules.mjs').MissionSchedule[]
  id: string
  name: string
  cwd?: string
  branch: string
  demo?: boolean
  workers: Worker[]
  tasks: Task[]
  messages: Message[]
  issues: Issue[]
  events: Log[]
  notes: Note[]
  brief: { goals: string; constraints: string; conventions: string }
  briefRevision?: number
  briefUpdatedAt?: number
  briefHistory?: { revision: number; at?: number; brief: Project['brief'] }[]
  paused?: boolean
  queueRevision?: number
  workerLimit?: number
  accountRecommendations?: {
    revision: number
    order: Pick<Account, 'id' | 'name'>[]
    rolePreferences?: { lead?: string; worker?: string }
  }
  effortPolicy?: 'off' | 'medium' | 'high'
  leadModel?: string
  workerModel?: string
  model?: string
  effort?: string
  isolated?: boolean
  defaultReview?: boolean
}
export type WorkspaceCapacity = {
  limit: number
  revision: number
  occupied: number
  connecting: number
}
export type Account = {
  accountChanged?: boolean
  loginReview?: string
  id: string
  name: string
  provider: 'codex' | 'claude'
  online: boolean
  signedIn: boolean
  models?: Snapshot['models']
  defaultModel?: string
}
export type Snapshot = {
  loginReviewError?: string
  accountChanged?: boolean
  loginReview?: string
  accounts?: Account[]
  workspaceCapacity?: WorkspaceCapacity
  online: boolean
  signedIn?: boolean
  error?: string
  models?: { id: string; name: string; efforts?: string[]; defaultEffort?: string }[]
  defaultModel?: string
  projects: Project[]
}
export type Panel = {
  lookupEvent?: Pick<Log, 'id' | 'at' | 'worker'> & { project: string }
  decisionPin?: DecisionRef & { project: string }
  compareMove?: { project: string; worker: string; owner: string; assignment: string; revision: number }
  importThread?: { id: string; cwd: string; accountId?: string }
  replyFork?: {
    project: string
    worker: string
    codex: string
    cwd: string
    branch?: string
    name: string
    item: string
    text: string
    at: number
  }
  forkOrigin?: Worker['forkPoint']
  scheduleRevision?: number
  focusComposer?: boolean
  proposal?: { task: string; id: string }
  previewCheck?: { key: string; current: () => boolean; created: (id: string) => void }
  terminalCheckout?: { root: string; cwd: string }
  terminalLocation?: {
    target: string
    branch: string
    checkoutId: string
    location: import('./files/location').FileLocation
  }
  diffLocation?: {
    target: string
    branch: string
    checkoutId: string
    path: string
    location?: import('./files/location').FileLocation
    matches?: (source: import('./files/excerpts').Preview) => boolean
  }
  threadTask?: { goal: string; key: string; target: string }
  fileEvidence?: import('./files/provenance').FileEvidence
  github?: GitHubRef
  onWorkerCreated?: (id: string) => void
  returnToMove?: true
  kind: string
  id?: string
  worker?: string
  source?: string
  startedEvent?: Pick<Log, 'id' | 'at'> & { project: string }
  expectedRun?: { turn: string; accountId: string }
  expectedParentAttempt?: string
  tab?: string
  target?: string
  task?: string
  file?: string
  contextDraft?: string
  evidenceKind?: TaskEvidence['kind']
  replySource?: import('../server/evidence.mjs').ReplySource
  reviewDraft?: {
    title: string
    context: string
    files: string
    expected: string
    key: string
    created?: () => void
  }
}
export type Action = (type: string, data?: Record<string, unknown>) => Promise<any>
export type DetailProps = {
  refreshSnapshot?: (accept: (snapshot: Snapshot) => boolean) => Promise<boolean>
  activityHistory?: Log[]
  activeMission?: { name: string; participants: ReadonlySet<string> }
  peerAnswered?: (issue: Issue, reply: string, mode: 'reply' | 'decision') => void
  mapLink?: { open: () => void; clearMission: boolean }
  openNoteLink?: (projectId: string, kind: 'brief' | 'message', id: string) => void
  openProjectTask?: (projectId: string, taskId: string) => void
  retire?: () => void
  foreground?: boolean
  parentPanel?: Panel
  p: Project
  snapshot?: Snapshot
  panel: Panel
  open: (panel: Panel) => void
  close: () => void
  act: Action
}
export type ChangedFile = {
  path: string
  oldPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict'
  staged: boolean
  unstaged: boolean
  additions: number
  deletions: number
  binary?: boolean
}
