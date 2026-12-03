import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertCircle, ArrowLeft, Bot as BotIcon, Check, CheckCheck, Clock, FileText, Image as ImageIcon, Link2, Lock, MapPin,
  MessageCircle, MessageSquarePlus, Mic, Search, SendHorizontal, Settings, Smartphone, Smile, UserRound, Video, X,
} from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Confirm, Spinner } from '../shared';
import { automationLabel } from './emailShared';
import { botCall, BotSettingsBody, LinkQr, prettyPhone, usePoll, useBot, waFormat, type Bot } from './WhatsAppBot';

// WhatsApp page (/admin/whatsapp): the bot's number as a WhatsApp Web-style
// inbox. Left: everyone on iCOPEDIA with a phone number plus anyone who has a
// chat with the number (admin_whatsapp_chats()). Right: the conversation,
// from public.whatsapp_messages, which the bot fills (backend migration
// 20261203140000_whatsapp_messages.sql). Replies go out through the bot.

type Kind = 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'location' | 'contact' | 'other';
type Source = 'contact' | 'bot' | 'panel' | 'phone';
type Status = 'sent' | 'delivered' | 'read' | 'failed';

type Chat = {
  chat: string; name: string | null; email: string | null; company: string | null; user_id: string | null;
  signed_up_at: string | null; last_body: string | null; last_kind: Kind | null; last_direction: 'in' | 'out' | null;
  last_source: Source | null; last_status: Status | null; last_at: string | null; unread: number; opted_out: boolean;
};

type Msg = {
  id: string; direction: 'in' | 'out'; source: Source; kind: Kind; body: string; status: Status | 'pending';
  created_at: string; sent_by: string | null; email_sends: { automation_id: string; clicked_at: string | null } | null;
  media_mime?: string | null; media_name?: string | null; media_size?: number | null; media_thumb?: string | null;
};

// WhatsApp Web's light theme.
const C = {
  panel: '#f0f2f5', border: '#e9edef', ink: '#111b21', muted: '#667781', faint: '#8696a0',
  green: '#00a884', badge: '#25d366', chatBg: '#efeae2', out: '#d9fdd3', in: '#ffffff', blue: '#53bdeb',
  hover: '#f5f6f6', active: '#f0f2f5', chipOn: '#e7fce3', chipOnText: '#008069',
};
const AVATAR = ['#25d366', '#53bdeb', '#ff7d6b', '#a5b337', '#ffbc38', '#7f66ff', '#06cf9c', '#fc9775', '#5e47de', '#02a698'];

const KIND: Record<Exclude<Kind, 'text'>, { label: string; icon: typeof ImageIcon }> = {
  image: { label: 'Photo', icon: ImageIcon },
  video: { label: 'Video', icon: Video },
  audio: { label: 'Voice message', icon: Mic },
  document: { label: 'Document', icon: FileText },
  sticker: { label: 'Sticker', icon: Smile },
  location: { label: 'Location', icon: MapPin },
  contact: { label: 'Contact', icon: UserRound },
  other: { label: 'Message not shown here', icon: AlertCircle },
};

// ---------------------------------------------------------------- helpers

const displayName = (c: Pick<Chat, 'name' | 'chat'>) => c.name || prettyPhone(c.chat);
const initials = (name: string) => {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length || /^\d/.test(parts[0])) return '';
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
};
const colorFor = (key: string) => AVATAR[[...key].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % AVATAR.length];

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return d; };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
function listTime(iso: string) {
  const d = new Date(iso);
  if (sameDay(d, new Date())) return clock(iso);
  if (sameDay(d, yesterday())) return 'Yesterday';
  if (Date.now() - d.getTime() < 6 * 864e5) return d.toLocaleDateString('en-IN', { weekday: 'long' });
  return d.toLocaleDateString('en-GB');
}
function dayLabel(iso: string) {
  const d = new Date(iso);
  if (sameDay(d, new Date())) return 'Today';
  if (sameDay(d, yesterday())) return 'Yesterday';
  if (Date.now() - d.getTime() < 6 * 864e5) return d.toLocaleDateString('en-IN', { weekday: 'long' });
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}
const preview = (kind: Kind | null, body: string | null) =>
  !kind || kind === 'text' ? body ?? '' : `${KIND[kind].label}${body ? `: ${body}` : ''}`;

function Avatar({ name, chat, size = 49 }: { name: string; chat: string; size?: number }) {
  const ini = initials(name);
  return (
    <div className="flex shrink-0 items-center justify-center rounded-full font-medium text-white"
      style={{ width: size, height: size, background: ini ? colorFor(chat) : '#dfe5e7', fontSize: size * 0.36 }}>
      {ini || <UserRound style={{ width: size * 0.6, height: size * 0.6, color: '#fff' }} />}
    </div>
  );
}

function Ticks({ status, className }: { status: Status | 'pending'; className?: string }) {
  const cls = cn('h-[15px] w-[15px] shrink-0', className);
  if (status === 'pending') return <Clock className={cls} style={{ color: C.muted }} />;
  if (status === 'failed') return <AlertCircle className={cls} style={{ color: '#ea0038' }} />;
  if (status === 'sent') return <Check className={cls} style={{ color: C.muted }} />;
  return <CheckCheck className={cls} style={{ color: status === 'read' ? C.blue : C.muted }} />;
}

function IconBtn({ label, onClick, children, active }: { label: string; onClick: () => void; children: ReactNode; active?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={cn('flex h-10 w-10 items-center justify-center rounded-full transition-colors hover:bg-black/5', active && 'bg-black/10')}
      style={{ color: '#54656f' }}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- page

export default function WhatsAppPage() {
  const bot = useBot();
  const [params, setParams] = useSearchParams();
  const active = params.get('chat');
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'chats'>('all');
  const [newChat, setNewChat] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [anyMessageOn, setAnyMessageOn] = useState<boolean | null>(null);

  const loadChats = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_whatsapp_chats');
    setChatsError(error?.message ?? null);
    if (!error) setChats((data as Chat[]) ?? []);
  }, []);
  usePoll(loadChats, 5_000);

  useEffect(() => {
    supabase.from('email_automations').select('wa_enabled').then(({ data }) =>
      setAnyMessageOn((data ?? []).some((a: { wa_enabled: boolean }) => a.wa_enabled)));
  }, [settingsOpen]);

  const open = useCallback((chat: string | null) => {
    setNewChat(false);
    setParams(chat ? { chat } : {}, { replace: false });
  }, [setParams]);

  const q = search.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const shown = useMemo(() => (chats ?? []).filter((c) => {
    if (filter === 'unread' && c.unread === 0) return false;
    if (filter === 'chats' && !c.last_at) return false;
    if (!q) return true;
    return (c.name ?? '').toLowerCase().includes(q) || (c.email ?? '').toLowerCase().includes(q)
      || (c.company ?? '').toLowerCase().includes(q) || (qDigits.length >= 3 && c.chat.includes(qDigits));
  }), [chats, filter, q, qDigits]);
  const withMessages = shown.filter((c) => c.last_at);
  const contacts = shown.filter((c) => !c.last_at);
  const unreadTotal = (chats ?? []).reduce((s, c) => s + c.unread, 0);
  const activeChat = active ? (chats?.find((c) => c.chat === active) ?? {
    chat: active, name: null, email: null, company: null, user_id: null, signed_up_at: null, last_body: null, last_kind: null,
    last_direction: null, last_source: null, last_status: null, last_at: null, unread: 0, opted_out: false,
  } satisfies Chat) : null;

  return (
    <div className="flex h-[calc(100dvh-57px)] w-full overflow-hidden bg-white lg:h-dvh" style={{ color: C.ink }}>
      {/* ---------------- left: chat list */}
      <aside className={cn('relative flex w-full shrink-0 flex-col border-r md:w-[380px] xl:w-[420px]', active && 'hidden md:flex')}
        style={{ borderColor: C.border }}>
        <header className="flex h-[59px] shrink-0 items-center justify-between px-4" style={{ background: C.panel }}>
          <div className="flex min-w-0 items-center gap-3">
            <img src="/icopedia-mark.svg" alt="" className="h-10 w-10 shrink-0 rounded-full bg-white p-1" />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[16px] font-medium">Chats</div>
              <div className="flex items-center gap-1.5 truncate text-xs" style={{ color: C.muted }}>
                <span className={cn('h-2 w-2 shrink-0 rounded-full', bot.connected ? 'bg-[#25d366]' : bot.offline ? 'bg-red-500' : 'bg-amber-400')} />
                {bot.offline ? 'Bot offline' : !bot.status ? 'Checking…' : !bot.linked ? 'Not linked'
                  : `${prettyPhone(bot.status.whatsapp.number)}${bot.connected ? '' : ' · reconnecting'}`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <IconBtn label="New chat" onClick={() => setNewChat(true)}><MessageSquarePlus className="h-5 w-5" /></IconBtn>
            <IconBtn label="Bot settings" onClick={() => setSettingsOpen(true)}><Settings className="h-5 w-5" /></IconBtn>
          </div>
        </header>

        <StatusBanner bot={bot} onSettings={() => setSettingsOpen(true)} />

        <div className="shrink-0 space-y-2 border-b px-3 py-2" style={{ borderColor: C.border }}>
          <label className="flex h-9 items-center gap-3 rounded-lg px-3" style={{ background: C.panel }}>
            <Search className="h-4 w-4 shrink-0" style={{ color: C.muted }} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, number or email"
              className="w-full bg-transparent text-sm outline-none placeholder:text-[#667781]" />
            {search && <button aria-label="Clear search" onClick={() => setSearch('')}><X className="h-4 w-4" style={{ color: C.muted }} /></button>}
          </label>
          <div className="flex gap-2">
            {([['all', 'All'], ['unread', `Unread${unreadTotal ? ` ${unreadTotal}` : ''}`], ['chats', 'Messaged']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)}
                className="rounded-full px-3 py-1 text-[13px] transition-colors"
                style={filter === k ? { background: C.chipOn, color: C.chipOnText } : { background: C.panel, color: '#54656f' }}>
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {chatsError ? <p className="p-6 text-center text-sm text-red-600">{chatsError}</p>
            : !chats ? <div className="flex justify-center p-8"><Spinner /></div>
            : shown.length === 0 ? <p className="p-8 text-center text-sm" style={{ color: C.muted }}>{q ? 'No chats, contacts or messages found' : filter === 'unread' ? 'No unread chats' : 'No chats yet'}</p>
            : (
              <>
                {withMessages.map((c) => <ChatRow key={c.chat} c={c} active={c.chat === active} onOpen={open} />)}
                {contacts.length > 0 && (
                  <>
                    <div className="px-5 pb-2 pt-5 text-[15px]" style={{ color: C.green }}>
                      {withMessages.length ? 'Not messaged yet' : 'iCOPEDIA users'}
                    </div>
                    {contacts.map((c) => <ChatRow key={c.chat} c={c} active={c.chat === active} onOpen={open} />)}
                  </>
                )}
              </>
            )}
        </div>

        {newChat && <NewChat chats={chats ?? []} onClose={() => setNewChat(false)} onOpen={open} />}
      </aside>

      {/* ---------------- right: conversation */}
      <section className={cn('min-w-0 flex-1 flex-col', active ? 'flex' : 'hidden md:flex')}>
        {activeChat ? (
          <Conversation key={activeChat.chat} chat={activeChat} bot={bot} onBack={() => open(null)} onChanged={loadChats} />
        ) : bot.status && !bot.linked && !bot.offline ? (
          <LinkScreen onLinked={bot.reload} />
        ) : (
          <Welcome bot={bot} onSettings={() => setSettingsOpen(true)} />
        )}
      </section>

      <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader className="mb-4">
            <SheetTitle>Bot settings</SheetTitle>
            <SheetDescription>The WhatsApp bot on {bot.linked ? prettyPhone(bot.status?.whatsapp.number) : 'the linked number'}.</SheetDescription>
          </SheetHeader>
          <BotSettingsBody bot={bot} anyMessageOn={anyMessageOn} />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function StatusBanner({ bot, onSettings }: { bot: Bot; onSettings: () => void }) {
  if (!bot.status && !bot.offline) return null;
  const banner: [string, string] | null = bot.offline ? ['#fde8e8', 'The bot is offline, so messages can\'t be sent or received. It usually comes back within a minute.']
    : !bot.linked ? ['#fff3c4', 'No WhatsApp number is linked. Link one to send and receive messages.']
    : !bot.connected ? ['#fff3c4', 'Reconnecting to WhatsApp…']
    : bot.paused ? ['#fde8e8', 'Automatic sending is paused after failed sends.']
    : !bot.on ? ['#e7f3fd', 'Auto-send is off. Automated welcome and reminder messages are not going out.']
    : null;
  if (!banner) return null;
  const [bg, text] = banner;
  return (
    <button onClick={onSettings} className="flex shrink-0 items-start gap-3 px-4 py-3 text-left text-[13px]" style={{ background: bg }}>
      <span className="min-w-0 flex-1" style={{ color: '#3b4a54' }}>{text}</span>
      <span className="shrink-0 font-medium" style={{ color: C.chipOnText }}>Settings</span>
    </button>
  );
}

function ChatRow({ c, active, onOpen }: { c: Chat; active: boolean; onOpen: (chat: string) => void }) {
  const name = displayName(c);
  return (
    <button onClick={() => onOpen(c.chat)}
      className="flex w-full items-center gap-3 px-3 text-left transition-colors hover:bg-[#f5f6f6]"
      style={active ? { background: C.active } : undefined}>
      <div className="py-3 pl-1"><Avatar name={c.name ?? ''} chat={c.chat} /></div>
      <div className="min-w-0 flex-1 border-b py-3 pr-1" style={{ borderColor: C.border }}>
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[16px]">{name}</span>
          {c.last_at && (
            <span className="shrink-0 text-xs" style={{ color: c.unread ? C.badge : C.muted }}>{listTime(c.last_at)}</span>
          )}
        </div>
        {(c.email || (c.name && !c.last_at)) && (
          <div className="truncate text-xs" style={{ color: C.faint }}>
            {c.email ?? prettyPhone(c.chat)}{c.email && c.name ? ` · ${prettyPhone(c.chat)}` : ''}
          </div>
        )}
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1 text-sm" style={{ color: C.muted }}>
            {c.last_at ? (
              <>
                {c.last_direction === 'out' && c.last_status && <Ticks status={c.last_status} />}
                {c.last_source === 'bot' && <BotIcon className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{preview(c.last_kind, c.last_body)}</span>
              </>
            ) : (
              <span className="truncate">{c.opted_out ? 'Opted out of WhatsApp messages' : c.company || 'No messages yet'}</span>
            )}
          </span>
          {c.unread > 0 && (
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold text-white"
              style={{ background: C.badge }}>{c.unread}</span>
          )}
        </div>
      </div>
    </button>
  );
}

function NewChat({ chats, onClose, onOpen }: { chats: Chat[]; onClose: () => void; onOpen: (chat: string) => void }) {
  const [phone, setPhone] = useState('');
  const [q, setQ] = useState('');
  const digits = phone.replace(/\D/g, '');
  const full = digits.length === 10 ? `91${digits}` : digits;
  const people = chats.filter((c) => c.name || c.email)
    .filter((c) => !q || `${c.name} ${c.email} ${c.chat} ${c.company}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-white">
      <header className="flex h-[108px] shrink-0 items-end gap-6 px-5 pb-4 text-white" style={{ background: '#008069' }}>
        <button aria-label="Back" onClick={onClose}><ArrowLeft className="h-6 w-6" /></button>
        <span className="text-[19px] font-medium">New chat</span>
      </header>
      <div className="space-y-2 border-b px-4 py-3" style={{ borderColor: C.border }}>
        <label className="text-xs" style={{ color: C.muted }} htmlFor="wa-new-phone">Phone number (with country code; 10 digits means India)</label>
        <div className="flex gap-2">
          <input id="wa-new-phone" inputMode="tel" autoFocus value={phone} onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && full.length >= 11) onOpen(full); }}
            placeholder="91 98765 43210" className="h-9 min-w-0 flex-1 rounded-lg px-3 text-sm outline-none" style={{ background: C.panel }} />
          <button disabled={full.length < 11 || full.length > 15} onClick={() => onOpen(full)}
            className="rounded-lg px-4 text-sm font-medium text-white disabled:opacity-40" style={{ background: C.green }}>Chat</button>
        </div>
      </div>
      <div className="px-3 py-2">
        <label className="flex h-9 items-center gap-3 rounded-lg px-3" style={{ background: C.panel }}>
          <Search className="h-4 w-4" style={{ color: C.muted }} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search iCOPEDIA users" className="w-full bg-transparent text-sm outline-none" />
        </label>
      </div>
      <div className="px-5 pb-2 pt-3 text-[15px]" style={{ color: C.green }}>iCOPEDIA users</div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {people.map((c) => (
          <button key={c.chat} onClick={() => onOpen(c.chat)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#f5f6f6]">
            <Avatar name={c.name ?? ''} chat={c.chat} size={40} />
            <div className="min-w-0">
              <div className="truncate text-[15px]">{displayName(c)}</div>
              <div className="truncate text-xs" style={{ color: C.muted }}>{[prettyPhone(c.chat), c.email].filter(Boolean).join(' · ')}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- right side

function Welcome({ bot, onSettings }: { bot: Bot; onSettings: () => void }) {
  const q = bot.status?.queue;
  return (
    <div className="flex h-full flex-col items-center justify-center border-b-[6px] px-8 text-center" style={{ background: '#f8f9fa', borderColor: '#25d366' }}>
      <div className="flex h-20 w-20 items-center justify-center rounded-full" style={{ background: '#e7fce3' }}>
        <MessageCircle className="h-10 w-10" style={{ color: C.green }} />
      </div>
      <h1 className="mt-6 text-[32px] font-light" style={{ color: '#41525d' }}>iCOPEDIA WhatsApp</h1>
      <p className="mt-3 max-w-md text-sm leading-6" style={{ color: C.muted }}>
        Every chat on {bot.linked ? prettyPhone(bot.status?.whatsapp.number) : 'the bot\'s number'}: automated welcome and reminder messages,
        replies people send back, and messages you send from here. Pick a chat on the left, or start a new one.
      </p>
      {bot.linked && q?.settings && (
        <p className="mt-4 text-[13px]" style={{ color: C.muted }}>
          Auto-send {bot.on ? 'on' : 'off'} · {q.settings.sent_today} of {q.settings.daily_cap} automated today
        </p>
      )}
      <button onClick={onSettings} className="mt-6 rounded-full px-5 py-2 text-sm font-medium text-white" style={{ background: C.green }}>Bot settings</button>
      <p className="mt-auto flex items-center gap-1.5 pb-8 pt-10 text-xs" style={{ color: C.faint }}>
        <Lock className="h-3 w-3" /> Messages are sent from the linked phone through the iCOPEDIA bot
      </p>
    </div>
  );
}

function LinkScreen({ onLinked }: { onLinked: () => void }) {
  const [mode, setMode] = useState<'qr' | 'code'>('qr');
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-6" style={{ background: '#f8f9fa' }}>
      <div className="flex max-w-3xl flex-col gap-10 rounded-xl bg-white p-10 shadow-sm md:flex-row md:items-center">
        <div className="space-y-6">
          <h1 className="text-[26px] font-light" style={{ color: '#41525d' }}>Link the iCOPEDIA WhatsApp number</h1>
          {mode === 'qr' ? (
            <ol className="space-y-4 text-[17px]" style={{ color: '#3b4a54' }}>
              <li>1. Open WhatsApp on the phone with the bot's number</li>
              <li>2. Tap <b>Settings</b>, then <b>Linked devices</b></li>
              <li>3. Tap <b>Link a device</b> and point the phone at this screen</li>
            </ol>
          ) : (
            <ol className="space-y-4 text-[17px]" style={{ color: '#3b4a54' }}>
              <li>1. Enter the bot's number and get a code</li>
              <li>2. On that phone: <b>Settings</b> → <b>Linked devices</b> → <b>Link a device</b></li>
              <li>3. Tap <b>Link with phone number instead</b> and type the code (or tap the WhatsApp notification)</li>
            </ol>
          )}
          <button onClick={() => setMode(mode === 'qr' ? 'code' : 'qr')} className="text-[15px] font-medium" style={{ color: C.chipOnText }}>
            {mode === 'qr' ? 'Link with phone number instead' : 'Scan a QR code instead'}
          </button>
          <p className="flex items-center gap-2 text-sm" style={{ color: C.muted }}><Link2 className="h-4 w-4" /> Linking keeps the phone's WhatsApp working as normal</p>
        </div>
        {mode === 'qr' ? <LinkQr onLinked={onLinked} /> : <PairByCode onLinked={onLinked} />}
      </div>
    </div>
  );
}

/** Link without a camera: WhatsApp gives an 8-character code to type on the phone. */
function PairByCode({ onLinked }: { onLinked: () => void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  const digits = phone.replace(/\D/g, '');
  const full = digits.length === 10 ? `91${digits}` : digits;

  // Watch for the link to complete, and count down the code's life.
  const poll = useCallback(() => {
    tick((n) => n + 1);
    botCall<BotStatusLite>({ view: 'status' }).then((s) => { if (s.whatsapp.linked) onLinked(); }).catch(() => {});
  }, [onLinked]);
  usePoll(poll, 3_000, !!code);

  async function getCode() {
    setBusy(true);
    try {
      const r = await botCall<{ code: string }>({ body: { action: 'pair', phone: full } });
      setCode(r.code);
      setUntil(Date.now() + 150_000);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  }

  const left = Math.max(0, Math.round((until - Date.now()) / 1000));
  return (
    <div className="flex w-[264px] flex-col items-center gap-4 text-center">
      {code && left > 0 ? (
        <>
          <div className="text-sm" style={{ color: C.muted }}>Type this code on the phone</div>
          <div className="select-all rounded-lg px-4 py-3 font-mono text-[28px] font-semibold tracking-[0.2em]" style={{ background: C.panel, color: C.ink }}>
            {code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}
          </div>
          <div className="text-xs" style={{ color: C.muted }}>Valid for about {left} s · waiting for the phone…</div>
          <button onClick={getCode} disabled={busy} className="text-sm font-medium" style={{ color: C.chipOnText }}>Get a new code</button>
        </>
      ) : (
        <>
          <label className="w-full text-left text-xs" style={{ color: C.muted }} htmlFor="wa-pair-phone">Bot's WhatsApp number (with country code)</label>
          <input id="wa-pair-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && full.length >= 11) getCode(); }}
            placeholder="91 98765 43210" className="h-10 w-full rounded-lg px-3 text-[15px] outline-none" style={{ background: C.panel }} />
          <button onClick={getCode} disabled={busy || full.length < 11 || full.length > 15}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-full text-sm font-medium text-white disabled:opacity-40" style={{ background: C.green }}>
            {busy && <Spinner className="h-4 w-4" />} {busy ? 'Getting a code…' : code ? 'Code expired: get a new one' : 'Get code'}
          </button>
        </>
      )}
    </div>
  );
}

type BotStatusLite = { whatsapp: { linked: boolean } };

function Conversation({ chat, bot, onBack, onChanged }: { chat: Chat; bot: Bot; onBack: () => void; onChanged: () => void }) {
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [admins, setAdmins] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Msg[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const name = displayName(chat);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('whatsapp_messages')
      .select('id, direction, source, kind, body, status, created_at, sent_by, media_mime, media_name, media_size, media_thumb, email_sends(automation_id, clicked_at)')
      .eq('chat', chat.chat).order('created_at', { ascending: false }).limit(300);
    if (error) { toast.error(error.message); return; }
    setMsgs(((data as unknown as Msg[]) ?? []).reverse());
  }, [chat.chat]);
  usePoll(load, 3_000);

  // Names of admins who replied from the panel.
  useEffect(() => {
    const ids = [...new Set((msgs ?? []).map((m) => m.sent_by).filter((x): x is string => !!x && !admins[x]))];
    if (!ids.length) return;
    supabase.from('user_profiles').select('id, full_name').in('id', ids).then(({ data }) => {
      if (data) setAdmins((a) => ({ ...a, ...Object.fromEntries(data.map((u: { id: string; full_name: string | null }) => [u.id, u.full_name || 'an admin'])) }));
    });
  }, [msgs, admins]);

  // Opening the chat marks what came in as seen.
  useEffect(() => {
    if (chat.unread > 0) supabase.rpc('admin_whatsapp_seen', { p_chat: chat.chat }).then(() => onChanged());
  }, [chat.chat, chat.unread, onChanged]);

  const all = useMemo(() => [...(msgs ?? []), ...pending], [msgs, pending]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [all.length]);

  async function send() {
    const text = draft.trim();
    if (!text) return;
    const temp: Msg = {
      id: `tmp-${Date.now()}`, direction: 'out', source: 'panel', kind: 'text', body: text, status: 'pending',
      created_at: new Date().toISOString(), sent_by: null, email_sends: null,
    };
    setPending((p) => [...p, temp]);
    setDraft('');
    stick.current = true;
    try {
      await botCall({ body: { action: 'send', phone: chat.chat, text } });
      await load();
      onChanged();
      setPending((p) => p.filter((m) => m.id !== temp.id));
    } catch (e) {
      setPending((p) => p.map((m) => (m.id === temp.id ? { ...m, status: 'failed' } : m)));
      toast.error((e as Error).message);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (bot.connected) send();
    }
  }

  const sub = [prettyPhone(chat.chat), chat.email, chat.company].filter(Boolean).join(' · ');

  return (
    <>
      <header className="flex h-[59px] shrink-0 items-center gap-3 border-l px-4" style={{ background: C.panel, borderColor: C.border }}>
        <button aria-label="Back to chats" onClick={onBack} className="md:hidden"><ArrowLeft className="h-5 w-5" style={{ color: '#54656f' }} /></button>
        <Avatar name={chat.name ?? ''} chat={chat.chat} size={40} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[16px]">{name}</div>
          <div className="truncate text-[13px]" style={{ color: C.muted }}>{sub}</div>
        </div>
        {chat.opted_out && <span className="hidden shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs text-amber-900 sm:inline">Opted out of automated messages</span>}
        {chat.user_id && <OptOutButton userId={chat.user_id} optedOut={chat.opted_out} name={name} onChanged={onChanged} />}
        {chat.signed_up_at && (
          <span className="hidden shrink-0 text-xs lg:inline" style={{ color: C.muted }}>
            On iCOPEDIA since {new Date(chat.signed_up_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
          </span>
        )}
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-[6%] py-4"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
        style={{
          background: C.chatBg,
          backgroundImage: 'radial-gradient(rgba(0,0,0,0.035) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}>
        <div className="mx-auto mb-3 w-fit max-w-md rounded-lg px-3 py-1.5 text-center text-[12.5px] leading-snug shadow-sm" style={{ background: '#ffeecd', color: '#54656f' }}>
          <Lock className="-mt-0.5 mr-1 inline h-3 w-3" />
          Messages on this number are saved here from when the bot was linked. Earlier chat history stays on the phone.
        </div>
        {!msgs ? <div className="flex justify-center py-10"><Spinner /></div>
          : all.length === 0 ? (
            <div className="mx-auto mt-6 w-fit rounded-lg bg-white px-4 py-2 text-center text-[13px] shadow-sm" style={{ color: C.muted }}>
              No messages with {name} yet. Type below to send one.
            </div>
          ) : all.map((m, i) => {
            const prev = all[i - 1];
            const newDay = !prev || !sameDay(new Date(prev.created_at), new Date(m.created_at));
            const grouped = !newDay && prev && prev.direction === m.direction;
            return (
              <div key={m.id}>
                {newDay && (
                  <div className="my-3 flex justify-center">
                    <span className="rounded-lg bg-white px-3 py-1 text-[12.5px] shadow-sm" style={{ color: '#54656f' }}>{dayLabel(m.created_at)}</span>
                  </div>
                )}
                <Bubble m={m} grouped={!!grouped} by={m.sent_by ? admins[m.sent_by] : undefined} />
              </div>
            );
          })}
      </div>

      <footer className="flex shrink-0 items-end gap-2 px-4 py-2.5" style={{ background: C.panel }}>
        {bot.connected ? (
          <>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} rows={1} maxLength={4000}
              placeholder="Type a message"
              className="max-h-36 min-h-[42px] flex-1 resize-none rounded-lg bg-white px-3 py-2.5 text-[15px] outline-none [field-sizing:content]" />
            <button aria-label="Send" disabled={!draft.trim()} onClick={send}
              className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full text-white transition-opacity disabled:opacity-40"
              style={{ background: C.green }}>
              <SendHorizontal className="h-5 w-5" />
            </button>
          </>
        ) : (
          <p className="w-full py-2.5 text-center text-sm" style={{ color: C.muted }}>
            {bot.offline ? 'The bot is offline, so you can\'t send right now.' : !bot.linked ? 'Link the number to send messages.' : 'Reconnecting to WhatsApp…'}
          </p>
        )}
      </footer>
    </>
  );
}

/** Stop / allow automated WhatsApp messages for this person (same as them replying STOP / START). */
function OptOutButton({ userId, optedOut, name, onChanged }: { userId: string; optedOut: boolean; name: string; onChanged: () => void }) {
  return (
    <Confirm
      trigger={
        <button className="shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors hover:bg-black/5"
          style={{ color: optedOut ? C.chipOnText : '#ea0038' }}>
          {optedOut ? 'Allow automated messages' : 'Stop automated messages'}
        </button>
      }
      title={optedOut ? `Send automated messages to ${name} again?` : `Stop automated messages to ${name}?`}
      description={optedOut
        ? 'They go back into the WhatsApp queue (welcome / verification reminder) when due. Same as them replying START.'
        : 'They never get the automated welcome or reminder on WhatsApp again, until allowed here or they reply START. You can still chat with them here. Same as them replying STOP.'}
      confirmLabel={optedOut ? 'Allow' : 'Stop messages'}
      destructive={!optedOut}
      onConfirm={async () => {
        const { error } = await supabase.rpc('admin_whatsapp_set_opt_out', { p_user: userId, p_out: !optedOut });
        if (error) toast.error(error.message);
        else toast.success(optedOut ? 'Automated messages allowed' : 'Automated messages stopped');
        onChanged();
      }}
    />
  );
}

function Bubble({ m, grouped, by }: { m: Msg; grouped: boolean; by?: string }) {
  const out = m.direction === 'out';
  const kind = m.kind !== 'text' ? KIND[m.kind] : null;
  const label = m.source === 'bot' ? (m.email_sends ? `Automated · ${automationLabel(m.email_sends.automation_id)}` : 'Automated')
    : m.source === 'phone' ? 'Sent from the phone'
    : m.source === 'panel' && by ? `Sent by ${by}` : null;
  return (
    <div className={cn('flex', out ? 'justify-end' : 'justify-start', grouped ? 'mt-0.5' : 'mt-2.5')}>
      <div className={cn('relative max-w-[min(65%,560px)] rounded-lg px-2 pb-1.5 pt-1.5 text-[14.2px] leading-[19px]',
        !grouped && (out ? 'rounded-tr-none' : 'rounded-tl-none'))}
        style={{ background: out ? C.out : C.in, boxShadow: '0 1px 0.5px rgba(11,20,26,.13)' }}>
        {!grouped && (
          <span aria-hidden className="absolute top-0 h-3 w-2"
            style={out
              ? { right: -8, background: C.out, clipPath: 'polygon(0 0, 100% 0, 0 100%)' }
              : { left: -8, background: C.in, clipPath: 'polygon(0 0, 100% 0, 100% 100%)' }} />
        )}
        {label && (
          <div className="mb-0.5 flex items-center gap-1 text-[11.5px] font-medium" style={{ color: m.source === 'bot' ? C.chipOnText : C.muted }}>
            {m.source === 'bot' ? <BotIcon className="h-3 w-3" /> : m.source === 'phone' ? <Smartphone className="h-3 w-3" /> : null}
            {label}
            {m.email_sends?.clicked_at && <span className="ml-1 rounded bg-white/70 px-1 font-normal" style={{ color: C.muted }}>link opened</span>}
          </div>
        )}
        {kind && (m.media_size != null && !m.id.startsWith('tmp-') && ['image', 'video', 'audio', 'document', 'sticker'].includes(m.kind)
          ? <MediaView m={m} />
          : (
            <div className="flex items-center gap-1.5 italic" style={{ color: C.muted }}>
              <kind.icon className="h-4 w-4" /> {kind.label}
            </div>
          ))}
        {m.body && (
          <span className="whitespace-pre-wrap break-words" dangerouslySetInnerHTML={{ __html: waFormat(m.body) }} />
        )}
        <span className="float-right ml-2 mt-1.5 flex translate-y-1 items-center gap-1 text-[11px]" style={{ color: C.muted }}>
          {clock(m.created_at)}
          {out && <Ticks status={m.status} />}
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- files

/** Files already fetched this session, by message id (blob: URLs). */
const mediaCache = new Map<string, string>();

async function loadMedia(id: string): Promise<string> {
  const hit = mediaCache.get(id);
  if (hit) return hit;
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/whatsapp-bot?view=media&id=${id}`, {
    headers: { Authorization: `Bearer ${data.session?.access_token ?? ''}` },
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.message || `Couldn't open the file (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  mediaCache.set(id, url);
  return url;
}

const fileSize = (n?: number | null) => (!n ? '' : n < 1024 ? `${n} B` : n < 1 << 20 ? `${Math.round(n / 1024)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const TOO_BIG = 4 << 20;

/** A message's photo / video / voice note / document / sticker, fetched from WhatsApp when opened. */
function MediaView({ m }: { m: Msg }) {
  const [url, setUrl] = useState<string | null>(() => mediaCache.get(m.id) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tooBig = (m.media_size ?? 0) > TOO_BIG;

  const open = useCallback(async () => {
    if (busy || url) return url;
    setBusy(true);
    setError(null);
    try {
      const u = await loadMedia(m.id);
      setUrl(u);
      return u;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, [busy, url, m.id]);

  // Stickers are small: show them straight away.
  useEffect(() => { if (m.kind === 'sticker' && !url && !error) open(); }, [m.kind, url, error, open]);

  const note = error ? <div className="mt-1 text-xs" style={{ color: '#ea0038' }}>{error}</div>
    : tooBig ? <div className="mt-1 text-xs" style={{ color: C.muted }}>{fileSize(m.media_size)}: too big to open here, see it on the phone</div>
    : null;

  if (m.kind === 'image' || m.kind === 'sticker' || m.kind === 'video') {
    const isVideo = m.kind === 'video';
    if (url) {
      return isVideo
        ? <video src={url} controls autoPlay className="mb-1 max-h-[340px] w-full max-w-[330px] rounded-md bg-black" />
        : (
          <a href={url} target="_blank" rel="noreferrer">
            <img src={url} alt={m.kind === 'sticker' ? 'Sticker' : 'Photo'}
              className={cn('mb-1 rounded-md', m.kind === 'sticker' ? 'h-32 w-32 object-contain' : 'max-h-[340px] w-full max-w-[330px] object-cover')} />
          </a>
        );
    }
    return (
      <div className="mb-1">
        <button type="button" disabled={busy || tooBig} onClick={open}
          className="relative flex h-[200px] w-[260px] max-w-full items-center justify-center overflow-hidden rounded-md bg-[#dfe5e7]">
          {m.media_thumb && <img src={m.media_thumb} alt="" className="absolute inset-0 h-full w-full scale-105 object-cover blur-[2px]" />}
          <span className="relative flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 text-xs font-medium text-white">
            {busy ? <Spinner className="h-3.5 w-3.5" /> : isVideo ? <Video className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
            {busy ? 'Opening…' : `${isVideo ? 'Play video' : m.kind === 'sticker' ? 'Sticker' : 'View photo'}${m.media_size ? ` · ${fileSize(m.media_size)}` : ''}`}
          </span>
        </button>
        {note}
      </div>
    );
  }

  if (m.kind === 'audio') {
    return (
      <div className="mb-1 min-w-[240px]">
        {url ? <audio src={url} controls autoPlay className="h-10 w-full" /> : (
          <button type="button" disabled={busy || tooBig} onClick={open}
            className="flex w-full items-center gap-2 rounded-md bg-black/5 px-3 py-2 text-left text-sm" style={{ color: C.ink }}>
            {busy ? <Spinner /> : <Mic className="h-4 w-4" style={{ color: C.green }} />}
            <span className="flex-1">{busy ? 'Loading…' : 'Play voice message'}</span>
            <span className="text-xs" style={{ color: C.muted }}>{fileSize(m.media_size)}</span>
          </button>
        )}
        {note}
      </div>
    );
  }

  // Document
  async function download() {
    const u = url ?? (await open());
    if (!u) return;
    const a = document.createElement('a');
    a.href = u;
    a.download = m.media_name || 'document';
    a.click();
  }
  return (
    <div className="mb-1 min-w-[240px]">
      <button type="button" disabled={busy || tooBig} onClick={download}
        className="flex w-full items-center gap-3 rounded-md bg-black/5 px-3 py-2.5 text-left">
        <FileText className="h-8 w-8 shrink-0" style={{ color: '#5e47de' }} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm" style={{ color: C.ink }}>{m.media_name || 'Document'}</span>
          <span className="block text-xs" style={{ color: C.muted }}>{[fileSize(m.media_size), m.media_mime?.split('/').pop()?.toUpperCase()].filter(Boolean).join(' · ')}</span>
        </span>
        {busy ? <Spinner /> : <span className="text-xs font-medium" style={{ color: C.chipOnText }}>Download</span>}
      </button>
      {note}
    </div>
  );
}
