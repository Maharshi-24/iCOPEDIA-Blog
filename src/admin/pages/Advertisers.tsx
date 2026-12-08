import { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Empty, fmtDate, friendlyError, Loading, PageHeader, Panel, Pill, Spinner, timeAgo } from '../shared';

// Advertisers from ads.icopedia.co and their campaigns (backend migration
// 20261208160000_ads_campaign_engine). Everything goes through promo_engine_* RPCs
// (no "ads" in names: ad blockers drop those requests).
//
// Review: an ad version's file sits in the private brand-media bucket. Approving copies
// it to ads/engine/<version>.<ext> (public, new URL per version) and then records the
// decision; the engine puts it live on its ad set's dates.

type Creative = {
  alt_text: string; sponsor_name: string; action_kind: string; action_value: string | null; whatsapp_text: string | null;
  cta_label: string | null; fit: string; background: string; duration_seconds: number; utm: boolean; media_type: string;
};
type QueueItem = {
  version_id: string; version: number; submitted_at: string; creative: Creative;
  media: { path: string; mime: string; bytes: number; width: number | null; height: number | null; duration_ms: number | null };
  ad: { id: string; name: string; live_version_id: string | null };
  ad_set: { id: string; name: string; placement: string; starts_at: string; ends_at: string | null; schedule: unknown; targeting: Targeting; priority: number; weight: number; audience_floor_override: boolean };
  campaign: { id: string; name: string; objective: string };
  advertiser: { id: string; ads_id: string; email: string; status: string; business_name: string | null; website: string | null };
};
type Targeting = { include?: Record<string, string[]>; exclude?: Record<string, string[]> };
type Advertiser = {
  id: string; ads_id: string | null; email: string; email_is_free: boolean; phone: string | null; status: string;
  review_note: string | null; reviewed_at: string | null; created_at: string; last_seen_at: string | null;
  campaigns: number; pending_versions: number; profile: Record<string, unknown> | null;
};
type LiveSet = {
  id: string; name: string; campaign: string; objective: string; ads_id: string; business_name: string | null; placement: string;
  starts_at: string; ends_at: string | null; priority: number; weight: number; audience_floor_override: boolean; targeting: Targeting;
  goal_type: 'none' | 'impressions' | 'clicks'; goal_value: number | null;
  state: {
    audience: number; audience_active: number; delivered: number; delivered_today: number;
    health: string | null; expected: number | null; projected: number | null; daily_rate: number | null; limited: boolean;
  } | null;
  statuses: string[] | null;
};

// Pacing health from ads.refresh_state() (Kevel-style).
const HEALTH: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' }> = {
  scheduled: { label: 'scheduled', tone: 'slate' }, pending: { label: 'getting started', tone: 'slate' },
  healthy: { label: 'on track', tone: 'green' }, borderline: { label: 'slightly behind', tone: 'amber' },
  in_danger: { label: 'behind', tone: 'red' }, delivering: { label: 'delivering', tone: 'green' },
  not_delivering: { label: 'not delivering', tone: 'red' }, paused: { label: 'paused', tone: 'slate' },
  completed: { label: 'completed', tone: 'green' }, under_delivered: { label: 'under-delivered', tone: 'amber' },
};
const OUTCOME_LABEL: Record<string, string> = {
  served: 'in rotation', lost_rotation: 'rotation full', frequency_cap: 'frequency cap', person_daily_cap: "person's daily cap",
  daily_limit: "today's share used", outside_hours: 'outside hours', hidden_by_person: 'hidden by person', not_in_audience: 'outside audience',
};
type Explain = { checks: { check: string; ok: boolean; detail: string }[]; last_7_days: Record<string, number> };
type EngineSettings = {
  max_in_rotation: number; min_audience: number; slot_daily_cap: number | null; view_dedup_seconds: number;
  click_dedup_seconds: number; click_needs_view_hours: number; min_report_cell: number; review_hours: number; last_rollup_at: string | null;
};

const REASONS: Record<string, string> = {
  misleading: 'Misleading or unproven claim',
  prohibited: 'Product or service not allowed',
  quality: 'Unclear or low-quality image/video',
  text_heavy: 'Text too small or too much for a phone',
  destination: "Link/number doesn't work or doesn't match",
  disclosure: 'Required disclosure missing',
  wrong_size: 'Wrong size; important parts cut off',
  other: 'Other (explain in the note)',
};
const FACET_LABEL: Record<string, string> = { user_types: 'Business type', designations: 'Designation', departments: 'Department', states: 'State', cities: 'City' };
const PRIORITY: Record<number, string> = { 4: 'Sponsorship', 8: 'Standard', 16: 'House' };
const ACCOUNT_TONE: Record<string, 'green' | 'amber' | 'red' | 'slate'> = { active: 'green', pending_review: 'amber', rejected: 'red', suspended: 'red', incomplete: 'slate' };
const ACCOUNT_LABEL: Record<string, string> = { active: 'Approved', pending_review: 'Waiting for review', rejected: 'Needs changes', suspended: 'Suspended', incomplete: 'Sign-up not finished' };

const ist = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—');
const audience = (t: Targeting) => {
  const parts = [
    ...Object.entries(t.include ?? {}).map(([k, v]) => `${FACET_LABEL[k] ?? k}: ${v.join(', ')}`),
    ...Object.entries(t.exclude ?? {}).map(([k, v]) => `not ${(FACET_LABEL[k] ?? k).toLowerCase()}: ${v.join(', ')}`),
  ];
  return parts.length ? parts.join(' · ') : 'Everyone';
};
const actionText = (c: Creative) =>
  c.action_kind === 'none' ? 'No button'
    : c.action_kind === 'website' ? `Website: ${c.action_value}`
      : `${c.action_kind === 'whatsapp' ? 'WhatsApp' : 'Call'}: +${(c.action_value ?? '').replace(/^\+/, '')}${c.whatsapp_text ? ` — “${c.whatsapp_text}”` : ''}`;

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(friendlyError(error.message));
  return data as T;
}

export default function Advertisers() {
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [people, setPeople] = useState<Advertiser[] | null>(null);
  const [live, setLive] = useState<{ settings: EngineSettings; ad_sets: LiveSet[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [q, p, l] = await Promise.all([
        rpc<QueueItem[]>('promo_engine_queue'),
        rpc<Advertiser[]>('promo_engine_advertisers'),
        rpc<{ settings: EngineSettings; ad_sets: LiveSet[] }>('promo_engine_live'),
      ]);
      setQueue(q);
      setPeople(p);
      setLive(l);
      setError(null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(/does not exist|schema cache|could not find/i.test(m)
        ? 'The campaign engine is not on the server yet (backend migration 20261208160000_ads_campaign_engine.sql).'
        : m);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const waiting = people?.filter((p) => p.status === 'pending_review').length ?? 0;

  return (
    <div>
      <PageHeader
        title="Advertisers"
        description="Accounts and campaigns from ads.icopedia.co. Approve Ads IDs, review every ad before it runs, and set the sponsorship terms of each ad set."
        actions={<Button variant="outline" onClick={load}><RefreshCw className="mr-1 h-4 w-4" /> Refresh</Button>}
      />
      {error ? <Panel><p className="text-sm text-red-700">{error}</p></Panel> : !queue || !people || !live ? <Loading /> : (
        <Tabs defaultValue={queue.length ? 'review' : waiting ? 'accounts' : 'running'}>
          <TabsList>
            <TabsTrigger value="review">Ads to review{queue.length ? ` (${queue.length})` : ''}</TabsTrigger>
            <TabsTrigger value="accounts">Accounts{waiting ? ` (${waiting} waiting)` : ''}</TabsTrigger>
            <TabsTrigger value="running">Ad sets</TabsTrigger>
            <TabsTrigger value="settings">Rules</TabsTrigger>
          </TabsList>
          <TabsContent value="review" className="mt-4"><ReviewQueue items={queue} onChanged={load} /></TabsContent>
          <TabsContent value="accounts" className="mt-4"><Accounts people={people} onChanged={load} /></TabsContent>
          <TabsContent value="running" className="mt-4"><Running sets={live.ad_sets} floor={live.settings.min_audience} onChanged={load} /></TabsContent>
          <TabsContent value="settings" className="mt-4"><Rules settings={live.settings} onSaved={load} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}

// ───────────────────────── review ─────────────────────────

function ReviewQueue({ items, onChanged }: { items: QueueItem[]; onChanged: () => void }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const paths = items.map((i) => i.media.path);
    if (!paths.length) return;
    supabase.storage.from('brand-media').createSignedUrls(paths, 3600).then(({ data }) => {
      const m: Record<string, string> = {};
      for (const d of data ?? []) if (d.path && d.signedUrl) m[d.path] = d.signedUrl;
      setUrls(m);
    });
  }, [items]);

  if (!items.length) return <Empty>Nothing waiting for review.</Empty>;
  return (
    <div className="space-y-4">
      {items.map((it) => <ReviewCard key={it.version_id} it={it} url={urls[it.media.path] ?? null} onDone={onChanged} />)}
    </div>
  );
}

function ReviewCard({ it, url, onDone }: { it: QueueItem; url: string | null; onDone: () => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [reasons, setReasons] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const c = it.creative;
  const ratio = it.media.width && it.media.height ? (it.media.width / it.media.height).toFixed(2) : null;
  const accountOk = it.advertiser.status === 'active';

  async function approve() {
    setBusy(true);
    try {
      const ext = it.media.path.split('.').pop();
      const dest = `engine/${it.version_id}.${ext}`;
      const { error: copyErr } = await supabase.storage.from('brand-media').copy(it.media.path, dest, { destinationBucket: 'ads' });
      if (copyErr && !/exists|duplicate/i.test(copyErr.message)) throw new Error(friendlyError(copyErr.message));
      const publicUrl = supabase.storage.from('ads').getPublicUrl(dest).data.publicUrl;
      await rpc('promo_engine_review', { p_version: it.version_id, p_decision: 'approved', p_reasons: [], p_note: note || null, p_media_url: publicUrl });
      toast.success(`Approved: ${it.campaign.name} · ${it.ad.name}`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not approve');
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!reasons.length) return toast.error('Pick at least one reason.');
    setBusy(true);
    try {
      await rpc('promo_engine_review', { p_version: it.version_id, p_decision: 'rejected', p_reasons: reasons, p_note: note || null });
      toast.success('Rejected. The advertiser sees the reasons on their dashboard.');
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not reject');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <div className="grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
        <div>
          <div className="relative overflow-hidden rounded-lg border border-slate-200" style={{ background: c.background, aspectRatio: '2.05' }}>
            {url ? (it.media.mime === 'video/mp4'
              ? <video src={url} controls muted playsInline className="h-full w-full" style={{ objectFit: c.fit as 'cover' | 'contain' }} />
              : <img src={url} alt="" className="h-full w-full" style={{ objectFit: c.fit as 'cover' | 'contain' }} />)
              : <div className="grid h-full place-items-center text-xs text-slate-500"><Spinner /></div>}
            <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white">Sponsored · {c.sponsor_name}</span>
            {c.cta_label && <span className="absolute bottom-2 right-2 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-slate-900">{c.cta_label}</span>}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {it.media.mime} · {it.media.width && it.media.height ? `${it.media.width}×${it.media.height} (${ratio}:1)` : 'size unknown'}
            {it.media.duration_ms ? ` · ${Math.round(it.media.duration_ms / 1000)} s` : ''} · {(it.media.bytes / 1024 / 1024).toFixed(1)} MB
            {' · '}Home slot is about 2.05:1
          </div>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-slate-900">{it.campaign.name}</span>
            <Pill tone="blue">{it.campaign.objective}</Pill>
            <Pill>{it.ad.live_version_id ? `Edit · v${it.version}` : `New · v${it.version}`}</Pill>
            {!accountOk && <Pill tone="red">Account {ACCOUNT_LABEL[it.advertiser.status] ?? it.advertiser.status}</Pill>}
          </div>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Row k="Advertiser">{it.advertiser.business_name ?? '—'} · <span className="font-mono">{it.advertiser.ads_id}</span> · {it.advertiser.email}</Row>
            <Row k="Ad">{it.ad.name} — “{c.alt_text}”</Row>
            <Row k="Tap action">
              {actionText(c)}{' '}
              {c.action_kind === 'website' && c.action_value && (
                <a href={c.action_value} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-0.5 underline">open <ExternalLink className="h-3 w-3" /></a>
              )}
            </Row>
            <Row k="Ad set">{it.ad_set.name} · {it.ad_set.placement} · {ist(it.ad_set.starts_at)} – {it.ad_set.ends_at ? ist(it.ad_set.ends_at) : 'open-ended'}</Row>
            <Row k="Audience">{audience(it.ad_set.targeting)}</Row>
            <Row k="Submitted">{fmtDate(it.submitted_at)} ({timeAgo(it.submitted_at)})</Row>
          </dl>
          <ul className="list-disc pl-5 text-xs text-slate-500">
            <li>Check claims (ASCI): no unproven “best/No.1”, no fake urgency, prices as stated on the site.</li>
            <li>Words and logos readable on a phone and inside the safe middle area.</li>
            <li>The link or number works and matches the ad. The app adds “Sponsored” itself.</li>
          </ul>
          {rejecting && (
            <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/50 p-3">
              <div className="grid gap-1.5 sm:grid-cols-2">
                {Object.entries(REASONS).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={reasons.includes(k)} onChange={(e) => setReasons(e.target.checked ? [...reasons, k] : reasons.filter((r) => r !== k))} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div>
            <Label htmlFor={`note-${it.version_id}`} className="text-xs text-slate-500">Note to the advertiser {rejecting ? '(shown on their dashboard)' : '(optional)'}</Label>
            <Textarea id={`note-${it.version_id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            {!rejecting ? (
              <>
                <Button onClick={approve} disabled={busy} className="bg-emerald-600 text-white hover:bg-emerald-700">
                  {busy ? <Spinner className="mr-1" /> : <Check className="mr-1 h-4 w-4" />} Approve and publish
                </Button>
                <Button variant="outline" onClick={() => setRejecting(true)} disabled={busy}><X className="mr-1 h-4 w-4" /> Reject…</Button>
              </>
            ) : (
              <>
                <Button onClick={reject} disabled={busy} className="bg-red-600 text-white hover:bg-red-700">{busy ? <Spinner className="mr-1" /> : null}Reject with these reasons</Button>
                <Button variant="ghost" onClick={() => setRejecting(false)} disabled={busy}>Cancel</Button>
              </>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{k}</dt>
      <dd className="break-words text-slate-900">{children}</dd>
    </div>
  );
}

// ───────────────────────── accounts ─────────────────────────

function Accounts({ people, onChanged }: { people: Advertiser[]; onChanged: () => void }) {
  if (!people.length) return <Empty>No advertisers yet.</Empty>;
  return <div className="space-y-3">{people.map((p) => <AccountCard key={p.id} p={p} onChanged={onChanged} />)}</div>;
}

function AccountCard({ p, onChanged }: { p: Advertiser; onChanged: () => void }) {
  const [note, setNote] = useState(p.review_note ?? '');
  const [busy, setBusy] = useState(false);
  const pr = (p.profile ?? {}) as Record<string, unknown>;
  const list = (k: string) => ((pr[k] as string[] | undefined) ?? []).join(', ') || '—';
  async function set(status: string) {
    setBusy(true);
    try {
      await rpc('promo_engine_set_advertiser', { p_id: p.id, p_status: status, p_note: note || null });
      toast.success(`${p.ads_id ?? p.email}: ${ACCOUNT_LABEL[status]}`);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-slate-900">{(pr.business_name as string) ?? p.email}</span>
            {p.ads_id && <span className="font-mono text-sm text-slate-600">{p.ads_id}</span>}
            <Pill tone={ACCOUNT_TONE[p.status] ?? 'slate'}>{ACCOUNT_LABEL[p.status] ?? p.status}</Pill>
            {p.email_is_free && <Pill tone="amber">Free email</Pill>}
            {p.pending_versions > 0 && <Pill tone="blue">{p.pending_versions} ad{p.pending_versions === 1 ? '' : 's'} to review</Pill>}
          </div>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <Row k="Contact">{[pr.contact_name, pr.designation].filter(Boolean).join(' · ') || '—'}</Row>
            <Row k="Email / phone">{p.email}{p.phone ? ` · ${p.phone}` : ''}</Row>
            <Row k="Business">{[pr.business_type, pr.client_brand ? `for ${pr.client_brand}` : null].filter(Boolean).join(' ') || '—'}</Row>
            <Row k="Sells">{list('categories')}</Row>
            <Row k="Place">{[pr.city, pr.state].filter(Boolean).join(', ') || '—'}</Row>
            <Row k="Website / GSTIN">{(pr.website as string) ?? '—'} · {(pr.gstin as string) ?? 'no GSTIN'}</Row>
            <Row k="Wants to reach">{list('target_roles')}</Row>
            <Row k="Budget">{(pr.budget_band as string) ?? '—'}</Row>
            <Row k="Signed up">{fmtDate(p.created_at, false)} · last seen {p.last_seen_at ? timeAgo(p.last_seen_at) : 'never'}</Row>
          </dl>
        </div>
        {p.status !== 'incomplete' && (
          <div className="w-full shrink-0 space-y-2 lg:w-72">
            <Textarea rows={2} placeholder="Note (sent with 'needs changes')" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              {p.status !== 'active' && <Button size="sm" disabled={busy} onClick={() => set('active')} className="bg-emerald-600 text-white hover:bg-emerald-700">Approve</Button>}
              {p.status === 'pending_review' && <Button size="sm" variant="outline" disabled={busy} onClick={() => set('rejected')}>Needs changes</Button>}
              {p.status === 'active' && <Button size="sm" variant="outline" disabled={busy} className="text-red-700" onClick={() => {
                if (confirm('Suspend this advertiser? All their ads stop at once.')) set('suspended');
              }}>Suspend</Button>}
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

// ───────────────────────── running ad sets ─────────────────────────

function Running({ sets, floor, onChanged }: { sets: LiveSet[]; floor: number; onChanged: () => void }) {
  if (!sets.length) return <Empty>No launched ad sets yet.</Empty>;
  return (
    <Panel description="Priority decides who fills the rotation first: sponsorship, then iCOPEDIA's own ads, then standard, then house. Weight is the share of voice inside a priority.">
      <div className="divide-y divide-slate-100">
        {sets.map((s) => <SetRow key={s.id} s={s} floor={floor} onChanged={onChanged} />)}
      </div>
    </Panel>
  );
}

function SetRow({ s, floor, onChanged }: { s: LiveSet; floor: number; onChanged: () => void }) {
  const [priority, setPriority] = useState(s.priority);
  const [weight, setWeight] = useState(String(s.weight));
  const [override, setOverride] = useState(s.audience_floor_override);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<null | 'makegood' | 'explain'>(null);
  const dirty = priority !== s.priority || Number(weight) !== s.weight || override !== s.audience_floor_override;
  const targeted = Object.keys(s.targeting.include ?? {}).length + Object.keys(s.targeting.exclude ?? {}).length > 0;
  async function save() {
    setBusy(true);
    try {
      await rpc('promo_engine_set_terms', { p_ad_set: s.id, p_priority: priority, p_weight: Number(weight), p_floor_override: override });
      toast.success('Saved');
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }
  const health = s.state?.health ? HEALTH[s.state.health] : null;
  return (
    <div className="py-4">
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-900">{s.name}</span>
          {health && <Pill tone={health.tone}>pace: {health.label}</Pill>}
          {s.state?.limited && <Pill tone="amber">limited by audience</Pill>}
          {(s.statuses ?? []).map((x) => <Pill key={x} tone={x === 'active' ? 'green' : x === 'in_review' || x === 'scheduled' ? 'amber' : x.includes('small') || x === 'rejected' ? 'red' : 'slate'}>{x.replace(/_/g, ' ')}</Pill>)}
        </div>
        <div className="mt-1 text-xs text-slate-500">
          {s.business_name} · <span className="font-mono">{s.ads_id}</span> · {s.campaign} ({s.objective}) · {s.placement} · {ist(s.starts_at)} – {s.ends_at ? ist(s.ends_at) : 'open-ended'}
        </div>
        <div className="mt-1 text-xs text-slate-500">
          Audience: {audience(s.targeting)}{s.state ? ` · ${s.state.audience} matching (${s.state.audience_active} active)` : ''}
          {targeted && s.state && s.state.audience < floor && !override ? ` · below the ${floor} floor` : ''}
          {s.state ? ` · ${s.state.delivered} delivered, ${s.state.delivered_today} today` : ''}
          {s.goal_type !== 'none' && s.goal_value ? ` · limit ${s.goal_value} ${s.goal_type}` : ''}
          {s.state?.expected != null ? ` · ${s.state.expected} expected by now, on course for ${s.state.projected}` : ''}
        </div>
        <div className="mt-2 flex gap-3 text-xs">
          <button type="button" className="font-medium text-sky-700 hover:underline" onClick={() => setOpen(open === 'makegood' ? null : 'makegood')}>Makegood</button>
          <button type="button" className="font-medium text-sky-700 hover:underline" onClick={() => setOpen(open === 'explain' ? null : 'explain')}>Why didn't someone see it?</button>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label className="text-xs text-slate-500">Priority</Label>
          <select className="mt-1 block h-9 rounded-md border border-slate-200 bg-white px-2 text-sm" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
            {Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div>
          <Label className="text-xs text-slate-500">Weight</Label>
          <Input className="mt-1 h-9 w-24" type="number" min={1} max={10000} value={weight} onChange={(e) => setWeight(e.target.value)} />
        </div>
        <label className={cn('flex items-center gap-2 pb-2 text-xs', targeted ? 'text-slate-700' : 'text-slate-400')}>
          <Switch checked={override} disabled={!targeted} onCheckedChange={setOverride} /> Allow below floor
        </label>
        <Button size="sm" disabled={!dirty || busy} onClick={save}>{busy ? <Spinner /> : 'Save'}</Button>
      </div>
    </div>
    {open === 'makegood' && <Makegood s={s} onDone={() => { setOpen(null); onChanged(); }} />}
    {open === 'explain' && <ExplainBox setId={s.id} />}
    </div>
  );
}

/** Free extra delivery for a shortfall. The advertiser sees it in their history and alerts. */
function Makegood({ s, onDone }: { s: LiveSet; onDone: () => void }) {
  const [extra, setExtra] = useState('');
  const [days, setDays] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const shortfall = s.goal_value && s.state ? Math.max(s.goal_value - (s.state.projected ?? s.state.delivered), 0) : 0;
  async function save() {
    setBusy(true);
    try {
      await rpc('promo_engine_makegood', { p_ad_set: s.id, p_extra: Number(extra) || 0, p_days: Number(days) || 0, p_note: note || null });
      toast.success('Makegood added. The advertiser gets an alert.');
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not add the makegood');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-[120px_120px_1fr_auto] sm:items-end">
      <div>
        <Label className="text-xs text-slate-500">Extra {s.goal_type === 'none' ? '(no limit set)' : s.goal_type}</Label>
        <Input className="mt-1 h-9" type="number" min={0} disabled={s.goal_type === 'none'} placeholder={shortfall ? String(shortfall) : '0'}
          value={extra} onChange={(e) => setExtra(e.target.value)} />
      </div>
      <div>
        <Label className="text-xs text-slate-500">Extra days{s.ends_at ? '' : ' (no end date)'}</Label>
        <Input className="mt-1 h-9" type="number" min={0} max={90} disabled={!s.ends_at} value={days} onChange={(e) => setDays(e.target.value)} />
      </div>
      <div>
        <Label className="text-xs text-slate-500">Note to the advertiser (optional)</Label>
        <Input className="mt-1 h-9" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <Button size="sm" disabled={busy || (!Number(extra) && !Number(days))} onClick={save}>{busy ? <Spinner /> : 'Add makegood'}</Button>
    </div>
  );
}

/** Runs the serving checks for one iCOPEDIA user against this ad set. */
function ExplainBox({ setId }: { setId: string }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Explain | null>(null);
  async function check() {
    setBusy(true);
    try {
      setRes(await rpc<Explain>('promo_engine_explain', { p_email: email, p_ad_set: setId }));
    } catch (e) {
      setRes(null);
      toast.error(e instanceof Error ? e.message : 'Could not check');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); check(); }}>
        <div className="min-w-[240px] flex-1">
          <Label className="text-xs text-slate-500">iCOPEDIA user's email</Label>
          <Input className="mt-1 h-9" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button size="sm" type="submit" disabled={busy}>{busy ? <Spinner /> : 'Check now'}</Button>
      </form>
      {res && (
        <>
          <ul className="mt-3 grid gap-1 text-sm">
            {res.checks.map((c) => (
              <li key={c.check} className="flex items-start gap-2">
                {c.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
                <span className={c.ok ? 'text-slate-700' : 'font-medium text-red-700'}>{c.check}</span>
                <span className="text-slate-500">· {c.detail}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">
            Last 7 days, all Home visits: {Object.entries(res.last_7_days).map(([k, n]) => `${OUTCOME_LABEL[k] ?? k} ${n}`).join(' · ') || 'none yet'}.
            The checks run in order; the first ✗ is why the ad isn't in their rotation right now.
          </p>
        </>
      )}
    </div>
  );
}

// ───────────────────────── rules ─────────────────────────

function Rules({ settings, onSaved }: { settings: EngineSettings; onSaved: () => void }) {
  const [v, setV] = useState(() => Object.fromEntries(Object.entries(settings).map(([k, x]) => [k, x === null ? '' : String(x)])) as Record<string, string>);
  const [busy, setBusy] = useState(false);
  const fields: [string, string, string][] = [
    ['min_audience', 'Minimum audience', 'A targeted ad set must match at least this many free users (privacy floor).'],
    ['max_in_rotation', 'Ads per rotation', 'Most ads one person gets in the Home slot per visit.'],
    ['slot_daily_cap', 'Sponsored views per person per day', 'Across all advertisers. Empty = no limit.'],
    ['view_dedup_seconds', 'Merge repeat views within (s)', 'Same person, same ad: one impression.'],
    ['click_dedup_seconds', 'Merge repeat taps within (s)', 'Double taps count once.'],
    ['click_needs_view_hours', 'A tap needs a view within (h)', 'Taps without a recent view are not counted.'],
    ['min_report_cell', 'Smallest breakdown row (people)', 'Smaller rows are grouped into "Other".'],
    ['review_hours', 'Review promise (hours)', 'Shown to advertisers.'],
  ];
  async function save() {
    setBusy(true);
    try {
      const body: Record<string, number | null> = {};
      for (const [k] of fields) body[k] = v[k] === '' ? null : Number(v[k]);
      await rpc('promo_engine_save_settings', { p: body });
      toast.success('Rules saved');
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel description={`Counts refresh every 10 minutes${settings.last_rollup_at ? `; last at ${fmtDate(settings.last_rollup_at)}` : ''}.`}>
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map(([k, label, hint]) => (
          <div key={k}>
            <Label htmlFor={`r-${k}`}>{label}</Label>
            <Input id={`r-${k}`} className="mt-1" type="number" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">{hint}</p>
          </div>
        ))}
      </div>
      <Button className="mt-4" onClick={save} disabled={busy}>{busy ? <Spinner className="mr-1" /> : null}Save rules</Button>
    </Panel>
  );
}
