import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Monitor, RefreshCw, Send, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { useAdminAuth } from '../auth';
import { attempt, Confirm, Empty, fmtDate, Loading, PageHeader, Panel, Pill, Spinner, timeAgo } from '../shared';
import { personalise, renderEmail, type EmailContent } from '../../../api/_lib/email-template';
import {
  AUTOMATIONS, automationLabel, EmailAnalyticsBlock, emailAutomationCall, useEmailAnalytics, type AutomationId,
} from './emailShared';
import { WhatsAppTab, type WaAutomation } from './WhatsAppQueue';

// Welcome + Community verification reminder, sent from hello@icopedia.co.
// Who is due is decided by the database (email_candidates() in backend
// migration 20261130120000_email_automations.sql); pg_cron checks every
// 10 minutes. Content and rules here are the only knobs.

type Automation = EmailContent & Omit<WaAutomation, 'id' | 'active_since'> & {
  id: AutomationId;
  enabled: boolean;
  delay_hours: number;
  repeat_days: number;
  max_sends: number;
  active_since: string | null;
  updated_at: string;
};

type Settings = {
  sender_name: string;
  reply_to: string;
  min_gap_hours: number;
  daily_cap: number;
  batch_size: number;
  send_start_hour: number;
  send_end_hour: number;
  updated_at: string;
};

type Tab = AutomationId | 'whatsapp' | 'rules' | 'log' | 'stats';
const TABS: { id: Tab; label: string }[] = [
  { id: 'stats', label: 'Overview' },
  { id: 'welcome', label: 'Welcome email' },
  { id: 'community_verify', label: 'Verification reminder' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'rules', label: 'Sending rules' },
  { id: 'log', label: 'Send log' },
];

export default function AutomatedEmails() {
  const [tab, setTab] = useState<Tab>('stats');
  const [autos, setAutos] = useState<Automation[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  const load = useCallback(async () => {
    const [a, s] = await Promise.all([
      supabase.from('email_automations').select('*').order('id', { ascending: false }),
      supabase.from('email_settings').select('*').maybeSingle(),
    ]);
    setError(a.error?.message ?? s.error?.message ?? null);
    setAutos((a.data as Automation[]) ?? []);
    setSettings((s.data as Settings) ?? null);
    setRefresh((r) => r + 1);
  }, []);
  useEffect(() => { load(); }, [load]);

  const stats = useEmailAnalytics(30, refresh);
  const due = stats.data ? Object.values(stats.data.due_now).reduce((s, v) => s + (v ?? 0), 0) : 0;
  const anyOn = autos?.some((a) => a.enabled);

  return (
    <>
      <PageHeader
        title="Automated messages"
        description={<>Sent automatically from <span className="font-medium text-slate-700">hello@icopedia.co</span>. The server checks every 10 minutes who is due, following the sending rules, so nobody gets spammed.</>}
        actions={
          <Confirm
            trigger={
              <Button variant="outline" disabled={!anyOn || due === 0}>
                <RefreshCw className="mr-2 h-4 w-4" /> Send due now{due > 0 ? ` (${due})` : ''}
              </Button>
            }
            title={`Send ${due} due email${due === 1 ? '' : 's'} now?`}
            description="These would go out within 10 minutes anyway. All sending rules still apply."
            confirmLabel="Send now"
            onConfirm={async () => {
              try {
                const r = await emailAutomationCall<{ sent: number; failed: number }>({ action: 'run' });
                if (r.failed) toast.warning(`Sent ${r.sent}, ${r.failed} failed. See the Send log.`);
                else toast.success(`Sent ${r.sent} email${r.sent === 1 ? '' : 's'}`);
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
              }
              load();
            }}
          />
        }
      />

      <div className="mb-6 flex gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-white p-1">
        {TABS.map((t) => {
          const auto = autos?.find((a) => a.id === t.id);
          return (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={cn('flex shrink-0 items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors',
                tab === t.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>
              {t.label}
              {auto && <span className={cn('h-1.5 w-1.5 rounded-full', auto.enabled ? 'bg-emerald-400' : 'bg-slate-300')} />}
              {t.id === 'whatsapp' && autos && <span className={cn('h-1.5 w-1.5 rounded-full', autos.some((a) => a.wa_enabled) ? 'bg-emerald-400' : 'bg-slate-300')} />}
            </button>
          );
        })}
      </div>

      {error ? <Panel><Empty>Couldn't load automated emails: {error}</Empty></Panel>
        : !autos || !settings ? <Panel><Loading /></Panel>
        : tab === 'stats' ? <Overview autos={autos} stats={stats} onOpen={setTab} />
        : tab === 'whatsapp' ? <WhatsAppTab autos={autos} onSaved={load} />
        : tab === 'rules' ? <Rules settings={settings} onSaved={load} />
        : tab === 'log' ? <SendLog />
        : <Editor key={tab} row={autos.find((a) => a.id === tab)!} settings={settings} onSaved={load} />}
    </>
  );
}

// ---------------------------------------------------------------- overview

function Overview({ autos, stats, onOpen }: {
  autos: Automation[]; stats: ReturnType<typeof useEmailAnalytics>; onOpen: (t: Tab) => void;
}) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        {AUTOMATIONS.map((meta) => {
          const a = autos.find((x) => x.id === meta.id);
          if (!a) return null;
          return (
            <button key={meta.id} onClick={() => onOpen(meta.id)}
              className="group rounded-xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:border-slate-300 hover:shadow">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: meta.color }} />
                  <span className="font-semibold text-slate-900">{meta.label}</span>
                </div>
                {a.enabled ? <Pill tone="green">On</Pill> : <Pill>Off</Pill>}
              </div>
              <p className="mt-2 line-clamp-1 text-sm text-slate-700">“{a.subject}”</p>
              <p className="mt-1 text-xs text-slate-500">{scheduleSummary(a)}</p>
              <p className="mt-3 text-xs font-medium text-slate-900 group-hover:underline">Edit content and schedule →</p>
            </button>
          );
        })}
      </div>
      {stats.error ? <Panel><Empty>Couldn't load stats: {stats.error}</Empty></Panel>
        : !stats.data ? <Panel><Loading /></Panel>
        : (
          <>
            <p className="-mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Last 30 days</p>
            <EmailAnalyticsBlock data={stats.data} />
          </>
        )}
    </div>
  );
}

function scheduleSummary(a: Pick<Automation, 'id' | 'delay_hours' | 'repeat_days' | 'max_sends' | 'active_since'>) {
  const after = a.delay_hours === 0 ? 'right after sign-up' : `${hoursText(a.delay_hours)} after sign-up`;
  const who = a.active_since ? `people who signed up since ${fmtDate(a.active_since, false)}` : 'everyone with an email';
  if (a.id === 'welcome') return `Once, ${after}, to ${who}.`;
  return `To ${who} who isn't verified yet: first ${after}, then every ${a.repeat_days} day${a.repeat_days === 1 ? '' : 's'}, at most ${a.max_sends} time${a.max_sends === 1 ? '' : 's'}. Stops once they request verification.`;
}

const hoursText = (h: number) => (h % 24 === 0 && h >= 24 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`);

// ---------------------------------------------------------------- editor

const CONTENT_KEYS: (keyof EmailContent)[] = ['subject', 'preheader', 'heading', 'body', 'button_label', 'button_url', 'signoff'];

function Editor({ row, settings, onSaved }: { row: Automation; settings: Settings; onSaved: () => void }) {
  const { profile } = useAdminAuth();
  const isReminder = row.id === 'community_verify';
  const [draft, setDraft] = useState<Automation>(row);
  const [saving, setSaving] = useState(false);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  useEffect(() => setDraft(row), [row]);

  const set = <K extends keyof Automation>(k: K, v: Automation[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const content: EmailContent = Object.fromEntries(CONTENT_KEYS.map((k) => [k, draft[k] ?? ''])) as EmailContent;

  const sample = { full_name: profile?.full_name || 'Rahul Sharma', company_name: 'Acme Coatings' };
  const preview = useMemo(
    () => renderEmail(content, sample, { unsubscribe: '#' }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(content), sample.full_name],
  );

  const problems: string[] = [];
  if (!draft.subject.trim()) problems.push('Subject is required');
  if (!draft.body.trim()) problems.push('Message is required');
  if (draft.button_label.trim() && !/^https:\/\/\S+$/.test(draft.button_url.trim())) problems.push('Button link must start with https://');
  if (!Number.isInteger(draft.delay_hours) || draft.delay_hours < 0 || draft.delay_hours > 720) problems.push('Wait must be 0–720 hours');
  if (isReminder && (!Number.isInteger(draft.repeat_days) || draft.repeat_days < 1 || draft.repeat_days > 90)) problems.push('Repeat must be 1–90 days');
  if (isReminder && (!Number.isInteger(draft.max_sends) || draft.max_sends < 1 || draft.max_sends > 10)) problems.push('Reminders must be 1–10');

  const dirty = JSON.stringify(pick(draft)) !== JSON.stringify(pick(row));

  async function save(next: Automation = draft, message = 'Saved') {
    setSaving(true);
    const ok = await attempt(() => supabase.from('email_automations').update({
      ...Object.fromEntries(CONTENT_KEYS.map((k) => [k, String(next[k] ?? '').trim()])),
      body: next.body.trim(),
      enabled: next.enabled,
      delay_hours: next.delay_hours,
      repeat_days: next.repeat_days,
      max_sends: next.max_sends,
      active_since: next.active_since,
    }).eq('id', row.id), message);
    setSaving(false);
    if (ok) onSaved();
  }

  async function sendTest() {
    setTesting(true);
    try {
      const r = await emailAutomationCall<{ message: string }>({
        action: 'test', to: testTo, content, sample_name: sample.full_name, sample_company: sample.company_name,
        sender_name: settings.sender_name,
      });
      toast.success(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
    setTesting(false);
  }

  const toggleLabel = row.enabled ? 'Turn off' : 'Turn on';

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="space-y-6">
        <Panel
          title={AUTOMATIONS.find((a) => a.id === row.id)?.label}
          description={`Changed ${timeAgo(row.updated_at)}`}
          actions={row.enabled ? <Pill tone="green">On, sending</Pill> : <Pill>Off</Pill>}
        >
          <div className="flex flex-col gap-3 rounded-lg bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-slate-700">{scheduleSummary(draft)}</p>
            <Confirm
              trigger={<Button size="sm" disabled={saving || (!row.enabled && (problems.length > 0 || dirty))}
                className={row.enabled ? '' : 'bg-emerald-600 text-white hover:bg-emerald-700'}
                variant={row.enabled ? 'outline' : 'default'}>{toggleLabel}</Button>}
              title={row.enabled ? 'Stop sending this email?' : 'Start sending this email?'}
              description={row.enabled
                ? 'Nobody new will get it. Emails already sent are not affected.'
                : <>It goes to real people from hello@icopedia.co, starting within 10 minutes.<br /><br />{scheduleSummary(row)}<br /><br />Send yourself a test first if you haven't.</>}
              confirmLabel={toggleLabel}
              destructive={row.enabled}
              onConfirm={() => save({ ...row, enabled: !row.enabled }, row.enabled ? 'Turned off' : 'Turned on: sending starts within 10 minutes')}
            />
          </div>
          {!row.enabled && dirty && <p className="mt-2 text-xs text-slate-500">Save your changes before turning it on.</p>}
        </Panel>

        <Panel title="Who gets it and when">
          <div className="space-y-5">
            <div>
              <div className="text-sm font-medium text-slate-900">Send to</div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <Choice active={draft.active_since === null} onClick={() => set('active_since', null)}
                  title={isReminder ? 'Everyone not yet verified' : 'Everyone, including existing users'}
                  hint={isReminder ? 'Existing users too, in small daily batches' : 'People who signed up earlier get it too'} />
                <Choice active={draft.active_since !== null}
                  onClick={() => set('active_since', row.active_since ?? new Date().toISOString())}
                  title="Only new sign-ups"
                  hint={draft.active_since ? `Signed up since ${fmtDate(draft.active_since)}` : 'From now on'} />
              </div>
            </div>
            <div className={cn('grid gap-4', isReminder ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
              <NumberField id="delay" label={isReminder ? 'First reminder after sign-up' : 'Send after sign-up'} suffix="hours"
                value={draft.delay_hours} min={0} max={720} onChange={(v) => set('delay_hours', v)}
                hint={draft.delay_hours === 0 ? 'Straight away (next check)' : hoursText(draft.delay_hours)} />
              {isReminder && (
                <>
                  <NumberField id="repeat" label="Repeat every" suffix="days" value={draft.repeat_days} min={1} max={90}
                    onChange={(v) => set('repeat_days', v)} hint="Until they request verification" />
                  <NumberField id="max" label="At most" suffix="emails" value={draft.max_sends} min={1} max={10}
                    onChange={(v) => set('max_sends', v)} hint="Per person, ever" />
                </>
              )}
            </div>
            {isReminder && (
              <p className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500">
                Never sent to admins, verified members, banned users, people waiting for review or turned down, or anyone who unsubscribed.
                Only between {settings.send_start_hour}:00 and {settings.send_end_hour}:00 India time, and never within {hoursText(settings.min_gap_hours)} of another email.
              </p>
            )}
          </div>
        </Panel>

        <Panel title="Content" description={<>Personalise with <Code>{'{{first_name}}'}</Code> <Code>{'{{name}}'}</Code> <Code>{'{{company}}'}</Code></>}>
          <div className="space-y-4">
            <Field id="subject" label="Subject" value={draft.subject} max={200} onChange={(v) => set('subject', v)} />
            <Field id="preheader" label="Preview text" hint="Grey line shown after the subject in the inbox" value={draft.preheader} max={200} onChange={(v) => set('preheader', v)} />
            <Field id="heading" label="Heading" value={draft.heading} max={200} onChange={(v) => set('heading', v)} />
            <div>
              <Label htmlFor="body">Message</Label>
              <Textarea id="body" rows={12} maxLength={5000} value={draft.body} onChange={(e) => set('body', e.target.value)}
                className="mt-1 font-mono text-[13px] leading-relaxed" />
              <p className="mt-1 text-xs text-slate-500">
                Blank line = new paragraph · <Code>- item</Code> bullet · <Code>1. step</Code> numbered step · <Code>**bold**</Code>
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1fr_1.6fr]">
              <Field id="btn" label="Button text" hint="Empty = no button" value={draft.button_label} max={40} onChange={(v) => set('button_label', v)} />
              <Field id="url" label="Button link" value={draft.button_url} max={500} onChange={(v) => set('button_url', v)} placeholder="https://icopedia.co" />
            </div>
            <div>
              <Label htmlFor="signoff">Sign-off</Label>
              <Textarea id="signoff" rows={2} maxLength={200} value={draft.signoff} onChange={(e) => set('signoff', e.target.value)} className="mt-1" />
            </div>
          </div>
        </Panel>

        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur">
          <Button disabled={!dirty || problems.length > 0 || saving} onClick={() => save()} className="bg-slate-900 text-white hover:bg-slate-800">
            {saving && <Spinner className="mr-2" />} Save changes
          </Button>
          {dirty && <Button variant="ghost" disabled={saving} onClick={() => setDraft(row)}>Undo</Button>}
          {problems.length > 0 && <span className="text-xs text-red-600">{problems[0]}</span>}
          {!dirty && problems.length === 0 && <span className="text-xs text-slate-500">All changes saved</span>}
        </div>
      </div>

      <div className="space-y-4 xl:sticky xl:top-6 xl:self-start">
        <Panel
          title="Preview"
          description={`As ${sample.full_name.split(' ')[0]} would see it`}
          actions={
            <div className="flex rounded-lg border border-slate-200 p-0.5">
              {(['desktop', 'mobile'] as const).map((d) => (
                <button key={d} onClick={() => setDevice(d)} aria-label={d}
                  className={cn('rounded-md px-2.5 py-1', device === d ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-100')}>
                  {d === 'desktop' ? <Monitor className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}
                </button>
              ))}
            </div>
          }
        >
          <div className="mb-3 rounded-lg border border-slate-200 px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-sm font-semibold text-slate-900">{settings.sender_name}</span>
              <span className="shrink-0 text-xs text-slate-400">hello@icopedia.co</span>
            </div>
            <div className="truncate text-sm text-slate-900">{preview.subject || <span className="text-slate-400">No subject</span>}</div>
            <div className="truncate text-xs text-slate-500">{personalise(content.preheader, sample)}</div>
          </div>
          <div className="flex justify-center overflow-hidden rounded-lg border border-slate-200 bg-[#F3F4F2]">
            <iframe title="Email preview" srcDoc={preview.html} sandbox=""
              className="h-[720px] border-0 bg-[#F3F4F2] transition-all"
              style={{ width: device === 'mobile' ? 375 : '100%' }} />
          </div>
        </Panel>

        <Panel title="Send a test" description="Uses the content above, even unsaved. The subject starts with [Test].">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); sendTest(); }}>
            <Input type="email" required placeholder="you@icopedia.co" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
            <Button type="submit" disabled={testing || !testTo || problems.length > 0} className="shrink-0 bg-slate-900 text-white hover:bg-slate-800">
              {testing ? <Spinner className="mr-2" /> : <Send className="mr-2 h-4 w-4" />} Send test
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}

const pick = (a: Automation) => ({
  ...Object.fromEntries(CONTENT_KEYS.map((k) => [k, a[k]])),
  delay_hours: a.delay_hours, repeat_days: a.repeat_days, max_sends: a.max_sends, active_since: a.active_since,
});

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-700">{children}</code>;
}

function Choice({ active, onClick, title, hint }: { active: boolean; onClick: () => void; title: string; hint: string }) {
  return (
    <button type="button" onClick={onClick} role="radio" aria-checked={active}
      className={cn('rounded-lg border px-3 py-2.5 text-left transition-colors',
        active ? 'border-slate-900 bg-slate-900/[0.03] ring-1 ring-slate-900' : 'border-slate-200 hover:border-slate-300')}>
      <div className="text-sm font-medium text-slate-900">{title}</div>
      <div className="text-xs text-slate-500">{hint}</div>
    </button>
  );
}

function Field({ id, label, value, onChange, max, hint, placeholder }: {
  id: string; label: string; value: string; onChange: (v: string) => void; max: number; hint?: string; placeholder?: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <Label htmlFor={id}>{label}</Label>
        {hint && <span className="text-xs text-slate-400">{hint}</span>}
      </div>
      <Input id={id} value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="mt-1" />
    </div>
  );
}

function NumberField({ id, label, value, onChange, min, max, suffix, hint }: {
  id: string; label: string; value: number; onChange: (v: number) => void; min: number; max: number; suffix: string; hint?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const bad = !(Number.isInteger(Number(text)) && Number(text) >= min && Number(text) <= max) || text === '';
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative mt-1">
        <Input id={id} type="number" inputMode="numeric" min={min} max={max} value={text} aria-invalid={bad} className="pr-16"
          onChange={(e) => { setText(e.target.value); const v = Number(e.target.value); onChange(e.target.value === '' ? NaN : v); }} />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">{suffix}</span>
      </div>
      <p className={cn('mt-1 text-xs', bad ? 'text-red-600' : 'text-slate-500')}>{bad ? `${min} to ${max}` : hint}</p>
    </div>
  );
}

// ---------------------------------------------------------------- rules

function Rules({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [d, setD] = useState(settings);
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(settings), [settings]);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setD((x) => ({ ...x, [k]: v }));

  const okInt = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  const valid = d.sender_name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.reply_to.trim())
    && okInt(d.min_gap_hours, 0, 720) && okInt(d.daily_cap, 1, 2000) && okInt(d.batch_size, 1, 50)
    && okInt(d.send_start_hour, 0, 23) && okInt(d.send_end_hour, 1, 24) && d.send_start_hour < d.send_end_hour;
  const keys: (keyof Settings)[] = ['sender_name', 'reply_to', 'min_gap_hours', 'daily_cap', 'batch_size', 'send_start_hour', 'send_end_hour'];
  const dirty = keys.some((k) => d[k] !== settings[k]);

  async function save() {
    setSaving(true);
    const ok = await attempt(() => supabase.from('email_settings').update({
      ...Object.fromEntries(keys.map((k) => [k, typeof d[k] === 'string' ? (d[k] as string).trim() : d[k]])),
    }).eq('id', true), 'Sending rules saved');
    setSaving(false);
    if (ok) onSaved();
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <Panel title="Sending rules" description={`Apply to every automated email. Changed ${timeAgo(settings.updated_at)}.`}>
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="sender" label="Sender name" value={d.sender_name} max={60} onChange={(v) => set('sender_name', v)} />
            <Field id="reply" label="Replies go to" value={d.reply_to} max={200} onChange={(v) => set('reply_to', v)} />
          </div>
          <div>
            <div className="mb-2 text-sm font-semibold text-slate-900">No spam</div>
            <div className="grid gap-4 sm:grid-cols-3">
              <NumberField id="gap" label="Gap between emails" suffix="hours" min={0} max={720} value={d.min_gap_hours}
                onChange={(v) => set('min_gap_hours', v)} hint={`One email per person per ${hoursText(d.min_gap_hours)}`} />
              <NumberField id="cap" label="Daily limit" suffix="emails" min={1} max={2000} value={d.daily_cap}
                onChange={(v) => set('daily_cap', v)} hint="All automated email, per day" />
              <NumberField id="batch" label="Batch size" suffix="per run" min={1} max={50} value={d.batch_size}
                onChange={(v) => set('batch_size', v)} hint={`Up to ${Number.isFinite(d.batch_size) ? d.batch_size * 6 : '…'} an hour`} />
            </div>
          </div>
          <div>
            <div className="mb-2 text-sm font-semibold text-slate-900">Reminder sending hours (India time)</div>
            <div className="grid max-w-md gap-4 sm:grid-cols-2">
              <NumberField id="from" label="From" suffix=":00" min={0} max={23} value={d.send_start_hour} onChange={(v) => set('send_start_hour', v)} />
              <NumberField id="to" label="Until" suffix=":00" min={1} max={24} value={d.send_end_hour} onChange={(v) => set('send_end_hour', v)} />
            </div>
            {d.send_start_hour >= d.send_end_hour && <p className="mt-1 text-xs text-red-600">"From" must be before "Until"</p>}
          </div>
          <div className="flex gap-2">
            <Button disabled={!dirty || !valid || saving} onClick={save} className="bg-slate-900 text-white hover:bg-slate-800">
              {saving && <Spinner className="mr-2" />} Save
            </Button>
            {dirty && <Button variant="ghost" onClick={() => setD(settings)}>Undo</Button>}
          </div>
        </div>
      </Panel>
      <Panel title="How spam is prevented">
        <ul className="space-y-3 text-sm text-slate-600">
          {[
            ['One at a time', `Nobody gets more than one automated email every ${hoursText(settings.min_gap_hours)}.`],
            ['Reminders stop', 'The verification reminder repeats on its interval, stops at its maximum, and stops as soon as the person asks for verification.'],
            ['Polite hours', `Reminders only go out ${settings.send_start_hour}:00–${settings.send_end_hour}:00 India time. The welcome email goes straight away.`],
            ['Small batches', `At most ${settings.batch_size} every 10 minutes and ${settings.daily_cap} a day, so the mail server never looks like a spammer.`],
            ['One-click unsubscribe', 'Every email has an Unsubscribe link and the header Gmail and Apple Mail use for their own unsubscribe button.'],
            ['Never twice by mistake', 'If a delivery can\'t be confirmed it is counted as sent, not retried.'],
          ].map(([t, s]) => (
            <li key={t}><span className="font-medium text-slate-900">{t}.</span> {s}</li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- log

type LogRow = {
  id: string; automation_id: string; channel: 'email' | 'whatsapp'; to_email: string | null; to_phone: string | null;
  subject: string | null; status: 'sending' | 'sent' | 'failed' | 'unconfirmed' | 'skipped';
  error: string | null; created_at: string; sent_at: string | null; opened_at: string | null; clicked_at: string | null;
  unsubscribed_at: string | null; user_profiles: { full_name: string | null } | null;
};

const PAGE = 50;

function SendLog() {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [filter, setFilter] = useState<'all' | AutomationId | 'whatsapp' | 'failed'>('all');
  const [limit, setLimit] = useState(PAGE);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let q = supabase.from('email_sends')
      .select('id, automation_id, channel, to_email, to_phone, subject, status, error, created_at, sent_at, opened_at, clicked_at, unsubscribed_at, user_profiles(full_name)')
      .order('created_at', { ascending: false }).limit(limit + 1);
    if (filter === 'failed') q = q.in('status', ['failed', 'unconfirmed']);
    else if (filter === 'whatsapp') q = q.eq('channel', 'whatsapp');
    else if (filter !== 'all') q = q.eq('automation_id', filter);
    q.then(({ data, error }) => {
      if (error) { toast.error(error.message); setRows([]); return; }
      const list = (data as unknown as LogRow[]) ?? [];
      setMore(list.length > limit);
      setRows(list.slice(0, limit));
    });
  }, [filter, limit]);

  return (
    <Panel title="Send log" description="Every automated email, newest first."
      actions={
        <div className="flex flex-wrap gap-1 rounded-lg border border-slate-200 p-0.5">
          {([['all', 'All'], ...AUTOMATIONS.map((a) => [a.id, a.short]), ['whatsapp', 'WhatsApp'], ['failed', 'Problems']] as [typeof filter, string][]).map(([k, l]) => (
            <button key={k} onClick={() => { setFilter(k); setLimit(PAGE); setRows(null); }}
              className={cn('rounded-md px-2.5 py-1 text-xs font-medium', filter === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>{l}</button>
          ))}
        </div>
      }>
      {!rows ? <Loading /> : rows.length === 0 ? <Empty>No emails yet.</Empty> : (
        <>
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm text-slate-600">
              <thead className="border-b border-slate-200">
                <tr className="text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2 font-medium">When</th><th className="px-3 py-2 font-medium">To</th>
                  <th className="px-3 py-2 font-medium">Email</th><th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Engagement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs" title={fmtDate(r.created_at)}>{timeAgo(r.created_at)}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">{r.user_profiles?.full_name || '—'}</div>
                      <div className="text-xs text-slate-500">{r.channel === 'whatsapp' ? `+${r.to_phone}` : r.to_email}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1.5 text-slate-900">
                        {automationLabel(r.automation_id)}
                        <span className={cn('rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide',
                          r.channel === 'whatsapp' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600')}>
                          {r.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}
                        </span>
                      </div>
                      <div className="max-w-[260px] truncate text-xs text-slate-500" title={r.subject ?? ''}>{r.subject}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      {r.status === 'sent' ? <Pill tone="green">Sent</Pill>
                        : r.status === 'sending' ? <Pill tone="blue">Sending</Pill>
                        : r.status === 'unconfirmed' ? <Pill tone="amber">Unconfirmed</Pill>
                        : r.status === 'skipped' ? <Pill>{r.error === 'Opted out' ? 'Opted out' : 'Skipped'}</Pill>
                        : <Pill tone="red">Failed</Pill>}
                      {r.error && r.status !== 'skipped' && <div className="mt-1 max-w-[240px] text-xs text-red-600">{r.error}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <div className="flex flex-wrap gap-1">
                        {r.opened_at && <Pill tone="blue">Opened</Pill>}
                        {r.clicked_at && <Pill tone="green">Clicked</Pill>}
                        {r.unsubscribed_at && <Pill tone="amber">Unsubscribed</Pill>}
                        {!r.opened_at && !r.clicked_at && !r.unsubscribed_at && <span className="text-slate-400">—</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {more && (
            <div className="mt-4 text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE)}>Show more</Button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
