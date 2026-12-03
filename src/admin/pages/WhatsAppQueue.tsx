import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Ban, MessageCircle, SkipForward, Undo2, UserX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { useAdminAuth } from '../auth';
import { attempt, Confirm, Empty, fmtDate, Loading, Panel, Pill, Spinner, timeAgo } from '../shared';
import { personalise } from '../../../api/_lib/email-template';
import { AUTOMATIONS, automationLabel, WA_GREEN, type AutomationId } from './emailShared';
import { BotSummary } from './WhatsAppBot';

// WhatsApp send queue (backend migration 20261130140000_whatsapp_queue.sql).
// Sent either by hand (the admin taps Send, WhatsApp opens with the message
// typed in via a wa.me link, and the admin presses send there) or by the
// WhatsApp bot (WhatsAppBot.tsx) when its auto-send is on. Each tap is logged in email_sends
// (channel 'whatsapp'); the {{link}}, {{channel_link}} and {{community_link}}
// in the message count taps on them.

export type WaAutomation = {
  id: AutomationId;
  wa_enabled: boolean;
  wa_body: string;
  wa_delay_hours: number;
  wa_repeat_days: number;
  wa_max_sends: number;
  active_since: string | null;
};

type Due = {
  automation_id: AutomationId; user_id: string; phone: string; full_name: string | null; company_name: string | null;
  signed_up_at: string; message_no: number; max_messages: number; last_contact_at: string | null;
};
type Recent = {
  id: string; automation_id: AutomationId; status: 'sent' | 'skipped' | 'failed'; error: string | null;
  to_phone: string; created_at: string; full_name: string | null;
};
type Action = 'sent' | 'skipped' | 'not_on_whatsapp' | 'opted_out';

const LINK_BASE = 'https://icopedia.co/go/';

/** "919876543210" -> "+91 98765 43210" */
const prettyPhone = (digits: string) =>
  digits.length === 12 && digits.startsWith('91') ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : `+${digits}`;

/** Tracked links for {{channel_link}} / {{community_link}}; '' when that link isn't set up. */
export type WaLinks = { channel: string; community: string };
const NO_LINKS: WaLinks = { channel: '', community: '' };

/**
 * The message as sent. Same rules as the bot (buildMessage in whatsapp-icopedia):
 * a paragraph whose channel/community link isn't set up is left out.
 */
export function buildWaMessage(body: string, who: { full_name?: string | null; company_name?: string | null }, link: string, links: WaLinks = NO_LINKS) {
  const kept = body.replace(/\r\n/g, '\n').split(/\n[ \t]*\n/)
    .filter((p) => !((!links.channel && /\{\{\s*channel_link\s*\}\}/i.test(p)) || (!links.community && /\{\{\s*community_link\s*\}\}/i.test(p))))
    .join('\n\n');
  return personalise(kept, who)
    .replace(/\{\{\s*link\s*\}\}/gi, link)
    .replace(/\{\{\s*channel_link\s*\}\}/gi, links.channel)
    .replace(/\{\{\s*community_link\s*\}\}/gi, links.community)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The channel / Community URLs set on this tab (email_settings.wa_channel_url / wa_community_url). */
function useWaLinkUrls() {
  const [urls, setUrls] = useState<{ wa_channel_url: string; wa_community_url: string } | null>(null);
  const load = useCallback(async () => {
    const { data } = await supabase.from('email_settings').select('wa_channel_url, wa_community_url').maybeSingle();
    if (data) setUrls(data as { wa_channel_url: string; wa_community_url: string });
  }, []);
  useEffect(() => { load(); }, [load]);
  return { urls, reload: load };
}

const trackedLinks = (urls: { wa_channel_url: string; wa_community_url: string } | null, id: string): WaLinks => ({
  channel: urls?.wa_channel_url ? `${LINK_BASE}${id}/channel` : '',
  community: urls?.wa_community_url ? `${LINK_BASE}${id}/community` : '',
});

export function WhatsAppTab({ autos, onSaved }: { autos: WaAutomation[]; onSaved: () => void }) {
  const [queue, setQueue] = useState<{ due: Due[]; recent: Recent[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_whatsapp_queue');
    setError(error?.message ?? null);
    if (!error) setQueue(data as { due: Due[]; recent: Recent[] });
  }, []);
  useEffect(() => { load(); }, [load]);

  const anyOn = autos.some((a) => a.wa_enabled);
  const { urls, reload: reloadUrls } = useWaLinkUrls();

  async function act(item: Due, action: Action) {
    const key = `${item.automation_id}|${item.user_id}`;
    setBusy(key);
    // Open the tab now, inside the click, so pop-up blockers allow it.
    const win = action === 'sent' ? window.open('about:blank', '_blank') : null;
    const { data, error } = await supabase.rpc('admin_whatsapp_log', {
      p_user: item.user_id, p_automation: item.automation_id, p_action: action,
    });
    setBusy(null);
    if (error) {
      win?.close();
      toast.error(error.message);
      load();
      return;
    }
    if (action === 'sent') {
      const auto = autos.find((a) => a.id === item.automation_id);
      const text = buildWaMessage(auto?.wa_body ?? '', item, `${LINK_BASE}${data as string}`, trackedLinks(urls, data as string));
      const url = `https://wa.me/${item.phone}?text=${encodeURIComponent(text)}`;
      if (win) win.location.href = url;
      else window.location.href = url;
      toast.success(`WhatsApp opened for ${item.full_name || prettyPhone(item.phone)}. Press send there.`);
    } else {
      toast.success(action === 'skipped' ? 'Skipped' : action === 'not_on_whatsapp' ? 'Marked: not on WhatsApp' : 'Marked: opted out');
    }
    load();
  }

  async function undo(r: Recent) {
    const ok = await attempt(() => supabase.rpc('admin_whatsapp_undo', { p_id: r.id }), 'Undone');
    if (ok) load();
  }

  return (
    <div className="space-y-6">
      <BotSummary />
      <LinksPanel urls={urls} onSaved={reloadUrls} />
      <Panel
        title="WhatsApp queue"
        description="People due a WhatsApp message now. With the bot's auto-send on, it works through this list by itself. You can still send one yourself: tap Send, WhatsApp opens with the message ready, then press send in WhatsApp."
        actions={queue && queue.due.length > 0 ? <Pill tone="green">{queue.due.length} to send</Pill> : undefined}
      >
        {error ? <Empty>Couldn't load the queue: {error}</Empty>
          : !queue ? <Loading />
          : !anyOn ? <Empty>WhatsApp is off for both messages. Turn one on below.</Empty>
          : queue.due.length === 0 ? <Empty>All caught up. Nobody is due a WhatsApp message right now.</Empty>
          : (
            <ul className="divide-y divide-slate-100">
              {queue.due.map((d) => {
                const key = `${d.automation_id}|${d.user_id}`;
                const meta = AUTOMATIONS.find((a) => a.id === d.automation_id);
                return (
                  <li key={key} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-900">{d.full_name || 'No name'}</span>
                        <span className="text-sm tabular-nums text-slate-500">{prettyPhone(d.phone)}</span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta?.color }} />
                          {automationLabel(d.automation_id)}{d.max_messages > 1 ? ` · ${d.message_no} of ${d.max_messages}` : ''}
                        </span>
                        <span>· signed up {timeAgo(d.signed_up_at)}</span>
                        <span>· last message {d.last_contact_at ? timeAgo(d.last_contact_at) : 'never'}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="sm" disabled={busy === key} onClick={() => act(d, 'sent')}
                        className="text-white hover:opacity-90" style={{ background: WA_GREEN }}>
                        {busy === key ? <Spinner className="mr-1.5" /> : <MessageCircle className="mr-1.5 h-4 w-4" />} Send
                      </Button>
                      <Button size="sm" variant="ghost" title="Skip for now (comes back after the repeat interval)" disabled={busy === key}
                        onClick={() => act(d, 'skipped')}><SkipForward className="h-4 w-4" /><span className="sr-only">Skip</span></Button>
                      <Button size="sm" variant="ghost" title="Not on WhatsApp (never queue again)" disabled={busy === key}
                        onClick={() => act(d, 'not_on_whatsapp')}><UserX className="h-4 w-4" /><span className="sr-only">Not on WhatsApp</span></Button>
                      <Button size="sm" variant="ghost" title="Asked to stop (never message again)" disabled={busy === key}
                        onClick={() => act(d, 'opted_out')}><Ban className="h-4 w-4" /><span className="sr-only">Opted out</span></Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        {queue && queue.recent.length > 0 && (
          <div className="mt-5 border-t border-slate-200 pt-4">
            <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Done in the last 12 hours</div>
            <ul className="space-y-1.5">
              {queue.recent.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate">
                    <span className="font-medium text-slate-900">{r.full_name || prettyPhone(r.to_phone)}</span>
                    <span className="text-slate-500"> · {automationLabel(r.automation_id)} · {timeAgo(r.created_at)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {r.status === 'sent' ? <Pill tone="green">Sent</Pill>
                      : r.status === 'failed' ? <Pill tone="red">Not on WhatsApp</Pill>
                      : r.error === 'Opted out' ? <Pill tone="amber">Opted out</Pill>
                      : <Pill>Skipped</Pill>}
                    <button onClick={() => undo(r)} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900">
                      <Undo2 className="h-3.5 w-3.5" /> Undo
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-400">Opened WhatsApp but didn't send? Undo puts them back in the queue.</p>
          </div>
        )}
      </Panel>

      <div className="grid gap-6 xl:grid-cols-2">
        {AUTOMATIONS.map((meta) => {
          const a = autos.find((x) => x.id === meta.id);
          return a ? <WaEditor key={a.id} row={a} links={trackedLinks(urls, '…')} onSaved={() => { onSaved(); load(); }} /> : null;
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- channel & community links

const CHANNEL_RE = /^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]{10,64}$/;
const COMMUNITY_RE = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{10,64}$/;

function LinksPanel({ urls, onSaved }: { urls: { wa_channel_url: string; wa_community_url: string } | null; onSaved: () => void }) {
  const [channel, setChannel] = useState('');
  const [community, setCommunity] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setChannel(urls?.wa_channel_url ?? '');
    setCommunity(urls?.wa_community_url ?? '');
  }, [urls]);
  if (!urls) return null;
  const c = channel.trim();
  const m = community.trim();
  const problem = c && !CHANNEL_RE.test(c) ? 'Channel link should look like https://whatsapp.com/channel/…'
    : m && !COMMUNITY_RE.test(m) ? 'Community link should look like https://chat.whatsapp.com/…' : null;
  const dirty = c !== urls.wa_channel_url || m !== urls.wa_community_url;

  async function save() {
    setSaving(true);
    const ok = await attempt(() => supabase.from('email_settings').update({ wa_channel_url: c, wa_community_url: m }).eq('id', true), 'Links saved');
    setSaving(false);
    if (ok) onSaved();
  }

  return (
    <Panel title="Channel and Community links"
      description={<>Put <code className="rounded bg-slate-100 px-1">{'{{channel_link}}'}</code> or <code className="rounded bg-slate-100 px-1">{'{{community_link}}'}</code> in a message and it becomes a tracked link to these. WhatsApp doesn't say who follows a channel or joins a community, so the Overview counts taps on the links.</>}>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <Label htmlFor="wa-channel-url">iCOPEDIA WhatsApp channel</Label>
          <Input id="wa-channel-url" className="mt-1" placeholder="https://whatsapp.com/channel/…" value={channel} onChange={(e) => setChannel(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="wa-community-url">iCOPEDIA WhatsApp Community invite</Label>
          <Input id="wa-community-url" className="mt-1" placeholder="https://chat.whatsapp.com/…" value={community} onChange={(e) => setCommunity(e.target.value)} />
          {!m && <p className="mt-1 text-xs text-slate-500">Not set: the Community paragraph is left out of messages for now.</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!dirty || !!problem || saving} onClick={save} className="bg-slate-900 text-white hover:bg-slate-800">
          {saving && <Spinner className="mr-2" />} Save links
        </Button>
        {dirty && <Button size="sm" variant="ghost" onClick={() => { setChannel(urls.wa_channel_url); setCommunity(urls.wa_community_url); }}>Undo</Button>}
        {problem && <span className="text-xs text-red-600">{problem}</span>}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- editor

function WaEditor({ row, links, onSaved }: { row: WaAutomation; links: WaLinks; onSaved: () => void }) {
  const { profile } = useAdminAuth();
  const meta = AUTOMATIONS.find((a) => a.id === row.id)!;
  const isReminder = row.id === 'community_verify';
  const [d, setD] = useState(row);
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(row), [row]);

  const okInt = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  const problems = [
    !d.wa_body.trim() && 'Message is required',
    !okInt(d.wa_delay_hours, 0, 720) && 'Wait must be 0–720 hours',
    isReminder && !okInt(d.wa_repeat_days, 1, 90) && 'Repeat must be 1–90 days',
    isReminder && !okInt(d.wa_max_sends, 1, 10) && 'Messages must be 1–10',
  ].filter(Boolean) as string[];
  const dirty = d.wa_body !== row.wa_body || d.wa_delay_hours !== row.wa_delay_hours
    || d.wa_repeat_days !== row.wa_repeat_days || d.wa_max_sends !== row.wa_max_sends;

  async function save(next: WaAutomation, message: string) {
    setSaving(true);
    const ok = await attempt(() => supabase.from('email_automations').update({
      wa_enabled: next.wa_enabled, wa_body: next.wa_body.trim(), wa_delay_hours: next.wa_delay_hours,
      wa_repeat_days: next.wa_repeat_days, wa_max_sends: next.wa_max_sends,
    }).eq('id', row.id), message);
    setSaving(false);
    if (ok) onSaved();
  }

  const sample = { full_name: profile?.full_name || 'Rahul Sharma', company_name: 'Acme Coatings' };
  const previewText = useMemo(() => buildWaMessage(d.wa_body, sample, `${LINK_BASE}…`, links),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.wa_body, sample.full_name, links.channel, links.community]);

  const schedule = isReminder
    ? `First ${d.wa_delay_hours ? `${d.wa_delay_hours} h after sign-up` : 'straight after sign-up'}, then every ${d.wa_repeat_days} days, at most ${d.wa_max_sends}. Same people as the email reminder (not verified, not waiting for review).`
    : `Once, ${d.wa_delay_hours ? `${d.wa_delay_hours} h after sign-up` : 'straight after sign-up'}. Same people as the welcome email${row.active_since ? ` (signed up since ${fmtDate(row.active_since, false)})` : ''}.`;

  return (
    <Panel
      title={`WhatsApp: ${meta.short}`}
      description={schedule}
      actions={
        <Confirm
          trigger={<Button size="sm" disabled={saving || (!row.wa_enabled && (dirty || problems.length > 0))}
            variant={row.wa_enabled ? 'outline' : 'default'}
            className={row.wa_enabled ? '' : 'text-white hover:opacity-90'} style={row.wa_enabled ? undefined : { background: WA_GREEN }}>
            {row.wa_enabled ? 'Turn off' : 'Turn on'}</Button>}
          title={row.wa_enabled ? 'Stop queueing this message?' : 'Start the WhatsApp queue for this message?'}
          description={row.wa_enabled ? 'People stop appearing in the queue for it, and the bot stops sending it.' : "People who are due will appear in the WhatsApp queue. If the WhatsApp bot's auto-send is on, it starts sending them; otherwise nothing goes until an admin taps Send."}
          confirmLabel={row.wa_enabled ? 'Turn off' : 'Turn on'}
          onConfirm={() => save({ ...row, wa_enabled: !row.wa_enabled }, row.wa_enabled ? 'WhatsApp turned off' : 'WhatsApp turned on')}
        />
      }
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
        <div className="space-y-4">
          <div>
            <Label htmlFor={`wa-${row.id}`}>Message</Label>
            <Textarea id={`wa-${row.id}`} rows={13} maxLength={2000} value={d.wa_body}
              onChange={(e) => setD({ ...d, wa_body: e.target.value })} className="mt-1 text-[13px] leading-relaxed" />
            <p className="mt-1 text-xs text-slate-500">
              <code className="rounded bg-slate-100 px-1">{'{{first_name}}'}</code> <code className="rounded bg-slate-100 px-1">{'{{link}}'}</code> (tracked link to icopedia.co) · <code className="rounded bg-slate-100 px-1">{'{{channel_link}}'}</code> <code className="rounded bg-slate-100 px-1">{'{{community_link}}'}</code> (tracked; the paragraph is left out until that link is set above) · <code className="rounded bg-slate-100 px-1">*bold*</code> <code className="rounded bg-slate-100 px-1">_italic_</code>
            </p>
          </div>
          <div className={cn('grid gap-3', isReminder ? 'grid-cols-3' : 'grid-cols-1 sm:max-w-[12rem]')}>
            <Num id={`wad-${row.id}`} label={isReminder ? 'First after' : 'Send after'} suffix="h" value={d.wa_delay_hours}
              onChange={(v) => setD({ ...d, wa_delay_hours: v })} />
            {isReminder && <>
              <Num id={`war-${row.id}`} label="Repeat every" suffix="days" value={d.wa_repeat_days} onChange={(v) => setD({ ...d, wa_repeat_days: v })} />
              <Num id={`wam-${row.id}`} label="At most" suffix="msgs" value={d.wa_max_sends} onChange={(v) => setD({ ...d, wa_max_sends: v })} />
            </>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!dirty || problems.length > 0 || saving} onClick={() => save(d, 'WhatsApp message saved')}
              className="bg-slate-900 text-white hover:bg-slate-800">{saving && <Spinner className="mr-2" />} Save</Button>
            {dirty && <Button size="sm" variant="ghost" onClick={() => setD(row)}>Undo</Button>}
            {problems[0] && <span className="text-xs text-red-600">{problems[0]}</span>}
          </div>
        </div>
        <WaBubble text={previewText} />
      </div>
    </Panel>
  );
}

function Num({ id, label, value, onChange, suffix }: { id: string; label: string; value: number; onChange: (v: number) => void; suffix: string }) {
  return (
    <div>
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <div className="relative mt-1">
        <Input id={id} type="number" inputMode="numeric" value={Number.isFinite(value) ? value : ''} className="pr-12"
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))} />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">{suffix}</span>
      </div>
    </div>
  );
}

/** WhatsApp's own formatting: *bold*, _italic_, ~strike~. */
function waFormat(text: string) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>')
    .replace(/(https:\/\/\S+)/g, '<span style="color:#027eb5;text-decoration:underline">$1</span>');
}

function WaBubble({ text }: { text: string }) {
  const time = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="rounded-xl p-4" style={{ background: '#efeae2' }}>
      <div className="mb-3 flex items-center gap-2">
        <img src="/icopedia-mark.svg" alt="" className="h-7 w-7 rounded-full bg-white p-0.5" />
        <div className="text-xs font-semibold text-slate-700">iCOPEDIA</div>
      </div>
      <div className="relative ml-auto max-w-[92%] rounded-lg rounded-tr-none px-3 py-2 text-[13.5px] leading-[1.45] text-[#111b21] shadow-sm"
        style={{ background: '#d9fdd3' }}>
        <div className="whitespace-pre-wrap break-words" dangerouslySetInnerHTML={{ __html: waFormat(text) || '&nbsp;' }} />
        <div className="mt-1 text-right text-[10.5px] text-slate-500">{time} ✓✓</div>
      </div>
    </div>
  );
}
