import React, { useEffect, useState } from 'react';
import { Check, LogOut, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UnsubscribeEntry, UserSettings } from '../types/smartmail';
import { RichTextEditor } from './RichTextEditor';

interface SettingsViewProps {
  connectedEmail: string;
  hasGmailToken: boolean;
  settings: UserSettings | null;
  onSwitchGmail: (hint?: string) => void;
  onDisconnectGmail: () => void;
  onSettingsUpdated: (settings: UserSettings) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  connectedEmail,
  hasGmailToken,
  settings,
  onSwitchGmail,
  onDisconnectGmail,
  onSettingsUpdated,
}) => {
  const [senderName, setSenderName] = useState('');
  const [signature, setSignature] = useState('');
  const [trackOpens, setTrackOpens] = useState(true);
  const [trackClicks, setTrackClicks] = useState(true);
  const [includeUnsubscribe, setIncludeUnsubscribe] = useState(true);
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  );
  const [trackingBaseUrl, setTrackingBaseUrl] = useState('');
  const [accountHint, setAccountHint] = useState('');

  const [unsubscribes, setUnsubscribes] = useState<UnsubscribeEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setSenderName(settings.default_sender_name || '');
      setSignature(settings.default_signature || '');
      setTrackOpens(settings.tracking_opens_enabled === 1);
      setTrackClicks(settings.tracking_clicks_enabled === 1);
      setIncludeUnsubscribe(settings.include_unsubscribe_link === 1);
      setTimezone(
        settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      );
      setTrackingBaseUrl(settings.tracking_base_url || '');
    }
  }, [settings]);

  useEffect(() => {
    apiFetch<{ unsubscribes: UnsubscribeEntry[] }>('/api/unsubscribes')
      .then((res) => setUnsubscribes(res.unsubscribes))
      .catch(() => {});
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ settings: UserSettings }>('/api/settings', {
        method: 'PUT',
        body: {
          default_sender_name: senderName,
          default_signature: signature,
          tracking_opens_enabled: trackOpens,
          tracking_clicks_enabled: trackClicks,
          include_unsubscribe_link: includeUnsubscribe,
          timezone,
          tracking_base_url: trackingBaseUrl,
        },
      });
      onSettingsUpdated(res.settings);
      setSavedNotice(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveUnsubscribe = async (id: string) => {
    try {
      await apiFetch(`/api/unsubscribes/${id}`, { method: 'DELETE' });
      setUnsubscribes((prev) => prev.filter((u) => u.id !== id));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove entry.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">Settings &amp; Gmail Integration</h2>
        <p className="mt-1 text-sm text-slate-500">
          Manage your connected Gmail account, default sender signature, unsubscribe list, and free-tier compliance.
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {/* Gmail Account Connection Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Connected Gmail Account</h3>
            <p className="mt-1 text-sm text-slate-600">
              Signed in as <span className="font-mono font-medium text-slate-900">{connectedEmail}</span>
              {' · '}
              <span className={hasGmailToken ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {hasGmailToken
                  ? 'Gmail sending & bounce sync active'
                  : 'Gmail token expired (reconnect to send)'}
              </span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Free SmartMail uses Google OAuth 2.0 and never asks for or stores your Gmail password.
              Access tokens remain in browser memory only.
            </p>
          </div>

          <button
            type="button"
            onClick={onDisconnectGmail}
            className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
          >
            <LogOut className="h-4 w-4" />
            Disconnect Gmail
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4">
          <input
            type="email"
            value={accountHint}
            onChange={(e) => setAccountHint(e.target.value)}
            placeholder="Optional Gmail hint (e.g. yxman89990@gmail.com)"
            className="min-w-[260px] flex-1 max-w-sm rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => onSwitchGmail(accountHint)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Switch or Reconnect Gmail Account
          </button>
        </div>
      </div>

      {/* Default Preferences Form */}
      <form onSubmit={handleSave} className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">Default Composer Preferences</h3>
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5" />
              Settings saved
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">Default Sender Name</label>
            <input
              type="text"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              placeholder="e.g. Ali Siddique"
              className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Default Timezone</label>
            <input
              type="text"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700">
            Public Tracking Base URL (Optional Override)
          </label>
          <input
            type="url"
            value={trackingBaseUrl}
            onChange={(e) => setTrackingBaseUrl(e.target.value)}
            placeholder="https://your-public-app-url.example.com"
            className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Required if sending from an authenticated private preview (such as <code>ais-dev-*</code>),
            because Gmail&apos;s image proxy can only fetch tracking pixels from a publicly reachable HTTPS URL.
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-700">
            Default Email Signature
          </label>
          <RichTextEditor
            value={signature}
            onChange={setSignature}
            placeholder="Your default signature appended to outgoing campaigns..."
            minHeightClass="min-h-[110px]"
          />
        </div>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={trackOpens}
              onChange={(e) => setTrackOpens(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span className="text-slate-700">Enable open tracking pixel by default</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={trackClicks}
              onChange={(e) => setTrackClicks(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span className="text-slate-700">Enable redirect-based click tracking by default</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeUnsubscribe}
              onChange={(e) => setIncludeUnsubscribe(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span className="text-slate-700">Include one-click unsubscribe link by default</span>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save Preferences'}
          </button>
        </div>
      </form>

      {/* Unsubscribe Suppression List */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            Unsubscribed Recipients ({unsubscribes.length})
          </h3>
          <p className="text-xs text-slate-500">
            Addresses here are automatically skipped during bulk sends and automatic follow-ups.
          </p>
        </div>
        {unsubscribes.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No recipients have unsubscribed.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {unsubscribes.map((u) => (
              <div key={u.id} className="flex items-center justify-between px-6 py-3 text-xs">
                <div>
                  <span className="font-mono text-slate-900">{u.email}</span>
                  <span className="ml-2 text-slate-500">
                    · {new Date(u.created_at).toLocaleString()}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRemoveUnsubscribe(u.id)}
                  title="Remove from suppression list"
                  className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Free-Tier Limits & Security Transparency */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3 text-xs leading-relaxed text-slate-600">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          100% Free Architecture, Limits &amp; Compliance
        </div>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>100% Free Stack:</strong> Built with React, Node.js, Express, SQLite, SheetJS,
            and the official Gmail API—zero paid email gateways or premium tracking subscriptions.
          </li>
          <li>
            <strong>Gmail Free-Tier Sending Limits:</strong> Standard free <code>@gmail.com</code>{' '}
            accounts allow up to ~500 recipients per rolling 24-hour window (Google Workspace allows
            ~2,000/day). Free SmartMail limits each campaign to 100 unique recipients and sends
            individually to protect recipient privacy.
          </li>
          <li>
            <strong>Attachment Limits:</strong> Up to 10 MB per file and 18 MB total per campaign
            (preserving headroom below Gmail&apos;s 25 MB encoded MIME message limit).
          </li>
          <li>
            <strong>Anti-Spam &amp; Tracking Disclosure:</strong> Always send only to opted-in
            contacts, retain the one-click unsubscribe footer for marketing campaigns, and note that
            pixel open rates are directional estimates rather than guaranteed read receipts.
          </li>
        </ul>
      </div>
    </div>
  );
};
