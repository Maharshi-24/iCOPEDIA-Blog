import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Empty, fmtDate, Loading, Panel, Pill, timeAgo } from '../shared';

// Automated emails (backend migration 20261130120000_email_automations.sql,
// sender api/email-automation.ts). Shared by /admin/automated-emails and the
// Emails section of /admin/analytics.

export type AutomationId = 'welcome' | 'community_verify';

export const AUTOMATIONS: { id: AutomationId; label: string; short: string; color: string }[] = [
  { id: 'welcome', label: 'Welcome email', short: 'Welcome', color: '#2a78d6' },
  { id: 'community_verify', label: 'Community verification reminder', short: 'Verification reminder', color: '#1baf7a' },
];
export const automationLabel = (id: string) => AUTOMATIONS.find((a) => a.id === id)?.short ?? id;

type TotalRow = {
  automation_id: AutomationId; sent: number; failed: number; unconfirmed: number;
  opened: number; clicked: number; unsubscribed: number; recipients: number;
};
export type WhatsAppRow = {
  automation_id: AutomationId; sent: number; clicked: number; skipped: number;
  not_on_whatsapp: number; opted_out: number; due_now: number;
  // Bot sends only (they have ticks): added by 20261203160000_whatsapp_analytics_ticks.sql.
  by_bot?: number; delivered?: number; read?: number; replied?: number;
  // Taps on {{channel_link}} / {{community_link}}: 20261203180000_whatsapp_channel_community.sql.
  channel_taps?: number; community_taps?: number;
};
type DailyRow = { day: string; automation_id: AutomationId; sent: number; opened: number };
export type EmailAnalytics = {
  days: number;
  totals: TotalRow[];
  daily: DailyRow[];
  due_now: Partial<Record<AutomationId, number>>;
  sent_today: number;
  audience: { users: number; with_email: number; opted_out: number; whatsapp_opted_out?: number; community_verified: number };
  whatsapp?: WhatsAppRow[];
  verified_after_reminder: number;
  reminded_people: number;
};

export function useEmailAnalytics(days: number, refreshKey = 0) {
  const [data, setData] = useState<EmailAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    supabase.rpc('admin_email_analytics', { p_days: days }).then(({ data, error }) => {
      if (!live) return;
      if (error) setError(error.message);
      else setData(data as EmailAnalytics);
    });
    return () => { live = false; };
  }, [days, refreshKey]);
  return { data, error };
}

/** Calls api/email-automation.ts as the signed-in admin. */
export async function emailAutomationCall<T>(body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch('/api/email-automation', {
    method: 'POST',
    headers: { Authorization: `Bearer ${data.session?.access_token ?? ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || `Request failed (${res.status})`);
  return json as T;
}

const n = (v: number) => (v ?? 0).toLocaleString('en-IN');
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

export function StatTile({ label, value, sub, swatch }: { label: string; value: string; sub?: string; swatch?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
        {swatch && <span className="h-2 w-2 rounded-full" style={{ background: swatch }} />} {label}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function EmailTiles({ data }: { data: EmailAnalytics }) {
  const sum = (k: keyof TotalRow) => data.totals.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const sent = sum('sent');
  const due = Object.values(data.due_now).reduce((s, v) => s + (v ?? 0), 0);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <StatTile label="Emails sent" value={n(sent)} sub={`${n(sum('recipients'))} people · ${n(sum('failed'))} failed`} />
      <StatTile label="Opened" value={pct(sum('opened'), sent)} sub={`${n(sum('opened'))} emails opened`} />
      <StatTile label="Button clicked" value={pct(sum('clicked'), sent)} sub={`${n(sum('clicked'))} clicks · ${n(sum('unsubscribed'))} unsubscribed`} />
      <StatTile label="Due now" value={n(due)} sub={`${n(data.sent_today)} sent today (India time)`} />
    </div>
  );
}

const axisProps = { tick: { fontSize: 12, fill: '#64748b' }, stroke: '#e2e8f0', tickLine: false } as const;

function DailyChart({ rows, days }: { rows: DailyRow[]; days: number }) {
  const chart = useMemo(() => {
    const out: Record<string, string | number>[] = [];
    const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const row: Record<string, string | number> = { day: key, label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) };
      for (const a of AUTOMATIONS) row[a.id] = rows.find((r) => r.day === key && r.automation_id === a.id)?.sent ?? 0;
      out.push(row);
    }
    return out;
  }, [rows, days]);

  if (rows.length === 0) return <Empty>No automated emails sent in this period yet.</Empty>;
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid vertical={false} stroke="#f1f5f9" />
          <XAxis dataKey="label" {...axisProps} minTickGap={16} />
          <YAxis allowDecimals={false} {...axisProps} />
          <Tooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 8, borderColor: '#e2e8f0', fontSize: 12 }} />
          <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" iconSize={8} />
          {AUTOMATIONS.map((a) => (
            <Bar key={a.id} dataKey={a.id} name={a.short} stackId="s" fill={a.color} maxBarSize={28} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={cn('px-3 py-2 text-xs font-medium uppercase tracking-wide text-slate-500', right && 'text-right')}>{children}</th>;
}
function Td({ children, right, strong }: { children: React.ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={cn('px-3 py-2', right && 'text-right tabular-nums', strong && 'font-medium text-slate-900')}>{children}</td>;
}

function TotalsTable({ data }: { data: EmailAnalytics }) {
  return (
    <div className="-mx-2 mt-4 overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm text-slate-600">
        <thead className="border-b border-slate-200">
          <tr><Th>Email</Th><Th right>Sent</Th><Th right>Opened</Th><Th right>Clicked</Th><Th right>Unsubscribed</Th><Th right>Failed</Th><Th right>Due now</Th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {AUTOMATIONS.map((a) => {
            const r = data.totals.find((t) => t.automation_id === a.id);
            const sent = r?.sent ?? 0;
            return (
              <tr key={a.id}>
                <Td strong><span className="mr-2 inline-block h-2 w-2 rounded-full align-middle" style={{ background: a.color }} />{a.short}</Td>
                <Td right>{n(sent)}</Td>
                <Td right>{n(r?.opened ?? 0)} <span className="text-slate-400">({pct(r?.opened ?? 0, sent)})</span></Td>
                <Td right>{n(r?.clicked ?? 0)} <span className="text-slate-400">({pct(r?.clicked ?? 0, sent)})</span></Td>
                <Td right>{n(r?.unsubscribed ?? 0)}</Td>
                <Td right>
                  <span className={(r?.failed ?? 0) + (r?.unconfirmed ?? 0) > 0 ? 'font-semibold text-red-600' : ''}>
                    {n((r?.failed ?? 0) + (r?.unconfirmed ?? 0))}
                  </span>
                </Td>
                <Td right>{n(data.due_now[a.id] ?? 0)}</Td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The whole Emails block: tiles, daily chart, per-email table, Community conversion. */
export function EmailAnalyticsBlock({ data }: { data: EmailAnalytics }) {
  const a = data.audience;
  return (
    <div className="space-y-6">
      <EmailTiles data={data} />
      <Panel title="Automated emails sent" description="Per day (India time). Opens are approximate: some mail apps block images, others load them automatically.">
        <DailyChart rows={data.daily} days={data.days} />
        <TotalsTable data={data} />
      </Panel>
      <FailedEmails days={data.days} />
      {data.whatsapp && <WhatsAppStats rows={data.whatsapp} optedOut={a.whatsapp_opted_out ?? 0} />}
      <div className="grid gap-3 md:grid-cols-3">
        <StatTile label="People with an email" value={n(a.with_email)} sub={`of ${n(a.users)} users · ${n(a.opted_out)} unsubscribed`} />
        <StatTile label="Community verified" value={n(a.community_verified)} sub={`${pct(a.community_verified, a.users)} of all users`} />
        <StatTile label="Verified after a reminder" value={n(data.verified_after_reminder)}
          sub={`of ${n(data.reminded_people)} reminded (${pct(data.verified_after_reminder, data.reminded_people)}), all time`} swatch="#1baf7a" />
      </div>
    </div>
  );
}

/** Self-loading section for the Usage analytics page. */
export function EmailAnalyticsSection({ days }: { days: number }) {
  const { data, error } = useEmailAnalytics(days);
  return (
    <section className="space-y-4 pt-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">Emails &amp; WhatsApp</h2>
        <p className="text-sm text-slate-500">Welcome and Community verification messages: automated emails from hello@icopedia.co, and WhatsApp messages sent from the admin queue.</p>
      </div>
      {error ? <Panel><Empty>Couldn't load email stats: {error}</Empty></Panel>
        : !data ? <Panel><Loading /></Panel>
        : <EmailAnalyticsBlock data={data} />}
    </section>
  );
}

// ---------------------------------------------------------------- failures

type FailedRow = {
  automation_id: string; to_email: string; status: 'failed' | 'unconfirmed'; error: string | null; created_at: string;
  user_profiles: { full_name: string | null } | null;
};

type FailedGroup = {
  key: string; automation_id: string; to_email: string; name: string | null;
  attempts: number; last_at: string; error: string | null; status: FailedRow['status']; sentLater: boolean;
};

/** Mail server replies turned into something an admin can act on. */
export function failureReason(error: string | null, status: FailedRow['status']) {
  const e = error ?? '';
  if (status === 'unconfirmed') return { text: 'Delivery not confirmed (may have arrived)', fix: 'Nothing to do; it is not re-sent.' };
  if (/550|recipients were rejected|does not exist|no such user|user unknown|mailbox unavailable/i.test(e)) {
    return { text: 'Email address does not exist', fix: 'Fix the email in the user\'s profile.' };
  }
  if (/ran out of time/i.test(e)) return { text: 'Not sent yet (run ran out of time)', fix: 'Retried automatically.' };
  if (/login|auth|535/i.test(e)) return { text: 'hello@ mailbox login rejected', fix: 'Check MAIL_PASS_HELLO in Vercel.' };
  if (/quota|full|452|552/i.test(e)) return { text: 'Their mailbox is full', fix: 'Retried automatically.' };
  if (/timeout|ETIMEDOUT|ECONN|connection/i.test(e)) return { text: 'Could not reach the mail server', fix: 'Retried automatically.' };
  return { text: e.split('\n')[0].slice(0, 140) || 'Unknown error', fix: '' };
}

const MAX_TRIES = 3; // matches email_candidates(): no retry after 3 failures

/** Which emails failed in the period, one row per person and email. */
export function FailedEmails({ days }: { days: number }) {
  const [rows, setRows] = useState<FailedGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setRows(null);
    const from = new Date(Date.now() - days * 86400_000).toISOString();
    (async () => {
      const { data, error } = await supabase.from('email_sends')
        .select('automation_id, to_email, status, error, created_at, user_profiles(full_name)')
        .eq('channel', 'email').in('status', ['failed', 'unconfirmed']).gte('created_at', from)
        .order('created_at', { ascending: false }).limit(500);
      if (!live) return;
      if (error) { setError(error.message); return; }
      const list = (data as unknown as FailedRow[]) ?? [];
      const groups = new Map<string, FailedGroup>();
      for (const r of list) {
        const key = `${r.automation_id}|${r.to_email}`;
        const g = groups.get(key);
        if (g) { g.attempts += 1; continue; }
        groups.set(key, {
          key, automation_id: r.automation_id, to_email: r.to_email, name: r.user_profiles?.full_name ?? null,
          attempts: 1, last_at: r.created_at, error: r.error, status: r.status, sentLater: false,
        });
      }
      // Did a later attempt get through?
      const emails = [...new Set([...groups.values()].map((g) => g.to_email))];
      if (emails.length) {
        const { data: ok } = await supabase.from('email_sends')
          .select('automation_id, to_email, created_at').eq('channel', 'email').eq('status', 'sent').in('to_email', emails);
        for (const s of (ok as { automation_id: string; to_email: string; created_at: string }[]) ?? []) {
          const g = groups.get(`${s.automation_id}|${s.to_email}`);
          if (g && s.created_at > g.last_at) g.sentLater = true;
        }
      }
      if (live) setRows([...groups.values()]);
    })();
    return () => { live = false; };
  }, [days]);

  const open = rows?.filter((r) => !r.sentLater).length ?? 0;
  return (
    <Panel
      title="Failed emails"
      description="Who didn't get an email in this period, and why. One row per person and email."
      actions={rows && (open > 0 ? <Pill tone="red">{open} not delivered</Pill> : <Pill tone="green">All delivered</Pill>)}
    >
      {error ? <Empty>Couldn't load failures: {error}</Empty>
        : !rows ? <Loading />
        : rows.length === 0 ? <Empty>No failed emails in this period.</Empty>
        : (
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm text-slate-600">
              <thead className="border-b border-slate-200">
                <tr><Th>Person</Th><Th>Email</Th><Th>Reason</Th><Th>Tries</Th><Th>Now</Th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((g) => {
                  const why = failureReason(g.error, g.status);
                  const state = g.sentLater ? <Pill tone="green">Sent later</Pill>
                    : g.status === 'unconfirmed' ? <Pill tone="amber">Not re-sent</Pill>
                    : g.attempts >= MAX_TRIES ? <Pill tone="red">Gave up</Pill>
                    : <Pill tone="blue">Will retry</Pill>;
                  return (
                    <tr key={g.key} className="align-top">
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{g.name || '—'}</div>
                        <div className="text-xs text-slate-500">{g.to_email}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="text-slate-900">{automationLabel(g.automation_id)}</div>
                        <div className="text-xs text-slate-500" title={fmtDate(g.last_at)}>{timeAgo(g.last_at)}</div>
                      </td>
                      <td className="max-w-[320px] px-3 py-2.5">
                        <div className="font-medium text-red-700" title={g.error ?? ''}>{why.text}</div>
                        {why.fix && <div className="text-xs text-slate-500">{why.fix}</div>}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">{g.attempts}</td>
                      <td className="px-3 py-2.5">{state}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </Panel>
  );
}

// ---------------------------------------------------------------- WhatsApp

export const WA_GREEN = '#1a9e55';

/** WhatsApp messages: sent by the bot, or by an admin from the queue (Automated messages -> WhatsApp). */
export function WhatsAppStats({ rows, optedOut }: { rows: WhatsAppRow[]; optedOut: number }) {
  const sum = (k: keyof WhatsAppRow) => rows.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  const sent = sum('sent');
  const bot = sum('by_bot');
  return (
    <Panel title="WhatsApp messages"
      description="Sent by the WhatsApp bot or by an admin from the queue. Delivered, read and replied are known only for the bot's messages (from WhatsApp's ticks); a reply counts if it comes within 7 days. Link taps count the link in the message.">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile label="Sent" value={n(sent)} swatch={WA_GREEN} sub={`${n(bot)} by the bot · ${n(sum('skipped'))} skipped`} />
        <StatTile label="Delivered" value={pct(sum('delivered'), bot)} sub={`${n(sum('delivered'))} of ${n(bot)} bot messages`} />
        <StatTile label="Read" value={pct(sum('read'), bot)} sub={`${n(sum('read'))} blue ticks`} />
        <StatTile label="Replied" value={pct(sum('replied'), bot)} sub={`${n(sum('replied'))} wrote back`} />
        <StatTile label="Link tapped" value={pct(sum('clicked'), sent)} sub={`${n(sum('clicked'))} app · ${n(sum('channel_taps'))} channel · ${n(sum('community_taps'))} community`} />
        <StatTile label="Not on WhatsApp" value={n(sum('not_on_whatsapp'))} sub={`${n(optedOut)} opted out (all time)`} />
      </div>
      <div className="-mx-2 mt-4 overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm text-slate-600">
          <thead className="border-b border-slate-200">
            <tr><Th>Message</Th><Th right>Sent</Th><Th right>Delivered</Th><Th right>Read</Th><Th right>Replied</Th><Th right>Link tapped</Th><Th right>Channel</Th><Th right>Community</Th><Th right>Skipped</Th><Th right>Not on WhatsApp</Th><Th right>Opted out</Th><Th right>Queue</Th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {AUTOMATIONS.map((a) => {
              const r = rows.find((x) => x.automation_id === a.id);
              return (
                <tr key={a.id}>
                  <Td strong><span className="mr-2 inline-block h-2 w-2 rounded-full align-middle" style={{ background: a.color }} />{a.short}</Td>
                  <Td right>{n(r?.sent ?? 0)}</Td>
                  <Td right>{n(r?.delivered ?? 0)} <span className="text-slate-400">({pct(r?.delivered ?? 0, r?.by_bot ?? 0)})</span></Td>
                  <Td right>{n(r?.read ?? 0)} <span className="text-slate-400">({pct(r?.read ?? 0, r?.by_bot ?? 0)})</span></Td>
                  <Td right>{n(r?.replied ?? 0)} <span className="text-slate-400">({pct(r?.replied ?? 0, r?.by_bot ?? 0)})</span></Td>
                  <Td right>{n(r?.clicked ?? 0)} <span className="text-slate-400">({pct(r?.clicked ?? 0, r?.sent ?? 0)})</span></Td>
                  <Td right>{n(r?.channel_taps ?? 0)}</Td>
                  <Td right>{n(r?.community_taps ?? 0)}</Td>
                  <Td right>{n(r?.skipped ?? 0)}</Td>
                  <Td right><span className={(r?.not_on_whatsapp ?? 0) > 0 ? 'font-semibold text-red-600' : ''}>{n(r?.not_on_whatsapp ?? 0)}</span></Td>
                  <Td right>{n(r?.opted_out ?? 0)}</Td>
                  <Td right>{n(r?.due_now ?? 0)}</Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
