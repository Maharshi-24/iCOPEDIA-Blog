import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Empty, Loading, Panel } from '../shared';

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
type DailyRow = { day: string; automation_id: AutomationId; sent: number; opened: number };
export type EmailAnalytics = {
  days: number;
  totals: TotalRow[];
  daily: DailyRow[];
  due_now: Partial<Record<AutomationId, number>>;
  sent_today: number;
  audience: { users: number; with_email: number; opted_out: number; community_verified: number };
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
                <Td right>{n((r?.failed ?? 0) + (r?.unconfirmed ?? 0))}</Td>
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
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">Emails</h2>
        <p className="text-sm text-slate-500">Automated emails from hello@icopedia.co: welcome and Community verification reminders.</p>
      </div>
      {error ? <Panel><Empty>Couldn't load email stats: {error}</Empty></Panel>
        : !data ? <Panel><Loading /></Panel>
        : <EmailAnalyticsBlock data={data} />}
    </section>
  );
}
