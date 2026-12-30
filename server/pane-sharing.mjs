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
