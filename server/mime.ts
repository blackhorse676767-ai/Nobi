import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { signTrackingRedirect, UPLOAD_DIR } from './db.ts';

export interface AttachmentRecord {
  id: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  file_data_b64?: string;
}

export interface BuildEmailInput {
  fromEmail: string;
  senderName: string;
  replyToEmail?: string;
  toEmail: string;
  toName?: string;
  subject: string;
  bodyHtml: string;
  signatureHtml?: string;
  trackingId: string;
  baseUrl: string;
  trackOpens: boolean;
  trackClicks: boolean;
  includeUnsubscribe: boolean;
  attachments?: AttachmentRecord[];
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function encodeRfc2047(text: string): string {
  const cleaned = sanitizeHeaderValue(text);
  if (/^[\x20-\x7E]*$/.test(cleaned)) {
    return cleaned;
  }
  return `=?UTF-8?B?${Buffer.from(cleaned, 'utf8').toString('base64')}?=`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

export function stripHtmlToText(html: string): string {
  return html
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function rewriteLinksForTracking(
  html: string,
  trackingId: string,
  baseUrl: string
): Promise<string> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const regex = /<a\b([^>]*?)\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*)>/gi;
  const matches = Array.from(html.matchAll(regex));
  if (matches.length === 0) return html;

  let output = '';
  let lastIndex = 0;

  for (const m of matches) {
    const start = m.index ?? 0;
    output += html.slice(lastIndex, start);
    lastIndex = start + m[0].length;

    const before = m[1] || '';
    const originalUrl = (m[2] || m[3] || '').trim();
    const after = m[4] || '';

    let replacement = m[0];
    if (originalUrl) {
      try {
        const parsed = new URL(originalUrl);
        if (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          !originalUrl.includes('/unsubscribe/') &&
          !originalUrl.includes('/api/track/')
        ) {
          const sig = await signTrackingRedirect(trackingId, originalUrl);
          const trackedUrl = `${cleanBase}/api/track/click/${encodeURIComponent(
            trackingId
          )}?url=${encodeURIComponent(originalUrl)}&sig=${encodeURIComponent(sig)}`;
          replacement = `<a${before}href="${trackedUrl}"${after}>`;
        }
      } catch {
        // leave non-URLs untouched
      }
    }
    output += replacement;
  }

  output += html.slice(lastIndex);
  return output;
}

export function applyPersonalization(template: string, recipientName: string, recipientEmail: string): string {
  const safeName = escapeHtml(recipientName || recipientEmail.split('@')[0] || 'there');
  const safeEmail = escapeHtml(recipientEmail);
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, safeName)
    .replace(/\{\{\s*email\s*\}\}/gi, safeEmail);
}

export function applyTextPersonalization(template: string, recipientName: string, recipientEmail: string): string {
  const fallbackName = recipientName || recipientEmail.split('@')[0] || 'there';
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, fallbackName)
    .replace(/\{\{\s*email\s*\}\}/gi, recipientEmail);
}

function wrapBase64(b64: string): string {
  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    chunks.push(b64.slice(i, i + 76));
  }
  return chunks.join('\r\n');
}

export async function buildRawGmailMessage(input: BuildEmailInput): Promise<string> {
  const cleanBase = input.baseUrl.replace(/\/+$/, '');
  const unsubscribeUrl = `${cleanBase}/unsubscribe/${encodeURIComponent(input.trackingId)}`;
  const pixelUrl = `${cleanBase}/api/track/open/${encodeURIComponent(input.trackingId)}.gif`;

  const cleanFromEmail = sanitizeHeaderValue(input.fromEmail);
  const cleanSenderName = sanitizeHeaderValue(input.senderName);
  const fromHeader = cleanSenderName
    ? `${encodeRfc2047(cleanSenderName)} <${cleanFromEmail}>`
    : cleanFromEmail;

  const cleanToEmail = sanitizeHeaderValue(input.toEmail);
  const cleanToName = sanitizeHeaderValue(input.toName || '');
  const toHeader = cleanToName
    ? `${encodeRfc2047(cleanToName)} <${cleanToEmail}>`
    : cleanToEmail;

  const personalizedSubject = applyTextPersonalization(input.subject, input.toName || '', input.toEmail);

  let htmlContent = sanitizeEmailHtml(input.bodyHtml);
  htmlContent = applyPersonalization(htmlContent, input.toName || '', input.toEmail);

  if (input.signatureHtml && input.signatureHtml.trim()) {
    const cleanSig = sanitizeEmailHtml(input.signatureHtml);
    htmlContent += `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;">${cleanSig}</div>`;
  }

  if (input.trackClicks) {
    htmlContent = await rewriteLinksForTracking(htmlContent, input.trackingId, cleanBase);
  }

  if (input.includeUnsubscribe) {
    htmlContent += `
      <div style="margin-top:24px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;font-family:sans-serif;">
        <p style="margin:0;">You received this message from ${escapeHtml(cleanSenderName || cleanFromEmail)}.</p>
        <p style="margin:4px 0 0 0;">If you no longer wish to receive these emails, <a href="${unsubscribeUrl}" style="color:#2563eb;text-decoration:underline;">unsubscribe here</a>.</p>
      </div>
    `;
  }

  const trackingPixelHtml = input.trackOpens
    ? `<img src="${pixelUrl}" width="1" height="1" alt="" style="width:1px;height:1px;border:0;margin:0;padding:0;opacity:0.01;" />`
    : '';

  const finalHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;line-height:1.6;">
${htmlContent}
${trackingPixelHtml}
</body>
</html>`;

  const plainText =
    stripHtmlToText(htmlContent) +
    (input.includeUnsubscribe ? `\n\nUnsubscribe: ${unsubscribeUrl}` : '');

  const altBoundary = `----=_Alt_${crypto.randomBytes(12).toString('hex')}`;
  const mixedBoundary = `----=_Mixed_${crypto.randomBytes(12).toString('hex')}`;
  const hasAttachments = Array.isArray(input.attachments) && input.attachments.length > 0;

  const headers: string[] = [
    `MIME-Version: 1.0`,
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${encodeRfc2047(personalizedSubject)}`,
  ];

  if (input.replyToEmail && input.replyToEmail.trim()) {
    headers.push(`Reply-To: ${sanitizeHeaderValue(input.replyToEmail)}`);
  }

  if (input.includeUnsubscribe) {
    headers.push(`List-Unsubscribe: <${unsubscribeUrl}>`);
    headers.push(`List-Unsubscribe-Post: List-Unsubscribe=One-Click`);
  }

  const alternativePart = [
    `--${altBoundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(Buffer.from(plainText, 'utf8').toString('base64')),
    `--${altBoundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(Buffer.from(finalHtml, 'utf8').toString('base64')),
    `--${altBoundary}--`,
  ].join('\r\n');

  let rawMime: string;

  if (!hasAttachments) {
    headers.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    rawMime = `${headers.join('\r\n')}\r\n\r\n${alternativePart}`;
  } else {
    headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    const parts: string[] = [
      `--${mixedBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      ``,
      alternativePart,
    ];

    for (const att of input.attachments!) {
      let b64Content = att.file_data_b64 || '';
      if (!b64Content && att.stored_name) {
        const resolved = path.resolve(UPLOAD_DIR, att.stored_name);
        if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
          b64Content = fs.readFileSync(resolved).toString('base64');
        }
      }
      if (!b64Content) continue;

      const safeFilename = sanitizeHeaderValue(att.original_name).replace(/"/g, "'");
      const safeMime = sanitizeHeaderValue(att.mime_type || 'application/octet-stream');

      parts.push(
        `--${mixedBoundary}`,
        `Content-Type: ${safeMime}; name="${safeFilename}"`,
        `Content-Disposition: attachment; filename="${safeFilename}"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        wrapBase64(b64Content)
      );
    }

    parts.push(`--${mixedBoundary}--`);
    rawMime = `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`;
  }

  return Buffer.from(rawMime, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
