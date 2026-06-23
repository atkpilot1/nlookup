exports.config = {
  schedule: '0 12 * * *',
}

exports.handler = async function () {
  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('keepalive: missing SUPABASE_URL or SUPABASE_ANON_KEY')
    return {
      statusCode: 500,
      body: JSON.stringify({ ok: false, error: 'Database not configured' }),
    }
  }

  const url = `${supabaseUrl}/rest/v1/aircraft?limit=1`

  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      },
    })

    if (!resp.ok) {
      const detail = await resp.text()
      console.error('keepalive: Supabase ping failed', resp.status, detail)
      return {
        statusCode: 500,
        body: JSON.stringify({ ok: false, status: resp.status, detail }),
      }
    }

    console.log('keepalive: Supabase ping ok')
    return {
      statusCode: 200,
      body: JSON.stringify({ ok: true }),
    }
  } catch (err) {
    console.error('keepalive: Supabase ping error', err?.message || String(err))
    return {
      statusCode: 500,
      body: JSON.stringify({ ok: false, error: err?.message || String(err) }),
    }
  }
}
