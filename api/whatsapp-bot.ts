import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isAdmin, SUPABASE_ANON_KEY, SUPABASE_URL } from './_lib/supabase.js';

// Admin-only bridge to the WhatsApp bot (repo whatsapp-icopedia, on Render),
// for the WhatsApp page (/admin/whatsapp) and the bot summary on Automated
// messages -> WhatsApp. The bot's ADMIN_TOKEN stays here; the browser only
// sends its admin session.
//
// GET  ?view=status                       -> connection, settings, last run/error
// GET  ?view=qr                           -> { linked, number } or { png } to scan
// GET  ?view=media&id=<message id>        -> the photo / video / voice note / document (bytes)
// POST { action: 'run' }                  -> check the queue now (lifts a pause)
// POST { action: 'send', phone, text }    -> send one message from the chat
//                                            (saved in whatsapp_messages with the admin as sender)
// POST { action: 'pair', phone }          -> { code } to type on that phone (link without QR)
// POST { action: 'logout' }               -> unlink the number
//
// Env: WHATSAPP_BOT_URL (https://whatsapp-icopedia.onrender.com),
//      WHATSAPP_BOT_TOKEN (the bot's ADMIN_TOKEN).

const BOT_URL = (process.env.WHATSAPP_BOT_URL || '').replace(/\/+$/, '');
const BOT_TOKEN = process.env.WHATSAPP_BOT_TOKEN || '';

const GET_PATHS: Record<string, string> = { status: '/status', qr: '/qr.json' };
const POST_PATHS: Record<string, string> = { run: '/run', send: '/send', test: '/send', pair: '/pair', logout: '/logout' };

/** The signed-in admin's user id, recorded as the sender of a chat reply. */
async function adminId(req: VercelRequest): Promise<string> {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: req.headers.authorization ?? '' },
    });
    const u = (await r.json()) as { id?: string };
    return u.id ?? '';
  } catch {
    return '';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A message's file, fetched from WhatsApp by the bot. Up to ~4 MB (Vercel's response cap). */
async function media(req: VercelRequest, res: VercelResponse) {
  const id = String(req.query.id ?? '');
  if (!UUID_RE.test(id)) return res.status(400).json({ message: 'id is required' });
  try {
    const r = await fetch(`${BOT_URL}/media?id=${id}`, {
      headers: { Authorization: `Bearer ${BOT_TOKEN}` },
      signal: AbortSignal.timeout(45_000),
    });
    if (!r.ok) {
      const text = (await r.text()).trim();
      return res.status(r.status === 401 ? 502 : r.status).json({ message: text || `Bot answered ${r.status}` });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const name = r.headers.get('x-file-name');
    if (name) res.setHeader('X-File-Name', name);
    return res.status(200).send(buf);
  } catch {
    return res.status(502).json({ message: 'Could not reach the bot. It may be restarting or down.' });
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }
  if (!(await isAdmin(req))) return res.status(403).json({ message: 'Admins only' });
  if (!BOT_URL || !BOT_TOKEN) return res.status(503).json({ message: 'WhatsApp bot is not configured (WHATSAPP_BOT_URL / WHATSAPP_BOT_TOKEN)' });

  if (req.method === 'GET' && req.query.view === 'media') return media(req, res);

  let path: string | undefined;
  let body: string | undefined;
  if (req.method === 'GET') {
    path = GET_PATHS[String(req.query.view ?? 'status')];
  } else {
    const b = (req.body ?? {}) as Record<string, unknown>;
    path = POST_PATHS[String(b.action)];
    if (b.action === 'send' || b.action === 'test') {
      const phone = String(b.phone ?? '').replace(/\D/g, '');
      const text = String(b.text ?? '').trim();
      if (phone.length < 10 || phone.length > 15) return res.status(400).json({ message: 'Enter the number with country code, e.g. 91 98765 43210' });
      if (!text || text.length > 4000) return res.status(400).json({ message: 'Message must be 1–4000 characters' });
      body = JSON.stringify({ phone, text, by: await adminId(req) });
    }
    if (b.action === 'pair') {
      const phone = String(b.phone ?? '').replace(/\D/g, '');
      if (phone.length < 10 || phone.length > 15) return res.status(400).json({ message: 'Enter the number with country code, e.g. 91 98765 43210' });
      body = JSON.stringify({ phone });
    }
  }
  if (!path) return res.status(400).json({ message: 'Unknown action' });

  try {
    const r = await fetch(BOT_URL + path, {
      method: req.method,
      headers: { Authorization: `Bearer ${BOT_TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
      // A test send waits for "typing…" (up to ~8 s) and WhatsApp's ack.
      signal: AbortSignal.timeout(45_000),
    });
    const text = await r.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text.trim() || `Bot answered ${r.status}` };
    }
    if (r.status === 401) return res.status(502).json({ message: 'The bot rejected WHATSAPP_BOT_TOKEN. It must match the bot\'s ADMIN_TOKEN on Render.' });
    return res.status(r.ok ? 200 : r.status >= 500 ? 502 : r.status).json(json);
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return res.status(502).json({
      message: timedOut ? 'The bot did not answer in time. It may be restarting; try again in a minute.' : 'Could not reach the bot. It may be restarting or down.',
      offline: true,
    });
  }
}
