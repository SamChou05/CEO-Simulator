import { validSkill, type AgentSkill } from '../../server/agent-modules.mjs'

export const builtInSkills: AgentSkill[] = [
  {
    name: 'Security',
    version: 1,
    instructions:
      'Check input validation, access controls and exposure of sensitive data. Trace each risk to an entry point and recommend a regression test.',
  },
  {
    name: 'Performance',
    version: 1,
    instructions:
      'Check for repeated work and costly operations on large inputs. Distinguish measured timings from estimates and explain how to reproduce any slowdown.',
  },
  {
    name: 'Accessibility',
    version: 1,
    instructions:
      'Check keyboard navigation, focus order and screen reader labels. Report the affected control, reproduction steps and expected behavior.',
  },
]

export const skillKey = (skill: AgentSkill) => skill.name.toLowerCase()
export const sameSkill = (a: AgentSkill, b: AgentSkill) =>
  skillKey(a) === skillKey(b) && a.version === b.version && a.instructions === b.instructions

export function readSkills(raw: string): AgentSkill[] {
  const list = JSON.parse(raw || '[]')
  if (!Array.isArray(list) || !list.every(validSkill))
    throw new Error('This browser’s skill library is unreadable.')
  return list
}

// Re-read under the browser lock before appending. A definition imported
// from a file is a private snapshot until explicitly saved to this library.
export function addVersion(list: AgentSkill[], name: string, instructions: string, previous?: AgentSkill) {
  const matching = [...builtInSkills, ...list].filter((s) => skillKey(s) === name.trim().toLowerCase())
  if (previous) {
    if (!matching.some((s) => sameSkill(s, previous)) || matching.some((s) => s.version > previous.version))
      throw new Error('This skill has a newer version. Reopen it before saving.')
  } else if (matching.length)
    throw new Error('This name is in use. Choose the existing skill to add a version.')
  const skill = {
    name: name.trim(),
    version: (previous?.version ?? 0) + 1,
    instructions: instructions.trim(),
  }
  if (!validSkill(skill)) throw new Error('Use a short name and 1 to 8,000 characters of instructions.')
  return skill
}
