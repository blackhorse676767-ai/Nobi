import React, { useMemo, useState } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Pause,
  Pencil,
  Play,
  Send,
  StopCircle,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { Campaign } from '../types/smartmail';
import { ConfirmModal } from './ConfirmModal';

interface SchedulerViewProps {
  campaigns: Campaign[];
  hasGmailToken: boolean;
  onEditCampaign: (campaign: Campaign) => void;
  onRequireGmailAuth: () => void;
  onRefreshAll: () => void;
}

export const SchedulerView: React.FC<SchedulerViewProps> = ({
  campaigns,
  hasGmailToken,
  onEditCampaign,
  onRequireGmailAuth,
  onRefreshAll,
}) => {
  const [cursorDate, setCursorDate] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    action: 'cancel' | 'stop-followup' | 'send-now';
    campaign: Campaign;
  } | null>(null);

  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const scheduledItems = useMemo(() => {
    return campaigns.filter(
      (c) =>
        c.status === 'scheduled' ||
        c.status === 'paused' ||
        c.followup_status === 'scheduled'
    );
  }, [campaigns]);

  // Build calendar grid for current month
  const calendarDays = useMemo(() => {
    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells: Array<{ day: number | null; dateKey: string }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ day: null, dateKey: `empty-${i}` });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(month + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      cells.push({ day: d, dateKey: `${year}-${mm}-${dd}` });
    }
    return cells;
  }, [cursorDate]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, Array<{ label: string; type: 'campaign' | 'followup'; campaign: Campaign }>>();
    const toLocalDateKey = (iso: string) => {
      const d = new Date(iso);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    for (const c of campaigns) {
      if (c.scheduled_at && ['scheduled', 'paused'].includes(c.status)) {
        const key = toLocalDateKey(c.scheduled_at);
        const list = map.get(key) || [];
        list.push({ label: c.name, type: 'campaign', campaign: c });
        map.set(key, list);
      }
      if (c.followup_scheduled_at && c.followup_status === 'scheduled') {
        const key = toLocalDateKey(c.followup_scheduled_at);
        const list = map.get(key) || [];
        list.push({ label: `Follow-up: ${c.name}`, type: 'followup', campaign: c });
        map.set(key, list);
      }
    }
    return map;
  }, [campaigns]);

  const handlePauseResume = async (c: Campaign) => {
    setErrorMsg(null);
    setNotice(null);
    try {
      const endpoint = c.status === 'paused' ? 'resume' : 'pause';
      await apiFetch(`/api/campaigns/${c.id}/${endpoint}`, { method: 'POST' });
      setNotice(c.status === 'paused' ? `Resumed "${c.name}".` : `Paused "${c.name}".`);
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const executeConfirmed = async () => {
    if (!confirmModal) return;
    const { action, campaign } = confirmModal;
    setConfirmModal(null);
    setErrorMsg(null);
    setNotice(null);

    try {
      if (action === 'cancel') {
        await apiFetch(`/api/campaigns/${campaign.id}/cancel`, { method: 'POST' });
        setNotice(`Cancelled scheduled campaign "${campaign.name}".`);
      } else if (action === 'stop-followup') {
        await apiFetch(`/api/campaigns/${campaign.id}/stop-followup`, { method: 'POST' });
        setNotice(`Stopped automatic follow-up for "${campaign.name}".`);
      } else if (action === 'send-now') {
        if (!hasGmailToken) {
          onRequireGmailAuth();
          return;
        }
        let done = false;
        while (!done) {
          const step = await apiFetch<{ done: boolean }>(
            `/api/campaigns/${campaign.id}/send-step`,
            {
              method: 'POST',
              body: { mode: 'initial' },
              requireGmailToken: true,
            }
          );
          done = step.done;
        }
        setNotice(`Dispatched "${campaign.name}" via Gmail.`);
      }
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Operation failed.');
    }
  };

  const monthLabel = cursorDate.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Scheduling Calendar &amp; Follow-Ups</h2>
          <p className="mt-1 text-sm text-slate-500">
            Manage future sends and 1, 2, 3, or 7-day automatic follow-ups in your local timezone ({localTz}).
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 text-xs text-slate-600">
        <strong className="font-semibold text-slate-900">Free Scheduler Mode:</strong> Because Free
        SmartMail keeps your Gmail authorization strictly in browser memory without storing
        credentials on a paid cloud worker, keep this tab signed in at the scheduled send time for
        automatic dispatch (overdue jobs also run immediately when you sign back in).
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

      {/* Calendar Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-4 w-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900">{monthLabel}</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setCursorDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))
              }
              aria-label="Previous month"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                const now = new Date();
                setCursorDate(new Date(now.getFullYear(), now.getMonth(), 1));
              }}
              className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() =>
                setCursorDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))
              }
              aria-label="Next month"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-7 gap-2 text-center text-xs font-medium text-slate-500">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d} className="py-1">
              {d}
            </div>
          ))}
        </div>

        <div className="mt-1 grid grid-cols-7 gap-2">
          {calendarDays.map((cell) => {
            if (cell.day === null) {
              return <div key={cell.dateKey} className="min-h-[84px] rounded-lg bg-slate-50/50" />;
            }
            const dayEvents = eventsByDate.get(cell.dateKey) || [];
            return (
              <div
                key={cell.dateKey}
                className="min-h-[84px] rounded-lg border border-slate-200 bg-white p-2 text-left"
              >
                <div className="font-mono text-xs font-medium text-slate-500 tabular-nums">
                  {cell.day}
                </div>
                <div className="mt-1 space-y-1">
                  {dayEvents.map((ev, idx) => (
                    <div
                      key={idx}
                      title={ev.label}
                      className={`truncate rounded px-1.5 py-0.5 text-[11px] font-medium ${
                        ev.type === 'followup'
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      {ev.label}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Scheduled Campaigns & Follow-ups Queue */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-base font-semibold text-slate-900">Scheduled Campaigns &amp; Follow-Ups</h3>
        </div>

        {scheduledItems.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No scheduled campaigns or active follow-ups right now.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {scheduledItems.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-4 px-6 py-4"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-900">{c.name}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {c.subject} · {c.total_recipients} recipients · Status:{' '}
                    <span className="font-medium capitalize text-slate-700">{c.status}</span>
                  </div>
                  {c.scheduled_at && ['scheduled', 'paused'].includes(c.status) && (
                    <div className="mt-1 font-mono text-xs text-blue-700 tabular-nums">
                      Initial send: {new Date(c.scheduled_at).toLocaleString()} ({c.timezone})
                    </div>
                  )}
                  {c.followup_status === 'scheduled' && c.followup_scheduled_at && (
                    <div className="mt-1 font-mono text-xs text-amber-700 tabular-nums">
                      Follow-up ({c.followup_delay_days}d):{' '}
                      {new Date(c.followup_scheduled_at).toLocaleString()}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {['scheduled', 'paused'].includes(c.status) && (
                    <>
                      <button
                        type="button"
                        onClick={() => onEditCampaign(c)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePauseResume(c)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {c.status === 'paused' ? (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Resume
                          </>
                        ) : (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            Pause
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmModal({ action: 'send-now', campaign: c })}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Send Now
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmModal({ action: 'cancel', campaign: c })}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    </>
                  )}

                  {c.followup_status === 'scheduled' && (
                    <button
                      type="button"
                      onClick={() => setConfirmModal({ action: 'stop-followup', campaign: c })}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                    >
                      <StopCircle className="h-3.5 w-3.5" />
                      Stop Follow-Up
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(confirmModal)}
        title={
          confirmModal?.action === 'cancel'
            ? 'Cancel Scheduled Campaign?'
            : confirmModal?.action === 'stop-followup'
              ? 'Stop Automatic Follow-Up?'
              : 'Send Scheduled Campaign Now?'
        }
        description={
          confirmModal?.action === 'cancel'
            ? `Are you sure you want to cancel "${confirmModal.campaign.name}"? It will not send automatically.`
            : confirmModal?.action === 'stop-followup'
              ? `Stop the pending follow-up for "${confirmModal?.campaign.name}"?`
              : `Immediately send "${confirmModal?.campaign.name}" to ${confirmModal?.campaign.total_recipients} recipients via Gmail?`
        }
        confirmLabel={
          confirmModal?.action === 'send-now' ? 'Confirm & Send Now' : 'Confirm'
        }
        tone={confirmModal?.action === 'send-now' ? 'primary' : 'danger'}
        onConfirm={() => void executeConfirmed()}
        onCancel={() => setConfirmModal(null)}
      />
    </div>
  );
};
