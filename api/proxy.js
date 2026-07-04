export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    return res.status(204).end()
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const { type, nnumber, email, aircraft, accuracy, message, user_agent } = req.body || {}

  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseAnonKey) {
    return res.status(500).json({ error: 'Database not configured' })
  }

  if (type === 'faa_lookup') {
    const nn = String(nnumber || '')
      .replace(/^N/i, '')
      .trim()
      .toUpperCase()

    if (!nn) {
      return res.status(400).json({ error: 'No N-number provided' })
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
        const text = await resp.text()
        return res.status(500).json({ error: 'Database lookup failed', detail: text })
      }

      const rows = await resp.json()

      if (Array.isArray(rows) && rows.length > 0) {
        const row = rows[0]
        return res.status(200).json({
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
        })
      }

      return res.status(200).json({ found: false, nnumber: 'N' + nn })
    } catch (err) {
      return res.status(500).json({ error: 'Database lookup failed', detail: err?.message || String(err) })
    }
  }

  if (type === 'feedback') {
    try {
      const saveResp = await fetch(`${supabaseUrl}/rest/v1/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          email: email || null,
          aircraft: aircraft || null,
          accuracy: accuracy || null,
          message: message || null,
          user_agent: user_agent || null,
        }),
      })

      if (!saveResp.ok) {
        const text = await saveResp.text()
        return res.status(500).json({ error: 'Save failed', detail: text })
      }

      return res.status(200).json({ ok: true })
    } catch (err) {
      return res.status(500).json({ error: 'Save failed', detail: err?.message || String(err) })
    }
  }

  if (type === 'lookup_lead') {
    const leadEmail = String(req.body?.email || '').trim().toLowerCase()
    if (!leadEmail || !leadEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid email required' })
    }
    const nn = String(req.body?.nnumber || '')
      .replace(/^N/i, '')
      .trim()
      .toUpperCase() || null
    const yearRaw = req.body?.year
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
          email: leadEmail,
          nnumber: nn,
          make: req.body?.make || null,
          model: req.body?.model || null,
          year: Number.isFinite(yearNum) ? yearNum : null,
          utm_source: req.body?.utm_source || null,
          utm_medium: req.body?.utm_medium || null,
          utm_campaign: req.body?.utm_campaign || null,
          user_agent: req.body?.user_agent || null,
        }),
      })

      if (!saveResp.ok) {
        const text = await saveResp.text()
        return res.status(500).json({ error: 'Save failed', detail: text })
      }

      return res.status(200).json({ ok: true })
    } catch (err) {
      return res.status(500).json({ error: 'Save failed', detail: err?.message || String(err) })
    }
  }

  return res.status(400).json({ error: 'Unsupported request type' })
}
