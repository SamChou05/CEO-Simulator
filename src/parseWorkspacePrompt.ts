import { colors, paletteChoice, palettes } from './workspaceColors'
import type { Prefs } from './preferences'

import { navigation } from './workspaceAppearance'
const accents: Record<string, string> = {
  green: '#16834e',
  red: '#cf3535',
  pink: '#d83887',
  yellow: '#d5a019',
  cyan: '#0799b0',
  indigo: '#535bc8',
  purple: '#8844cf',
  gray: '#697287',
  grey: '#697287',
  mint: '#269d82',
  gold: '#b28a19',
}
const sizes = /\b(small(?:er)?|big(?:ger)?|large(?:r)?|huge|default|normal|increase|decrease|bump up|tiny)\b/
const hide =
  /\b(hide|hidden|remove|disable|off|no|without|turn off|close|collapse|lose|get rid of|don't show|do not show)\b/
const show = /\b(show|display|visible|enable|on|restore|bring back|open|expand|keep|add|with)\b/
const words = (text: string, name: string) => new RegExp('\\b' + name + '\\b', 'i').test(text)

// Parse only display preferences. Never dispatch commands or evaluate prompt contents.
export function workspacePrompt(raw: string, prefs: Prefs) {
  const patch: Partial<Prefs> = {}
  const skipped: string[] = []
  const labels = new Map<string, string>()
  function set<K extends keyof Prefs>(key: K, value: Prefs[K], label: string) {
    patch[key] = value
    labels.set(key, label)
  }
  let visibility: boolean | undefined
  const clauses = raw
    .trim()
    .replace(/[’]/g, "'")
    .replace(/\b(chat|code) and (chat|code)\b/gi, '$1 + $2')
    .replace(/\b(and|then|but)\b/gi, ',')
    .split(/[,.!;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  // “Only show Inbox and Tasks” establishes a new set of links. Keep
  // Settings and Quick search accessible even if all six links are hidden.
  if (
    /\b(?:only (?:show|keep)|(?:show|keep) only) (?:the )?(?:overview|inbox|tasks|messages|missions|activity link)\b/i.test(
      raw,
    )
  ) {
    set(
      'hiddenNav',
      navigation.map((label) => label.toLowerCase()),
      'Hidden links',
    )
  }
  for (const phrase of clauses) {
    const text = phrase
      .toLowerCase()
      .replace(/[-_]/g, ' ')
      .replace(/\bside bar\b/g, 'sidebar')
      .replace(/\bmake (?:it|the app) look like (?:a )?terminal\b/g, 'terminal style')
    if (/\b(don't|do not|never|don't want to|avoid|not)\b(?! show)/.test(text)) {
      skipped.push(phrase)
      visibility = undefined
      continue
    }
    let hit = false
    const match = (pattern: RegExp) => {
      if (!pattern.test(text)) return false
      hit = true
      return true
    }
    if (match(/\b(monospace(?:d)?|mono|serif|system font|default font|sans serif)\b/)) {
      set(
        'interfaceFont',
        /mono/.test(text)
          ? 'mono'
          : /system font/.test(text)
            ? 'system'
            : /default|sans serif/.test(text)
              ? 'default'
              : 'serif',
        'Interface font',
      )
    }
    if (
      /\b(corners|buttons|edges|controls|panels)\b/.test(text) &&
      match(/\b(square|sharp|flat|rounded|round|softer|default)\b/)
    )
      set(
        'corners',
        words(text, 'default') ? 'default' : /square|sharp|flat/.test(text) ? 'square' : 'round',
        'Corners',
      )
    if (match(/\b(terminal style|like a terminal|terminal look)\b/)) {
      set('interfaceFont', 'mono', 'Interface font')
      set('corners', 'square', 'Corners')
      set('theme', 'dark', 'Theme')
      set('room', 'plain', 'Office')
      set('density', 'compact', 'Spacing')
    }
    if (match(/\b(dark(?:er)?|light(?:er)?|system (?:theme|mode)|match (?:my |the )?system)\b/))
      set('theme', text.includes('dark') ? 'dark' : text.includes('light') ? 'light' : 'system', 'Theme')
    if (match(/\b(compact|dense|tight(?:er)?|cozy|comfortable|roomy|spacious|more space|less space)\b/))
      set('density', /compact|dense|tight|less space/.test(text) ? 'compact' : 'comfortable', 'Spacing')
    if (
      match(
        /\b(minimal(?:ist)?|simple|simpler|simplify|cleaner|declutter|less clutter|full (?:ui|interface|mode|workspace)|all tools)\b/,
      )
    )
      set('uiMode', /\bfull\b|all tools/.test(text) ? 'full' : 'simple', 'Interface')
    if (
      match(
        /\b(just (?:the )?chat|chat only|full (?:width |screen )?chat|fullscreen chat|maximi[zs]e chat|chat (?:focus|view|first)|like (?:the )?codex|main chat|chat in (?:the )?main (?:area|pane)|workspace view|full workspace)\b/,
      )
    ) {
      set('mainChat', !text.includes('workspace') && !hide.test(text), 'Full-width chat')
      if (/just (?:the )?chat|chat only|like (?:the )?codex/.test(text)) {
        set('threadSidebar', true, 'Threads sidebar')
        set('feed', false, 'Activity panel')
        set('uiMode', 'simple', 'Interface')
      }
    }
    if (
      match(
        /\b(plain|grid|daylight|evening|night|day|auto backdrop|no (?:office |room )?(?:art|background|backdrop))\b/,
      )
    )
      set(
        'room',
        /day/.test(text)
          ? 'day'
          : /night|evening/.test(text)
            ? 'night'
            : /auto/.test(text)
              ? 'auto'
              : 'plain',
        'Office',
      )
    for (const name of Object.keys(palettes) as (keyof typeof palettes)[]) {
      if (!words(text, name)) continue
      hit = true
      Object.assign(patch, paletteChoice({ ...prefs, ...patch }, name))
      labels.set('palette', 'Palette')
    }
    const hex = text.match(/#[a-f0-9]{6}\b/)?.[0]
    const hue = (Object.keys(colors) as (keyof typeof colors)[]).find((name) => words(text, name))
    const custom = hex ?? accents[Object.keys(accents).find((name) => words(text, name)) ?? '']
    if (custom || hue) {
      hit = true
      if (hue && !custom) {
        patch.color = hue
        patch.accentOverride = true
      }
      patch.customAccent = custom
      labels.set('accent', 'Accent')
    }
    if (
      !/default font(?! size)/.test(text) &&
      /\b(font|text|type|letters|code|chat|messages|writing)\b/.test(text) &&
      match(sizes)
    ) {
      const size = /tiny|small|decrease/.test(text)
        ? 'small'
        : /huge|extra large|larger/.test(text)
          ? 'larger'
          : /default|normal/.test(text)
            ? 'default'
            : 'large'
      const code = words(text, 'code'),
        chat = /\b(chat|messages)\b/.test(text)
      if (!code || chat) set('chatTextSize', size, 'Chat text')
      if (!chat || code) set('codeTextSize', size, 'Code text')
    }
    if (
      /\b(composer|prompt|message box|input|text box)\b/.test(text) &&
      match(/\b(top|bottom|cent(?:er|re)(?:ed)?|middle)\b/)
    )
      set(
        'composerPosition',
        words(text, 'top') ? 'top' : words(text, 'bottom') ? 'bottom' : 'center',
        'New thread prompt',
      )
    if (!words(text, 'sidebar') && /\b(chat|conversation|drawer)\b/.test(text) && match(/\b(left|right)\b/)) {
      set('chatSide', words(text, 'left') ? 'left' : 'right', 'Chat side')
      set('dock', true, 'Dock chat')
      set('mainChat', false, 'Full-width chat')
    }
    const side = /\b(sidebar|side panel|navigation pane)\b/.test(text)
    if (side && !hide.test(text) && match(/\b(left|right)\b/))
      set('sidebarSide', words(text, 'right') ? 'right' : 'left', 'Sidebar side')
    const width = text.replace(/#[a-f0-9]{6}\b/g, '').match(/\b(\d{3,4})(?:\s*px| pixels)?\b/)
    if ((side || /chat|drawer/.test(text)) && (width || /\b(wider?|narrow(?:er)?|slim)\b/.test(text))) {
      const number = width ? Number(width[1]) : /wide/.test(text) ? (side ? 310 : 600) : side ? 205 : 380
      if (number >= (side ? 200 : 360) && number <= (side ? 340 : 690)) {
        set(side ? 'sidebarWidth' : 'chatWidth', number, side ? 'Sidebar width' : 'Chat width')
        hit = true
      } else {
        skipped.push(phrase)
        continue
      }
    }
    if (/\b(agent|desk) labels?\b/.test(text) && match(/\b(roles?|tasks?|both|assignments?)\b/))
      set('labels', /both/.test(text) ? 'both' : /role/.test(text) ? 'role' : 'task', 'Agent labels')
    if (/\bthreads?\b/.test(text) && match(/\b(recent|newest|oldest|attention|priority)\b/))
      set(
        'threadOrder',
        words(text, 'oldest') ? 'oldest' : /priority|attention/.test(text) ? 'attention' : 'recent',
        'Thread order',
      )
    if (
      /\b(threads|projects)\b/.test(text) &&
      match(/\b(sidebar|switch|use|show|list|first|instead|view)\b/)
    ) {
      set(
        'threadSidebar',
        /threads/.test(text) && !/^.*projects.*instead of threads/.test(text),
        'Threads sidebar',
      )
    }
    const visible = hide.test(text)
      ? false
      : show.test(text)
        ? true
        : /^(?:the )?(?:sidebar|activity|feed|motion|animations|messages|missions|inbox|tasks|overview|activity panel)$/.test(
              text,
            )
          ? visibility
          : undefined
    let used = false
    if (visible !== undefined) {
      const toggle = (key: 'sidebar' | 'feed' | 'motion' | 'composerTools' | 'dock', title: string) => {
        used = true
        hit = true
        set(key, visible, title)
      }
      const feed =
        /\b(activity|feed|activity panel|right panel)\b/.test(text) &&
        !/\b(link|nav|navigation|tab|shortcut)\b/.test(text)
      if (feed) toggle('feed', 'Activity panel')
      if (side && !feed && !/\b(in|from) (?:my |the )?sidebar\b/.test(text)) toggle('sidebar', 'Sidebar')
      if (/\b(animation[s]?|motion|animate)\b/.test(text)) toggle('motion', 'Motion')
      if (
        /\b(composer tools|first actions|quick start|onboarding|guidance|guide|composer actions|setup tools)\b/.test(
          text,
        )
      )
        toggle('composerTools', 'Composer actions')
      if (words(text, 'dock')) toggle('dock', 'Dock chat')
      for (const label of navigation) {
        const id = label.toLowerCase()
        if (
          /labels?/.test(text) ||
          !words(text, id) ||
          (id === 'activity' && feed) ||
          (id === 'messages' && sizes.test(text))
        )
          continue
        used = true
        hit = true
        const hidden = new Set(patch.hiddenNav ?? prefs.hiddenNav)
        if (visible) hidden.delete(id)
        else hidden.add(id)
        set('hiddenNav', [...hidden], 'Hidden links')
      }
    }
    visibility = used ? visible : undefined
    if (match(/\b(reduce(?:d)? motion|stop animations)\b/)) set('motion', false, 'Motion')
    if (match(/\b(dock|docked) (?:the )?(chat|conversation)s?\b/) && visible !== false) {
      set('dock', true, 'Dock chat')
      set('mainChat', false, 'Full-width chat')
    }
    if (match(/\b(undock|float) (?:the )?(chat|conversation)s?\b/)) {
      set('dock', false, 'Dock chat')
      set('mainChat', false, 'Full-width chat')
    }
    if (match(/\b(start|open|launch) (?:up )?(?:in |on |to |with )?(office|map|list|overview|inbox)\b/))
      set('start', text.match(/\b(office|map|list|overview|inbox)\b/)![1] as Prefs['start'], 'Startup')
    if (!hit) skipped.push(phrase)
  }
  const after = { ...prefs, ...patch }
  const rows = Array.from(labels, ([key, title]) => {
    const display = (source: Prefs) => {
      let value = key === 'accent' ? (source.customAccent ?? source.color) : source[key as keyof Prefs]
      if (key === 'sidebar' && value === undefined) value = true
      if (Array.isArray(value)) return value.join(', ') || 'None'
      if (typeof value === 'boolean') return value ? 'On' : 'Off'
      if (typeof value === 'number') return value + 'px'
      return String(value ?? 'Auto')
    }
    return { key, title, before: display(prefs), after: display(after) }
  })
  return { patch, rows, skipped }
}
