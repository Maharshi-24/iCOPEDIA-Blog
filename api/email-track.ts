import type { VercelRequest, VercelResponse } from '@vercel/node';
import { rpc } from './_lib/supabase.js';
import { LOGO_URL, SITE_URL } from './_lib/email-template.js';

// Public links inside automated emails. The id is the email_sends row's random
// uuid, which only that recipient has.
//   GET  ?o=<id>   open pixel (1x1 gif)
//   GET  ?c=<id>   button click -> redirect to the email's button link
//   GET  ?c=<id>&to=channel|community
//                  WhatsApp messages' {{channel_link}} / {{community_link}}
//                  (icopedia.co/go/<id>/channel) -> the iCOPEDIA WhatsApp
//                  channel / Community, recording the tap
//   Link-preview fetchers (WhatsApp, Facebook…) are redirected without
//   counting, so the preview WhatsApp builds while a message is typed isn't
//   taken for a tap.
//   GET  ?u=<id>   unsubscribe page (a button, so link scanners can't unsubscribe anyone)
//   POST ?u=<id>   unsubscribe (Gmail/Apple one-click, or the page's button);
//                  body action=resubscribe undoes it

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREVIEW_BOT_RE = /WhatsApp|facebookexternalhit|facebookcatalog|meta-externalagent|TelegramBot|Twitterbot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|Googlebot/i;
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

type Info = { email?: string; unsubscribed?: boolean; url?: string } | null;

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function track(id: string, kind: string): Promise<Info> {
  try {
    return await rpc<Info>('email_track', { p_id: id, p_kind: kind });
  } catch (error) {
    console.error('email-track failed', kind, error instanceof Error ? error.message : error);
    return null;
  }
}

function page(res: VercelResponse, status: number, title: string, message: string, form?: { id: string; action: string; label: string; primary: boolean }) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src https://icopedia.co; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const button = form ? `
    <form method="post" action="/api/email-track?u=${esc(form.id)}">
      <input type="hidden" name="action" value="${esc(form.action)}">
      <button type="submit" class="${form.primary ? 'btn' : 'btn ghost'}">${esc(form.label)}</button>
    </form>` : '';
  res.status(status).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · iCOPEDIA</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px 16px;
         background:#F3F4F2; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color:#3A4046; }
  .card { width:100%; max-width:440px; background:#fff; border-radius:10px; overflow:hidden; box-shadow:0 1px 3px rgba(0,0,0,.08); }
  .top { background:#23282D; padding:20px; text-align:center; border-bottom:4px solid #F2A900; }
  .top img { width:84px; height:auto; }
  .body { padding:28px 28px 32px; }
  h1 { margin:0 0 10px; font-size:20px; color:#23282D; }
  p { margin:0 0 20px; font-size:15px; line-height:1.6; }
  .btn { appearance:none; border:0; cursor:pointer; background:#F2A900; color:#23282D; font-weight:700; font-size:15px; padding:12px 22px; border-radius:6px; }
  .btn.ghost { background:#F3F4F2; border:1px solid #D6D9D4; font-weight:600; }
  a { color:#23282D; }
  .foot { margin-top:22px; font-size:12px; color:#6B7278; }
</style></head>
<body><div class="card">
  <div class="top"><a href="${SITE_URL}"><img src="${LOGO_URL}" alt="iCOPEDIA"></a></div>
  <div class="body">
    <h1>${esc(title)}</h1>
    <p>${message}</p>
    ${button}
    <div class="foot">Questions? Write to <a href="mailto:hello@icopedia.co">hello@icopedia.co</a></div>
  </div>
</div></body></html>`);
}

function unsubscribePage(res: VercelResponse, id: string, info: Info, justChanged = false) {
  if (!info) return page(res, 404, 'Link expired', 'This link is no longer valid. If you keep getting emails you don\'t want, reply to one of them and we\'ll take care of it.');
  const who = esc(info.email ?? 'your address');
  if (info.unsubscribed) {
    return page(res, 200, 'You\'re unsubscribed',
      `${who} won't get any more automated emails from iCOPEDIA. ${justChanged ? 'Sorry to see you go.' : ''} Changed your mind?`,
      { id, action: 'resubscribe', label: 'Subscribe again', primary: false });
  }
  return page(res, 200, justChanged ? 'You\'re subscribed again' : 'Unsubscribe?',
    justChanged
      ? `Welcome back. ${who} will get iCOPEDIA emails again.`
      : `Stop automated emails from iCOPEDIA to ${who}? You can keep using the app as usual.`,
    justChanged ? undefined : { id, action: 'unsubscribe', label: 'Unsubscribe', primary: true });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const q = req.query;
  const pick = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');

  if (req.method === 'GET' && pick('o')) {
    if (UUID_RE.test(pick('o'))) await track(pick('o'), 'open');
    res.setHeader('Content-Type', 'image/gif');
    return res.status(200).send(GIF);
  }

  if (req.method === 'GET' && pick('c')) {
    const to = pick('to');
    const kind = to === 'channel' || to === 'community' ? to : 'click';
    const bot = PREVIEW_BOT_RE.test(String(req.headers['user-agent'] ?? ''));
    const info = UUID_RE.test(pick('c')) && !bot ? await track(pick('c'), kind) : null;
    const url = info?.url && /^https:\/\//.test(info.url) ? info.url : SITE_URL;
    res.setHeader('Location', url);
    return res.status(302).end();
  }

  const id = pick('u');
  if (id === 'test') {
    return page(res, 200, 'Unsubscribe (test email)', 'This is where people land from the Unsubscribe link. In real emails it unsubscribes that person with one tap.');
  }
  if (!UUID_RE.test(id)) return page(res, 404, 'Link expired', 'This link is not valid.');

  if (req.method === 'GET') return unsubscribePage(res, id, await track(id, 'info'));

  if (req.method === 'POST') {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = body.action === 'resubscribe' ? 'resubscribe' : 'unsubscribe';
    const info = await track(id, action);
    // One-click unsubscribe from mail apps only needs a 2xx.
    if (body['List-Unsubscribe'] === 'One-Click') return res.status(info ? 200 : 404).json({ ok: !!info });
    return unsubscribePage(res, id, info, true);
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ message: 'Method not allowed' });
}
