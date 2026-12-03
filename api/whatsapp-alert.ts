import type { VercelRequest, VercelResponse } from '@vercel/node';
import { timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import { renderEmail, type EmailContent } from './_lib/email-template.js';

// Emails the admins when the WhatsApp bot (repo whatsapp-icopedia) has a
// problem, and once when it's back. Called only by the database:
// public.whatsapp_bot_watch() (pg_cron, every 5 minutes; backend migration
// 20261203200000_whatsapp_bot_ops.sql) decides when, and sends the admins'
// addresses along. Sent from hello@ like the other automated email.
//
// POST, header x-cron-secret (= EMAIL_CRON_SECRET)
//   { problem: 'offline' | 'logged_out' | 'banned' | 'not_linked' | 'disconnected' | 'recovered',
//     previous, state, detail, number, seen_at, state_since, auto_send_off, to: string[] }

const MAIL_DOMAIN = process.env.MAIL_DOMAIN || 'icopedia.co';
const MAIL_HOST = process.env.MAIL_HOST || 'mail.icopedia.co';
const MAILBOX = (process.env.AUTOMATION_MAILBOX || 'hello').toLowerCase();
const FROM_ADDRESS = `${MAILBOX}@${MAIL_DOMAIN}`;
const PAGE_URL = 'https://icopedia.co/admin/whatsapp';
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

type Alert = {
  problem: string; previous?: string | null; detail?: string; number?: string;
  seen_at?: string; state_since?: string; auto_send_off?: boolean; to?: unknown;
};

function secretMatches(given: unknown): boolean {
  const expected = process.env.EMAIL_CRON_SECRET ?? '';
  if (typeof given !== 'string' || expected.length < 32 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

const ist = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}) + ' IST' : 'unknown');
const phone = (digits?: string) =>
  !digits ? 'the bot\'s number' : digits.length === 12 && digits.startsWith('91') ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : `+${digits}`;

function content(a: Alert): EmailContent {
  const num = phone(a.number);
  const base = { button_label: 'Open WhatsApp in the admin panel', button_url: PAGE_URL, signoff: 'iCOPEDIA admin alerts' };
  switch (a.problem) {
    case 'offline':
      return { ...base,
        subject: 'WhatsApp bot is offline',
        preheader: `No word from the bot since ${ist(a.seen_at)}.`,
        heading: 'The WhatsApp bot is offline',
        body: `The bot on ${num} last checked in at **${ist(a.seen_at)}**. While it's down, automated messages don't go out and replies aren't saved to the admin panel (they still reach the phone).\n\nLikely causes:\n- Render stopped the service (free-plan hours used up for the month, or a failed deploy)\n- Render or Supabase is having an outage\n\nCheck the service on Render (whatsapp-icopedia). You'll get another email when it's back.` };
    case 'logged_out':
      return { ...base,
        subject: 'WhatsApp bot was logged out',
        preheader: 'Link the number again to bring it back.',
        heading: 'The WhatsApp bot was logged out',
        body: `WhatsApp logged out the bot's linked device${a.detail ? ` (${a.detail})` : ''}. This happens when someone removes it under Linked devices on the phone, or when the phone has been offline for about 14 days.\n\nTo fix it, open the WhatsApp page in the admin panel and scan the QR code with the phone that has the bot's number.` };
    case 'not_linked':
      return { ...base,
        subject: 'WhatsApp bot has no number linked',
        preheader: 'Nothing can be sent or received until a number is linked.',
        heading: 'No WhatsApp number is linked',
        body: 'The bot is running but no WhatsApp number is linked, so nothing can be sent or received.\n\nOpen the WhatsApp page in the admin panel and scan the QR code with the phone that has the bot\'s number.' };
    case 'banned':
      return { ...base,
        subject: 'URGENT: WhatsApp restricted the bot\'s number',
        preheader: 'Auto-send has been turned off.',
        heading: 'WhatsApp restricted the bot\'s number',
        body: `WhatsApp put a temporary restriction on ${num}${a.detail ? `: **${a.detail}**` : ''}.\n\n**Auto-send has been turned off** so nothing more goes out. This usually follows people reporting or blocking messages.\n\nBefore turning auto-send back on:\n- Check the phone for any notice from WhatsApp\n- Lower the daily limit and lengthen the gaps (Bot settings on the WhatsApp page)\n- Look at the message texts and who they go to` };
    case 'disconnected':
      return { ...base,
        subject: 'WhatsApp bot can\'t connect',
        preheader: `Disconnected since ${ist(a.state_since)}.`,
        heading: 'The WhatsApp bot can\'t connect',
        body: `The bot on ${num} has been trying to reconnect to WhatsApp since **${ist(a.state_since)}**. It keeps retrying by itself.\n\nIf this lasts, check that the phone is on with WhatsApp working and that the bot still shows under Linked devices.` };
    default:
      return { ...base,
        subject: 'WhatsApp bot is back',
        preheader: 'Connected again.',
        heading: 'The WhatsApp bot is back',
        body: `The bot on ${num} is connected again${a.previous ? ` (it was ${a.previous.replace('_', ' ')})` : ''}.${a.previous === 'banned' ? '\n\nAuto-send is still **off**. Turn it back on in Bot settings when you\'re ready.' : ''}` };
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }
  if (!secretMatches(req.headers['x-cron-secret'])) return res.status(403).json({ message: 'Forbidden' });

  const a = (req.body ?? {}) as Alert;
  const to = (Array.isArray(a.to) ? a.to : []).filter((x): x is string => typeof x === 'string' && EMAIL_RE.test(x)).slice(0, 20);
  if (!to.length) return res.status(400).json({ message: 'No recipients' });
  if (typeof a.problem !== 'string') return res.status(400).json({ message: 'No problem given' });

  const pass = process.env[`MAIL_PASS_${MAILBOX.replace(/\./g, '_').toUpperCase()}`];
  if (!pass) return res.status(500).json({ message: `${FROM_ADDRESS} has no password set in Vercel` });

  const mail = renderEmail(content(a), {});
  try {
    const transport = nodemailer.createTransport({ host: MAIL_HOST, port: 465, secure: true, auth: { user: FROM_ADDRESS, pass } });
    await transport.sendMail({
      from: { name: 'iCOPEDIA alerts', address: FROM_ADDRESS },
      to: FROM_ADDRESS,
      bcc: to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      headers: { 'X-Priority': a.problem === 'banned' ? '1' : '3' },
    });
    return res.status(200).json({ ok: true, sent: to.length });
  } catch (error) {
    console.error('whatsapp-alert failed', error instanceof Error ? error.message : error);
    return res.status(502).json({ message: 'Could not send the alert email' });
  }
}
