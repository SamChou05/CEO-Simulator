import { optionalTools, type AgentModules } from '../../server/agent-modules.mjs'

export function ModuleSummary({ modules }: { modules?: AgentModules }) {
  if (!modules) return null
  return (
    <div className="rd-stack rd-tight">
      <strong>
        Codex ·{' '}
        {modules.sandbox === 'no-checkout'
          ? 'No checkout'
          : modules.sandbox === 'read-only'
            ? 'Read-only'
            : 'Workspace write'}
      </strong>
      <p className="rd-muted">
        Optional tools ·{' '}
        {modules.tools
          .map((tool) =>
            tool === 'web_search' ? 'Hosted web search' : optionalTools[tool as keyof typeof optionalTools],
          )
          .join(' · ') || 'None'}
      </p>
      {modules.skills.map((skill) => (
        <div key={skill.name}>
          <strong>
            {skill.name} · v{skill.version}
          </strong>
          <p className="rd-copy">{skill.instructions}</p>
        </div>
      ))}
    </div>
  )
}
