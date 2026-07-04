exports.handler = async function (event) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: cors }
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Method not allowed' }),
    }
  }

  let body
  try {
    body = JSON.parse(event.body || '{}')
  } catch {
    return {
      statusCode: 400,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Invalid JSON' }),
    }
  }

  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseAnonKey) {
    return {
      statusCode: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Database not configured' }),
    }
  }

  if (body.type === 'faa_lookup') {
    const nn = String(body.nnumber || '')
      .replace(/^N/i, '')
      .trim()
      .toUpperCase()

    if (!nn) {
      return {
        statusCode: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'No N-number provided' }),
      }
    }

    try {
      const lookupUrl = `${supabaseUrl}/rest/v1/aircraft?nnumber=eq.${encodeURIComponent(nn)}&limit=1`
      const resp = await fetch(lookupUrl, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
        },
      })

      if (!resp.ok) {
        const detail = await resp.text()
        return {
          statusCode: 500,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Database lookup failed', detail }),
        }
      }

      const rows = await resp.json()
      if (Array.isArray(rows) && rows.length > 0) {
        const row = rows[0]
        return {
          statusCode: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            found: true,
            _realData: true,
            _source: 'supabase',
            nnumber: 'N' + row.nnumber,
            status: row.status || 'Valid',
            make: row.make,
            model: row.model,
            year: row.year,
            serialNumber: row.serial_number,
            aircraftType: row.aircraft_type,
            engineType: row.engine_type,
            engineMake: row.engine_make,
            engineModel: row.engine_model,
            horsepower: row.horsepower,
            seats: row.seats,
            speed: row.speed,
            numEngines: row.num_engines,
            weightClass: row.weight_class,
            certDate: row.cert_issue_date,
            airworthDate: row.airworth_date,
            registrationExpiry: row.expiry_date,
            registrantName: row.registrant_name,
            city: row.city,
            state: row.state,
            statusCode: row.status_code,
            kitMfr: row.kit_mfr,
            kitModel: row.kit_model,
          }),
        }
      }

      return {
        statusCode: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ found: false, nnumber: 'N' + nn }),
      }
    } catch (err) {
      return {
        statusCode: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Database lookup failed', detail: err?.message || String(err) }),
      }
    }
  }

  if (body.type === 'lookup_lead') {
    const email = String(body.email || '').trim().toLowerCase()
    if (!email || !email.includes('@')) {
      return {
        statusCode: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Valid email required' }),
      }
    }
    const nn = String(body.nnumber || '')
      .replace(/^N/i, '')
      .trim()
      .toUpperCase() || null
    const yearRaw = body.year
    const yearNum = yearRaw != null && yearRaw !== '' ? parseInt(String(yearRaw), 10) : null

    try {
      const saveResp = await fetch(`${supabaseUrl}/rest/v1/lookup_leads`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          email,
          nnumber: nn,
          make: body.make || null,
          model: body.model || null,
          year: Number.isFinite(yearNum) ? yearNum : null,
          utm_source: body.utm_source || null,
          utm_medium: body.utm_medium || null,
          utm_campaign: body.utm_campaign || null,
          user_agent: body.user_agent || null,
        }),
      })

      if (!saveResp.ok) {
        const detail = await saveResp.text()
        return {
          statusCode: 500,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Save failed', detail }),
        }
      }

      return {
        statusCode: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      }
    } catch (err) {
      return {
        statusCode: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Save failed', detail: err?.message || String(err) }),
      }
    }
  }

  return {
    statusCode: 400,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'Unsupported request type' }),
  }
}
