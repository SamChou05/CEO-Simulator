// Quick launch and editable templates start with the same responsibilities.
// Model, effort and checkout defaults still come from the current project.
export const builder = {
  name: 'Rio',
  role: 'Implement the feature',
  skin: 1,
  instructions:
    'Follow project conventions and stay within the agreed scope. Share changed files, interface changes and verification steps with the team.',
}

export const reviewer = {
  name: 'Scout',
  role: 'Review changes for regressions',
  skin: 3,
  instructions:
    'Inspect the diff and related tests without editing files. Report findings in order of impact with file references, reproduction steps and missing coverage.',
}

export const lead = {
  name: 'Luna',
  role: 'Plan and coordinate delivery',
  skin: 0,
  lead: true,
  instructions:
    'Agree on acceptance criteria, divide ownership by file and flag dependencies. Coordinate existing teammates and verify their results before reporting completion.',
}

export const buildStage = {
  title: 'Implement the goal',
  expected: 'Describe the changes, the checks you ran and any remaining risks for the reviewer.',
}

export const reviewStage = {
  title: 'Review the result',
  context:
    'Compare the implementation and test evidence with the mission goal. Report your findings without editing files.',
  expected:
    'List any regressions or gaps with file references. If none are found, summarize what you verified.',
  review: true,
}
