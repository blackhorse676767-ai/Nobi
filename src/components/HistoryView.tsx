import React, { useMemo, useState } from 'react';
import {
  BarChart2,
  Download,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch } from '../lib/api';
import type { Campaign } from '../types/smartmail';
import { ConfirmModal } from './ConfirmModal';

interface HistoryViewProps {
  campaigns: Campaign[];
  onOpenAnalytics: (campaignId: string) => void;
  onEditCampaign: (campaign: Campaign) => void;
  onRefreshAll: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  campaigns,
  onOpenAnalytics,
  onEditCampaign,
  onRefreshAll,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [deleteTarget, setDeleteTarget] = useState<Campaign | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (
        q &&
        !c.name.toLowerCase().includes(q) &&
        !c.subject.toLowerCase().includes(q) &&
        !c.sender_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [campaigns, search, statusFilter]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setErrorMsg(null);
    try {
      await apiFetch(`/api/campaigns/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      onRefreshAll();
    } catch (err) {
      setDeleteTarget(null);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete campaign.');
    }
  };

  const handleExport = async (c: Campaign) => {
    const safe = c.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'campaign';
    await apiDownloadBlob(`/api/campaigns/${c.id}/export`, `smartmail-${safe}.xlsx`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Campaign History</h2>
          <p className="mt-1 text-sm text-slate-500">
            Search sent, scheduled, paused, and draft campaigns and export full Excel reports.
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search campaigns by name or subject..."
              className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {['all', 'completed', 'scheduled', 'draft', 'paused', 'cancelled', 'failed'].map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize whitespace-nowrap transition-colors ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st}
                </button>
              )
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                <th className="px-6 py-3">Campaign</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Recipients</th>
                <th className="px-4 py-3 text-right">Sent</th>
                <th className="px-4 py-3 text-right">Opened</th>
                <th className="px-4 py-3 text-right">Clicks</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-slate-500">
                    No campaigns match your search criteria.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const s = c.stats || { sentOk: c.sent_count, opened: 0, clicked: 0 };
                  return (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-6 py-3.5">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">{c.subject}</div>
                      </td>
                      <td className="px-4 py-3.5 font-medium capitalize text-slate-700">
                        {c.status}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {c.total_recipients}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {s.sentOk}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-blue-700">
                        {s.opened}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-emerald-700">
                        {s.clicked}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[11px] tabular-nums text-slate-500">
                        {new Date(c.created_at).toLocaleDateString()}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenAnalytics(c.id)}
                            title="View analytics"
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-blue-600"
                          >
                            <BarChart2 className="h-3.5 w-3.5" />
                          </button>
                          {['draft', 'scheduled', 'paused'].includes(c.status) && (
                            <button
                              type="button"
                              onClick={() => onEditCampaign(c)}
                              title="Edit campaign"
                              className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleExport(c)}
                            title="Export Excel"
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(c)}
                            title="Delete campaign"
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Campaign?"
        description={`Delete "${deleteTarget?.name}" and all associated recipient tracking history and uploaded attachments? This action cannot be undone.`}
        confirmLabel="Delete Campaign"
        tone="danger"
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
