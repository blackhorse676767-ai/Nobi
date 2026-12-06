import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  Plus,
  Send,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, fetchAuthorizedObjectUrl } from '../lib/api';
import type { AttachmentItem, Campaign, RecipientInput, UserSettings } from '../types/smartmail';
import { RichTextEditor } from './RichTextEditor';
import { ConfirmModal } from './ConfirmModal';

interface ComposerViewProps {
  connectedEmail: string;
  hasGmailToken: boolean;
  settings: UserSettings | null;
  editingCampaign: Campaign | null;
  onRequireGmailAuth: () => void;
  onSaved: (campaignId: string, action: 'draft' | 'scheduled' | 'sent') => void;
  onCancelEdit: () => void;
}

const MAX_RECIPIENTS = 100;
const MAX_TOTAL_BYTES = 18 * 1024 * 1024;

function isValidEmail(email: string): boolean {
  return /^[^\s@<>()[\]\\,;:\s@"]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(email.trim());
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const ComposerView: React.FC<ComposerViewProps> = ({
  connectedEmail,
  hasGmailToken,
  settings,
  editingCampaign,
  onRequireGmailAuth,
  onSaved,
  onCancelEdit,
}) => {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const [campaignName, setCampaignName] = useState('');
  const [senderName, setSenderName] = useState('');
  const [replyToEmail, setReplyToEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('<p>Hi {{name}},</p><p><br/></p><p>Best regards,</p>');
  const [signatureHtml, setSignatureHtml] = useState('');

  const [recipients, setRecipients] = useState<RecipientInput[]>([]);
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingDraftEmail, setEditingDraftEmail] = useState('');
  const [editingDraftName, setEditingDraftName] = useState('');
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [previewAttachment, setPreviewAttachment] = useState<{
    item: AttachmentItem;
    url: string;
  } | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const [trackOpens, setTrackOpens] = useState(true);
  const [trackClicks, setTrackClicks] = useState(true);
  const [includeUnsubscribe, setIncludeUnsubscribe] = useState(true);

  const [sendMode, setSendMode] = useState<'now' | 'schedule'>('now');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [timezone, setTimezone] = useState(localTz);

  const [followupEnabled, setFollowupEnabled] = useState(false);
  const [followupDays, setFollowupDays] = useState<1 | 2 | 3 | 7>(3);
  const [followupSubject, setFollowupSubject] = useState('');
  const [followupBodyHtml, setFollowupBodyHtml] = useState(
    '<p>Hi {{name}},</p><p>Following up on my previous message in case it slipped past your inbox.</p>'
  );

  const [showEmailPreview, setShowEmailPreview] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);

  // Live sending progress state
  const [sendingProgress, setSendingProgress] = useState<{
    campaignId: string;
    total: number;
    processedCount: number;
    sentCount: number;
    failedCount: number;
    logs: Array<{ email: string; status: string; error?: string }>;
    done: boolean;
  } | null>(null);

  // Load defaults or existing campaign when editing
  useEffect(() => {
    if (editingCampaign) {
      setCampaignName(editingCampaign.name);
      setSenderName(editingCampaign.sender_name);
      setReplyToEmail(editingCampaign.reply_to_email || connectedEmail);
      setSubject(editingCampaign.subject);
      setBodyHtml(editingCampaign.body_html);
      setSignatureHtml(editingCampaign.signature_html);
      setTrackOpens(editingCampaign.track_opens === 1);
      setTrackClicks(editingCampaign.track_clicks === 1);
      setIncludeUnsubscribe(editingCampaign.include_unsubscribe === 1);
      setSendMode(editingCampaign.status === 'scheduled' ? 'schedule' : 'now');
      setScheduledLocal(toLocalDateTimeInput(editingCampaign.scheduled_at));
      setTimezone(editingCampaign.timezone || localTz);
      setFollowupEnabled(editingCampaign.followup_enabled === 1);
      setFollowupDays(
        ([1, 2, 3, 7].includes(editingCampaign.followup_delay_days)
          ? editingCampaign.followup_delay_days
          : 3) as 1 | 2 | 3 | 7
      );
      setFollowupSubject(editingCampaign.followup_subject || `Re: ${editingCampaign.subject}`);
      setFollowupBodyHtml(
        editingCampaign.followup_body_html ||
          '<p>Hi {{name}},</p><p>Just checking in on my earlier email.</p>'
      );

      apiFetch<{
        recipients: Array<{ email: string; name: string }>;
        attachments: AttachmentItem[];
      }>(`/api/campaigns/${editingCampaign.id}`)
        .then((data) => {
          setRecipients(data.recipients.map((r) => ({ email: r.email, name: r.name })));
          setAttachments(data.attachments);
        })
        .catch(() => {});
    } else if (settings) {
      setSenderName(settings.default_sender_name || '');
      setSignatureHtml(settings.default_signature || '');
      setReplyToEmail(connectedEmail);
      setTrackOpens(settings.tracking_opens_enabled === 1);
      setTrackClicks(settings.tracking_clicks_enabled === 1);
      setIncludeUnsubscribe(settings.include_unsubscribe_link === 1);
      setTimezone(settings.timezone || localTz);
    }
  }, [editingCampaign, settings, connectedEmail, localTz]);

  // Fetch authorized thumbnail previews for image attachments
  useEffect(() => {
    let cancelled = false;
    for (const att of attachments) {
      if (att.mime_type.startsWith('image/') && !thumbUrls[att.id]) {
        fetchAuthorizedObjectUrl(`/api/attachments/${att.id}/preview`)
          .then((objUrl) => {
            if (!cancelled) {
              setThumbUrls((prev) => ({ ...prev, [att.id]: objUrl }));
            }
          })
          .catch(() => {});
      }
    }
    return () => {
      cancelled = true;
    };
  }, [attachments, thumbUrls]);

  const totalAttachmentBytes = useMemo(
    () => attachments.reduce((sum, a) => sum + Number(a.size_bytes || 0), 0),
    [attachments]
  );

  const addRecipientsDeduplicated = (incoming: RecipientInput[]): string => {
    const existingSet = new Set(recipients.map((r) => r.email.toLowerCase()));
    const added: RecipientInput[] = [];
    let duplicates = 0;
    let invalid = 0;
    let capped = 0;

    for (const item of incoming) {
      const email = item.email.trim().toLowerCase();
      if (!email) continue;
      if (!isValidEmail(email)) {
        invalid++;
        continue;
      }
      if (existingSet.has(email)) {
        duplicates++;
        continue;
      }
      if (recipients.length + added.length >= MAX_RECIPIENTS) {
        capped++;
        continue;
      }
      existingSet.add(email);
      added.push({ email, name: item.name.trim() });
    }

    if (added.length > 0) {
      setRecipients((prev) => [...prev, ...added]);
    }

    const parts: string[] = [];
    parts.push(`Added ${added.length} recipient${added.length === 1 ? '' : 's'}`);
    if (duplicates > 0) parts.push(`${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped`);
    if (invalid > 0) parts.push(`${invalid} invalid skipped`);
    if (capped > 0) parts.push(`${capped} omitted (100-recipient limit)`);
    return parts.join(' · ');
  };

  const handleAddSingleRecipient = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const notice = addRecipientsDeduplicated([{ email: manualEmail, name: manualName }]);
    setImportNotice(notice);
    if (isValidEmail(manualEmail)) {
      setManualEmail('');
      setManualName('');
    }
  };

  const handleBulkPaste = () => {
    if (!bulkText.trim()) return;
    const tokens = bulkText
      .split(/[\n,;]+/)
      .map((line) => line.trim())
      .filter(Boolean);
    const parsed: RecipientInput[] = tokens.map((token) => {
      const angleMatch = token.match(/^([^<]+)<([^>]+)>$/);
      if (angleMatch) {
        return { name: angleMatch[1].trim(), email: angleMatch[2].trim() };
      }
      return { email: token, name: '' };
    });
    const notice = addRecipientsDeduplicated(parsed);
    setImportNotice(notice);
    setBulkText('');
  };

  const handleSpreadsheetUpload = async (file: File) => {
    setErrorMsg(null);
    setImportNotice(null);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await apiFetch<{
        recipients: RecipientInput[];
        summary: {
          imported: number;
          duplicatesSkipped: number;
          invalidSkipped: number;
          limitTrimmed: number;
        };
      }>('/api/recipients/parse', {
        method: 'POST',
        body: formData,
        isFormData: true,
      });

      const notice = addRecipientsDeduplicated(res.recipients);
      const serverSkipped = res.summary.duplicatesSkipped + res.summary.invalidSkipped;
      setImportNotice(
        serverSkipped > 0
          ? `${notice} (${res.summary.duplicatesSkipped} file duplicates, ${res.summary.invalidSkipped} invalid rows)`
          : notice
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse CSV/Excel file.');
    }
  };

  const handleUploadAttachments = async (files: FileList | File[]) => {
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;
    setErrorMsg(null);

    const incomingBytes = fileArr.reduce((sum, f) => sum + f.size, 0);
    if (totalAttachmentBytes + incomingBytes > MAX_TOTAL_BYTES) {
      setErrorMsg(
        `Total attachments would exceed 18 MB (${formatBytes(
          totalAttachmentBytes + incomingBytes
        )}). Remove large files to stay within Gmail's 25 MB MIME limit.`
      );
      return;
    }

    for (const file of fileArr) {
      if (file.size > 10 * 1024 * 1024) {
        setErrorMsg(`File "${file.name}" exceeds the 10 MB per-file limit.`);
        return;
      }
    }

    setUploadingFiles(true);
    try {
      for (const file of fileArr) {
        const formData = new FormData();
        formData.append('files', file);
        const res = await apiFetch<{ attachments: AttachmentItem[] }>('/api/attachments/upload', {
          method: 'POST',
          body: formData,
          isFormData: true,
        });
        setAttachments((prev) => [...prev, ...res.attachments]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Attachment upload failed.';
      if (msg.includes('413') || /entity too large|payload too large/i.test(msg)) {
        setErrorMsg(
          'A file exceeded Vercel serverless upload limits (4 MB max per file; you can attach multiple files up to 18 MB total).'
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleRemoveAttachment = async (attId: string) => {
    try {
      await apiFetch(`/api/attachments/${attId}`, { method: 'DELETE' });
      setAttachments((prev) => prev.filter((a) => a.id !== attId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove attachment.');
    }
  };

  const handleOpenPreviewAttachment = async (item: AttachmentItem) => {
    try {
      const url = thumbUrls[item.id] || (await fetchAuthorizedObjectUrl(`/api/attachments/${item.id}/preview`));
      setPreviewAttachment({ item, url });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load attachment preview.');
    }
  };

  const saveCampaignRecord = async (targetStatus: 'draft' | 'scheduled' | 'sending'): Promise<Campaign> => {
    const scheduledIso =
      targetStatus === 'scheduled' && scheduledLocal ? new Date(scheduledLocal).toISOString() : null;

    const payload = {
      name: campaignName.trim() || subject.trim() || 'Untitled Campaign',
      sender_name: senderName.trim(),
      reply_to_email: replyToEmail.trim() || connectedEmail,
      subject: subject.trim(),
      body_html: bodyHtml,
      signature_html: signatureHtml,
      track_opens: trackOpens,
      track_clicks: trackClicks,
      include_unsubscribe: includeUnsubscribe,
      status: targetStatus,
      scheduled_at: scheduledIso,
      timezone,
      followup_enabled: followupEnabled,
      followup_delay_days: followupDays,
      followup_subject: followupSubject.trim() || `Re: ${subject.trim()}`,
      followup_body_html: followupBodyHtml,
      recipients,
      attachmentIds: attachments.map((a) => a.id),
    };

    if (editingCampaign) {
      const res = await apiFetch<{ campaign: Campaign }>(`/api/campaigns/${editingCampaign.id}`, {
        method: 'PUT',
        body: payload,
      });
      return res.campaign;
    }

    const res = await apiFetch<{ campaign: Campaign }>('/api/campaigns', {
      method: 'POST',
      body: payload,
    });
    return res.campaign;
  };

  const validateBeforeSave = (mode: 'draft' | 'scheduled' | 'sending'): string | null => {
    if (!subject.trim()) return 'Please enter an email subject.';
    if (!bodyHtml.trim() || bodyHtml === '<p><br></p>') return 'Please enter an email message.';
    if (recipients.length === 0) return 'Please add at least 1 recipient.';
    if (recipients.length > MAX_RECIPIENTS) return 'Maximum 100 recipients per campaign.';
    if (mode === 'scheduled') {
      if (!scheduledLocal) return 'Please choose a future date and time to schedule this campaign.';
      if (Date.parse(scheduledLocal) <= Date.now()) {
        return 'Scheduled date and time must be in the future.';
      }
    }
    return null;
  };

  const handleSaveDraftOrSchedule = async (mode: 'draft' | 'scheduled') => {
    setErrorMsg(null);
    const validationError = validateBeforeSave(mode);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setSaving(true);
    try {
      const saved = await saveCampaignRecord(mode);
      onSaved(saved.id, mode);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save campaign.');
    } finally {
      setSaving(false);
    }
  };

  const handleRequestSendNow = () => {
    setErrorMsg(null);
    const validationError = validateBeforeSave('sending');
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }
    if (!hasGmailToken) {
      onRequireGmailAuth();
      return;
    }
    setConfirmSendOpen(true);
  };

  const executeLiveSend = async () => {
    setConfirmSendOpen(false);
    setSaving(true);
    setErrorMsg(null);

    try {
      const campaign = await saveCampaignRecord('sending');
      setSendingProgress({
        campaignId: campaign.id,
        total: recipients.length,
        processedCount: 0,
        sentCount: 0,
        failedCount: 0,
        logs: [],
        done: false,
      });

      let done = false;
      let totalProcessed = 0;

      while (!done) {
        const step = await apiFetch<{
          processed: Array<{ email: string; status: string; error?: string }>;
          remaining: number;
          sentCount: number;
          failedCount: number;
          done: boolean;
        }>(`/api/campaigns/${campaign.id}/send-step`, {
          method: 'POST',
          body: { mode: 'initial' },
          requireGmailToken: true,
        });

        totalProcessed += step.processed.length;
        done = step.done;

        setSendingProgress((prev) =>
          prev
            ? {
                ...prev,
                processedCount: totalProcessed,
                sentCount: step.sentCount,
                failedCount: step.failedCount,
                logs: [...prev.logs, ...step.processed],
                done: step.done,
              }
            : null
        );
      }
    } catch (err) {
      setSendingProgress(null);
      setErrorMsg(err instanceof Error ? err.message : 'Sending encountered an error.');
    } finally {
      setSaving(false);
    }
  };

  const previewHtmlDocument = useMemo(() => {
    const sample = recipients[0] || { email: 'recipient@example.com', name: 'Alex Morgan' };
    const replaced = bodyHtml
      .replace(/\{\{\s*name\s*\}\}/gi, sample.name || 'Alex Morgan')
      .replace(/\{\{\s*email\s*\}\}/gi, sample.email);

    const sig = signatureHtml.trim()
      ? `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;">${signatureHtml}</div>`
      : '';
    const unsub = includeUnsubscribe
      ? `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
           You received this message from ${senderName || connectedEmail}.
           <a href="#unsubscribe" style="color:#2563eb;text-decoration:underline;">Unsubscribe here</a>.
         </div>`
      : '';

    return `<!doctype html><html><body style="margin:0;padding:20px;font-family:system-ui,sans-serif;color:#0f172a;line-height:1.6;">
      ${replaced}${sig}${unsub}
    </body></html>`;
  }, [bodyHtml, signatureHtml, includeUnsubscribe, senderName, connectedEmail, recipients]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            {editingCampaign ? `Edit Campaign: ${editingCampaign.name}` : 'Compose Bulk Campaign'}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Send individualized emails to up to 100 recipients with attachments, tracking, scheduling, and follow-ups.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {editingCampaign && (
            <button
              type="button"
              onClick={onCancelEdit}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Cancel Edit
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowEmailPreview((prev) => !prev)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Eye className="h-4 w-4" />
            {showEmailPreview ? 'Hide Preview' : 'Preview Email'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 break-words">
          <p>{errorMsg}</p>
          {errorMsg.includes('console.developers.google.com') && (
            <a
              href="https://console.developers.google.com/apis/api/gmail.googleapis.com/overview?project=311830222389"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-block font-semibold text-red-800 underline"
            >
              Open Google Cloud Console to Enable Gmail API
            </a>
          )}
        </div>
      )}

      {showEmailPreview && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
            <div>
              <div className="text-xs font-medium text-slate-500">Email Preview (Sandboxed)</div>
              <div className="mt-1 text-base font-semibold text-slate-900">
                {subject || '(No Subject)'}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">
                From: {senderName ? `${senderName} <${connectedEmail}>` : connectedEmail} · To:{' '}
                {recipients[0]?.email || 'recipient@example.com'} (individual delivery)
              </div>
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {attachments.length} attachment{attachments.length === 1 ? '' : 's'}
            </div>
          </div>
          <iframe
            title="Email Preview"
            sandbox=""
            srcDoc={previewHtmlDocument}
            className="mt-4 h-72 w-full rounded-lg border border-slate-200 bg-white"
          />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left 7 columns: Message & Attachments */}
        <div className="space-y-6 xl:col-span-7">
          {/* Sender & Content */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">01. Email Content</h3>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Campaign Name</label>
                <input
                  type="text"
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value)}
                  placeholder="e.g. December Client Update"
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Custom Sender Name</label>
                <input
                  type="text"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  placeholder="e.g. Ali Siddique · SmartMail"
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Subject Line</label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Enter subject (supports {{name}} personalization)"
                className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700">
                Rich HTML Message
              </label>
              <RichTextEditor value={bodyHtml} onChange={setBodyHtml} />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700">
                Email Signature (Optional)
              </label>
              <RichTextEditor
                value={signatureHtml}
                onChange={setSignatureHtml}
                placeholder="Add your signature (name, role, phone, website)..."
                minHeightClass="min-h-[96px]"
              />
            </div>
          </div>

          {/* Drag-and-Drop Attachments */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">02. Photos &amp; Document Attachments</h3>
                <p className="text-xs text-slate-500">
                  Supports JPG, PNG, GIF, WEBP, PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, CSV, TXT (max 10 MB/file, 18 MB total)
                </p>
              </div>
              <span className="font-mono text-xs text-slate-600 tabular-nums">
                {formatBytes(totalAttachmentBytes)} / 18 MB
              </span>
            </div>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFiles(true);
              }}
              onDragLeave={() => setIsDraggingFiles(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFiles(false);
                if (e.dataTransfer.files) {
                  void handleUploadAttachments(e.dataTransfer.files);
                }
              }}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                isDraggingFiles
                  ? 'border-blue-500 bg-blue-50/60'
                  : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
              }`}
            >
              <Upload className="h-6 w-6 text-slate-400" />
              <span className="mt-2 text-sm font-medium text-slate-700">
                {uploadingFiles ? 'Uploading files...' : 'Drag and drop files here, or click to browse'}
              </span>
              <span className="mt-1 text-xs text-slate-500">
                Multiple photos, PDFs, Word documents, and Excel spreadsheets supported
              </span>
              <input
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    void handleUploadAttachments(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </label>

            {attachments.length > 0 && (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {attachments.map((att) => {
                  const isImage = att.mime_type.startsWith('image/');
                  const isExcel = att.original_name.match(/\.xlsx?$/i);
                  return (
                    <div key={att.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="flex min-w-0 items-center gap-3">
                        {isImage && thumbUrls[att.id] ? (
                          <img
                            src={thumbUrls[att.id]}
                            alt={att.original_name}
                            referrerPolicy="no-referrer"
                            className="h-10 w-10 shrink-0 rounded-md border border-slate-200 object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500">
                            {isImage ? (
                              <ImageIcon className="h-5 w-5" />
                            ) : isExcel ? (
                              <FileSpreadsheet className="h-5 w-5" />
                            ) : (
                              <FileText className="h-5 w-5" />
                            )}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-900">
                            {att.original_name}
                          </div>
                          <div className="font-mono text-xs text-slate-500 tabular-nums">
                            {formatBytes(att.size_bytes)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {(isImage || att.mime_type === 'application/pdf') && (
                          <button
                            type="button"
                            onClick={() => void handleOpenPreviewAttachment(att)}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Preview
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.original_name}`}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right 5 columns: Recipients, Tracking, Schedule & Follow-Up */}
        <div className="space-y-6 xl:col-span-5">
          {/* Recipients Section */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">03. Recipients</h3>
                <p className="text-xs text-slate-500">
                  Sent individually so recipients never see each other&apos;s address
                </p>
              </div>
              <span
                className={`font-mono text-sm font-semibold tabular-nums ${
                  recipients.length >= MAX_RECIPIENTS ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {recipients.length} / {MAX_RECIPIENTS}
              </span>
            </div>

            {/* Excel / CSV import */}
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100">
              <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
              Import from Excel (.xlsx / .xls) or CSV
              <input
                type="file"
                accept=".csv,.xls,.xlsx"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleSpreadsheetUpload(file);
                    e.target.value = '';
                  }
                }}
              />
            </label>

            {/* Manual Single Add */}
            <form onSubmit={handleAddSingleRecipient} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
                placeholder="recipient@example.com"
                required
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none sm:col-span-6"
              />
              <input
                type="text"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="Name (optional)"
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none sm:col-span-4"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 sm:col-span-2 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </form>

            {/* Bulk Paste */}
            <div className="space-y-2">
              <textarea
                rows={2}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder="Or paste comma/newline emails (e.g. john@acme.com, Sarah <sarah@acme.com>)"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
              {bulkText.trim() && (
                <button
                  type="button"
                  onClick={handleBulkPaste}
                  className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Parse &amp; Deduplicate Pasted Emails
                </button>
              )}
            </div>

            {importNotice && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                {importNotice}
              </div>
            )}

            {/* Recipient List */}
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
              {recipients.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-center">
                  <Users className="h-5 w-5 text-slate-300" />
                  <p className="mt-2 text-xs text-slate-500">No recipients added yet</p>
                </div>
              ) : (
                recipients.map((r, idx) => (
                  <div key={`${r.email}-${idx}`} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    {editingIndex === idx ? (
                      <div className="flex flex-1 items-center gap-1.5">
                        <input
                          type="email"
                          value={editingDraftEmail}
                          onChange={(e) => setEditingDraftEmail(e.target.value)}
                          className="w-1/2 rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          value={editingDraftName}
                          onChange={(e) => setEditingDraftName(e.target.value)}
                          placeholder="Name"
                          className="w-1/3 rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const clean = editingDraftEmail.trim().toLowerCase();
                            if (!isValidEmail(clean)) return;
                            const duplicateExists = recipients.some(
                              (other, oIdx) => oIdx !== idx && other.email === clean
                            );
                            if (duplicateExists) {
                              setImportNotice('Duplicate email prevented during edit.');
                              return;
                            }
                            setRecipients((prev) =>
                              prev.map((item, oIdx) =>
                                oIdx === idx
                                  ? { email: clean, name: editingDraftName.trim() }
                                  : item
                              )
                            );
                            setEditingIndex(null);
                          }}
                          className="rounded bg-blue-600 px-2 py-1 text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <span className="font-mono text-slate-900">{r.email}</span>
                          {r.name && <span className="ml-2 text-slate-500">· {r.name}</span>}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingIndex(idx);
                              setEditingDraftEmail(r.email);
                              setEditingDraftName(r.name);
                            }}
                            aria-label={`Edit ${r.email}`}
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setRecipients((prev) => prev.filter((_, oIdx) => oIdx !== idx))
                            }
                            aria-label={`Remove ${r.email}`}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Tracking, Scheduling & Automatic Follow-Up */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <h3 className="text-base font-semibold text-slate-900">04. Delivery, Tracking &amp; Follow-Ups</h3>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={trackOpens}
                  onChange={(e) => setTrackOpens(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="font-medium text-slate-800">Track email opens</strong>
                  <span className="block text-slate-500">
                    Embeds a unique tracking pixel per recipient (estimates only; clients may block/preload images).
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={trackClicks}
                  onChange={(e) => setTrackClicks(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="font-medium text-slate-800">Track link clicks</strong>
                  <span className="block text-slate-500">
                    Routes HTTP/HTTPS links through signed redirect URLs per recipient.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeUnsubscribe}
                  onChange={(e) => setIncludeUnsubscribe(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="font-medium text-slate-800">Include one-click unsubscribe link</strong>
                  <span className="block text-slate-500">
                    Recommended for compliance; automatically suppresses opted-out recipients.
                  </span>
                </span>
              </label>
            </div>

            {/* Schedule Toggle */}
            <div className="border-t border-slate-200 pt-4 space-y-3">
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setSendMode('now')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    sendMode === 'now'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Send Immediately
                </button>
                <button
                  type="button"
                  onClick={() => setSendMode('schedule')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    sendMode === 'schedule'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Schedule Later
                </button>
              </div>

              {sendMode === 'schedule' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduledLocal}
                      onChange={(e) => setScheduledLocal(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Local Timezone</label>
                    <input
                      type="text"
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Automatic Follow-up */}
            <div className="border-t border-slate-200 pt-4 space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs font-semibold text-slate-800">
                  Automatic Follow-Up Email
                </span>
                <input
                  type="checkbox"
                  checked={followupEnabled}
                  onChange={(e) => setFollowupEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
              </label>

              {followupEnabled && (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div>
                    <span className="block text-xs font-medium text-slate-700">Send follow-up after</span>
                    <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                      {([1, 2, 3, 7] as const).map((day) => (
                        <button
                          key={day}
                          type="button"
                          onClick={() => setFollowupDays(day)}
                          className={`rounded-md border px-2 py-1.5 text-xs font-medium whitespace-nowrap ${
                            followupDays === day
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {day} Day{day === 1 ? '' : 's'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Follow-up Subject</label>
                    <input
                      type="text"
                      value={followupSubject}
                      onChange={(e) => setFollowupSubject(e.target.value)}
                      placeholder={`Re: ${subject || 'Your email'}`}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Follow-up Message (HTML)
                    </label>
                    <textarea
                      rows={3}
                      value={followupBodyHtml}
                      onChange={(e) => setFollowupBodyHtml(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Automatically skips recipients who unsubscribed or bounced.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveDraftOrSchedule('draft')}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
              >
                Save Draft
              </button>

              {sendMode === 'schedule' ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDraftOrSchedule('scheduled')}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <CalendarClock className="h-4 w-4" />
                  Schedule Campaign
                </button>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleRequestSendNow}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <Send className="h-4 w-4" />
                  Send via Gmail ({recipients.length})
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Confirmation Dialog before sending via Gmail */}
      <ConfirmModal
        open={confirmSendOpen}
        title="Send Bulk Email via Gmail?"
        description={`You are about to send "${subject}" to ${recipients.length} individual recipient${
          recipients.length === 1 ? '' : 's'
        } using your connected Gmail account (${connectedEmail}).`}
        details={[
          `Sender: ${senderName ? `${senderName} <${connectedEmail}>` : connectedEmail}`,
          `Recipients: ${recipients.length} (each receives an isolated email; addresses are never shared)`,
          `Attachments: ${attachments.length} file${attachments.length === 1 ? '' : 's'} (${formatBytes(
            totalAttachmentBytes
          )})`,
          followupEnabled
            ? `Automatic follow-up scheduled after ${followupDays} day(s)`
            : 'No automatic follow-up configured',
        ]}
        confirmLabel="Confirm & Send Now"
        cancelLabel="Cancel"
        onConfirm={() => void executeLiveSend()}
        onCancel={() => setConfirmSendOpen(false)}
      />

      {/* Live Sending Progress Modal */}
      {sendingProgress && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">
                {sendingProgress.done ? 'Campaign Sending Complete' : 'Sending Emails via Gmail...'}
              </h3>
              {sendingProgress.done && (
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              )}
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between text-xs text-slate-600 tabular-nums">
                <span>
                  Progress: {sendingProgress.processedCount} / {sendingProgress.total}
                </span>
                <span>
                  Sent: {sendingProgress.sentCount} · Failed: {sendingProgress.failedCount}
                </span>
              </div>
              <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all"
                  style={{
                    width: `${
                      sendingProgress.total > 0
                        ? Math.round((sendingProgress.processedCount / sendingProgress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>

            <div className="mt-4 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200">
              {sendingProgress.logs.map((log, i) => (
                <div key={i} className="flex items-center justify-between px-3 py-2 text-xs">
                  <span className="font-mono text-slate-800">{log.email}</span>
                  <span
                    className={
                      log.status === 'sent'
                        ? 'font-medium text-emerald-700'
                        : log.status === 'unsubscribed'
                          ? 'font-medium text-amber-700'
                          : 'font-medium text-red-600'
                    }
                  >
                    {log.status === 'sent'
                      ? 'Accepted by Gmail'
                      : log.status === 'unsubscribed'
                        ? 'Skipped (Unsubscribed)'
                        : `Failed: ${log.error || 'Error'}`}
                  </span>
                </div>
              ))}
            </div>

            {sendingProgress.done && (
              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const id = sendingProgress.campaignId;
                    setSendingProgress(null);
                    onSaved(id, 'sent');
                  }}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  View Tracking Analytics
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Attachment File Preview Modal */}
      {previewAttachment && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Paperclip className="h-4 w-4 text-slate-500" />
                {previewAttachment.item.original_name}
              </div>
              <button
                type="button"
                onClick={() => setPreviewAttachment(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 flex max-h-[70vh] items-center justify-center overflow-auto">
              {previewAttachment.item.mime_type.startsWith('image/') ? (
                <img
                  src={previewAttachment.url}
                  alt={previewAttachment.item.original_name}
                  referrerPolicy="no-referrer"
                  className="max-h-[65vh] rounded-lg object-contain"
                />
              ) : (
                <iframe
                  title={previewAttachment.item.original_name}
                  src={previewAttachment.url}
                  className="h-[65vh] w-full rounded-lg border border-slate-200"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
