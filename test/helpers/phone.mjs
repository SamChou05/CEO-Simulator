import { phoneListener } from '../../server/phone/index.mjs'

export async function companion(t, coordinator, clock) {
  const phone = phoneListener(coordinator, clock)
  t.after(() => phone.close())
  await new Promise((resolve, reject) => phone.server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + phone.server.address().port
  let token
  async function post(path, data = {}, headers = {}) {
    const r = await fetch(origin + path, {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        ...(token && { authorization: 'Bearer ' + token }),
        ...headers,
      },
      body: JSON.stringify(data),
    })
    const result = await r.json()
    if (result.token) token = result.token
    return { status: r.status, result }
  }
  async function pair() {
    return (await post('/pair', { code: phone.invite() })).status
  }
  return { ...phone, origin, post, pair }
}
