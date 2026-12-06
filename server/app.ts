import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import {
  DATA_DIR,
  execute,
  hashIp,
  isPostgres,
  isServerless,
  queryAll,
  queryOne,
  UPLOAD_DIR,
  verifyTrackingRedirect,
  withTransaction,
} from './db.ts';
import {
  type AuthenticatedRequest,
  requireFirebaseAuth,
  requireGmailAccessToken,
} from './auth.ts';
import {
  type AttachmentRecord,
  buildRawGmailMessage,
} from './mime.ts';
import {
  checkGmailBounces,
  getGmailProfile,
  GmailApiError,
  sendGmailRawMessage,
} from './gmail.ts';

const MAX_RECIPIENTS_PER_CAMPAIGN = 100;
const MAX_FILE_SIZE_BYTES = isServerless ? 4 * 1024 * 1024 : 10 * 1024 * 1024;
const MAX_TOTAL_CAMPAIGN_ATTACHMENTS_BYTES = 18 * 1024 * 1024; // 18 MB total before base64 (~24 MB Gmail limit)

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
]);

const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.webp',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.csv',
]);

const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email: string): boolean {
  return /^[^\s@<>()[\]\\,;:\s@"]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(email.trim());
}

async function getPublicBaseUrl(req: Request, ownerUid?: string): Promise<string> {
  if (ownerUid) {
    const row = await queryOne<{ tracking_base_url?: string }>(
      'SELECT tracking_base_url FROM user_settings WHERE owner_uid = ?',
      [ownerUid]
    );
    const custom = row?.tracking_base_url?.trim();
    if (custom && /^https?:\/\//i.test(custom)) {
      return custom.replace(/\/+$/, '');
    }
  }
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL' && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`.replace(/\/+$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`.replace(/\/+$/, '');
  }
  const host = req.get('x-forwarded-host') || req.get('host') || `localhost:${process.env.PORT || 3000}`;
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function getClientIp(req: Request): string {
  const fwd = req.get('x-forwarded-for');
  if (fwd) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || '';
}

const uploadAttachments = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: isServerless ? 4 : 10,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext) && !ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(new Error(`Unsupported file type: ${file.originalname}`));
      return;
    }
    cb(null, true);
  },
});

const uploadSpreadsheetMemory = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 4 * 1024 * 1024,
    files: 1,
  },
});

interface CampaignRow {
  id: string;
  owner_uid: string;
  owner_email: string;
  name: string;
  sender_name: string;
  reply_to_email: string;
  subject: string;
  body_html: string;
  signature_html: string;
  track_opens: number;
  track_clicks: number;
  include_unsubscribe: number;
  status: string;
  scheduled_at: string | null;
  timezone: string;
  followup_enabled: number;
  followup_delay_days: number;
  followup_subject: string;
  followup_body_html: string;
  followup_status: string;
  followup_scheduled_at: string | null;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

interface RecipientRow {
  id: string;
  campaign_id: string;
  email: string;
  name: string;
  tracking_id: string;
  status: string;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  error_message: string | null;
  sent_at: string | null;
  open_count: number;
  first_opened_at: string | null;
  last_opened_at: string | null;
  click_count: number;
  last_clicked_at: string | null;
  followup_sent: number;
  followup_sent_at: string | null;
  followup_error: string | null;
}

export function createApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Free SmartMail',
      storage: isPostgres ? 'postgres' : 'sqlite',
    });
  });

  // ---------------------------------------------------------------------------
  // PUBLIC TRACKING & UNSUBSCRIBE ROUTES (No user auth required)
  // ---------------------------------------------------------------------------

  app.get(
    '/api/track/open/:trackingParam',
    asyncHandler(async (req, res) => {
      const rawParam = req.params.trackingParam || '';
      const trackingId = rawParam.replace(/\.gif$/i, '').trim();

      if (trackingId) {
        const recipient = await queryOne<{ id: string; campaign_id: string }>(
          'SELECT id, campaign_id FROM recipients WHERE tracking_id = ?',
          [trackingId]
        );

        if (recipient) {
          const now = new Date().toISOString();
          await execute(
            `UPDATE recipients
             SET open_count = open_count + 1,
                 first_opened_at = COALESCE(first_opened_at, ?),
                 last_opened_at = ?
             WHERE id = ?`,
            [now, now, recipient.id]
          );

          await execute(
            `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, user_agent, ip_hash, created_at)
             VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`,
            [
              crypto.randomUUID(),
              recipient.campaign_id,
              recipient.id,
              trackingId,
              (req.get('user-agent') || '').slice(0, 300),
              await hashIp(getClientIp(req)),
              now,
            ]
          );
        }
      }

      res.set({
        'Content-Type': 'image/gif',
        'Content-Length': String(TRANSPARENT_GIF.length),
        'Cache-Control': 'no-store, no-cache, must-revalidate, private, max-age=0',
        Pragma: 'no-cache',
        Expires: '0',
      });
      res.status(200).send(TRANSPARENT_GIF);
    })
  );

  app.get(
    '/api/track/click/:trackingId',
    asyncHandler(async (req, res) => {
      const trackingId = (req.params.trackingId || '').trim();
      const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
      const sig = typeof req.query.sig === 'string' ? req.query.sig : '';

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        res.status(400).send('Invalid destination URL.');
        return;
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        res.status(400).send('Unsupported redirect protocol.');
        return;
      }

      if (!(await verifyTrackingRedirect(trackingId, rawUrl, sig))) {
        res.status(403).send('Invalid or tampered tracking link signature.');
        return;
      }

      const recipient = await queryOne<{ id: string; campaign_id: string }>(
        'SELECT id, campaign_id FROM recipients WHERE tracking_id = ?',
        [trackingId]
      );

      if (recipient) {
        const now = new Date().toISOString();
        await execute(
          `UPDATE recipients
           SET click_count = click_count + 1,
               last_clicked_at = ?
           WHERE id = ?`,
          [now, recipient.id]
        );

        await execute(
          `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, target_url, user_agent, ip_hash, created_at)
           VALUES (?, ?, ?, ?, 'click', ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            recipient.campaign_id,
            recipient.id,
            trackingId,
            parsedUrl.toString().slice(0, 1000),
            (req.get('user-agent') || '').slice(0, 300),
            await hashIp(getClientIp(req)),
            now,
          ]
        );
      }

      res.redirect(302, parsedUrl.toString());
    })
  );

  app.get(
    '/unsubscribe/:trackingId',
    asyncHandler(async (req, res) => {
      const trackingId = (req.params.trackingId || '').trim();
      const row = await queryOne<{
        id: string;
        email: string;
        status: string;
        campaign_name: string;
        sender_name: string;
        owner_email: string;
      }>(
        `SELECT r.id, r.email, r.status, c.name AS campaign_name, c.sender_name, c.owner_email
         FROM recipients r
         JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.tracking_id = ?`,
        [trackingId]
      );

      if (!row) {
        res
          .status(404)
          .send(
            '<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>Link Not Found</h2><p>This unsubscribe link is invalid or expired.</p></body></html>'
          );
        return;
      }

      const senderDisplay = escapeHtmlText(row.sender_name || row.owner_email);
      const emailDisplay = escapeHtmlText(row.email);
      const safeTrackingId = escapeHtmlText(trackingId);

      const alreadyDone = row.status === 'unsubscribed';
      res.status(200).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Unsubscribe — Free SmartMail</title>
</head>
<body style="margin:0;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
  <div style="max-width:460px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;">Email Preferences</h1>
    ${
      alreadyDone
        ? `<p style="margin:0;color:#475569;line-height:1.6;"><strong>${emailDisplay}</strong> has already been unsubscribed from emails sent by <strong>${senderDisplay}</strong>.</p>`
        : `<p style="margin:0 0 20px;color:#475569;line-height:1.6;">Confirm to unsubscribe <strong>${emailDisplay}</strong> from future emails and automatic follow-ups sent by <strong>${senderDisplay}</strong>.</p>
           <form method="POST" action="/api/unsubscribe/${safeTrackingId}">
             <button type="submit" style="background:#0f172a;color:#ffffff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:500;cursor:pointer;">Confirm Unsubscribe</button>
           </form>`
    }
  </div>
</body>
</html>`);
    })
  );

  app.post(
    '/api/unsubscribe/:trackingId',
    asyncHandler(async (req, res) => {
      const trackingId = (req.params.trackingId || '').trim();
      const row = await queryOne<{
        id: string;
        campaign_id: string;
        email: string;
        owner_uid: string;
        sender_name: string;
        owner_email: string;
      }>(
        `SELECT r.id, r.campaign_id, r.email, c.owner_uid, c.sender_name, c.owner_email
         FROM recipients r
         JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.tracking_id = ?`,
        [trackingId]
      );

      if (!row) {
        res.status(404).json({ error: 'Unsubscribe record not found.' });
        return;
      }

      const now = new Date().toISOString();
      const normalizedEmail = row.email.toLowerCase();

      await execute(
        `INSERT INTO unsubscribes (id, owner_uid, email, campaign_id, reason, created_at)
         VALUES (?, ?, ?, ?, 'Recipient opted out', ?)
         ON CONFLICT(owner_uid, email) DO NOTHING`,
        [crypto.randomUUID(), row.owner_uid, normalizedEmail, row.campaign_id, now]
      );

      await execute(`UPDATE recipients SET status = 'unsubscribed' WHERE id = ?`, [row.id]);

      await execute(
        `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, user_agent, ip_hash, created_at)
         VALUES (?, ?, ?, ?, 'unsubscribe', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          row.campaign_id,
          row.id,
          trackingId,
          (req.get('user-agent') || '').slice(0, 300),
          await hashIp(getClientIp(req)),
          now,
        ]
      );

      const acceptsHtml = (req.get('accept') || '').includes('text/html');
      if (acceptsHtml) {
        const emailDisplay = escapeHtmlText(normalizedEmail);
        const senderDisplay = escapeHtmlText(row.sender_name || row.owner_email);
        res.status(200).send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Unsubscribed</title></head>
<body style="margin:0;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
  <div style="max-width:460px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#16a34a;">Unsubscribed</h1>
    <p style="margin:0;color:#475569;line-height:1.6;"><strong>${emailDisplay}</strong> has been removed from future emails and automatic follow-ups from <strong>${senderDisplay}</strong>.</p>
  </div>
</body>
</html>`);
        return;
      }

      res.json({ ok: true, email: normalizedEmail });
    })
  );

  // ---------------------------------------------------------------------------
  // AUTHENTICATED API ROUTES
  // ---------------------------------------------------------------------------

  app.get(
    '/api/settings',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      let settings = await queryOne<Record<string, unknown>>(
        'SELECT * FROM user_settings WHERE owner_uid = ?',
        [user.uid]
      );

      if (!settings) {
        const now = new Date().toISOString();
        await execute(
          `INSERT INTO user_settings (owner_uid, owner_email, default_sender_name, default_signature, tracking_opens_enabled, tracking_clicks_enabled, include_unsubscribe_link, timezone, updated_at)
           VALUES (?, ?, ?, '', 1, 1, 1, 'UTC', ?)
           ON CONFLICT(owner_uid) DO NOTHING`,
          [user.uid, user.email, user.displayName || '', now]
        );
        settings = await queryOne<Record<string, unknown>>(
          'SELECT * FROM user_settings WHERE owner_uid = ?',
          [user.uid]
        );
      }

      res.json({ settings });
    })
  );

  app.get(
    '/api/tracking-status',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const effectiveBaseUrl = await getPublicBaseUrl(req, req.authUser!.uid);
      const isPrivateDevPreview = /ais-dev-/i.test(effectiveBaseUrl);
      res.json({
        effectiveBaseUrl,
        isPrivateDevPreview,
      });
    })
  );

  app.put(
    '/api/settings',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const {
        default_sender_name = '',
        default_signature = '',
        tracking_opens_enabled = true,
        tracking_clicks_enabled = true,
        include_unsubscribe_link = true,
        timezone = 'UTC',
        tracking_base_url = '',
      } = req.body as Record<string, unknown>;

      const cleanTrackingBase = String(tracking_base_url || '').trim().replace(/\/+$/, '');
      if (cleanTrackingBase) {
        let parsed: URL;
        try {
          parsed = new URL(cleanTrackingBase);
        } catch {
          res.status(400).json({ error: 'Public Tracking Base URL must be a valid https:// or http:// URL.' });
          return;
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          res.status(400).json({ error: 'Public Tracking Base URL must use https:// or http://.' });
          return;
        }
      }

      const now = new Date().toISOString();
      await execute(
        `INSERT INTO user_settings (owner_uid, owner_email, default_sender_name, default_signature, tracking_opens_enabled, tracking_clicks_enabled, include_unsubscribe_link, timezone, tracking_base_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_uid) DO UPDATE SET
           owner_email = excluded.owner_email,
           default_sender_name = excluded.default_sender_name,
           default_signature = excluded.default_signature,
           tracking_opens_enabled = excluded.tracking_opens_enabled,
           tracking_clicks_enabled = excluded.tracking_clicks_enabled,
           include_unsubscribe_link = excluded.include_unsubscribe_link,
           timezone = excluded.timezone,
           tracking_base_url = excluded.tracking_base_url,
           updated_at = excluded.updated_at`,
        [
          user.uid,
          user.email,
          String(default_sender_name).slice(0, 120),
          String(default_signature).slice(0, 8000),
          tracking_opens_enabled ? 1 : 0,
          tracking_clicks_enabled ? 1 : 0,
          include_unsubscribe_link ? 1 : 0,
          String(timezone || 'UTC').slice(0, 80),
          cleanTrackingBase.slice(0, 300),
          now,
        ]
      );

      const settings = await queryOne<Record<string, unknown>>(
        'SELECT * FROM user_settings WHERE owner_uid = ?',
        [user.uid]
      );
      res.json({ settings });
    })
  );

  app.get(
    '/api/unsubscribes',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const rows = await queryAll('SELECT * FROM unsubscribes WHERE owner_uid = ? ORDER BY created_at DESC', [
        req.authUser!.uid,
      ]);
      res.json({ unsubscribes: rows });
    })
  );

  app.delete(
    '/api/unsubscribes/:id',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const info = await execute('DELETE FROM unsubscribes WHERE id = ? AND owner_uid = ?', [
        req.params.id,
        req.authUser!.uid,
      ]);
      if (info.changes === 0) {
        res.status(404).json({ error: 'Unsubscribe entry not found.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/recipients/parse',
    requireFirebaseAuth,
    uploadSpreadsheetMemory.single('file'),
    (req: AuthenticatedRequest, res) => {
      if (!req.file) {
        res.status(400).json({ error: 'No CSV or Excel file uploaded.' });
        return;
      }

      try {
        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const firstSheetName = workbook.SheetNames[0];
        if (!firstSheetName) {
          res.status(400).json({ error: 'The uploaded spreadsheet has no sheets.' });
          return;
        }
        const sheet = workbook.Sheets[firstSheetName];
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

        const seen = new Set<string>();
        const parsed: Array<{ email: string; name: string }> = [];
        let duplicatesSkipped = 0;
        let invalidSkipped = 0;
        let limitTrimmed = 0;

        for (const row of rows) {
          const entries = Object.entries(row);
          let emailVal = '';
          let nameVal = '';

          for (const [k, v] of entries) {
            const key = k.toLowerCase().trim();
            const val = String(v ?? '').trim();
            if (!emailVal && (key.includes('email') || key === 'e-mail' || key === 'mail')) {
              emailVal = val;
            } else if (!nameVal && (key.includes('name') || key === 'first_name' || key === 'recipient')) {
              nameVal = val;
            }
          }

          if (!emailVal) {
            for (const [, v] of entries) {
              const candidate = String(v ?? '').trim();
              if (isValidEmail(candidate)) {
                emailVal = candidate;
                break;
              }
            }
          }

          const cleanEmail = emailVal.toLowerCase();
          if (!isValidEmail(cleanEmail)) {
            if (emailVal) invalidSkipped++;
            continue;
          }
          if (seen.has(cleanEmail)) {
            duplicatesSkipped++;
            continue;
          }
          seen.add(cleanEmail);

          if (parsed.length >= MAX_RECIPIENTS_PER_CAMPAIGN) {
            limitTrimmed++;
            continue;
          }

          parsed.push({
            email: cleanEmail,
            name: nameVal.slice(0, 120),
          });
        }

        if (parsed.length === 0 && rows.length === 0) {
          const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
          for (const arr of rawRows) {
            if (!Array.isArray(arr)) continue;
            for (const cell of arr) {
              const candidate = String(cell ?? '').trim().toLowerCase();
              if (isValidEmail(candidate) && !seen.has(candidate)) {
                seen.add(candidate);
                if (parsed.length < MAX_RECIPIENTS_PER_CAMPAIGN) {
                  parsed.push({ email: candidate, name: '' });
                } else {
                  limitTrimmed++;
                }
              }
            }
          }
        }

        res.json({
          recipients: parsed,
          summary: {
            imported: parsed.length,
            duplicatesSkipped,
            invalidSkipped,
            limitTrimmed,
          },
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to parse spreadsheet.',
        });
      }
    }
  );

  app.post(
    '/api/attachments/upload',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      uploadAttachments.array('files', isServerless ? 4 : 10)(req, res, (err) => {
        if (err) {
          const msg =
            err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
              ? isServerless
                ? 'Each uploaded file on serverless hosting must be 4 MB or smaller (up to 18 MB total across multiple files).'
                : 'File exceeds the 10 MB per-file upload limit.'
              : err instanceof Error
                ? err.message
                : 'File upload failed.';
          res.status(400).json({ error: msg });
          return;
        }

        const files = (req.files as Express.Multer.File[]) || [];
        if (files.length === 0) {
          res.status(400).json({ error: 'No files provided.' });
          return;
        }

        void (async () => {
          try {
            const now = new Date().toISOString();
            const inserted: AttachmentRecord[] = [];
            const storeInDb = isPostgres || isServerless;

            if (!storeInDb) {
              if (!fs.existsSync(DATA_DIR)) {
                fs.mkdirSync(DATA_DIR, { recursive: true });
              }
              if (!fs.existsSync(UPLOAD_DIR)) {
                fs.mkdirSync(UPLOAD_DIR, { recursive: true });
              }
            }

            for (const file of files) {
              const id = crypto.randomUUID();
              const originalName = path.basename(file.originalname).slice(0, 200);
              const ext = path.extname(originalName).toLowerCase();
              const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '';
              const storedName = `${crypto.randomUUID()}${safeExt}`;
              const mimeType = file.mimetype || 'application/octet-stream';
              let fileDataB64 = '';

              if (storeInDb) {
                fileDataB64 = file.buffer.toString('base64');
              } else {
                const destPath = path.resolve(UPLOAD_DIR, storedName);
                await fs.promises.writeFile(destPath, file.buffer);
              }

              await execute(
                `INSERT INTO attachments (id, campaign_id, owner_uid, original_name, stored_name, mime_type, size_bytes, file_data_b64, created_at)
                 VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
                [id, req.authUser!.uid, originalName, storedName, mimeType, file.size, fileDataB64, now]
              );

              inserted.push({
                id,
                original_name: originalName,
                stored_name: storedName,
                mime_type: mimeType,
                size_bytes: file.size,
              });
            }

            res.json({ attachments: inserted });
          } catch (uploadErr) {
            res.status(500).json({
              error: uploadErr instanceof Error ? uploadErr.message : 'Failed to store attachments.',
            });
          }
        })();
      });
    }
  );

  app.get(
    '/api/attachments/:id/preview',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const att = await queryOne<AttachmentRecord>(
        'SELECT * FROM attachments WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!att) {
        res.status(404).json({ error: 'Attachment not found.' });
        return;
      }

      if (att.file_data_b64) {
        const buf = Buffer.from(att.file_data_b64, 'base64');
        res.setHeader('Content-Type', att.mime_type);
        res.setHeader('Content-Disposition', `inline; filename="${att.original_name.replace(/"/g, '')}"`);
        res.send(buf);
        return;
      }

      const resolvedPath = path.resolve(UPLOAD_DIR, att.stored_name);
      if (!resolvedPath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
        res.status(404).json({ error: 'Attachment file missing.' });
        return;
      }

      res.setHeader('Content-Type', att.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${att.original_name.replace(/"/g, '')}"`);
      res.sendFile(resolvedPath);
    })
  );

  app.delete(
    '/api/attachments/:id',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const att = await queryOne<AttachmentRecord>(
        'SELECT * FROM attachments WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!att) {
        res.status(404).json({ error: 'Attachment not found.' });
        return;
      }

      const resolvedPath = path.resolve(UPLOAD_DIR, att.stored_name);
      if (resolvedPath.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolvedPath)) {
        try {
          fs.unlinkSync(resolvedPath);
        } catch {
          // ignore local unlink failure
        }
      }

      await execute('DELETE FROM attachments WHERE id = ? AND owner_uid = ?', [
        req.params.id,
        req.authUser!.uid,
      ]);
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/dashboard',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const uid = req.authUser!.uid;

      const campaigns = await queryAll<CampaignRow>(
        'SELECT * FROM campaigns WHERE owner_uid = ? ORDER BY created_at DESC',
        [uid]
      );

      const recipientStats =
        (await queryOne<Record<string, number | string | null>>(
          `SELECT
             COUNT(*) AS total_recipients,
             SUM(CASE WHEN r.status IN ('sent', 'bounced') THEN 1 ELSE 0 END) AS attempted_sent,
             SUM(CASE WHEN r.status = 'sent' THEN 1 ELSE 0 END) AS accepted_by_gmail,
             SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed_emails,
             SUM(CASE WHEN r.status = 'bounced' THEN 1 ELSE 0 END) AS bounced_emails,
             SUM(CASE WHEN r.status = 'unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed_emails,
             SUM(CASE WHEN r.open_count > 0 THEN 1 ELSE 0 END) AS unique_opened,
             COALESCE(SUM(r.open_count), 0) AS total_opens,
             SUM(CASE WHEN r.click_count > 0 THEN 1 ELSE 0 END) AS unique_clicked,
             COALESCE(SUM(r.click_count), 0) AS total_clicks
           FROM recipients r
           JOIN campaigns c ON c.id = r.campaign_id
           WHERE c.owner_uid = ?`,
          [uid]
        )) || {};

      const scheduledCount = campaigns.filter(
        (c) => c.status === 'scheduled' || c.followup_status === 'scheduled'
      ).length;

      const totalRecipients = Number(recipientStats.total_recipients || 0);
      const totalEmailsSent = Number(recipientStats.attempted_sent || 0);
      const acceptedByGmail = Number(recipientStats.accepted_by_gmail || 0);
      const openedEmails = Number(recipientStats.unique_opened || 0);
      const totalOpens = Number(recipientStats.total_opens || 0);
      const clickedLinks = Number(recipientStats.total_clicks || 0);
      const uniqueClicked = Number(recipientStats.unique_clicked || 0);
      const failedEmails = Number(recipientStats.failed_emails || 0);
      const bouncedEmails = Number(recipientStats.bounced_emails || 0);
      const unsubscribedCount = Number(recipientStats.unsubscribed_emails || 0);

      const bounceRate =
        totalEmailsSent > 0 ? Number(((bouncedEmails / totalEmailsSent) * 100).toFixed(1)) : 0;

      // Cross-engine 14-day timeline aggregation in TypeScript
      const fourteenDaysAgoIso = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
      const rawEvents = await queryAll<{ created_at: string; event_type: string }>(
        `SELECT te.created_at, te.event_type
         FROM tracking_events te
         JOIN campaigns c ON c.id = te.campaign_id
         WHERE c.owner_uid = ? AND te.created_at >= ?`,
        [uid, fourteenDaysAgoIso]
      );

      const dayMap = new Map<
        string,
        { day: string; sent: number; opens: number; clicks: number; bounces: number }
      >();

      for (const ev of rawEvents) {
        const day = String(ev.created_at || '').slice(0, 10);
        if (!day) continue;
        let entry = dayMap.get(day);
        if (!entry) {
          entry = { day, sent: 0, opens: 0, clicks: 0, bounces: 0 };
          dayMap.set(day, entry);
        }
        if (ev.event_type === 'sent') entry.sent += 1;
        else if (ev.event_type === 'open') entry.opens += 1;
        else if (ev.event_type === 'click') entry.clicks += 1;
        else if (ev.event_type === 'bounce') entry.bounces += 1;
      }

      const timelineRows = Array.from(dayMap.values()).sort((a, b) => a.day.localeCompare(b.day));

      const recentCampaigns = await Promise.all(
        campaigns.slice(0, 6).map(async (c) => {
          const agg = await queryOne<Record<string, number | string | null>>(
            `SELECT
               SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_ok,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
               SUM(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
               SUM(CASE WHEN open_count > 0 THEN 1 ELSE 0 END) AS opened,
               SUM(CASE WHEN click_count > 0 THEN 1 ELSE 0 END) AS clicked
             FROM recipients WHERE campaign_id = ?`,
            [c.id]
          );
          return {
            ...c,
            stats: {
              sentOk: Number(agg?.sent_ok || 0),
              failed: Number(agg?.failed || 0),
              bounced: Number(agg?.bounced || 0),
              opened: Number(agg?.opened || 0),
              clicked: Number(agg?.clicked || 0),
            },
          };
        })
      );

      res.json({
        metrics: {
          totalCampaigns: campaigns.length,
          totalRecipients,
          totalEmailsSent,
          acceptedByGmail,
          openedEmails,
          totalOpens,
          clickedLinks,
          uniqueClicked,
          failedEmails,
          bouncedEmails,
          bounceRate,
          scheduledCampaigns: scheduledCount,
          unsubscribedCount,
        },
        timeline: timelineRows,
        recentCampaigns,
      });
    })
  );

  app.get(
    '/api/dashboard/export',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const uid = req.authUser!.uid;
      const campaigns = await queryAll<CampaignRow>(
        'SELECT * FROM campaigns WHERE owner_uid = ? ORDER BY created_at DESC',
        [uid]
      );

      const summaryRows = await Promise.all(
        campaigns.map(async (c) => {
          const agg = await queryOne<Record<string, number | string | null>>(
            `SELECT
               COUNT(*) AS total,
               SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_ok,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
               SUM(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
               SUM(CASE WHEN status = 'unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed,
               SUM(CASE WHEN open_count > 0 THEN 1 ELSE 0 END) AS opened,
               COALESCE(SUM(open_count), 0) AS total_opens,
               COALESCE(SUM(click_count), 0) AS total_clicks
             FROM recipients WHERE campaign_id = ?`,
            [c.id]
          );

          return {
            'Campaign Name': c.name,
            Subject: c.subject,
            Status: c.status,
            'Total Recipients': Number(agg?.total || 0),
            'Accepted by Gmail': Number(agg?.sent_ok || 0),
            'Unique Opens': Number(agg?.opened || 0),
            'Total Opens': Number(agg?.total_opens || 0),
            'Total Link Clicks': Number(agg?.total_clicks || 0),
            Bounced: Number(agg?.bounced || 0),
            Failed: Number(agg?.failed || 0),
            Unsubscribed: Number(agg?.unsubscribed || 0),
            'Scheduled At': c.scheduled_at || '',
            'Sent At': c.sent_at || '',
            'Follow-up Status': c.followup_status,
          };
        })
      );

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(
        summaryRows.length > 0 ? summaryRows : [{ Message: 'No campaigns recorded yet.' }]
      );
      XLSX.utils.book_append_sheet(wb, ws, 'All Campaigns');
      const rawBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer | Uint8Array;
      const buf = Buffer.from(rawBuf);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', 'attachment; filename="smartmail-all-campaigns.xlsx"');
      res.send(buf);
    })
  );

  app.get(
    '/api/campaigns',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const uid = req.authUser!.uid;
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

      let campaigns = await queryAll<CampaignRow>(
        'SELECT * FROM campaigns WHERE owner_uid = ? ORDER BY created_at DESC',
        [uid]
      );

      if (search) {
        campaigns = campaigns.filter(
          (c) =>
            c.name.toLowerCase().includes(search) ||
            c.subject.toLowerCase().includes(search) ||
            c.sender_name.toLowerCase().includes(search)
        );
      }

      if (statusFilter && statusFilter !== 'all') {
        campaigns = campaigns.filter((c) => c.status === statusFilter);
      }

      const enriched = await Promise.all(
        campaigns.map(async (c) => {
          const agg = await queryOne<Record<string, number | string | null>>(
            `SELECT
               COUNT(*) AS total,
               SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_ok,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
               SUM(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
               SUM(CASE WHEN status = 'unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed,
               SUM(CASE WHEN open_count > 0 THEN 1 ELSE 0 END) AS opened,
               COALESCE(SUM(open_count), 0) AS total_opens,
               SUM(CASE WHEN click_count > 0 THEN 1 ELSE 0 END) AS clicked,
               COALESCE(SUM(click_count), 0) AS total_clicks
             FROM recipients WHERE campaign_id = ?`,
            [c.id]
          );

          const attachmentCount = await queryOne<{ cnt: number | string }>(
            'SELECT COUNT(*) AS cnt FROM attachments WHERE campaign_id = ?',
            [c.id]
          );

          return {
            ...c,
            attachmentCount: Number(attachmentCount?.cnt || 0),
            stats: {
              total: Number(agg?.total || 0),
              sentOk: Number(agg?.sent_ok || 0),
              failed: Number(agg?.failed || 0),
              bounced: Number(agg?.bounced || 0),
              unsubscribed: Number(agg?.unsubscribed || 0),
              opened: Number(agg?.opened || 0),
              totalOpens: Number(agg?.total_opens || 0),
              clicked: Number(agg?.clicked || 0),
              totalClicks: Number(agg?.total_clicks || 0),
            },
          };
        })
      );

      res.json({ campaigns: enriched });
    })
  );

  app.get(
    '/api/campaigns/:id',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const campaign = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const recipients = await queryAll<RecipientRow>(
        'SELECT * FROM recipients WHERE campaign_id = ? ORDER BY email ASC',
        [campaign.id]
      );

      const attachments = await queryAll<AttachmentRecord>(
        'SELECT id, original_name, stored_name, mime_type, size_bytes FROM attachments WHERE campaign_id = ? ORDER BY created_at ASC',
        [campaign.id]
      );

      const events = await queryAll(
        `SELECT te.*, r.email AS recipient_email, r.name AS recipient_name
         FROM tracking_events te
         JOIN recipients r ON r.id = te.recipient_id
         WHERE te.campaign_id = ?
         ORDER BY te.created_at DESC
         LIMIT 200`,
        [campaign.id]
      );

      res.json({
        campaign,
        recipients,
        attachments,
        events,
      });
    })
  );

  app.post(
    '/api/campaigns',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const body = req.body as {
        name?: string;
        sender_name?: string;
        reply_to_email?: string;
        subject?: string;
        body_html?: string;
        signature_html?: string;
        track_opens?: boolean;
        track_clicks?: boolean;
        include_unsubscribe?: boolean;
        status?: 'draft' | 'scheduled' | 'sending';
        scheduled_at?: string | null;
        timezone?: string;
        followup_enabled?: boolean;
        followup_delay_days?: number;
        followup_subject?: string;
        followup_body_html?: string;
        recipients?: Array<{ email: string; name?: string }>;
        attachmentIds?: string[];
      };

      const subject = String(body.subject || '').trim();
      const bodyHtml = String(body.body_html || '').trim();
      const campaignName = String(body.name || subject || 'Untitled Campaign').trim().slice(0, 140);

      if (!subject) {
        res.status(400).json({ error: 'Email subject is required.' });
        return;
      }
      if (!bodyHtml) {
        res.status(400).json({ error: 'Email message body is required.' });
        return;
      }

      const rawRecipients = Array.isArray(body.recipients) ? body.recipients : [];
      const seenEmails = new Set<string>();
      const validRecipients: Array<{ email: string; name: string }> = [];

      for (const item of rawRecipients) {
        const email = String(item?.email || '').trim().toLowerCase();
        if (!isValidEmail(email) || seenEmails.has(email)) continue;
        seenEmails.add(email);
        validRecipients.push({
          email,
          name: String(item?.name || '').trim().slice(0, 120),
        });
      }

      if (validRecipients.length === 0) {
        res.status(400).json({ error: 'Please add at least one valid recipient email address.' });
        return;
      }

      if (validRecipients.length > MAX_RECIPIENTS_PER_CAMPAIGN) {
        res.status(400).json({
          error: `Free SmartMail supports up to ${MAX_RECIPIENTS_PER_CAMPAIGN} recipients per campaign.`,
        });
        return;
      }

      const attachmentIds = Array.isArray(body.attachmentIds)
        ? body.attachmentIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
        : [];
      if (attachmentIds.length > 0) {
        const placeholders = attachmentIds.map(() => '?').join(',');
        const ownedAtts = await queryAll<{ id: string; size_bytes: number }>(
          `SELECT id, size_bytes FROM attachments WHERE owner_uid = ? AND id IN (${placeholders})`,
          [user.uid, ...attachmentIds]
        );

        const totalSize = ownedAtts.reduce((sum, a) => sum + Number(a.size_bytes || 0), 0);
        if (totalSize > MAX_TOTAL_CAMPAIGN_ATTACHMENTS_BYTES) {
          res.status(400).json({
            error: 'Total attachments exceed the 18 MB Gmail MIME size budget.',
          });
          return;
        }
      }

      const allowedStatus =
        body.status === 'scheduled' || body.status === 'sending' ? body.status : 'draft';
      if (allowedStatus === 'scheduled') {
        if (!body.scheduled_at || Number.isNaN(Date.parse(body.scheduled_at))) {
          res.status(400).json({ error: 'Please choose a valid future date and time for scheduling.' });
          return;
        }
      }

      const delayDays = [1, 2, 3, 7].includes(Number(body.followup_delay_days))
        ? Number(body.followup_delay_days)
        : 3;

      const campaignId = crypto.randomUUID();
      const now = new Date().toISOString();

      await withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO campaigns (
            id, owner_uid, owner_email, name, sender_name, reply_to_email,
            subject, body_html, signature_html, track_opens, track_clicks, include_unsubscribe,
            status, scheduled_at, timezone,
            followup_enabled, followup_delay_days, followup_subject, followup_body_html, followup_status,
            total_recipients, sent_count, failed_count, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
          [
            campaignId,
            user.uid,
            user.email,
            campaignName,
            String(body.sender_name || '').trim().slice(0, 120),
            String(body.reply_to_email || '').trim().slice(0, 160),
            subject.slice(0, 300),
            bodyHtml,
            String(body.signature_html || ''),
            body.track_opens === false ? 0 : 1,
            body.track_clicks === false ? 0 : 1,
            body.include_unsubscribe === false ? 0 : 1,
            allowedStatus,
            body.scheduled_at ? new Date(body.scheduled_at).toISOString() : null,
            String(body.timezone || 'UTC').slice(0, 80),
            body.followup_enabled ? 1 : 0,
            delayDays,
            String(body.followup_subject || `Re: ${subject}`).trim().slice(0, 300),
            String(body.followup_body_html || '').trim(),
            body.followup_enabled ? 'pending_initial' : 'none',
            validRecipients.length,
            now,
            now,
          ]
        );

        for (const r of validRecipients) {
          await tx.execute(
            `INSERT INTO recipients (id, campaign_id, email, name, tracking_id, status)
             VALUES (?, ?, ?, ?, ?, 'pending')`,
            [
              crypto.randomUUID(),
              campaignId,
              r.email,
              r.name,
              crypto.randomBytes(12).toString('hex'),
            ]
          );
        }

        for (const attId of attachmentIds) {
          await tx.execute(`UPDATE attachments SET campaign_id = ? WHERE id = ? AND owner_uid = ?`, [
            campaignId,
            attId,
            user.uid,
          ]);
        }
      });

      const created = await queryOne<CampaignRow>('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
      res.status(201).json({ campaign: created });
    })
  );

  app.put(
    '/api/campaigns/:id',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const existing = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, user.uid]
      );

      if (!existing) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      if (!['draft', 'scheduled', 'paused'].includes(existing.status)) {
        res.status(400).json({
          error: 'Only draft, scheduled, or paused campaigns can be edited.',
        });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const now = new Date().toISOString();

      const subject = body.subject !== undefined ? String(body.subject).trim() : existing.subject;
      const bodyHtml = body.body_html !== undefined ? String(body.body_html).trim() : existing.body_html;
      const name = body.name !== undefined ? String(body.name).trim() : existing.name;
      const senderName =
        body.sender_name !== undefined ? String(body.sender_name).trim() : existing.sender_name;
      const signatureHtml =
        body.signature_html !== undefined ? String(body.signature_html) : existing.signature_html;
      const scheduledAt =
        body.scheduled_at !== undefined
          ? body.scheduled_at
            ? new Date(String(body.scheduled_at)).toISOString()
            : null
          : existing.scheduled_at;
      const timezone = body.timezone !== undefined ? String(body.timezone) : existing.timezone;
      const status =
        body.status && ['draft', 'scheduled', 'paused', 'sending'].includes(String(body.status))
          ? String(body.status)
          : existing.status;

      const followupEnabled =
        body.followup_enabled !== undefined ? (body.followup_enabled ? 1 : 0) : existing.followup_enabled;
      const delayDays =
        body.followup_delay_days !== undefined && [1, 2, 3, 7].includes(Number(body.followup_delay_days))
          ? Number(body.followup_delay_days)
          : existing.followup_delay_days;
      const followupSubject =
        body.followup_subject !== undefined
          ? String(body.followup_subject).trim()
          : existing.followup_subject;
      const followupBodyHtml =
        body.followup_body_html !== undefined
          ? String(body.followup_body_html).trim()
          : existing.followup_body_html;

      try {
        await withTransaction(async (tx) => {
          let totalRecipients = existing.total_recipients;

          if (Array.isArray(body.recipients)) {
            const seen = new Set<string>();
            const cleanList: Array<{ email: string; name: string }> = [];
            for (const item of body.recipients as Array<{ email?: string; name?: string }>) {
              const email = String(item?.email || '').trim().toLowerCase();
              if (!isValidEmail(email) || seen.has(email)) continue;
              seen.add(email);
              if (cleanList.length < MAX_RECIPIENTS_PER_CAMPAIGN) {
                cleanList.push({ email, name: String(item?.name || '').trim().slice(0, 120) });
              }
            }
            if (cleanList.length === 0) {
              throw new Error('At least one valid recipient is required.');
            }
            await tx.execute('DELETE FROM recipients WHERE campaign_id = ?', [existing.id]);
            for (const r of cleanList) {
              await tx.execute(
                `INSERT INTO recipients (id, campaign_id, email, name, tracking_id, status)
                 VALUES (?, ?, ?, ?, ?, 'pending')`,
                [
                  crypto.randomUUID(),
                  existing.id,
                  r.email,
                  r.name,
                  crypto.randomBytes(12).toString('hex'),
                ]
              );
            }
            totalRecipients = cleanList.length;
          }

          if (Array.isArray(body.attachmentIds)) {
            await tx.execute(
              'UPDATE attachments SET campaign_id = NULL WHERE campaign_id = ? AND owner_uid = ?',
              [existing.id, user.uid]
            );
            for (const attId of body.attachmentIds as string[]) {
              await tx.execute(
                'UPDATE attachments SET campaign_id = ? WHERE id = ? AND owner_uid = ?',
                [existing.id, attId, user.uid]
              );
            }
          }

          await tx.execute(
            `UPDATE campaigns SET
               name = ?, sender_name = ?, subject = ?, body_html = ?, signature_html = ?,
               status = ?, scheduled_at = ?, timezone = ?,
               followup_enabled = ?, followup_delay_days = ?, followup_subject = ?, followup_body_html = ?,
               followup_status = ?, total_recipients = ?, updated_at = ?
             WHERE id = ? AND owner_uid = ?`,
            [
              name.slice(0, 140),
              senderName.slice(0, 120),
              subject.slice(0, 300),
              bodyHtml,
              signatureHtml,
              status,
              scheduledAt,
              timezone.slice(0, 80),
              followupEnabled,
              delayDays,
              followupSubject.slice(0, 300),
              followupBodyHtml,
              followupEnabled
                ? existing.followup_status === 'none'
                  ? 'pending_initial'
                  : existing.followup_status
                : 'none',
              totalRecipients,
              now,
              existing.id,
              user.uid,
            ]
          );
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed.' });
        return;
      }

      const updated = await queryOne<CampaignRow>('SELECT * FROM campaigns WHERE id = ?', [existing.id]);
      res.json({ campaign: updated });
    })
  );

  app.post(
    '/api/campaigns/:id/pause',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const info = await execute(
        `UPDATE campaigns SET status = 'paused', updated_at = ?
         WHERE id = ? AND owner_uid = ? AND status IN ('scheduled', 'sending')`,
        [new Date().toISOString(), req.params.id, req.authUser!.uid]
      );
      if (info.changes === 0) {
        res.status(400).json({ error: 'Campaign cannot be paused in its current state.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/campaigns/:id/resume',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const campaign = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!campaign || campaign.status !== 'paused') {
        res.status(400).json({ error: 'Only paused campaigns can be resumed.' });
        return;
      }

      const nextStatus =
        campaign.scheduled_at && Date.parse(campaign.scheduled_at) > Date.now() ? 'scheduled' : 'sending';
      await execute('UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?', [
        nextStatus,
        new Date().toISOString(),
        campaign.id,
      ]);
      res.json({ ok: true, status: nextStatus });
    })
  );

  app.post(
    '/api/campaigns/:id/cancel',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const info = await execute(
        `UPDATE campaigns
         SET status = 'cancelled',
             followup_status = CASE WHEN followup_status != 'completed' THEN 'stopped' ELSE followup_status END,
             updated_at = ?
         WHERE id = ? AND owner_uid = ? AND status IN ('draft', 'scheduled', 'paused', 'sending')`,
        [new Date().toISOString(), req.params.id, req.authUser!.uid]
      );

      if (info.changes === 0) {
        res.status(400).json({ error: 'Campaign cannot be cancelled in its current state.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/campaigns/:id/stop-followup',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const info = await execute(
        `UPDATE campaigns SET followup_status = 'stopped', followup_enabled = 0, updated_at = ?
         WHERE id = ? AND owner_uid = ?`,
        [new Date().toISOString(), req.params.id, req.authUser!.uid]
      );

      if (info.changes === 0) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  app.delete(
    '/api/campaigns/:id',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const uid = req.authUser!.uid;
      const campaign = await queryOne<{ id: string }>(
        'SELECT id FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, uid]
      );
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const atts = await queryAll<{ stored_name: string }>(
        'SELECT stored_name FROM attachments WHERE campaign_id = ? AND owner_uid = ?',
        [req.params.id, uid]
      );

      for (const att of atts) {
        const resolved = path.resolve(UPLOAD_DIR, att.stored_name);
        if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // ignore unlink error
          }
        }
      }

      await execute('DELETE FROM campaigns WHERE id = ? AND owner_uid = ?', [req.params.id, uid]);
      res.json({ ok: true });
    })
  );

  // Check due scheduled campaigns and due automatic follow-ups
  app.get(
    '/api/scheduler/due',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const now = new Date().toISOString();
      const uid = req.authUser!.uid;

      const dueCampaigns = await queryAll(
        `SELECT id, name, subject, scheduled_at, status FROM campaigns
         WHERE owner_uid = ? AND status IN ('scheduled', 'sending')
         AND (status = 'sending' OR (scheduled_at IS NOT NULL AND scheduled_at <= ?))`,
        [uid, now]
      );

      const dueFollowups = await queryAll(
        `SELECT id, name, followup_subject, followup_scheduled_at FROM campaigns
         WHERE owner_uid = ? AND followup_enabled = 1 AND followup_status = 'scheduled'
         AND followup_scheduled_at IS NOT NULL AND followup_scheduled_at <= ?`,
        [uid, now]
      );

      res.json({ dueCampaigns, dueFollowups });
    })
  );

  // Dispatch next batch (up to 8 recipients per call for live progress, serverless timeouts & Gmail pacing)
  app.post(
    '/api/campaigns/:id/send-step',
    requireFirebaseAuth,
    requireGmailAccessToken,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const accessToken = req.gmailAccessToken!;
      const mode = req.body?.mode === 'followup' ? 'followup' : 'initial';

      const campaign = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, user.uid]
      );

      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      if (campaign.status === 'cancelled' || campaign.status === 'paused') {
        res.status(400).json({ error: `Campaign is ${campaign.status}.` });
        return;
      }

      let fromEmail = user.email;
      try {
        const profile = await getGmailProfile(accessToken);
        if (profile.emailAddress) {
          fromEmail = profile.emailAddress;
        }
      } catch (err) {
        const status = err instanceof GmailApiError ? err.status : 401;
        const code = err instanceof GmailApiError ? err.code : 'GMAIL_TOKEN_EXPIRED';
        res.status(status).json({
          error:
            err instanceof Error
              ? err.message
              : 'Gmail authorization expired. Please sign in with Google again.',
          code,
        });
        return;
      }

      const baseUrl = await getPublicBaseUrl(req, user.uid);
      const unsubRows = await queryAll<{ email: string }>(
        'SELECT email FROM unsubscribes WHERE owner_uid = ?',
        [user.uid]
      );
      const unsubSet = new Set(unsubRows.map((u) => u.email.toLowerCase()));

      if (mode === 'followup') {
        if (!campaign.followup_enabled || campaign.followup_status === 'stopped') {
          res.status(400).json({ error: 'Follow-up is disabled or stopped.' });
          return;
        }

        const targets = await queryAll<RecipientRow>(
          `SELECT * FROM recipients
           WHERE campaign_id = ? AND status = 'sent' AND followup_sent = 0
           LIMIT 8`,
          [campaign.id]
        );

        const results: Array<{ email: string; status: string; error?: string }> = [];

        for (const r of targets) {
          const now = new Date().toISOString();
          if (unsubSet.has(r.email.toLowerCase())) {
            await execute(`UPDATE recipients SET status = 'unsubscribed' WHERE id = ?`, [r.id]);
            results.push({ email: r.email, status: 'unsubscribed' });
            continue;
          }

          try {
            const raw = await buildRawGmailMessage({
              fromEmail,
              senderName: campaign.sender_name,
              replyToEmail: campaign.reply_to_email || fromEmail,
              toEmail: r.email,
              toName: r.name,
              subject: campaign.followup_subject || `Re: ${campaign.subject}`,
              bodyHtml:
                campaign.followup_body_html ||
                `<p>Hi {{name}},</p><p>Just following up on my previous note regarding <strong>${escapeHtmlText(
                  campaign.subject
                )}</strong>.</p>`,
              signatureHtml: campaign.signature_html,
              trackingId: r.tracking_id,
              baseUrl,
              trackOpens: campaign.track_opens === 1,
              trackClicks: campaign.track_clicks === 1,
              includeUnsubscribe: campaign.include_unsubscribe === 1,
            });

            await sendGmailRawMessage(accessToken, raw);
            await execute(
              `UPDATE recipients SET followup_sent = 1, followup_sent_at = ?, followup_error = NULL WHERE id = ?`,
              [now, r.id]
            );

            await execute(
              `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, created_at)
               VALUES (?, ?, ?, ?, 'followup_sent', ?)`,
              [crypto.randomUUID(), campaign.id, r.id, r.tracking_id, now]
            );

            results.push({ email: r.email, status: 'followup_sent' });
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Follow-up send error';
            await execute(
              `UPDATE recipients SET followup_sent = -1, followup_error = ? WHERE id = ?`,
              [errMsg.slice(0, 300), r.id]
            );
            results.push({ email: r.email, status: 'failed', error: errMsg });
          }

          await new Promise((resolve) => setTimeout(resolve, 120));
        }

        const remainingRow = await queryOne<{ cnt: number | string }>(
          `SELECT COUNT(*) AS cnt FROM recipients WHERE campaign_id = ? AND status = 'sent' AND followup_sent = 0`,
          [campaign.id]
        );
        const remainingFollowups = Number(remainingRow?.cnt || 0);

        if (remainingFollowups === 0) {
          await execute(
            `UPDATE campaigns SET followup_status = 'completed', updated_at = ? WHERE id = ?`,
            [new Date().toISOString(), campaign.id]
          );
        }

        res.json({
          mode: 'followup',
          processed: results,
          remaining: remainingFollowups,
          done: remainingFollowups === 0,
        });
        return;
      }

      // Initial campaign sending mode
      if (campaign.status === 'draft' || campaign.status === 'scheduled') {
        await execute(`UPDATE campaigns SET status = 'sending', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          campaign.id,
        ]);
      }

      const attachments = await queryAll<AttachmentRecord>(
        'SELECT * FROM attachments WHERE campaign_id = ?',
        [campaign.id]
      );

      const pendingRecipients = await queryAll<RecipientRow>(
        `SELECT * FROM recipients WHERE campaign_id = ? AND status = 'pending' LIMIT 8`,
        [campaign.id]
      );

      const results: Array<{ email: string; status: string; error?: string }> = [];

      for (const r of pendingRecipients) {
        const now = new Date().toISOString();
        if (unsubSet.has(r.email.toLowerCase())) {
          await execute(`UPDATE recipients SET status = 'unsubscribed' WHERE id = ?`, [r.id]);
          results.push({ email: r.email, status: 'unsubscribed' });
          continue;
        }

        try {
          const raw = await buildRawGmailMessage({
            fromEmail,
            senderName: campaign.sender_name,
            replyToEmail: campaign.reply_to_email || fromEmail,
            toEmail: r.email,
            toName: r.name,
            subject: campaign.subject,
            bodyHtml: campaign.body_html,
            signatureHtml: campaign.signature_html,
            trackingId: r.tracking_id,
            baseUrl,
            trackOpens: campaign.track_opens === 1,
            trackClicks: campaign.track_clicks === 1,
            includeUnsubscribe: campaign.include_unsubscribe === 1,
            attachments,
          });

          const gmailRes = await sendGmailRawMessage(accessToken, raw);

          await execute(
            `UPDATE recipients
             SET status = 'sent', gmail_message_id = ?, gmail_thread_id = ?, sent_at = ?, error_message = NULL
             WHERE id = ?`,
            [gmailRes.id, gmailRes.threadId, now, r.id]
          );

          await execute(
            `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, created_at)
             VALUES (?, ?, ?, ?, 'sent', ?)`,
            [crypto.randomUUID(), campaign.id, r.id, r.tracking_id, now]
          );

          results.push({ email: r.email, status: 'sent' });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Failed to send via Gmail';
          await execute(`UPDATE recipients SET status = 'failed', error_message = ? WHERE id = ?`, [
            errMsg.slice(0, 300),
            r.id,
          ]);

          await execute(
            `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, target_url, created_at)
             VALUES (?, ?, ?, ?, 'failed', ?, ?)`,
            [crypto.randomUUID(), campaign.id, r.id, r.tracking_id, errMsg.slice(0, 300), now]
          );

          results.push({ email: r.email, status: 'failed', error: errMsg });
        }

        await new Promise((resolve) => setTimeout(resolve, 120));
      }

      const counts = await queryOne<{
        pending: number | string;
        sent_count: number | string;
        failed_count: number | string;
      }>(
        `SELECT
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status IN ('sent', 'bounced') THEN 1 ELSE 0 END) AS sent_count,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count
         FROM recipients WHERE campaign_id = ?`,
        [campaign.id]
      );

      const remaining = Number(counts?.pending || 0);
      const sentCount = Number(counts?.sent_count || 0);
      const failedCount = Number(counts?.failed_count || 0);
      const now = new Date().toISOString();

      if (remaining === 0) {
        const finalStatus = sentCount === 0 && failedCount > 0 ? 'failed' : 'completed';
        let followupStatus = campaign.followup_status;
        let followupScheduledAt = campaign.followup_scheduled_at;

        if (campaign.followup_enabled === 1 && finalStatus === 'completed') {
          followupStatus = 'scheduled';
          followupScheduledAt = new Date(
            Date.now() + campaign.followup_delay_days * 24 * 60 * 60 * 1000
          ).toISOString();
        }

        await execute(
          `UPDATE campaigns
           SET status = ?, sent_count = ?, failed_count = ?, sent_at = COALESCE(sent_at, ?),
               followup_status = ?, followup_scheduled_at = ?, updated_at = ?
           WHERE id = ?`,
          [
            finalStatus,
            sentCount,
            failedCount,
            now,
            followupStatus,
            followupScheduledAt,
            now,
            campaign.id,
          ]
        );
      } else {
        await execute(`UPDATE campaigns SET sent_count = ?, failed_count = ?, updated_at = ? WHERE id = ?`, [
          sentCount,
          failedCount,
          now,
          campaign.id,
        ]);
      }

      res.json({
        mode: 'initial',
        processed: results,
        remaining,
        sentCount,
        failedCount,
        done: remaining === 0,
      });
    })
  );

  app.post(
    '/api/campaigns/:id/sync-bounces',
    requireFirebaseAuth,
    requireGmailAccessToken,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const campaign = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const recipients = await queryAll<RecipientRow>(
        `SELECT * FROM recipients WHERE campaign_id = ? AND status = 'sent'`,
        [campaign.id]
      );

      if (recipients.length === 0) {
        res.json({ bouncesDetected: 0, bounces: [] });
        return;
      }

      try {
        const sinceEpoch = campaign.sent_at
          ? Math.floor(Date.parse(campaign.sent_at) / 1000) - 60
          : Math.floor(Date.parse(campaign.created_at) / 1000);

        const bounces = await checkGmailBounces(
          req.gmailAccessToken!,
          recipients.map((r) => r.email),
          sinceEpoch
        );

        let updatedCount = 0;
        for (const bounce of bounces) {
          const match = recipients.find(
            (r) => r.email.toLowerCase() === bounce.recipientEmail.toLowerCase()
          );
          if (match) {
            await execute(`UPDATE recipients SET status = 'bounced', error_message = ? WHERE id = ?`, [
              bounce.reason,
              match.id,
            ]);

            await execute(
              `INSERT INTO tracking_events (id, campaign_id, recipient_id, tracking_id, event_type, target_url, created_at)
               VALUES (?, ?, ?, ?, 'bounce', ?, ?)`,
              [
                crypto.randomUUID(),
                campaign.id,
                match.id,
                match.tracking_id,
                bounce.reason,
                bounce.detectedAt,
              ]
            );
            updatedCount++;
          }
        }

        res.json({ bouncesDetected: updatedCount, bounces });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to sync Gmail bounces.',
        });
      }
    })
  );

  app.get(
    '/api/campaigns/:id/export',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const campaign = await queryOne<CampaignRow>(
        'SELECT * FROM campaigns WHERE id = ? AND owner_uid = ?',
        [req.params.id, req.authUser!.uid]
      );

      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const recipients = await queryAll<RecipientRow>(
        'SELECT * FROM recipients WHERE campaign_id = ? ORDER BY email ASC',
        [campaign.id]
      );

      const events = await queryAll<{
        event_type: string;
        email: string;
        target_url: string | null;
        created_at: string;
      }>(
        `SELECT te.event_type, r.email, te.target_url, te.created_at
         FROM tracking_events te
         JOIN recipients r ON r.id = te.recipient_id
         WHERE te.campaign_id = ?
         ORDER BY te.created_at DESC`,
        [campaign.id]
      );

      const wb = XLSX.utils.book_new();

      const summarySheet = XLSX.utils.json_to_sheet([
        {
          'Campaign Name': campaign.name,
          Subject: campaign.subject,
          'Sender Name': campaign.sender_name || campaign.owner_email,
          Status: campaign.status,
          'Total Recipients': campaign.total_recipients,
          'Sent Count': campaign.sent_count,
          'Failed Count': campaign.failed_count,
          'Scheduled At': campaign.scheduled_at || '',
          'Sent At': campaign.sent_at || '',
          'Follow-up Status': campaign.followup_status,
        },
      ]);
      XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

      const recipientSheet = XLSX.utils.json_to_sheet(
        recipients.map((r) => ({
          Email: r.email,
          Name: r.name,
          Status: r.status,
          'Tracking ID': r.tracking_id,
          'Open Count': r.open_count,
          'First Opened At': r.first_opened_at || '',
          'Last Opened At': r.last_opened_at || '',
          'Click Count': r.click_count,
          'Last Clicked At': r.last_clicked_at || '',
          'Sent At': r.sent_at || '',
          'Follow-up Sent': r.followup_sent === 1 ? 'Yes' : 'No',
          'Error / Bounce Reason': r.error_message || r.followup_error || '',
        }))
      );
      XLSX.utils.book_append_sheet(wb, recipientSheet, 'Recipients');

      const eventSheet = XLSX.utils.json_to_sheet(
        events.length > 0
          ? events.map((e) => ({
              Event: e.event_type,
              Recipient: e.email,
              'Detail / URL': e.target_url || '',
              Timestamp: e.created_at,
            }))
          : [{ Event: 'No tracking events recorded yet.' }]
      );
      XLSX.utils.book_append_sheet(wb, eventSheet, 'Events');

      const safeFilename =
        campaign.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 50) || 'campaign';
      const rawBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer | Uint8Array;
      const buf = Buffer.from(rawBuf);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="smartmail-${safeFilename}.xlsx"`);
      res.send(buf);
    })
  );

  // Express error middleware so async database/auth errors return clean JSON
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API Error:', err);
    if (res.headersSent) return;
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  return app;
}
