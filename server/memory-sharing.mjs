// A free-form name detector cannot distinguish a client from an unfamiliar
// word. Keep the first sharing vocabulary to general formatting and workflow
// language. Never interpolate the original item or its provenance.
const generalWords = new Set(
  `
a about above accomplishments achievements action actions active add after against ahead all also
always an and any are as ask assign assume assuming at attach available be before begin below
blocker blockers both bottom brief briefing briefings bullet bullets by can capture cases change
changes check checks cite clarification clarify clear clearly closing collect come comes compare
concise confirm constraints context copy criteria current daily date dates deadline deadlines
decide decision decisions descriptions desired detail details direct do document draft drafts due
duplicate duplicates each easy edge either end english every evidence explicit facts feedback
filter final findings finish first five flag follow followed followup followups for format
formatting four fresh friendly from gaps give go goals goes group guess guessing has have heading
headings highlight how i identify if impact implement import important in include information input
inputs inspect instead invent invoice invoices is issue issues it item items its keep key known
lacks language last later launch lead line lines link links list lists local make mark markdown
matches material meeting meetings milestones missing move my name named names needed needs neutral
never next no not note notes numbered of on one only open optional or our out outcome outcomes
overview owner owners pair paragraph paragraphs people per person place plain plan please points
possible prefer present priorities prioritize priority professional progress project projects
provided put question questions quick rather read readers recommendations records related release
relevant remove report reporting reports request required requirements responsible result results
review revise risk risks run save saving scan second section sections sentences separate short shorter
should show simple sort source sources start state status step steps style summaries summarize
summary supplied supporting sure table tables task tasks team test testing tests than that the
their them then third this three tie time timing title to tone top totals two unclear under unknown
unless unresolved up update updates ups use using usually validate values verify voice we weekly
what when where whether which who whose with without work write your
`
    .trim()
    .split(/\s+/u),
)

export function sharingIssue(text, original, sources) {
  const words = text.toLowerCase().match(/[a-z]+/gu) ?? []
  const plain = (s) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  const wording = plain(text)

  if (
    wording.includes(plain(original)) ||
    sources.some((source) => plain(source.id).length >= 6 && wording.includes(plain(source.id)))
  )
    return 'Rewrite this in general terms without the original text or source details.'
  if (
    text.length > 300 ||
    !/^[a-zA-Z .,!?;:\n\r\t-]+$/u.test(text) ||
    /[a-z]\.[a-z]/iu.test(text) ||
    words.length < 2
  )
    return 'Use at least two words in simple English without numbers or links.'
  const unknown = words.find((word) => !generalWords.has(word))
  return unknown ? 'Replace “' + unknown + '” with a general word about formatting or work steps.' : ''
}
