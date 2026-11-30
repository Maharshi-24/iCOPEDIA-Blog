import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import { renderEmail, type EmailContent } from './_lib/email-template.js';
import { isAdmin, rpc } from './_lib/supabase.js';

// Automated emails (welcome + Community verification reminder), sent as
// hello@icopedia.co. Who gets what, and when, is decided in the database
// (backend migration 20261130120000_email_automations.sql); this function
// only renders and delivers.
//
// POST, header x-cron-secret   -> run a batch (pg_cron via pg_net, every 10 min)
// POST {action:'run'}  + admin -> run a batch now ("Send due emails now")
// POST {action:'test'} + admin -> send the given (unsaved) content to one address
//
// Env: EMAIL_CRON_SECRET (same value as Vault secret email_cron_secret),
//      MAIL_PASS_HELLO (already used by the Email page),
//      AUTOMATION_MAILBOX (optional, default "hello").

const MAIL_DOMAIN = process.env.MAIL_DOMAIN || 'icopedia.co';
const MAIL_HOST = process.env.MAIL_HOST || 'mail.icopedia.co';
const MAILBOX = (process.env.AUTOMATION_MAILBOX || 'hello').toLowerCase();
const FROM_ADDRESS = `${MAILBOX}@${MAIL_DOMAIN}`;
const TRACK_BASE = 'https://icopedia.co/api/email-track';
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
// Stop starting new sends after this, so the batch report always gets back
// before Vercel's 60 s limit. Unsent ones are retried by a later run.
const TIME_BUDGET_MS = 40_000;
// Gentle on the shared cPanel mail server.
const PAUSE_BETWEEN_MS = 400;

type Settings = { sender_name: string; reply_to: string };
type Automation = EmailContent & { id: string };
type Job = { id: string; automation_id: string; email: string; full_name: string | null; company_name: string | null };
type Claim = { settings: Settings; automations: Record<string, Automation>; jobs: Job[] };
type Result = { id: string; ok: boolean; subject?: string; message_id?: string; error?: string };

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function cronSecret(): string {
  const s = process.env.EMAIL_CRON_SECRET ?? '';
  if (s.length < 32) throw new HttpError(500, 'EMAIL_CRON_SECRET is not set in Vercel');
  return s;
}

function secretMatches(given: unknown): boolean {
  const expected = process.env.EMAIL_CRON_SECRET ?? '';
  if (typeof given !== 'string' || expected.length < 32 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function transport() {
  const pass = process.env[`MAIL_PASS_${MAILBOX.replace(/\./g, '_').toUpperCase()}`];
  if (!pass) throw new HttpError(500, `${FROM_ADDRESS} has no password set in Vercel`);
  return nodemailer.createTransport({
    host: MAIL_HOST, port: 465, secure: true, pool: true, maxConnections: 1,
    auth: { user: FROM_ADDRESS, pass },
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function friendlySmtpError(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  if (/auth|535|credentials/i.test(msg)) return `The mail server rejected the login for ${FROM_ADDRESS}`;
  return msg.slice(0, 400);
}

async function runBatch() {
  const started = Date.now();
  const secret = cronSecret();
  const claim = await rpc<Claim>('email_automation_claim', { p_secret: secret });
  const jobs = claim.jobs ?? [];
  if (jobs.length === 0) return { claimed: 0, sent: 0, failed: 0 };

  const results: Result[] = [];
  let mailer: ReturnType<typeof transport> | null = null;
  try {
    mailer = transport();
    for (const job of jobs) {
      if (Date.now() - started > TIME_BUDGET_MS) {
        results.push({ id: job.id, ok: false, error: 'Not sent: the run ran out of time; it will be retried' });
        continue;
      }
      const content = claim.automations[job.automation_id];
      if (!content) {
        results.push({ id: job.id, ok: false, error: 'Unknown automation' });
        continue;
      }
      const unsubscribe = `${TRACK_BASE}?u=${job.id}`;
      const mail = renderEmail(content, job, {
        button: `${TRACK_BASE}?c=${job.id}`,
        unsubscribe,
        pixel: `${TRACK_BASE}?o=${job.id}`,
      });
      const messageId = `<${randomUUID()}@${MAIL_DOMAIN}>`;
      try {
        await mailer.sendMail({
          from: { name: claim.settings.sender_name || 'iCOPEDIA', address: FROM_ADDRESS },
          replyTo: claim.settings.reply_to || FROM_ADDRESS,
          to: job.email,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          messageId,
          headers: {
            'List-Unsubscribe': `<${unsubscribe}>, <mailto:${FROM_ADDRESS}?subject=unsubscribe>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            'Auto-Submitted': 'auto-generated',
            // Keeps Gmail from threading separate reminders together.
            'X-Entity-Ref-ID': job.id,
          },
        });
        results.push({ id: job.id, ok: true, subject: mail.subject, message_id: messageId });
      } catch (error) {
        console.error('email-automation send failed', job.automation_id, friendlySmtpError(error));
        results.push({ id: job.id, ok: false, subject: mail.subject, error: friendlySmtpError(error) });
      }
      await sleep(PAUSE_BETWEEN_MS);
    }
  } catch (error) {
    // Couldn't even set up the mailer: every claimed job fails (and is retried later).
    const msg = error instanceof Error ? error.message : String(error);
    for (const job of jobs) if (!results.some((r) => r.id === job.id)) results.push({ id: job.id, ok: false, error: msg });
  } finally {
    mailer?.close();
  }

  // Rows the database never hears about become "unconfirmed" (never re-sent),
  // so try hard to report.
  for (let attempt = 1; ; attempt++) {
    try {
      await rpc('email_automation_report', { p_secret: secret, p_results: results });
      break;
    } catch (error) {
      if (attempt >= 3) throw error;
      await sleep(1000 * attempt);
    }
  }
  const sent = results.filter((r) => r.ok).length;
  return { claimed: jobs.length, sent, failed: jobs.length - sent };
}

async function sendTest(body: Record<string, unknown>) {
  const to = String(body.to ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) throw new HttpError(400, 'Enter a valid email address for the test');
  const c = (body.content ?? {}) as Partial<EmailContent>;
  const content: EmailContent = {
    subject: String(c.subject ?? '').slice(0, 200),
    preheader: String(c.preheader ?? '').slice(0, 200),
    heading: String(c.heading ?? '').slice(0, 200),
    body: String(c.body ?? '').slice(0, 5000),
    button_label: String(c.button_label ?? '').slice(0, 40),
    button_url: /^https:\/\/\S+$/.test(String(c.button_url ?? '')) ? String(c.button_url) : '',
    signoff: String(c.signoff ?? '').slice(0, 200),
  };
  if (!content.subject.trim() || !content.body.trim()) throw new HttpError(400, 'Subject and message are required');
  const recipient = { full_name: String(body.sample_name ?? '') || null, company_name: String(body.sample_company ?? '') || null };
  const mail = renderEmail(content, recipient, { unsubscribe: `${TRACK_BASE}?u=test` });
  const mailer = transport();
  try {
    await mailer.sendMail({
      from: { name: String(body.sender_name ?? '') || 'iCOPEDIA', address: FROM_ADDRESS },
      replyTo: FROM_ADDRESS,
      to,
      subject: `[Test] ${mail.subject}`,
      html: mail.html,
      text: mail.text,
    });
  } catch (error) {
    throw new HttpError(502, friendlySmtpError(error));
  } finally {
    mailer.close();
  }
  return { message: `Test sent to ${to}` };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }
  try {
    if (secretMatches(req.headers['x-cron-secret'])) {
      return res.status(200).json(await runBatch());
    }
    if (!(await isAdmin(req))) return res.status(403).json({ message: 'Admins only' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.action === 'run') return res.status(200).json(await runBatch());
    if (body.action === 'test') return res.status(200).json(await sendTest(body));
    return res.status(400).json({ message: 'Unknown action' });
  } catch (error) {
    if (error instanceof HttpError) return res.status(error.status).json({ message: error.message });
    console.error('email-automation error', error);
    return res.status(500).json({ message: error instanceof Error ? error.message : 'Unexpected error' });
  }
}
