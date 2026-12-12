import { validateMissionSource } from '../../server/github/mission-source.mjs'
import { githubRef } from '../../server/github/ref.mjs'
import { eligibleResult } from '../details/resultHandoff'
import type { Task } from '../types'
import { uniqueById } from './missionChoices'
import { stageHistory, stageStatus, stageWait } from './missionReportDetails'
import { decisionNotice, stageLimit, type Mission, type MissionProject } from './plan'

type Assignment = Task & { mission?: string; step?: string }
type Stage = {
  number: number
  status: string
  agent?: number
  name?: string
  wait?: string
  history: string[]
  result?: string
}
export type MissionReportData = {
  started?: string
  decisions?: string
  demo: boolean
  github?: string
  stages: Stage[]
  signature: string
}

function sourceLink(run: Mission, assignments: (Assignment | undefined)[]) {
  try {
    const source = validateMissionSource(run.source, run.steps)
    if (!source) return
    const index = run.steps.findIndex((s) => s.id === source.stepId)
    const ref = githubRef(assignments[index]?.github)
    const { repo, kind, number } = source.github
    if (!ref || ref.repo.toLowerCase() !== repo.toLowerCase() || ref.kind !== kind || ref.number !== number)
      return
    const path = kind === 'pr' ? 'pull' : 'issues'
    const label = kind === 'pr' ? 'pull request' : 'issue'
    return (
      '[GitHub ' +
      label +
      ' #' +
      number +
      ' · stage ' +
      (index + 1) +
      '](https://github.com/' +
      repo +
      '/' +
      path +
      '/' +
      number +
      ')'
    )
  } catch {
    // Only matching validated references can supply a URL. Never extract one from a prompt.
    return
  }
}

function stageAssignments(p: MissionProject, run: Mission) {
  const tasks = new Map(uniqueById<Assignment>(p.tasks).map((t) => [t.id, t]))
  const steps = new Set(uniqueById(run.steps))
  const claims = new Map<string, number>()
  for (const m of p.missions ?? []) {
    if (!Array.isArray(m?.steps)) continue
    for (const s of m.steps) if (s?.task) claims.set(s.task, (claims.get(s.task) ?? 0) + 1)
  }
  return run.steps.map((step) => {
    const t = tasks.get(step?.task)
    if (
      t &&
      steps.has(step) &&
      claims.get(t.id) === 1 &&
      t.mission === run.id &&
      t.step === step.id &&
      t.parent == null &&
      !t.planOnly &&
      !t.proposal
    )
      return t
  })
}

function displayName(value?: string) {
  // Names are optional free text. Leave an alias in place for paths, handles,
  // controls, very long strings and Markdown syntax, even with names enabled.
  if (typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ’'-]{0,47}$/u.test(value))
    return value.trim()
}

function resultForReview(p: MissionProject, task: Task) {
  if (!Array.isArray(task.attempts) || !task.attempts.every(Boolean)) return
  const attempt = eligibleResult(p, task)
  if (!attempt) return
  const receipts = p.issues.filter(
    (i) => i.kind === 'review' && i.task === task.id && (!i.closed || i.acceptance?.attempt === attempt.id),
  )
  if (task.review || receipts.length) {
    const [receipt] = receipts
    if (
      receipts.length !== 1 ||
      receipt.worker !== task.worker ||
      receipt.closed !== 'Accept result' ||
      (receipt.result !== undefined && receipt.result !== task.result) ||
      (receipt.acceptance?.revision !== undefined && receipt.acceptance.revision !== attempt.after?.revision)
    )
      return
  }
  return task.result
}

export function buildMissionReport(
  p: MissionProject,
  missionId: string,
  offline = false,
): MissionReportData | undefined {
  const run = uniqueById(p.missions ?? []).find((r) => r.id === missionId)
  if (!run || !Array.isArray(run.steps) || !run.steps.length || run.steps.length > stageLimit) return
  if (![p.tasks, p.workers, p.messages, p.issues].every((rows) => Array.isArray(rows) && rows.every(Boolean)))
    return
  const assignments = stageAssignments(p, run)
  const numbers = new Map<string, number>()
  assignments.forEach((t, i) => {
    if (t) numbers.set(t.id, i + 1)
  })
  const owners = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const aliases = new Map<string, number>()
  const identities: unknown[] = []
  const stages = assignments.map((t, index): Stage => {
    const number = index + 1
    if (!t) return { number, status: 'Unavailable', history: [] }
    const owner = owners.get(t.worker)
    if (owner && !aliases.has(owner.id)) aliases.set(owner.id, aliases.size + 1)
    const last = Array.isArray(t.attempts) ? t.attempts.at(-1) : undefined
    identities.push([t.id, t.step, t.worker, t.assignmentVersion, last?.id, last?.turn])
    return {
      number,
      status: stageStatus(t),
      agent: aliases.get(t.worker),
      name: displayName(owner?.name),
      wait: stageWait(p, t, owner, offline, numbers),
      history: stageHistory(t),
      result: resultForReview(p, t),
    }
  })
  const github = !p.demo ? sourceLink(run, assignments) : undefined
  const started = timestamp(run.at)
  const decisions = decisionNotice(run)
  // Compare potentially long responses by immutable string value. Neither the
  // internal identities nor unselected result text are part of the Markdown.
  const summary = stages.map(({ result, ...row }) => row)
  const signature = JSON.stringify([p.id, run.id, run.at, !!p.demo, identities, github, decisions, summary])
  return { started, demo: !!p.demo, github, decisions, stages, signature }
}

export const sameReport = (a: MissionReportData, b: MissionReportData) =>
  a.signature === b.signature && a.stages.every((s, i) => s.result === b.stages[i]?.result)

export type Excerpt = { stage: number; start: number; end: number }
export const excerptLimit = 4
export const excerptLength = 600
export const reviewLimit = 32_768
export function reviewText(text: string) {
  // Align indices with the LF-normalized textarea. Mark hidden formatting
  // characters visibly, including bidirectional overrides and broken UTF-16.
  const split = text.length > reviewLimit && /[\ud800-\udbff]/.test(text[reviewLimit - 1])
  return text
    .slice(0, split ? reviewLimit - 1 : reviewLimit)
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, (c) => ('\n\t\u200c\u200d'.includes(c) ? c : '�'))
}

export function selection(text: string, start: number, end: number) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > text.length ||
    start >= end ||
    end - start > excerptLength
  )
    return
  const value = text.slice(start, end)
  if (value.trim() && !/[\ud800-\udfff]/u.test(value)) return value
}

function timestamp(value?: number) {
  if (value && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15)
    return new Date(value)
      .toISOString()
      .replace('T', ' ')
      .replace(/\.\d{3}Z$/, ' UTC')
}

function quote(stage: number, value: string) {
  // A longer fence keeps Markdown, raw HTML and auto-links in an inert code block.
  const longest = Math.max(2, ...(value.match(/~+/g) ?? []).map((s) => s.length))
  const fence = '~'.repeat(longest + 1)
  return ['', '### Stage ' + stage, '', fence, value, fence]
}

export type ReportOptions = { captured?: number; names?: boolean; github?: boolean; excerpts?: Excerpt[] }
export function reportMarkdown(report: MissionReportData, options: ReportOptions = {}) {
  const { stages, started, demo, github } = report
  const count = (state: string) => stages.filter((s) => s.status === state).length
  const totals = [
    count('Completed') + ' of ' + stages.length + ' complete',
    count('Cancelled') && count('Cancelled') + ' cancelled',
    count('Unavailable') && count('Unavailable') + ' unavailable',
  ]
  const lines = [
    demo ? '# Relay demo mission summary' : '# Relay mission summary',
    '',
    totals.filter(Boolean).join(' · '),
  ]
  const captured = timestamp(options.captured)
  if (started || captured || report.decisions || (options.github && github)) lines.push('')
  if (started) lines.push('- Started ' + started)
  if (captured) lines.push('- Snapshot ' + captured)
  if (report.decisions) lines.push('- ' + report.decisions)
  if (options.github && github) lines.push('- ' + github)
  const excerpts = options.excerpts ?? []
  if (excerpts.length > excerptLimit || new Set(excerpts.map((e) => e.stage)).size !== excerpts.length)
    throw new Error('Choose one passage per stage, up to four stages.')
  for (const s of stages) {
    const name = options.names && s.name ? ' (' + s.name + ')' : ''
    lines.push(
      '',
      '## Stage ' + s.number + ' · ' + s.status,
      '',
      '- Owner · ' + (s.agent ? 'Agent ' + s.agent + name : 'Unavailable'),
    )
    if (s.wait) lines.push('- ' + s.wait)
    for (const line of s.history) lines.push('- ' + line)
  }
  // Preserve the selection order so a newly included passage is visible at
  // the end of the preview, even on a long mission with many stages.
  let quoted = false
  for (const { stage, start, end } of excerpts) {
    const row = stages.find((s) => s.number === stage)
    const text = row?.result && selection(reviewText(row.result), start, end)
    if (!text) continue
    if (!quoted) lines.push('', '## Selected result excerpts')
    lines.push(...quote(stage, text))
    quoted = true
  }
  return lines.join('\n') + '\n'
}
