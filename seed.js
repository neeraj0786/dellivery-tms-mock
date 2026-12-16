// Deterministic NDR events for a tenant (same 2,000 events for every tenant, fresh AWBs per tenant).
const REASONS = [['CUSTOMER_NOT_REACHABLE', 0.38], ['ADDRESS_ISSUE', 0.24], ['CUSTOMER_REFUSED', 0.12], ['FUTURE_DELIVERY_REQUESTED', 0.14], ['COD_NOT_READY', 0.12]];
const CITIES = [['Mumbai', '4000', 'hi'], ['Delhi', '1100', 'hi'], ['Bengaluru', '5600', 'en'], ['Chennai', '6000', 'ta'], ['Lucknow', '2260', 'hi'], ['Jaipur', '3020', 'hi'], ['Coimbatore', '6410', 'ta'], ['Pune', '4110', 'en'], ['Patna', '8000', 'hi'], ['Hyderabad', '5000', 'en']];
const BRANDS = ['Bewakoof', 'Mamaearth', 'boAt', 'Snitch', 'The Souled Store', 'Sugar Cosmetics', 'Wakefit', 'Bombay Shaving Co', 'Plum', 'Lenskart Lite'];
const FIRST = ['Rahul', 'Priya', 'Arjun', 'Sneha', 'Vikram', 'Anjali', 'Karthik', 'Meena', 'Rohit', 'Divya', 'Suresh', 'Lakshmi', 'Imran', 'Pooja', 'Ganesh', 'Kavya'];
const LAST = ['Sharma', 'Iyer', 'Verma', 'Reddy', 'Gupta', 'Nair', 'Singh', 'Pillai', 'Yadav', 'Rao', 'Mishra', 'Krishnan'];
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];
const weighted = (r, a) => { let x = r(); for (const [v, w] of a) { if ((x -= w) <= 0) return v; } return a[0][0]; };
function seed(prefix, n = 2000, now = Date.now()) {
  const r = rng(2026); const out = [];
  for (let i = 0; i < n; i++) {
    const [city, pin3, lang] = pick(r, CITIES); const reason = weighted(r, REASONS);
    const pincode = pin3 + String(10 + Math.floor(r() * 89)).padStart(2, '0');
    const attempted = new Date(now - Math.floor(r() * 5 * 86400000));
    out.push({ ndr_id: `NDR${prefix}${String(i + 1).padStart(5, '0')}`, awb: `DLV${prefix}${String(100000 + i)}`, brand: pick(r, BRANDS), reason_code: reason,
      courier_remark: { CUSTOMER_NOT_REACHABLE: 'Phone switched off, no answer at door', ADDRESS_ISSUE: pick(r, ['Address incomplete, house number missing', 'Pincode mismatch', 'Could not locate, landmark needed']), CUSTOMER_REFUSED: pick(r, ['Customer says not ordered', 'Refused at door']), FUTURE_DELIVERY_REQUESTED: 'Customer asked to come later', COD_NOT_READY: 'Customer did not have cash' }[reason],
      attempt_no: 1 + Math.floor(r() * 2), attempted_at: attempted.toISOString(), payment_mode: 'COD', cod_amount: 199 + Math.floor(r() * 30) * 50,
      customer: { name: `${pick(r, FIRST)} ${pick(r, LAST)}`, phone: `9${String(Math.floor(r() * 1e9)).padStart(9, '0')}`, preferred_language: r() < 0.7 ? lang : null },
      address: { line1: `${1 + Math.floor(r() * 400)}, ${pick(r, ['MG Road', 'Station Road', 'Gandhi Nagar', 'Anna Salai', 'Civil Lines', 'Sector 12', 'Indiranagar 2nd Stage'])}`, city, pincode },
      items: [{ sku: `SKU${Math.floor(r() * 9000) + 1000}`, name: pick(r, ['Cotton T-shirt', 'Face wash', 'Wireless earbuds', 'Lipstick', 'Pillow', 'Trimmer', 'Kurta']), qty: 1 }] });
  }
  return out;
}
module.exports = { seed, CITIES };
