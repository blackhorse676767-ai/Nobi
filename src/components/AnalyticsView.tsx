import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  MailCheck,
  MousePointerClick,
  RefreshCw,
  Search,
  Send,
  StopCircle,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch } from '../lib/api';
import type { Campaign, RecipientRecord, TrackingEventRecord } from '../types/smartmail';
import { ConfirmModal } from './ConfirmModal';

interface AnalyticsViewProps {
  campaigns: Campaign[];
  selectedCampaignId: string | null;
  hasGmailToken: boolean;
  onSelectCampaign: (id: string) => void;
  onRequireGmailAuth: () => void;
  onRefreshAll: () => void;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  campaigns,
  selectedCampaignId,
  hasGmailToken,
  onSelectCampaign,
  onRequireGmailAuth,
  onRefreshAll,
}) => {
  const [detail, setDetail] = useState<{
    campaign: Campaign;
    recipients: RecipientRecord[];
    events: TrackingEventRecord[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncingBounces, setSyncingBounces] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [trackingStatus, setTrackingStatus] = useState<{
    effectiveBaseUrl: string;
    isPrivateDevPreview: boolean;
  } | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'stop-followup'; campaignId: string }
    | { type: 'send-followup-now'; campaignId: string }
    | null
  >(null);

  const activeId = selectedCampaignId || campaigns[0]?.id || null;

  useEffect(() => {
    apiFetch<{ effectiveBaseUrl: string; isPrivateDevPreview: boolean }>('/api/tracking-status')
      .then(setTrackingStatus)
      .catch(() => {});
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await apiFetch<{
        campaign: Campaign;
        recipients: RecipientRecord[];
        events: TrackingEventRecord[];
      }>(`/api/campaigns/${id}`);
      setDetail(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load tracking analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeId) {
      void loadDetail(activeId);
    } else {
      setDetail(null);
    }
  }, [activeId, loadDetail]);

  const handleSyncBounces = async () => {
    if (!activeId) return;
    if (!hasGmailToken) {
      onRequireGmailAuth();
      return;
    }
    setSyncingBounces(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ bouncesDetected: number }>(
        `/api/campaigns/${activeId}/sync-bounces`,
        {
          method: 'POST',
          requireGmailToken: true,
        }
      );
      setNotice(
        res.bouncesDetected > 0
          ? `Detected ${res.bouncesDetected} bounce notification${
              res.bouncesDetected === 1 ? '' : 's'
            } in Gmail and updated recipient statuses.`
          : 'Scanned Gmail inbox: no new bounce notifications found for this campaign.'
      );
      await loadDetail(activeId);
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to scan Gmail bounces.');
    } finally {
      setSyncingBounces(false);
    }
  };

  const handleExportCampaign = async () => {
    if (!detail) return;
    const safeName =
      detail.campaign.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'campaign';
    await apiDownloadBlob(`/api/campaigns/${detail.campaign.id}/export`, `smartmail-${safeName}.xlsx`);
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    const targetId = confirmAction.campaignId;
    setErrorMsg(null);
    try {
      if (confirmAction.type === 'stop-followup') {
        await apiFetch(`/api/campaigns/${targetId}/stop-followup`, { method: 'POST' });
        setNotice('Automatic follow-ups stopped for this campaign.');
      } else if (confirmAction.type === 'send-followup-now') {
        if (!hasGmailToken) {
          setConfirmAction(null);
          onRequireGmailAuth();
          return;
        }
        let done = false;
        let sentFollowups = 0;
        while (!done) {
          const step = await apiFetch<{
            processed: Array<{ status: string }>;
            done: boolean;
          }>(`/api/campaigns/${targetId}/send-step`, {
            method: 'POST',
            body: { mode: 'followup' },
            requireGmailToken: true,
          });
          sentFollowups += step.processed.filter((p) => p.status === 'followup_sent').length;
          done = step.done;
        }
        setNotice(`Sent ${sentFollowups} follow-up email${sentFollowups === 1 ? '' : 's'} via Gmail.`);
      }
      setConfirmAction(null);
      await loadDetail(targetId);
      onRefreshAll();
    } catch (err) {
      setConfirmAction(null);
      setErrorMsg(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const filteredRecipients = useMemo(() => {
    if (!detail) return [];
    const q = search.trim().toLowerCase();
    return detail.recipients.filter((r) => {
      if (
        q &&
        !r.email.toLowerCase().includes(q) &&
        !r.name.toLowerCase().includes(q) &&
        !r.tracking_id.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (statusFilter === 'opened') return r.open_count > 0;
      if (statusFilter === 'unopened') return r.status === 'sent' && r.open_count === 0;
      if (statusFilter === 'clicked') return r.click_count > 0;
      if (statusFilter === 'bounced') return r.status === 'bounced';
      if (statusFilter === 'failed') return r.status === 'failed';
      if (statusFilter === 'unsubscribed') return r.status === 'unsubscribed';
      return true;
    });
  }, [detail, search, statusFilter]);

  if (campaigns.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <h3 className="text-base font-semibold text-slate-900">No Campaign Analytics Yet</h3>
        <p className="mt-1 text-sm text-slate-500">
          Create and send a campaign first to view recipient-wise opens, link clicks, and bounce tracking.
        </p>
      </div>
    );
  }

  const c = detail?.campaign;
  const recipients = detail?.recipients || [];
  const sentOk = recipients.filter((r) => r.status === 'sent').length;
  const openedUnique = recipients.filter((r) => r.open_count > 0).length;
  const totalOpens = recipients.reduce((s, r) => s + r.open_count, 0);
  const clickedUnique = recipients.filter((r) => r.click_count > 0).length;
  const totalClicks = recipients.reduce((s, r) => s + r.click_count, 0);
  const bounced = recipients.filter((r) => r.status === 'bounced').length;
  const failed = recipients.filter((r) => r.status === 'failed').length;
  const unsubscribed = recipients.filter((r) => r.status === 'unsubscribed').length;

  return (
    <div className="space-y-6">
      {/* Header & Campaign Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Mailtrack-Style Email Tracking</h2>
          <p className="mt-1 text-sm text-slate-500">
            Recipient-level opens, timestamps, link clicks, bounce status, and follow-up progress.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={activeId || ''}
            onChange={(e) => onSelectCampaign(e.target.value)}
            aria-label="Select campaign"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
          >
            {campaigns.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.status})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={loading || !activeId}
            onClick={() => activeId && void loadDetail(activeId)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            disabled={syncingBounces || !activeId}
            onClick={() => void handleSyncBounces()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${syncingBounces ? 'animate-spin' : ''}`} />
            Sync Gmail Bounces
          </button>

          <button
            type="button"
            disabled={!detail}
            onClick={() => void handleExportCampaign()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            Export Excel
          </button>
        </div>
      </div>

      {trackingStatus?.isPrivateDevPreview && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs leading-relaxed text-amber-900">
          <strong className="font-semibold">Why Opens &amp; Clicks Show 0 in Private Dev Preview:</strong>{' '}
          Your current tracking URL (<code>{trackingStatus.effectiveBaseUrl}</code>) is behind AI
          Studio&apos;s private developer login gate, so Gmail&apos;s image proxy and external
          recipients are redirected to a sign-in page when loading the tracking pixel. To record live
          opens and clicks from Gmail, deploy/share the app to a public URL or set a public{' '}
          <strong>Tracking Base URL</strong> in <strong>Settings</strong>.
        </div>
      )}

      {/* Transparency & Accuracy Notice */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 text-xs leading-relaxed text-slate-600">
        <strong className="font-semibold text-slate-900">Tracking Accuracy Disclosure:</strong> Open
        tracking relies on a 1×1 tracking pixel and click tracking uses signed redirect URLs. Because
        Gmail, Apple Mail Privacy Protection, Outlook, and corporate email gateways may block images
        or preload pixels automatically, open counts are approximations rather than guaranteed proof
        of reading. &ldquo;Accepted by Gmail&rdquo; confirms Gmail accepted the outbound message; use
        &ldquo;Sync Gmail Bounces&rdquo; to check your mailbox for delivery failure notifications.
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {loading && !detail ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : (
        c && (
          <>
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Accepted by Gmail</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                  {sentOk}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">of {recipients.length}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Unique Opened</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-blue-700">
                  {openedUnique}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">{totalOpens} total opens</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Link Clicks</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                  {totalClicks}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {clickedUnique} recipient{clickedUnique === 1 ? '' : 's'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Bounced</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700">
                  {bounced}
                </div>
                <div className="text-[11px] text-slate-500">DSN notifications</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Failed</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-600">
                  {failed}
                </div>
                <div className="text-[11px] text-slate-500">API errors</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">Unsubscribed</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-700">
                  {unsubscribed}
                </div>
                <div className="text-[11px] text-slate-500">Suppressed</div>
              </div>
            </div>

            {/* Follow-up Status Banner if enabled */}
            {c.followup_enabled === 1 && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
                <div className="text-sm">
                  <span className="font-semibold text-slate-900">Automatic Follow-Up: </span>
                  <span className="text-slate-600">
                    {c.followup_status === 'scheduled' && c.followup_scheduled_at
                      ? `Scheduled after ${c.followup_delay_days} day(s) for ${new Date(
                          c.followup_scheduled_at
                        ).toLocaleString()}`
                      : c.followup_status === 'completed'
                        ? 'Completed for all eligible recipients'
                        : c.followup_status === 'stopped'
                          ? 'Stopped by user'
                          : `Configured (${c.followup_delay_days} day delay after initial send)`}
                  </span>
                </div>
                {c.followup_status === 'scheduled' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmAction({ type: 'send-followup-now', campaignId: c.id })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send Follow-Up Now
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ type: 'stop-followup', campaignId: c.id })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                    >
                      <StopCircle className="h-3.5 w-3.5" />
                      Stop Follow-Up
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Recipient-wise Table */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search recipient email, name, or tracking ID..."
                    className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {[
                    { key: 'all', label: 'All' },
                    { key: 'opened', label: 'Opened' },
                    { key: 'unopened', label: 'Unopened' },
                    { key: 'clicked', label: 'Clicked' },
                    { key: 'bounced', label: 'Bounced' },
                    { key: 'failed', label: 'Failed' },
                    { key: 'unsubscribed', label: 'Unsubscribed' },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setStatusFilter(tab.key)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                        statusFilter === tab.key
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                      <th className="px-6 py-3">Recipient</th>
                      <th className="px-4 py-3">Tracking ID</th>
                      <th className="px-4 py-3">Delivery Status</th>
                      <th className="px-4 py-3 text-right">Opens</th>
                      <th className="px-4 py-3">First Opened</th>
                      <th className="px-4 py-3">Last Opened</th>
                      <th className="px-4 py-3 text-right">Clicks</th>
                      <th className="px-6 py-3">Follow-Up</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecipients.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                          No recipients match the current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredRecipients.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/70">
                          <td className="px-6 py-3">
                            <div className="font-mono text-slate-900">{r.email}</div>
                            {r.name && <div className="text-[11px] text-slate-500">{r.name}</div>}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                            {r.tracking_id.slice(0, 12)}
                          </td>
                          <td className="px-4 py-3">
                            {r.status === 'sent' && (
                              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Accepted by Gmail
                              </span>
                            )}
                            {r.status === 'pending' && (
                              <span className="text-slate-500">Pending</span>
                            )}
                            {r.status === 'bounced' && (
                              <div>
                                <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  Bounced
                                </span>
                                {r.error_message && (
                                  <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-slate-500" title={r.error_message}>
                                    {r.error_message}
                                  </div>
                                )}
                              </div>
                            )}
                            {r.status === 'failed' && (
                              <div>
                                <span className="inline-flex items-center gap-1 font-medium text-red-600">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  Failed
                                </span>
                                {r.error_message && (
                                  <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-red-500" title={r.error_message}>
                                    {r.error_message}
                                  </div>
                                )}
                              </div>
                            )}
                            {r.status === 'unsubscribed' && (
                              <span className="font-medium text-slate-600">Unsubscribed</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                            {r.open_count > 0 ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                                <MailCheck className="h-3.5 w-3.5" />
                                {r.open_count}
                              </span>
                            ) : (
                              '0'
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-slate-600">
                            {r.first_opened_at ? new Date(r.first_opened_at).toLocaleString() : '—'}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-slate-600">
                            {r.last_opened_at ? new Date(r.last_opened_at).toLocaleString() : '—'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                            {r.click_count > 0 ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                                <MousePointerClick className="h-3.5 w-3.5" />
                                {r.click_count}
                              </span>
                            ) : (
                              '0'
                            )}
                          </td>
                          <td className="px-6 py-3 text-[11px] text-slate-600">
                            {r.followup_sent === 1
                              ? `Sent ${r.followup_sent_at ? new Date(r.followup_sent_at).toLocaleDateString() : ''}`
                              : r.followup_sent === -1
                                ? 'Failed'
                                : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Event Log */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-6 py-4">
                <h3 className="text-base font-semibold text-slate-900">Activity Event Log</h3>
                <p className="text-xs text-slate-500">Chronological record of sends, opens, clicks, bounces, and unsubscribes</p>
              </div>
              {detail?.events.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No events recorded yet for this campaign.
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {detail?.events.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-6 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold capitalize text-slate-900">
                          {ev.event_type.replace('_', ' ')}
                        </span>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="font-mono text-slate-700">{ev.recipient_email}</span>
                        {ev.target_url && (
                          <>
                            <span className="text-slate-400" aria-hidden="true">·</span>
                            <span className="max-w-md truncate text-blue-600" title={ev.target_url}>
                              {ev.target_url}
                            </span>
                          </>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {new Date(ev.created_at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )
      )}

      <ConfirmModal
        open={Boolean(confirmAction)}
        title={
          confirmAction?.type === 'stop-followup'
            ? 'Stop Automatic Follow-Up?'
            : 'Send Follow-Up Emails Now?'
        }
        description={
          confirmAction?.type === 'stop-followup'
            ? 'Recipients who have not received the follow-up yet will no longer receive it.'
            : 'This will immediately send the follow-up message via Gmail to eligible recipients (skipping unsubscribed and bounced addresses).'
        }
        confirmLabel={confirmAction?.type === 'stop-followup' ? 'Stop Follow-Up' : 'Send Follow-Up'}
        tone={confirmAction?.type === 'stop-followup' ? 'danger' : 'primary'}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
