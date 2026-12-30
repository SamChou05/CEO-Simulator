// A workspace has a stable identity independent of its name, selection and any
// coding checkout. Registry changes are distributed via the desktop snapshot.
const names = ['coding', 'today', 'content', 'operations']
const queries = new WeakMap()
function registry(db) {
  if (!queries.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS custom_spaces (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, canonical TEXT NOT NULL UNIQUE
    )`)
    queries.set(db, {
      find: db.prepare('SELECT name FROM custom_spaces WHERE id=?'),
      list: db.prepare('SELECT id, name FROM custom_spaces ORDER BY rowid'),
      create: db.prepare('INSERT OR IGNORE INTO custom_spaces (id, name, canonical) VALUES (?, ?, ?)'),
    })
  }
  return queries.get(db)
}
export function listSpaces(db) {
  return registry(db).list.all()
}
export function hasSpace(db, id) {
  if (['today', 'operations', 'content'].includes(id)) return true
  return typeof id === 'string' && id.startsWith('custom-') && !!registry(db).find.get(id)
}
export function createSpace(db, body) {
  const { id, name } = body ?? {}
  if (
    typeof id !== 'string' ||
    !/^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 48 ||
    !name.isWellFormed() ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(name) ||
    Object.keys(body).length !== 2
  )
    throw new Error('Choose a workspace name up to 48 characters.')
  const title = name.trim()
  const canonical = title.normalize('NFKC').toLowerCase()
  if (names.includes(canonical)) throw new Error('This workspace name is already in use.')
  const { create, find } = registry(db)
  create.run(id, title, canonical)
  if (find.get(id)?.name !== title) throw new Error('This workspace name is already in use.')
  return { id, name: title }
}
