export const navigation = ['Overview', 'Inbox', 'Tasks', 'Messages', 'Activity', 'Missions'] as const
export const validNavigation = (items: unknown): items is string[] =>
  Array.isArray(items) &&
  items.length <= navigation.length &&
  items.every((item) => navigation.some((label) => label.toLowerCase() === item))

export const interfaceFonts = ['default', 'system', 'mono', 'serif'] as const
export const corners = ['default', 'square', 'round'] as const
