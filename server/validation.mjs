export const check = (ok, why) => {
  if (!ok) throw new Error(why)
  return ok
}

export const required = (s, label = 'Text') =>
  check(typeof s === 'string' && s.trim(), label + ' is required')
