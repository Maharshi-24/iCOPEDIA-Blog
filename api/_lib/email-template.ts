// Shared by the sender (api/email-automation.ts) and the admin preview
// (src/admin/pages/AutomatedEmails.tsx), so what admins see is exactly what
// people get. No imports: it must run in both Node and the browser.
//
// Body format (kept simple for non-technical editing):
//   blank line        -> new paragraph
//   "- item"          -> bullet list
//   "1. step"         -> numbered steps
//   **bold**          -> bold
//   {{first_name}} {{name}} {{company}}  -> personalised

export type EmailContent = {
  subject: string;
  preheader: string;
  heading: string;
  body: string;
  button_label: string;
  button_url: string;
  signoff: string;
};

export type Recipient = { full_name?: string | null; company_name?: string | null };

export type Links = {
  /** Tracked button link; falls back to content.button_url. */
  button?: string;
  unsubscribe?: string;
  /** 1x1 open-tracking image. */
  pixel?: string;
};

export const SITE_URL = 'https://icopedia.co';
export const LOGO_URL = `${SITE_URL}/icopedia-logo.png`;
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.icopedia.app';

const C = {
  page: '#F3F4F2',
  card: '#FFFFFF',
  ink: '#23282D',
  text: '#3A4046',
  muted: '#6B7278',
  line: '#D6D9D4',
  accent: '#F2A900',
  stepBg: '#F7F7F5',
};
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function firstName(fullName?: string | null) {
  const first = (fullName ?? '').trim().split(/\s+/)[0] ?? '';
  if (!first || /^\+?\d/.test(first)) return 'there';
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function personalise(text: string, r: Recipient) {
  const name = (r.full_name ?? '').trim();
  return text
    .replace(/\{\{\s*first_name\s*\}\}/gi, firstName(name))
    .replace(/\{\{\s*name\s*\}\}/gi, name || 'there')
    .replace(/\{\{\s*company\s*\}\}/gi, (r.company_name ?? '').trim() || 'your team');
}

const inline = (v: string) =>
  esc(v).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.ink};font-weight:600;">$1</strong>`);

type Block = { kind: 'p' | 'ul' | 'ol'; lines: string[] };

function blocks(body: string): Block[] {
  const out: Block[] = [];
  for (const chunk of body.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    let current: Block | null = null;
    for (const raw of chunk.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const bullet = line.match(/^[-•*]\s+(.*)$/);
      const step = line.match(/^\d+[.)]\s+(.*)$/);
      const kind: Block['kind'] = bullet ? 'ul' : step ? 'ol' : 'p';
      const textLine = bullet?.[1] ?? step?.[1] ?? line;
      if (!current || current.kind !== kind) {
        current = { kind, lines: [] };
        out.push(current);
      }
      current.lines.push(textLine);
    }
  }
  return out;
}

const P = `margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:1.65;color:${C.text};`;

function blockHtml(b: Block): string {
  if (b.kind === 'p') return `<p style="${P}">${b.lines.map(inline).join('<br>')}</p>`;
  if (b.kind === 'ul') {
    const rows = b.lines.map((l) => `
      <tr>
        <td width="22" valign="top" style="padding:0 0 8px;font-family:${FONT};font-size:15px;line-height:1.65;color:${C.accent};font-weight:700;">&#9679;</td>
        <td valign="top" style="padding:0 0 8px;font-family:${FONT};font-size:15px;line-height:1.65;color:${C.text};">${inline(l)}</td>
      </tr>`).join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 12px;">${rows}</table>`;
  }
  const rows = b.lines.map((l, i) => `
    <tr>
      <td width="40" valign="top" style="padding:12px 0 12px 14px;">
        <div style="width:26px;height:26px;line-height:26px;border-radius:13px;background:${C.ink};color:#FFFFFF;text-align:center;font-family:${FONT};font-size:13px;font-weight:700;">${i + 1}</div>
      </td>
      <td valign="middle" style="padding:12px 14px 12px 6px;font-family:${FONT};font-size:15px;line-height:1.5;color:${C.ink};">${inline(l)}</td>
    </tr>`).join(`<tr><td colspan="2" style="height:1px;line-height:1px;font-size:0;background:${C.line};">&nbsp;</td></tr>`);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 20px;background:${C.stepBg};border:1px solid ${C.line};border-radius:8px;border-collapse:separate;">${rows}</table>`;
}

export function renderEmail(content: EmailContent, recipient: Recipient, links: Links = {}) {
  const t = (v: string) => personalise(v ?? '', recipient);
  const subject = t(content.subject).trim();
  const preheader = t(content.preheader).trim();
  const heading = t(content.heading).trim();
  const body = t(content.body);
  const signoff = t(content.signoff).trim();
  const buttonUrl = links.button || content.button_url;
  const hasButton = !!(content.button_label.trim() && content.button_url.trim());

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(subject)}</title>
<style>
  @media only screen and (max-width:620px) {
    .container { width:100% !important; }
    .px { padding-left:24px !important; padding-right:24px !important; }
    .h1 { font-size:22px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${esc(preheader)}${'&#8204;&nbsp;'.repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
  <tr>
    <td align="center" style="padding:32px 12px;">
      <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
        <tr>
          <td align="center" style="background:${C.ink};border-radius:10px 10px 0 0;padding:22px 24px 14px;">
            <a href="${SITE_URL}" style="text-decoration:none;">
              <img src="${LOGO_URL}" width="112" height="113" alt="iCOPEDIA" style="display:block;border:0;outline:none;width:112px;height:auto;color:#FFFFFF;font-family:${FONT};font-size:22px;font-weight:700;">
            </a>
          </td>
        </tr>
        <tr><td style="background:${C.accent};height:4px;line-height:4px;font-size:0;">&nbsp;</td></tr>
        <tr>
          <td class="px" style="background:${C.card};padding:36px 44px 12px;">
            ${heading ? `<h1 class="h1" style="margin:0 0 18px;font-family:${FONT};font-size:24px;line-height:1.3;font-weight:700;color:${C.ink};">${esc(heading)}</h1>` : ''}
            ${blocks(body).map(blockHtml).join('\n')}
          </td>
        </tr>
        ${hasButton ? `
        <tr>
          <td class="px" style="background:${C.card};padding:4px 44px 28px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="${C.accent}" style="border-radius:6px;background:${C.accent};">
                  <a href="${esc(buttonUrl)}" target="_blank" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-size:15px;font-weight:700;color:${C.ink};text-decoration:none;border-radius:6px;">${esc(content.button_label.trim())} &rarr;</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>` : ''}
        ${signoff ? `
        <tr>
          <td class="px" style="background:${C.card};padding:0 44px 36px;">
            <p style="margin:0;padding-top:20px;border-top:1px solid ${C.line};font-family:${FONT};font-size:15px;line-height:1.6;color:${C.text};">${signoff.split('\n').map(inline).join('<br>')}</p>
          </td>
        </tr>` : `<tr><td style="background:${C.card};height:20px;font-size:0;">&nbsp;</td></tr>`}
        <tr>
          <td style="background:${C.card};border-radius:0 0 10px 10px;height:4px;font-size:0;line-height:4px;">&nbsp;</td>
        </tr>
        <tr>
          <td align="center" class="px" style="padding:24px 44px 8px;font-family:${FONT};font-size:12px;line-height:1.7;color:${C.muted};">
            <a href="${PLAY_URL}" style="color:${C.ink};font-weight:600;text-decoration:none;">Get it on Google Play</a>
            &nbsp;&middot;&nbsp;
            <a href="${SITE_URL}" style="color:${C.ink};font-weight:600;text-decoration:none;">icopedia.co</a>
            &nbsp;&middot;&nbsp;
            <a href="mailto:hello@icopedia.co" style="color:${C.ink};font-weight:600;text-decoration:none;">hello@icopedia.co</a>
          </td>
        </tr>
        <tr>
          <td align="center" class="px" style="padding:0 44px 8px;font-family:${FONT};font-size:12px;line-height:1.7;color:${C.muted};">
            You are receiving this because you signed up for iCOPEDIA with this email address.
            ${links.unsubscribe ? `<br><a href="${esc(links.unsubscribe)}" style="color:${C.muted};text-decoration:underline;">Unsubscribe from these emails</a>` : ''}
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:4px 0 0;font-family:${FONT};font-size:11px;color:#9AA0A6;">iCOPEDIA &middot; Coatings Simplified</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
${links.pixel ? `<img src="${esc(links.pixel)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;">` : ''}
</body>
</html>`;

  const textBlocks = blocks(body).map((b) =>
    b.kind === 'p' ? b.lines.join('\n')
      : b.kind === 'ul' ? b.lines.map((l) => `• ${l}`).join('\n')
        : b.lines.map((l, i) => `${i + 1}. ${l}`).join('\n'));
  const text = [
    heading,
    ...textBlocks,
    hasButton ? `${content.button_label.trim()}: ${buttonUrl}` : '',
    signoff,
    '—',
    'iCOPEDIA · Coatings Simplified · https://icopedia.co',
    links.unsubscribe ? `Unsubscribe: ${links.unsubscribe}` : '',
  ].filter(Boolean).join('\n\n').replace(/\*\*(.+?)\*\*/g, '$1');

  return { subject, html, text };
}
