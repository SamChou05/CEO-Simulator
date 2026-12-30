import { privateText } from './files/private.mjs'

// Apply the same exclusions before local request recovery, preview and the
// provider boundary. Keep prose about credentials usable without accepting
// assignments or conversational disclosures of their values.
const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cs}\p{Bidi_Control}]|:\/\/|\bwww\./iu
const disclosure =
  /(?:\b|_)(?:pass[ _-]?(?:word|phrase)|(?:access[ _-]?|refresh[ _-]?|session[ _-]?|auth[ _-]?)?token|api[ _-]?key|(?:client[ _-]?)?secret|authorization|cookie)\b["'`]?\s*(?:[:=]|\bis\b)\s*\S/iu
export function blockedPaneText(text) {
  return unsafe.test(text) || disclosure.test(text) || privateText(text)
}

// After a move, the source pane can reveal a background tab. It must
// never become the target of a later focus or maximize. An intervening
// Add is no guarantee because every command can be unchecked separately.
export function keepsPaneTargets(commands, panes) {
  const moved = new Set()
  for (const command of commands) {
    if (command.type === 'move') moved.add(command.tab)
    if (command.type === 'focus' || command.type === 'maximize') {
      const target = panes.find((source) => source.pane === command.pane)
      if (!target || moved.has(target.tab)) return false
    }
  }
  return true
}
