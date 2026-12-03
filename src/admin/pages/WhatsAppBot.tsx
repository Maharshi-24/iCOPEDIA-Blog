import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowRight, Link2Off, Play, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/lib/supabase';
import { attempt, Confirm, fmtDate, Panel, Pill, Spinner, timeAgo } from '../shared';
import { WA_GREEN } from './emailShared';

// The WhatsApp bot (repo whatsapp-icopedia, on Render) sends the WhatsApp
// queue by itself from a linked number, and records every chat on that number
// for the WhatsApp page (WhatsApp.tsx). Live state and actions go through
// api/whatsapp-bot.ts (admin-checked; the bot's token stays on the server).
// Its switch and pacing are columns on email_settings (backend migration
// 20261203120000_whatsapp_bot_settings.sql), so they're saved like any other
// setting and show in Change history.

export type BotSettings = {
  wa_bot_enabled: boolean;
  wa_bot_daily_cap: number;
  wa_bot_min_gap_seconds: number;
  wa_bot_max_gap_seconds: number;
  send_start_hour: number;
  send_end_hour: number;
};

export type BotStatus = {
  whatsapp: { linked: boolean; connected: boolean; number?: string; last_event?: string };
  queue: {
    settings?: { sent_today: number; daily_cap: number };
    sending: boolean;
    last_run?: string; next_run?: string; last_sent?: string; paused_until?: string;
    note?: string; last_error?: string;
  };
  db_error?: string;
};

const SETTINGS_COLS = 'wa_bot_enabled, wa_bot_daily_cap, wa_bot_min_gap_seconds, wa_bot_max_gap_seconds, send_start_hour, send_end_hour';

/** "919876543210" -> "+91 98765 43210" */
export const prettyPhone = (digits?: string | null) =>
  !digits ? '' : digits.length === 12 && digits.startsWith('91') ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : `+${digits}`;

/** WhatsApp's own formatting: *bold*, _italic_, ~strike~, links. Returns HTML. */
export function waFormat(text: string) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer" style="color:#027eb5;text-decoration:underline">$1</a>');
}

/** Calls api/whatsapp-bot.ts as the signed-in admin. */
export async function botCall<T>(init: { view?: 'status' | 'qr'; body?: Record<string, unknown> }): Promise<T> {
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
export function usePoll(fn: () => void, ms: number, on = true) {
  useEffect(() => {
    if (!on) return;
    fn();
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') fn(); }, ms);
    return () => window.clearInterval(id);
  }, [fn, ms, on]);
}

/** Live bot state (from the bot) and its settings (from the database). */
export function useBot() {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [settings, setSettings] = useState<BotSettings | null>(null);

  const loadStatus = useCallback(() => {
    botCall<BotStatus>({ view: 'status' })
      .then((s) => { setStatus(s); setStatusError(null); })
      .catch((e: Error) => setStatusError(e.message));
  }, []);
  const loadSettings = useCallback(async () => {
    const { data, error } = await supabase.from('email_settings').select(SETTINGS_COLS).maybeSingle();
    if (error) toast.error(error.message);
    else setSettings(data as BotSettings);
  }, []);
  usePoll(loadStatus, 15_000);
  usePoll(loadSettings, 60_000);

  const reload = useCallback(() => { loadStatus(); loadSettings(); }, [loadStatus, loadSettings]);
  const wa = status?.whatsapp;
  const offline = !!statusError;
  const linked = !!wa?.linked;
  const connected = linked && !!wa?.connected;
  const paused = !!status?.queue.paused_until && new Date(status.queue.paused_until) > new Date();
  const on = !!settings?.wa_bot_enabled;
  return { status, statusError, settings, reload, loadStatus, loadSettings, offline, linked, connected, paused, on };
}
export type Bot = ReturnType<typeof useBot>;

export function botPill(bot: Bot) {
  return bot.offline ? <Pill tone="red">Bot offline</Pill>
    : !bot.status ? <Pill>Checking…</Pill>
    : !bot.linked ? <Pill tone="amber">Number not linked</Pill>
    : !bot.connected ? <Pill tone="amber">Reconnecting</Pill>
    : bot.paused ? <Pill tone="red">Paused</Pill>
    : bot.on ? <Pill tone="green">Auto-sending</Pill>
    : <Pill>Auto-send off</Pill>;
}

const hours = (s: BotSettings) => `${String(s.send_start_hour).padStart(2, '0')}:00–${String(s.send_end_hour).padStart(2, '0')}:00`;

/** One-line bot summary for the Automated messages → WhatsApp tab. */
export function BotSummary() {
  const bot = useBot();
  const q = bot.status?.queue;
  return (
    <Panel>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-900">WhatsApp bot</span>
            {botPill(bot)}
            {bot.linked && <span className="text-sm text-slate-500">{prettyPhone(bot.status?.whatsapp.number)}</span>}
          </div>
          <p className="mt-0.5 text-sm text-slate-500">
            {q?.settings ? `${q.settings.sent_today} of ${q.settings.daily_cap} sent today` : 'Sends the queue below by itself when auto-send is on'}
            {bot.settings ? ` · ${hours(bot.settings)} IST` : ''}
            {q?.note && bot.connected ? ` · ${q.note}` : ''}
          </p>
        </div>
        <Button asChild size="sm" className="shrink-0 text-white hover:opacity-90" style={{ background: WA_GREEN }}>
          <Link to="/admin/whatsapp">Open WhatsApp <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
        </Button>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- settings

/** Everything about the bot itself: status, auto-send, pacing, link. */
export function BotSettingsBody({ bot, anyMessageOn }: { bot: Bot; anyMessageOn: boolean | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { status, settings } = bot;
  const wa = status?.whatsapp;
  const q = status?.queue;

  async function act(action: 'run' | 'logout', success: string) {
    setBusy(action);
    try {
      await botCall({ body: { action } });
      toast.success(success);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(null);
    window.setTimeout(bot.reload, 1500);
  }

  async function setEnabled(next: boolean) {
    const ok = await attempt(() => supabase.from('email_settings').update({ wa_bot_enabled: next }).eq('id', true),
      next ? 'Auto-send is on' : 'Auto-send is off');
    if (!ok) return;
    // Start now instead of at the next check (up to 10 minutes).
    if (next) botCall({ body: { action: 'run' } }).catch(() => {});
    window.setTimeout(bot.reload, 1500);
  }

  return (
    <div className="space-y-6">
      {bot.offline && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {bot.statusError} Render restarts free services now and then; it usually comes back within a minute.
        </div>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">Auto-send</div>
            <p className="text-xs text-slate-500">
              Sends the WhatsApp queue (welcome and verification reminder) by itself
              {settings ? `, only ${hours(settings)} IST` : ''}. Hours are in Automated messages → Sending rules.
            </p>
          </div>
          {settings && (
            <Confirm
              trigger={<Button size="sm" disabled={!bot.linked && !bot.on} variant={bot.on ? 'outline' : 'default'}
                className={bot.on ? 'shrink-0' : 'shrink-0 text-white hover:opacity-90'} style={bot.on ? undefined : { background: WA_GREEN }}>
                {bot.on ? 'Turn off' : 'Turn on'}</Button>}
              title={bot.on ? 'Stop the bot sending?' : 'Let the bot send WhatsApp messages?'}
              description={bot.on
                ? 'Nothing more is sent by the bot. The queue stays, and you can still send by hand.'
                : <>The bot will message people in the queue from {prettyPhone(wa?.number) || 'the linked number'}, at most {settings.wa_bot_daily_cap} a day, during send hours.{anyMessageOn === false && <> <b>WhatsApp is off for both messages</b> (Automated messages → WhatsApp), so nothing will be due until you turn one on.</>}</>}
              confirmLabel={bot.on ? 'Turn off' : 'Turn on'}
              onConfirm={() => setEnabled(!bot.on)}
            />
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-slate-50 p-3 text-sm">
          <Fact label="Status">{botPill(bot)}</Fact>
          <Fact label="Sent today">{q?.settings ? `${q.settings.sent_today} of ${q.settings.daily_cap}` : '—'}</Fact>
          <Fact label="Right now">{q?.sending ? 'Working through the queue' : q?.note || '—'}</Fact>
          <Fact label="Last sent">{q?.last_sent ? timeAgo(q.last_sent) : '—'}</Fact>
          <Fact label="Next check">
            {q?.next_run && new Date(q.next_run) > new Date()
              ? new Date(q.next_run).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '—'}
          </Fact>
          <Fact label="Number">{bot.linked ? prettyPhone(wa?.number) : 'Not linked'}</Fact>
        </dl>
        {bot.paused && (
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
        <Button size="sm" variant="outline" disabled={bot.offline || !bot.linked || busy === 'run'}
          onClick={() => act('run', bot.paused ? 'Resumed: checking the queue' : 'Checking the queue now')}>
          {busy === 'run' ? <Spinner className="mr-1.5" /> : <Play className="mr-1.5 h-4 w-4" />} Check queue now
        </Button>
      </section>

      {settings && <Pacing settings={settings} onSaved={bot.loadSettings} />}

      <section className="space-y-2 border-t border-slate-200 pt-5">
        <div className="text-sm font-semibold text-slate-900">Linked number</div>
        <p className="text-xs text-slate-500">
          The bot is a linked device of {bot.linked ? prettyPhone(wa?.number) : 'a WhatsApp number'}. Keep that phone switched on with WhatsApp installed; after about 14 days offline WhatsApp unlinks its devices.
        </p>
        {bot.linked && (
          <Confirm
            trigger={<Button size="sm" variant="ghost" disabled={bot.offline || busy === 'logout'} className="text-red-600 hover:bg-red-50 hover:text-red-700">
              <Link2Off className="mr-1.5 h-4 w-4" /> Unlink number</Button>}
            title="Unlink the WhatsApp number?"
            description="The bot logs out and stops sending. To use it again, link a number with a QR code. Use this to switch to a different number."
            confirmLabel="Unlink" destructive
            onConfirm={() => act('logout', 'Number unlinked')}
          />
        )}
      </section>
    </div>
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
    <section className="space-y-2 border-t border-slate-200 pt-5">
      <div className="text-sm font-semibold text-slate-900">Pacing</div>
      <div className="grid grid-cols-3 gap-3">
        <Num id="bot-cap" label="Daily limit" suffix="msgs" value={d.wa_bot_daily_cap} onChange={(v) => setD({ ...d, wa_bot_daily_cap: v })} />
        <Num id="bot-min" label="Gap at least" suffix="sec" value={d.wa_bot_min_gap_seconds} onChange={(v) => setD({ ...d, wa_bot_min_gap_seconds: v })} />
        <Num id="bot-max" label="Gap at most" suffix="sec" value={d.wa_bot_max_gap_seconds} onChange={(v) => setD({ ...d, wa_bot_max_gap_seconds: v })} />
      </div>
      <p className="text-xs text-slate-500">New number? Keep the limit at 10–15 for the first week. Each automated message waits a random time between the two gaps. Replies you type are sent straight away.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!dirty || !!problem || saving} onClick={save} className="bg-slate-900 text-white hover:bg-slate-800">
          {saving && <Spinner className="mr-2" />} Save
        </Button>
        {dirty && <Button size="sm" variant="ghost" onClick={() => setD(settings)}>Undo</Button>}
        {problem && <span className="text-xs text-red-600">{problem}</span>}
      </div>
    </section>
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

// ---------------------------------------------------------------- link

/** The QR code to scan, refreshed every few seconds until linked. */
export function LinkQr({ onLinked }: { onLinked: () => void }) {
  const [qr, setQr] = useState<{ linked: boolean; png?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const poll = useCallback(() => {
    botCall<{ linked: boolean; png?: string }>({ view: 'qr' })
      .then((r) => { setQr(r); setError(null); if (r.linked) onLinked(); })
      .catch((e: Error) => setError(e.message));
  }, [onLinked]);
  usePoll(poll, 4_000);

  return (
    <div className="flex h-[264px] w-[264px] items-center justify-center rounded-lg bg-white">
      {error ? <span className="px-4 text-center text-sm text-red-600">{error}</span>
        : qr?.png ? <img src={qr.png} alt="WhatsApp link QR code" width={264} height={264} />
        : <span className="flex items-center gap-2 text-sm text-slate-500"><RefreshCw className="h-4 w-4 animate-spin" /> Getting a code…</span>}
    </div>
  );
}
