import { claudeUsage } from './usage.mjs'

// Keep child output out of errors, including JSON.parse diagnostics and stderr.
const messages = {
  INVALID_INPUT:
    'Provide an absolute executable, private home, checkout directory and a nonempty UTF-8 prompt.',
  UNSUPPORTED: 'This Claude Code prototype supports only a single text turn with tools disabled.',
  BUSY: 'This Claude Code conversation already has an active turn.',
  SESSION_MISMATCH: 'Claude Code did not match the expected conversation or checkout.',
  PERMISSION: 'Claude Code requested a tool or permission this adapter cannot grant.',
  UNAVAILABLE: 'The Claude Code process could not start. Check the configured executable.',
  CLI_ERROR: 'Claude Code did not finish the requested turn. Check the CLI separately before retrying.',
  INVALID_STREAM: 'Claude Code did not return one complete, recognized result.',
  OUTPUT_LIMIT: 'Claude Code exceeded a local output limit.',
  INTERRUPTED: 'The local Claude Code turn was interrupted. Remote completion is unknown.',
  TIMEOUT: 'Claude Code exceeded the local time limit. Remote completion is unknown.',
}

export class ClaudeError extends Error {
  constructor(code) {
    super(messages[code])
    this.name = 'ClaudeError'
    this.code = code
  }
}

export function isClaudeModel(model) {
  return typeof model === 'string' && /^claude-[a-z0-9][a-z0-9.-]{0,99}(?:\[1m\])?$/.test(model)
}

const limit = 256 * 1024

function resultEvidence(row, rootModels) {
  const { usage, total_cost_usd: cost } = row
  return {
    sessionId: row.session_id,
    text: row.result,
    ...claudeUsage(usage, rootModels),
    // Restored spend can be included on resume. Never sum these as per-turn charges.
    estimatedSessionCostUsd: Number.isFinite(cost) && cost >= 0 ? cost : null,
  }
}

function empty(value) {
  return Array.isArray(value) && value.length === 0
}

// Safe mode starts at 2.1.169. Require the full bare-mode restrictions
// introduced in 2.1.286 for an API key. Always use a trusted executable.
export function supportsSafeMode(version, bare = false) {
  if (typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) return false
  const [major, minor, patch] = version.split('.').map(Number)
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= (bare ? 286 : 169))))
}

// One --print invocation owns one init and one terminal result. Intermediate
// assistant text can repeat the result and carry private reasoning. Never relay it.
export function resultStream(sessionId, cwd, bare = false) {
  const rootModels = new Set()
  let initialized = false
  let result
  let bytes = 0
  let lines = 0
  let used = 0
  const buffer = Buffer.allocUnsafe(limit)
  const decoder = new TextDecoder('utf-8', { fatal: true })

  function line() {
    if (++lines > 1024) throw new ClaudeError('OUTPUT_LIMIT')
    const text = decoder.decode(buffer.subarray(0, used))
    used = 0
    if (!text.trim()) return
    const row = JSON.parse(text)
    if (!row || typeof row.type !== 'string' || result) throw new ClaudeError('INVALID_STREAM')
    if ('session_id' in row && row.session_id !== sessionId) throw new ClaudeError('SESSION_MISMATCH')
    if (row.type === 'control_request' || (row.type === 'system' && row.subtype === 'permission_denied'))
      throw new ClaudeError('PERMISSION')
    if (row.type === 'system' && row.subtype === 'init') {
      if (initialized) throw new ClaudeError('INVALID_STREAM')
      if (row.session_id !== sessionId || row.cwd !== cwd) throw new ClaudeError('SESSION_MISMATCH')
      if (bare && row.apiKeySource !== 'ANTHROPIC_API_KEY') throw new ClaudeError('SESSION_MISMATCH')
      if (!supportsSafeMode(row.claude_code_version, bare)) throw new ClaudeError('UNSUPPORTED')
      if (row.permissionMode !== 'default' || !empty(row.tools) || !empty(row.mcp_servers))
        throw new ClaudeError('PERMISSION')
      initialized = true
      return
    }
    if (row.type === 'assistant') {
      if (row.error) throw new ClaudeError('CLI_ERROR')
      // Adapted from T3 Code's ClaudeAdapterV2 (see NOTICE.md). Ignore
      // synthetic notices, side chains and replayed assistant messages.
      const model = row.message?.model
      if (
        row.session_id === sessionId &&
        row.parent_tool_use_id === null &&
        !row.isReplay &&
        isClaudeModel(model)
      )
        rootModels.add(model)
      const content = row.message?.content
      if (!initialized || !Array.isArray(content)) throw new ClaudeError('INVALID_STREAM')
      if (content.some((part) => !['text', 'thinking', 'redacted_thinking'].includes(part?.type)))
        throw new ClaudeError('UNSUPPORTED')
      return
    }
    if (row.type === 'rate_limit_event') return
    if (row.type === 'system' && row.subtype === 'status') {
      if (row.permissionMode != null && row.permissionMode !== 'default') throw new ClaudeError('PERMISSION')
      return
    }
    if (row.type !== 'result') throw new ClaudeError('UNSUPPORTED')
    if (row.subtype !== 'success' || row.is_error === true) throw new ClaudeError('CLI_ERROR')
    if (
      !initialized ||
      row.session_id !== sessionId ||
      row.is_error !== false ||
      typeof row.result !== 'string'
    )
      throw new ClaudeError('INVALID_STREAM')
    if (row.deferred_tool_use || !empty(row.permission_denials)) throw new ClaudeError('PERMISSION')
    if (row.stop_reason !== 'end_turn' || row.num_turns !== 1 || !row.result.trim())
      throw new ClaudeError('UNSUPPORTED')
    result = resultEvidence(row, rootModels)
  }

  return {
    push(chunk) {
      bytes += chunk.length
      if (bytes > 2 * 1024 * 1024) throw new ClaudeError('OUTPUT_LIMIT')
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start)
        const end = newline < 0 ? chunk.length : newline
        if (used + end - start > limit) throw new ClaudeError('OUTPUT_LIMIT')
        used += chunk.copy(buffer, used, start, end)
        if (newline >= 0) line()
        start = end + 1
      }
    },
    finish() {
      if (used) line()
      if (!result) throw new ClaudeError('INVALID_STREAM')
      return result
    },
  }
}
