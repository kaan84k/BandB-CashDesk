import { batchSchema } from './protocol.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-weerasiri-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

Deno.serve(async request => {
  const respond = (status: number, body: object) => Response.json(body, { status, headers: cors })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return respond(405, { error: 'Method unavailable.' })
  const token = request.headers.get('x-weerasiri-token') ?? ''
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: 'Invalid feed token.' })
  const data = await request.text()
  if (data.length > 524288) return respond(413, { error: 'Feed batch is too large.' })
  let input: unknown
  try { input = JSON.parse(data) } catch { return respond(400, { error: 'Invalid JSON.' }) }
  const result = batchSchema.safeParse(input)
  if (!result.success) return respond(400, { error: 'Invalid feed data.' })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return respond(503, { error: 'Feed is unavailable.' })
  try {
    const upstream = await fetch(url + '/rest/v1/rpc/cashdesk_accept_weerasiri_batch', {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, events: result.data.events }),
      signal: AbortSignal.timeout(8000),
    })
    if (!upstream.ok) {
      const error = await upstream.json()
      if (error.code === '42501') return respond(403, { error: 'Feed is not authorised.' })
      if (error.code === '22023') return respond(409, { error: 'Feed conflicts with a saved record.' })
      return respond(503, { error: 'Feed could not be saved.' })
    }
    return respond(200, { accepted: true })
  } catch {
    return respond(503, { error: 'Feed could not be saved.' })
  }
})
