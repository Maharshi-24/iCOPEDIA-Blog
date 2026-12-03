import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Link2, Link2Off, Play, RefreshCw, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { attempt, Confirm, Empty, fmtDate, Loading, Panel, Pill, Spinner, timeAgo } from '../shared';
import { automationLabel, WA_GREEN } from './emailShared';

// The WhatsApp bot (repo whatsapp-icopedia, on Render) sends the WhatsApp
// queue by itself from a linked number. Live state and actions go through
// api/whatsapp-bot.ts (admin-checked; the bot's token stays on the server).
// Its switch and pacing are columns on email_settings (backend migration
// 20261203120000_whatsapp_bot_settings.sql), so they're saved like any other
// setting and show in Change history.

type BotSettings = {
  wa_bot_enabled: boolean;
  wa_bot_daily_cap: number;
  wa_bot_min_gap_seconds: number;
  wa_bot_max_gap_seconds: number;
  send_start_hour: number;
  send_end_hour: number;
};

type BotStatus = {
  whatsapp: { linked: boolean; connected: boolean; number?: string; last_event?: string };
  queue: {
    settings?: { sent_today: number; daily_cap: number };
    sending: boolean;
    last_run?: string; next_run?: string; last_sent?: string; paused_until?: string;
    note?: string; last_error?: string;
  };
  db_error?: string;
};

type BotSend = {
  id: string; automation_id: string; to_phone: string; status: 'sent' | 'failed';
  created_at: string; clicked_at: string | null; user_profiles: { full_name: string | null } | null;
};

const SETTINGS_COLS = 'wa_bot_enabled, wa_bot_daily_cap, wa_bot_min_gap_seconds, wa_bot_max_gap_seconds, send_start_hour, send_end_hour';

/** "919876543210" -> "+91 98765 43210" */
const prettyPhone = (digits?: string) =>
  !digits ? '' : digits.length === 12 && digits.startsWith('91') ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : `+${digits}`;

async function botCall<T>(init: { view?: 'status' | 'qr'; body?: Record<string, unknown> }): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(init.body ? '/api/whatsapp-bot' : `/api/whatsapp-bot?view=${init.view ?? 'status'}`, {
    method: init.body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${data.session?.access_token ?? ''}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || `Request failed (${res.status})`);
  return json as T;
}

/** Re-runs fn every ms while the tab is visible. */
function usePoll(fn: () => void, ms: number, on = true) {
  useEffect(() => {
    if (!on) return;
    fn();
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') fn(); }, ms);
    return () => window.clearInterval(id);
  }, [fn, ms, on]);
}

export function WhatsAppBotPanel({ anyMessageOn }: { anyMessageOn: boolean }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [settings, setSettings] = useState<BotSettings | null>(null);
  const [sends, setSends] = useState<BotSend[] | null>(null);
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    botCall<BotStatus>({ view: 'status' })
      .then((s) => { setStatus(s); setStatusError(null); })
      .catch((e: Error) => setStatusError(e.message));
  }, []);

  const loadDb = useCallback(async () => {
    const [s, l] = await Promise.all([
      supabase.from('email_settings').select(SETTINGS_COLS).maybeSingle(),
      supabase.from('email_sends')
        .select('id, automation_id, to_phone, status, created_at, clicked_at, user_profiles(full_name)')
        .eq('channel', 'whatsapp').is('sent_by', null).in('status', ['sent', 'failed'])
        .order('created_at', { ascending: false }).limit(15),
    ]);
    if (s.error) toast.error(s.error.message);
    else setSettings(s.data as BotSettings);
    setSends((l.data as unknown as BotSend[]) ?? []);
  }, []);

  usePoll(loadStatus, 15_000);
  usePoll(loadDb, 30_000);

  const onLinked = useCallback(() => {
    setLinking(false);
    loadStatus();
    toast.success('Number linked');
  }, [loadStatus]);

  const wa = status?.whatsapp;
  const q = status?.queue;
  const offline = !!statusError;
  const linked = !!wa?.linked;
  const on = !!settings?.wa_bot_enabled;
  const paused = q?.paused_until && new Date(q.paused_until) > new Date();

  async function act(action: 'run' | 'logout', success: string) {
    setBusy(action);
    try {
      await botCall({ body: { action } });
      toast.success(success);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(null);
    window.setTimeout(() => { loadStatus(); loadDb(); }, 1500);
  }

  async function setEnabled(next: boolean) {
    const ok = await attempt(() => supabase.from('email_settings').update({ wa_bot_enabled: next }).eq('id', true),
      next ? 'Auto-send is on' : 'Auto-send is off');
    if (!ok) return;
    await loadDb();
    // Start now instead of at the next check (up to 10 minutes).
    if (next) botCall({ body: { action: 'run' } }).catch(() => {});
    window.setTimeout(loadStatus, 1500);
  }

  const pill = offline ? <Pill tone="red">Bot offline</Pill>
    : !status ? <Pill>Checking…</Pill>
    : !linked ? <Pill tone="amber">Number not linked</Pill>
    : !wa?.connected ? <Pill tone="amber">Reconnecting</Pill>
    : paused ? <Pill tone="red">Paused</Pill>
    : on ? <Pill tone="green">Auto-sending</Pill>
    : <Pill>Connected · auto-send off</Pill>;

  return (
    <Panel
      title="WhatsApp bot"
      description={<>Sends the queue below by itself from the linked WhatsApp number, only between {settings ? `${String(settings.send_start_hour).padStart(2, '0')}:00–${String(settings.send_end_hour).padStart(2, '0')}:00` : 'the send hours'} IST (Sending rules), with a random gap between messages. Unofficial WhatsApp connection: keep the daily limit low.</>}
      actions={
        <div className="flex items-center gap-2">
          {pill}
          {settings && (
            <Confirm
              trigger={<Button size="sm" disabled={!linked && !on} variant={on ? 'outline' : 'default'}
                className={on ? '' : 'text-white hover:opacity-90'} style={on ? undefined : { background: WA_GREEN }}>
                {on ? 'Turn off auto-send' : 'Turn on auto-send'}</Button>}
              title={on ? 'Stop the bot sending?' : 'Let the bot send WhatsApp messages?'}
              description={on
                ? 'Nothing more is sent by the bot. The queue stays, and you can still send by hand.'
                : <>The bot will message people in the queue from {prettyPhone(wa?.number) || 'the linked number'}, at most {settings.wa_bot_daily_cap} a day, during send hours.{!anyMessageOn && <> <b>WhatsApp is off for both messages below</b>, so nothing will be due until you turn one on.</>}</>}
              confirmLabel={on ? 'Turn off' : 'Turn on'}
              onConfirm={() => setEnabled(!on)}
            />
          )}
        </div>
      }
    >
      {offline && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {statusError} Render restarts free services now and then; it usually comes back within a minute.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          {!status && !offline ? <Loading /> : (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <Fact label="Number">{linked ? prettyPhone(wa?.number) : '—'}</Fact>
              <Fact label="Connection">
                {offline ? 'Unknown' : !linked ? 'Not linked' : wa?.connected ? 'Connected' : 'Reconnecting…'}
              </Fact>
              <Fact label="Sent today">
                {q?.settings ? `${q.settings.sent_today} of ${q.settings.daily_cap}` : '—'}
              </Fact>
              <Fact label="Last sent">{q?.last_sent ? timeAgo(q.last_sent) : '—'}</Fact>
              <Fact label="Right now">
                {q?.sending ? 'Working through the queue' : q?.note || '—'}
              </Fact>
              <Fact label="Next check">
                {q?.next_run && new Date(q.next_run) > new Date()
                  ? new Date(q.next_run).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '—'}
              </Fact>
            </dl>
          )}

          {paused && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Paused until {fmtDate(q!.paused_until)} after repeated send failures. Check the phone still has WhatsApp working, then press <b>Check queue now</b> to resume.
            </div>
          )}
          {(q?.last_error || status?.db_error) && (
            <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span className="font-medium text-slate-700">Last problem:</span> {status?.db_error || q?.last_error}
            </div>
          )}
          {wa?.last_event && /LOGGED OUT|BAN/.test(wa.last_event) && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{wa.last_event.replace(/^\S+\s/, '')}</div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={offline || !linked || busy === 'run'}
              onClick={() => act('run', paused ? 'Resumed: checking the queue' : 'Checking the queue now')}>
              {busy === 'run' ? <Spinner className="mr-1.5" /> : <Play className="mr-1.5 h-4 w-4" />} Check queue now
            </Button>
            <TestSend disabled={offline || !linked} />
            {linked ? (
              <Confirm
                trigger={<Button size="sm" variant="ghost" disabled={offline || busy === 'logout'} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                  <Link2Off className="mr-1.5 h-4 w-4" /> Unlink number</Button>}
                title="Unlink the WhatsApp number?"
                description="The bot logs out and stops sending. To use it again, link a number with a QR code. Use this to switch to a different number."
                confirmLabel="Unlink" destructive
                onConfirm={() => act('logout', 'Number unlinked')}
              />
            ) : (
              <Button size="sm" disabled={offline} onClick={() => setLinking(true)}
                className="text-white hover:opacity-90" style={{ background: WA_GREEN }}>
                <Link2 className="mr-1.5 h-4 w-4" /> Link a number
              </Button>
            )}
          </div>

          {linking && !linked && <LinkQr onLinked={onLinked} />}
        </div>

        <div className="space-y-5">
          {settings && <Pacing settings={settings} onSaved={loadDb} />}
          <div>
            <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Sent by the bot</div>
            {!sends ? <Loading /> : sends.length === 0 ? <Empty>The bot hasn't sent anything yet.</Empty> : (
              <ul className="space-y-1.5">
                {sends.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate" title={fmtDate(s.created_at)}>
                      <span className="font-medium text-slate-900">{s.user_profiles?.full_name || prettyPhone(s.to_phone)}</span>
                      <span className="text-slate-500"> · {automationLabel(s.automation_id)} · {timeAgo(s.created_at)}</span>
                    </span>
                    {s.status === 'failed' ? <Pill tone="red">Not on WhatsApp</Pill>
                      : s.clicked_at ? <Pill tone="blue">Link tapped</Pill>
                      : <Pill tone="green">Sent</Pill>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate font-medium text-slate-900">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- pacing

function Pacing({ settings, onSaved }: { settings: BotSettings; onSaved: () => void }) {
  const [d, setD] = useState(settings);
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(settings), [settings]);

  const okInt = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  const problem = !okInt(d.wa_bot_daily_cap, 1, 200) ? 'Daily limit must be 1–200'
    : !okInt(d.wa_bot_min_gap_seconds, 30, 3600) ? 'Shortest gap must be 30–3600 seconds'
    : !okInt(d.wa_bot_max_gap_seconds, d.wa_bot_min_gap_seconds, 7200) ? 'Longest gap must be at least the shortest, and at most 7200'
    : null;
  const dirty = d.wa_bot_daily_cap !== settings.wa_bot_daily_cap || d.wa_bot_min_gap_seconds !== settings.wa_bot_min_gap_seconds
    || d.wa_bot_max_gap_seconds !== settings.wa_bot_max_gap_seconds;

  async function save() {
    setSaving(true);
    const ok = await attempt(() => supabase.from('email_settings').update({
      wa_bot_daily_cap: d.wa_bot_daily_cap,
      wa_bot_min_gap_seconds: d.wa_bot_min_gap_seconds,
      wa_bot_max_gap_seconds: d.wa_bot_max_gap_seconds,
    }).eq('id', true), 'Bot pacing saved');
    setSaving(false);
    if (ok) onSaved();
  }

  return (
    <div>
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Pacing</div>
      <div className="grid grid-cols-3 gap-3">
        <Num id="bot-cap" label="Daily limit" suffix="msgs" value={d.wa_bot_daily_cap} onChange={(v) => setD({ ...d, wa_bot_daily_cap: v })} />
        <Num id="bot-min" label="Gap at least" suffix="sec" value={d.wa_bot_min_gap_seconds} onChange={(v) => setD({ ...d, wa_bot_min_gap_seconds: v })} />
        <Num id="bot-max" label="Gap at most" suffix="sec" value={d.wa_bot_max_gap_seconds} onChange={(v) => setD({ ...d, wa_bot_max_gap_seconds: v })} />
      </div>
      <p className="mt-1.5 text-xs text-slate-500">New number? Keep the limit at 10–15 for the first week. Each message waits a random time between the two gaps.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!dirty || !!problem || saving} onClick={save} className="bg-slate-900 text-white hover:bg-slate-800">
          {saving && <Spinner className="mr-2" />} Save
        </Button>
        {dirty && <Button size="sm" variant="ghost" onClick={() => setD(settings)}>Undo</Button>}
        {problem && <span className="text-xs text-red-600">{problem}</span>}
      </div>
    </div>
  );
}

function Num({ id, label, value, onChange, suffix }: { id: string; label: string; value: number; onChange: (v: number) => void; suffix: string }) {
  return (
    <div>
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <div className="relative mt-1">
        <Input id={id} type="number" inputMode="numeric" value={Number.isFinite(value) ? value : ''} className="pr-11"
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))} />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">{suffix}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- link / test

function LinkQr({ onLinked }: { onLinked: () => void }) {
  const [qr, setQr] = useState<{ linked: boolean; png?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const poll = useCallback(() => {
    botCall<{ linked: boolean; png?: string }>({ view: 'qr' })
      .then((r) => { setQr(r); setError(null); if (r.linked) onLinked(); })
      .catch((e: Error) => setError(e.message));
  }, [onLinked]);
  usePoll(poll, 4_000);

  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="text-sm font-medium text-slate-900">Scan with the phone that has the bot's number</div>
      <p className="mt-0.5 text-xs text-slate-500">WhatsApp → Settings → Linked devices → Link a device. The code changes every few seconds.</p>
      <div className="mt-3 flex h-[240px] items-center justify-center">
        {error ? <span className="text-sm text-red-600">{error}</span>
          : qr?.png ? <img src={qr.png} alt="WhatsApp link QR code" width={240} height={240} className="rounded" />
          : <span className="flex items-center gap-2 text-sm text-slate-500"><RefreshCw className="h-4 w-4 animate-spin" /> Getting a code…</span>}
      </div>
    </div>
  );
}

function TestSend({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [text, setText] = useState('Test message from the iCOPEDIA WhatsApp bot ✅');
  const [sending, setSending] = useState(false);

  async function send() {
    setSending(true);
    try {
      await botCall({ body: { action: 'test', phone, text } });
      toast.success('Test message sent');
      setOpen(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSending(false);
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        <Send className="mr-1.5 h-4 w-4" /> Send test
      </Button>
    );
  }
  return (
    <div className={cn('w-full space-y-2 rounded-xl border border-slate-200 p-3')}>
      <div>
        <Label htmlFor="bot-test-phone" className="text-xs">To (with country code)</Label>
        <Input id="bot-test-phone" inputMode="tel" placeholder="91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-1" />
      </div>
      <div>
        <Label htmlFor="bot-test-text" className="text-xs">Message</Label>
        <Textarea id="bot-test-text" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} className="mt-1 text-[13px]" />
      </div>
      <p className="text-xs text-slate-500">Goes out straight away, outside the queue and its limits. Not logged.</p>
      <div className="flex gap-2">
        <Button size="sm" disabled={sending || phone.replace(/\D/g, '').length < 10 || !text.trim()} onClick={send}
          className="text-white hover:opacity-90" style={{ background: WA_GREEN }}>
          {sending && <Spinner className="mr-2" />} Send
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
