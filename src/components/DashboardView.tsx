import React from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Download,
  ExternalLink,
  MailCheck,
  MousePointerClick,
  Plus,
  Send,
  Users,
} from 'lucide-react';
import type { Campaign, DashboardMetrics, TimelinePoint } from '../types/smartmail';

interface DashboardViewProps {
  metrics: DashboardMetrics | null;
  timeline: TimelinePoint[];
  recentCampaigns: Campaign[];
  loading: boolean;
  onNewCampaign: () => void;
  onOpenCampaignAnalytics: (campaignId: string) => void;
  onExportAllExcel: () => void;
  onGoToScheduler: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  metrics,
  timeline,
  recentCampaigns,
  loading,
  onNewCampaign,
  onOpenCampaignAnalytics,
  onExportAllExcel,
  onGoToScheduler,
}) => {
  if (loading && !metrics) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white p-4" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white p-6" />
      </div>
    );
  }

  const m = metrics || {
    totalCampaigns: 0,
    totalRecipients: 0,
    totalEmailsSent: 0,
    acceptedByGmail: 0,
    openedEmails: 0,
    totalOpens: 0,
    clickedLinks: 0,
    uniqueClicked: 0,
    failedEmails: 0,
    bouncedEmails: 0,
    bounceRate: 0,
    scheduledCampaigns: 0,
    unsubscribedCount: 0,
  };

  const openRate = m.totalEmailsSent > 0 ? ((m.openedEmails / m.totalEmailsSent) * 100).toFixed(1) : '0.0';
  const clickRate = m.totalEmailsSent > 0 ? ((m.uniqueClicked / m.totalEmailsSent) * 100).toFixed(1) : '0.0';

  const kpis = [
    {
      label: 'Total Emails Sent',
      value: m.totalEmailsSent,
      sub: `${m.totalCampaigns} campaign${m.totalCampaigns === 1 ? '' : 's'}`,
      icon: Send,
      tone: 'text-slate-900',
    },
    {
      label: 'Total Recipients',
      value: m.totalRecipients,
      sub: `${m.unsubscribedCount} unsubscribed`,
      icon: Users,
      tone: 'text-slate-900',
    },
    {
      label: 'Accepted by Gmail',
      value: m.acceptedByGmail,
      sub: 'No bounce detected',
      icon: CheckCircle2,
      tone: 'text-emerald-700',
    },
    {
      label: 'Opened Emails',
      value: m.openedEmails,
      sub: `${openRate}% unique · ${m.totalOpens} total opens`,
      icon: MailCheck,
      tone: 'text-blue-700',
    },
    {
      label: 'Clicked Links',
      value: m.clickedLinks,
      sub: `${clickRate}% recipient click rate`,
      icon: MousePointerClick,
      tone: 'text-blue-700',
    },
    {
      label: 'Failed Emails',
      value: m.failedEmails,
      sub: 'Gmail API send errors',
      icon: AlertCircle,
      tone: m.failedEmails > 0 ? 'text-red-600' : 'text-slate-900',
    },
    {
      label: 'Bounce Rate',
      value: `${m.bounceRate}%`,
      sub: `${m.bouncedEmails} bounced`,
      icon: AlertCircle,
      tone: m.bouncedEmails > 0 ? 'text-amber-700' : 'text-slate-900',
    },
    {
      label: 'Scheduled Campaigns',
      value: m.scheduledCampaigns,
      sub: 'Campaigns & follow-ups',
      icon: CalendarClock,
      tone: 'text-slate-900',
    },
  ];

  // Prepare SVG bar chart data
  const maxChartVal = Math.max(
    1,
    ...timeline.map((d) => Math.max(Number(d.sent || 0), Number(d.opens || 0), Number(d.clicks || 0)))
  );

  return (
    <div className="space-y-6">
      {/* Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Campaign Overview</h2>
          <p className="mt-1 text-sm text-slate-500">
            Real-time Gmail delivery, open tracking, link clicks, and bounce metrics across your workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onExportAllExcel}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            Download Excel Report
          </button>
          <button
            type="button"
            onClick={onNewCampaign}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            New Campaign
          </button>
        </div>
      </div>

      {/* 8 KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">{item.label}</span>
                <Icon className="h-4 w-4 text-slate-400" />
              </div>
              <div className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${item.tone}`}>
                {item.value}
              </div>
              <div className="mt-1 text-xs text-slate-500 tabular-nums">{item.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Charts Section */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">14-Day Activity Timeline</h3>
              <p className="text-xs text-slate-500">Sent emails, tracked opens, and link clicks recorded by day</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-slate-800" aria-hidden="true" />
                Sent
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-blue-600" aria-hidden="true" />
                Opens
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600" aria-hidden="true" />
                Clicks
              </span>
            </div>
          </div>

          {timeline.length === 0 ? (
            <div className="mt-6 flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center">
              <p className="text-sm font-medium text-slate-700">No sending activity recorded yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Create and send your first bulk campaign to populate daily delivery and engagement charts.
              </p>
              <button
                type="button"
                onClick={onNewCampaign}
                className="mt-4 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                Create First Campaign
              </button>
            </div>
          ) : (
            <div className="mt-6">
              <div className="flex h-48 items-end gap-2 border-b border-slate-200 pb-2">
                {timeline.map((pt) => {
                  const sentH = Math.max(4, Math.round((Number(pt.sent || 0) / maxChartVal) * 160));
                  const openH = Math.max(
                    pt.opens > 0 ? 4 : 0,
                    Math.round((Number(pt.opens || 0) / maxChartVal) * 160)
                  );
                  const clickH = Math.max(
                    pt.clicks > 0 ? 4 : 0,
                    Math.round((Number(pt.clicks || 0) / maxChartVal) * 160)
                  );
                  return (
                    <div key={pt.day} className="group flex flex-1 flex-col items-center gap-1">
                      <div className="flex w-full items-end justify-center gap-1">
                        <div
                          title={`${pt.day}: ${pt.sent} sent`}
                          style={{ height: `${pt.sent > 0 ? sentH : 2}px` }}
                          className="w-2.5 rounded-t bg-slate-800 transition-opacity group-hover:opacity-80"
                        />
                        <div
                          title={`${pt.day}: ${pt.opens} opens`}
                          style={{ height: `${openH}px` }}
                          className="w-2.5 rounded-t bg-blue-600 transition-opacity group-hover:opacity-80"
                        />
                        <div
                          title={`${pt.day}: ${pt.clicks} clicks`}
                          style={{ height: `${clickH}px` }}
                          className="w-2.5 rounded-t bg-emerald-600 transition-opacity group-hover:opacity-80"
                        />
                      </div>
                      <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                        {pt.day.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Funnel & Free-Tier Limits Card */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h3 className="text-base font-semibold text-slate-900">Delivery &amp; Engagement Breakdown</h3>
          <div className="mt-5 space-y-4">
            {[
              {
                label: 'Accepted by Gmail',
                count: m.acceptedByGmail,
                pct: m.totalRecipients > 0 ? (m.acceptedByGmail / m.totalRecipients) * 100 : 0,
                bar: 'bg-slate-800',
              },
              {
                label: 'Unique Opens (Pixel)',
                count: m.openedEmails,
                pct: m.totalEmailsSent > 0 ? (m.openedEmails / m.totalEmailsSent) * 100 : 0,
                bar: 'bg-blue-600',
              },
              {
                label: 'Unique Clicks',
                count: m.uniqueClicked,
                pct: m.totalEmailsSent > 0 ? (m.uniqueClicked / m.totalEmailsSent) * 100 : 0,
                bar: 'bg-emerald-600',
              },
              {
                label: 'Bounced / Failed',
                count: m.bouncedEmails + m.failedEmails,
                pct:
                  m.totalRecipients > 0
                    ? ((m.bouncedEmails + m.failedEmails) / m.totalRecipients) * 100
                    : 0,
                bar: 'bg-red-600',
              },
            ].map((row) => (
              <div key={row.label}>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700">{row.label}</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {row.count} ({row.pct.toFixed(1)}%)
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full ${row.bar}`}
                    style={{ width: `${Math.min(100, Math.max(0, row.pct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4 text-xs leading-relaxed text-slate-500">
            <p className="font-medium text-slate-700">Tracking &amp; Gmail Free-Tier Notes</p>
            <p className="mt-1">
              Open rates use a 1×1 tracking pixel and are estimates—Apple Mail, Gmail, and Outlook may
              block or preload images. Consumer Gmail accounts allow ~500 emails per 24 hours; Free
              SmartMail caps campaigns at 100 recipients each.
            </p>
          </div>
        </div>
      </div>

      {/* Recent Campaigns Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Recent Campaigns</h3>
            <p className="text-xs text-slate-500">Click any campaign to view recipient-level tracking logs</p>
          </div>
          {m.scheduledCampaigns > 0 && (
            <button
              type="button"
              onClick={onGoToScheduler}
              className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
            >
              View {m.scheduledCampaigns} scheduled item{m.scheduledCampaigns === 1 ? '' : 's'}
            </button>
          )}
        </div>

        {recentCampaigns.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-700">No campaigns yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Import up to 100 recipients from Excel or CSV, attach photos or documents, and send via Gmail.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="px-6 py-3">Campaign</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Recipients</th>
                  <th className="px-4 py-3 text-right">Sent</th>
                  <th className="px-4 py-3 text-right">Opened</th>
                  <th className="px-4 py-3 text-right">Clicks</th>
                  <th className="px-6 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentCampaigns.map((c) => {
                  const s = c.stats || { sentOk: c.sent_count, opened: 0, clicked: 0, bounced: 0, failed: c.failed_count };
                  return (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-6 py-3.5">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {c.subject} · {new Date(c.created_at).toLocaleDateString()}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs font-medium capitalize text-slate-700">
                        {c.status}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-700">
                        {c.total_recipients}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-700">
                        {s.sentOk}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-blue-700">
                        {s.opened}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-emerald-700">
                        {s.clicked}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenCampaignAnalytics(c.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
                        >
                          Track
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
