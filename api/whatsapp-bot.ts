import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isAdmin } from './_lib/supabase.js';

// Admin-only bridge to the WhatsApp bot (repo whatsapp-icopedia, on Render),
// for the "WhatsApp bot" panel on /admin/automated-emails -> WhatsApp. The
// bot's ADMIN_TOKEN stays here; the browser only sends its admin session.
//
// GET  ?view=status                       -> connection, settings, last run/error
// GET  ?view=qr                           -> { linked, number } or { png } to scan
// POST { action: 'run' }                  -> check the queue now (lifts a pause)
// POST { action: 'test', phone, text }    -> send one message (not logged)
// POST { action: 'logout' }               -> unlink the number
//
// Env: WHATSAPP_BOT_URL (https://whatsapp-icopedia.onrender.com),
//      WHATSAPP_BOT_TOKEN (the bot's ADMIN_TOKEN).

const BOT_URL = (process.env.WHATSAPP_BOT_URL || '').replace(/\/+$/, '');
const BOT_TOKEN = process.env.WHATSAPP_BOT_TOKEN || '';

const GET_PATHS: Record<string, string> = { status: '/status', qr: '/qr.json' };
const POST_PATHS: Record<string, string> = { run: '/run', test: '/test', logout: '/logout' };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }
  if (!(await isAdmin(req))) return res.status(403).json({ message: 'Admins only' });
  if (!BOT_URL || !BOT_TOKEN) return res.status(503).json({ message: 'WhatsApp bot is not configured (WHATSAPP_BOT_URL / WHATSAPP_BOT_TOKEN)' });

  let path: string | undefined;
  let body: string | undefined;
  if (req.method === 'GET') {
    path = GET_PATHS[String(req.query.view ?? 'status')];
  } else {
    const b = (req.body ?? {}) as Record<string, unknown>;
    path = POST_PATHS[String(b.action)];
    if (b.action === 'test') {
      const phone = String(b.phone ?? '').replace(/\D/g, '');
      const text = String(b.text ?? '').trim();
      if (phone.length < 10 || phone.length > 15) return res.status(400).json({ message: 'Enter the number with country code, e.g. 91 98765 43210' });
      if (!text || text.length > 2000) return res.status(400).json({ message: 'Message must be 1–2000 characters' });
      body = JSON.stringify({ phone, text });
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
