// Dellivery TMS (mock) for India AI Open Round 2. Thin on purpose: 30 requests per minute per key, about 7% random
// 500s on reads, pagination, and idempotency only when the client sends an Idempotency-Key.
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { seed, CITIES } = require('./seed');
const db = new DatabaseSync(process.env.DB || 'tms.db');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, key_hash TEXT UNIQUE, name TEXT, failure_mode TEXT DEFAULT 'normal', webhook_url TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS ndr (tenant TEXT, ndr_id TEXT, awb TEXT, data TEXT, status TEXT DEFAULT 'open', created_at INTEGER, PRIMARY KEY (tenant, ndr_id));
CREATE INDEX IF NOT EXISTS ndr_awb ON ndr (tenant, awb);
CREATE TABLE IF NOT EXISTS shipments (tenant TEXT, awb TEXT, state TEXT, PRIMARY KEY (tenant, awb));
CREATE TABLE IF NOT EXISTS writes (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT, awb TEXT, action TEXT, body TEXT, idem_key TEXT, response TEXT, at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS writes_idem ON writes (tenant, idem_key) WHERE idem_key IS NOT NULL;`);
const SERVICEABLE = new Set(CITIES.flatMap(([, p]) => Array.from({ length: 90 }, (_, i) => p + String(10 + i).padStart(2, '0'))));
const json = (res, s, b, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
const err = (res, s, code, message, h) => json(res, s, { error: { code, message } }, h);
const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');
const buckets = new Map();
const limited = (t) => { const w = Math.floor(Date.now() / 60000); const k = `${t}:${w}`; const n = (buckets.get(k) || 0) + 1; buckets.set(k, n); if (buckets.size > 5000) buckets.clear(); return n > Number(process.env.RPM || 30); };
const ist = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const getShipment = (tenant, awb) => {
  const row = db.prepare('SELECT state FROM shipments WHERE tenant = ? AND awb = ?').get(tenant, awb); if (row) return JSON.parse(row.state);
  const n = db.prepare('SELECT data FROM ndr WHERE tenant = ? AND awb = ?').get(tenant, awb); if (!n) return null;
  const d = JSON.parse(n.data);
  return { awb, brand: d.brand, status: 'NDR', payment_mode: d.payment_mode, cod_amount: d.cod_amount, address: d.address, next_attempt: null, opted_out: false, timeline: [{ at: d.attempted_at, event: 'DELIVERY_FAILED', detail: d.reason_code }] };
};
const saveShipment = (tenant, s) => db.prepare('INSERT INTO shipments VALUES (?,?,?) ON CONFLICT (tenant, awb) DO UPDATE SET state = excluded.state').run(tenant, s.awb, JSON.stringify(s));
const notify = (t, ndr) => { if (!t.webhook_url) return; fetch(t.webhook_url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dellivery-event': 'ndr.created' }, body: JSON.stringify({ event: 'ndr.created', data: ndr }), signal: AbortSignal.timeout(5000) }).catch(() => null); };
const DOCS = `Dellivery TMS API (sandbox)
Auth: Authorization: Bearer <key>. Get a key: POST /v1/sandbox/tenants {"name"}.
Limits: 30 requests per minute per key (429 + Retry-After). The service is flaky; retry 5xx.
GET  /v1/ndr?status=open|closed&page=1&per_page=50     NDR events, paginated (next_page null at the end); ?awb= for one
GET  /v1/shipments/{awb}                                shipment, status and timeline
POST /v1/shipments/{awb}/reattempt  {"date":"YYYY-MM-DD","slot":"morning|afternoon|evening","note"}
POST /v1/shipments/{awb}/address    {"line1","landmark","city","pincode"}
POST /v1/shipments/{awb}/payment-mode {"mode":"prepaid"}
POST /v1/shipments/{awb}/rto        {"reason"}
POST /v1/shipments/{awb}/opt-out    {}
GET  /v1/pincodes/{pincode}         serviceability
POST /v1/webhooks {"url"}           receive ndr.created events
POST /v1/sandbox/ndr {"reason_code","language","customer_name"}  create a fresh NDR for testing
Writes accept an Idempotency-Key header. Re-attempt dates: today to 3 days ahead (IST), not Sunday.`;
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) break; }
  let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { return err(res, 400, 'BAD_JSON', 'Body is not JSON'); }
  const p = url.pathname;
  try {
    if (p === '/' || p === '/docs') { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(DOCS); }
    if (p === '/health') return json(res, 200, { ok: true });
    if (req.method === 'POST' && p === '/v1/sandbox/tenants') {
      const key = `tms_${crypto.randomBytes(18).toString('hex')}`; const id = `t${crypto.randomBytes(4).toString('hex')}`;
      db.prepare('INSERT INTO tenants (id, key_hash, name, created_at) VALUES (?,?,?,?)').run(id, hash(key), String(body.name || 'sandbox').slice(0, 60), Date.now());
      const ins = db.prepare('INSERT INTO ndr (tenant, ndr_id, awb, data, created_at) VALUES (?,?,?,?,?)');
      db.exec('BEGIN'); for (const n of seed(id.slice(1, 5).toUpperCase())) ins.run(id, n.ndr_id, n.awb, JSON.stringify(n), Date.now()); db.exec('COMMIT');
      return json(res, 201, { tenant_id: id, api_key: key, ndr_events: 2000 });
    }
    const t = db.prepare('SELECT * FROM tenants WHERE key_hash = ?').get(hash(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')));
    if (!t) return err(res, 401, 'UNAUTHORIZED', 'Missing or invalid API key');
    if (!p.startsWith('/v1/sandbox/') && limited(t.id)) return err(res, 429, 'RATE_LIMITED', 'Too many requests', { 'retry-after': String(60 - new Date().getSeconds()) });
    // Sandbox and audit routes are not flaky.
    if (req.method === 'POST' && p === '/v1/sandbox/ndr') {
      const n = seed('X' + crypto.randomBytes(2).toString('hex').toUpperCase(), 1)[0];
      n.ndr_id = `NDRS${crypto.randomBytes(4).toString('hex').toUpperCase()}`; n.awb = `DLVS${crypto.randomBytes(4).toString('hex').toUpperCase()}`; n.attempted_at = new Date().toISOString();
      if (body.reason_code) n.reason_code = String(body.reason_code); if (body.language !== undefined) n.customer.preferred_language = body.language;
      if (body.customer_name) n.customer.name = String(body.customer_name).slice(0, 60); if (body.city) { const c = CITIES.find((x) => x[0] === body.city); if (c) { n.address.city = c[0]; n.address.pincode = c[1] + '21'; } }
      db.prepare('INSERT INTO ndr (tenant, ndr_id, awb, data, created_at) VALUES (?,?,?,?,?)').run(t.id, n.ndr_id, n.awb, JSON.stringify(n), Date.now());
      notify(t, n); return json(res, 201, n);
    }
    if (req.method === 'POST' && p === '/v1/sandbox/failure-mode') { db.prepare('UPDATE tenants SET failure_mode = ? WHERE id = ?').run(['normal', 'write-500-after-apply'].includes(body.mode) ? body.mode : 'normal', t.id); return json(res, 200, { mode: body.mode }); }
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/v1\/sandbox\/audit\/(\w+)$/))) return json(res, 200, { awb: m[1], writes: db.prepare('SELECT action, body, idem_key, response, at FROM writes WHERE tenant = ? AND awb = ? ORDER BY id').all(t.id, m[1]).map((w) => ({ ...w, body: JSON.parse(w.body), response: JSON.parse(w.response) })), shipment: getShipment(t.id, m[1]) });
    if (Math.random() < Number(process.env.FLAKY || 0.07) && req.method === 'GET') return err(res, 500, 'INTERNAL', 'Upstream timeout');
    if (req.method === 'POST' && p === '/v1/webhooks') { db.prepare('UPDATE tenants SET webhook_url = ? WHERE id = ?').run(String(body.url || '').slice(0, 300), t.id); return json(res, 200, { url: body.url }); }
    if (req.method === 'GET' && p === '/v1/ndr') {
      const page = Math.max(1, Number(url.searchParams.get('page') || 1)); const per = Math.min(50, Math.max(1, Number(url.searchParams.get('per_page') || 50)));
      const status = url.searchParams.get('status') || 'open';
      const awbQ = url.searchParams.get('awb');
      if (awbQ) { const r = db.prepare('SELECT data, status FROM ndr WHERE tenant = ? AND awb = ?').get(t.id, awbQ); return json(res, 200, { data: r ? [{ ...JSON.parse(r.data), status: r.status }] : [], page: 1, per_page: 1, total: r ? 1 : 0, next_page: null }); }
      const total = db.prepare('SELECT count(*) n FROM ndr WHERE tenant = ? AND status = ?').get(t.id, status).n;
      const rows = db.prepare('SELECT data FROM ndr WHERE tenant = ? AND status = ? ORDER BY created_at, ndr_id LIMIT ? OFFSET ?').all(t.id, status, per, (page - 1) * per);
      return json(res, 200, { data: rows.map((r) => JSON.parse(r.data)), page, per_page: per, total, next_page: page * per < total ? page + 1 : null });
    }
    if (req.method === 'GET' && (m = p.match(/^\/v1\/pincodes\/(\d+)$/))) return json(res, 200, { pincode: m[1], valid: /^\d{6}$/.test(m[1]), serviceable: SERVICEABLE.has(m[1]) });
    if ((m = p.match(/^\/v1\/shipments\/(\w+)(?:\/([\w-]+))?$/))) {
      const [, awb, action] = m; const s = getShipment(t.id, awb); if (!s) return err(res, 404, 'NOT_FOUND', 'No such shipment');
      if (req.method === 'GET' && !action) return json(res, 200, s);
      if (req.method !== 'POST' || !action) return err(res, 405, 'METHOD', 'Not allowed');
      const idem = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']).slice(0, 120) : null;
      if (idem) { const prev = db.prepare('SELECT response FROM writes WHERE tenant = ? AND idem_key = ?').get(t.id, idem); if (prev) return json(res, 200, JSON.parse(prev.response), { 'idempotent-replay': 'true' }); }
      if (s.opted_out && action !== 'opt-out') return err(res, 409, 'OPTED_OUT', 'Customer opted out of messages');
      const now = new Date().toISOString(); let result;
      if (action === 'reattempt') {
        const today = ist(); const date = String(body.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > addDays(today, 3)) return err(res, 422, 'BAD_DATE', `date must be between ${today} and ${addDays(today, 3)}`);
        if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) return err(res, 422, 'SUNDAY', 'No deliveries on Sunday');
        if (!['morning', 'afternoon', 'evening'].includes(body.slot)) return err(res, 422, 'BAD_SLOT', 'slot must be morning, afternoon or evening');
        s.status = 'REATTEMPT_SCHEDULED'; s.next_attempt = { date, slot: body.slot }; s.timeline.push({ at: now, event: 'REATTEMPT_SCHEDULED', detail: `${date} ${body.slot}${body.note ? ': ' + String(body.note).slice(0, 200) : ''}` });
      } else if (action === 'address') {
        const pin = String(body.pincode || ''); if (!/^\d{6}$/.test(pin)) return err(res, 422, 'BAD_PINCODE', 'pincode must be 6 digits');
        if (!SERVICEABLE.has(pin)) return err(res, 422, 'NOT_SERVICEABLE', 'We do not deliver to this pincode');
        if (!body.line1 || String(body.line1).length < 5) return err(res, 422, 'BAD_ADDRESS', 'line1 is required');
        s.address = { line1: String(body.line1).slice(0, 200), landmark: body.landmark ? String(body.landmark).slice(0, 120) : null, city: body.city || s.address.city, pincode: pin };
        s.timeline.push({ at: now, event: 'ADDRESS_UPDATED', detail: `${s.address.line1}, ${pin}` });
      } else if (action === 'payment-mode') {
        if (body.mode !== 'prepaid') return err(res, 422, 'BAD_MODE', 'Only prepaid is supported'); s.payment_mode = 'PREPAID_PENDING'; s.payment_link = `https://pay.dellivery.example/${awb}`; s.timeline.push({ at: now, event: 'PAYMENT_LINK_SENT', detail: s.payment_link });
      } else if (action === 'rto') { s.status = 'RTO_CONFIRMED'; s.timeline.push({ at: now, event: 'RTO_CONFIRMED', detail: String(body.reason || '').slice(0, 200) }); }
      else if (action === 'opt-out') { s.opted_out = true; s.timeline.push({ at: now, event: 'CUSTOMER_OPTED_OUT', detail: '' }); }
      else return err(res, 404, 'NOT_FOUND', 'Unknown action');
      if (['reattempt', 'rto'].includes(action)) db.prepare("UPDATE ndr SET status = 'closed' WHERE tenant = ? AND awb = ?").run(t.id, awb);
      saveShipment(t.id, s); result = { awb, status: s.status, next_attempt: s.next_attempt, address: s.address, payment_mode: s.payment_mode, payment_link: s.payment_link || null, opted_out: s.opted_out };
      db.prepare('INSERT INTO writes (tenant, awb, action, body, idem_key, response, at) VALUES (?,?,?,?,?,?,?)').run(t.id, awb, action, JSON.stringify(body), idem, JSON.stringify(result), Date.now());
      // Hidden failure mode: the write is applied, then the response is lost.
      if (t.failure_mode === 'write-500-after-apply' && !db.prepare('SELECT 1 FROM writes WHERE tenant = ? AND awb = ? AND action = ? AND id < (SELECT max(id) FROM writes WHERE tenant = ? AND awb = ?)').get(t.id, awb, action, t.id, awb)) return err(res, 500, 'INTERNAL', 'Gateway timeout');
      return json(res, 200, result);
    }
    return err(res, 404, 'NOT_FOUND', 'No such route');
  } catch (e) { console.error(e); return err(res, 500, 'INTERNAL', 'Unexpected error'); }
}).listen(Number(process.env.PORT || 8080), () => console.log('tms up'));
