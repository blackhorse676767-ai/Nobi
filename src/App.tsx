import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  CalendarClock,
  CheckCircle2,
  History,
  LayoutDashboard,
  Mail,
  Menu,
  PenSquare,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/firebaseAuth';
import { apiDownloadBlob, apiFetch } from './lib/api';
import type {
  AppSection,
  Campaign,
  DashboardMetrics,
  TimelinePoint,
  UserSettings,
} from './types/smartmail';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { DashboardView } from './components/DashboardView';
import { ComposerView } from './components/ComposerView';
import { AnalyticsView } from './components/AnalyticsView';
import { SchedulerView } from './components/SchedulerView';
import { HistoryView } from './components/HistoryView';
import { SettingsView } from './components/SettingsView';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [hasGmailToken, setHasGmailToken] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [loginHint, setLoginHint] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [section, setSection] = useState<AppSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
  const [recentCampaigns, setRecentCampaigns] = useState<Campaign[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  const [selectedAnalyticsId, setSelectedAnalyticsId] = useState<string | null>(null);
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null);
  const [schedulerToast, setSchedulerToast] = useState<string | null>(null);

  const schedulerRunningRef = useRef(false);

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, token) => {
        setUser(signedInUser);
        setHasGmailToken(Boolean(token));
        setAuthReady(true);
      },
      () => {
        setUser(null);
        setHasGmailToken(false);
        setAuthReady(true);
      },
      (errMessage) => {
        setAuthError(errMessage);
        setAuthReady(true);
      }
    );
    return unsubscribe;
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    if (!user) return;
    setLoadingData(true);
    try {
      const [dashRes, campRes, setRes] = await Promise.all([
        apiFetch<{
          metrics: DashboardMetrics;
          timeline: TimelinePoint[];
          recentCampaigns: Campaign[];
        }>('/api/dashboard'),
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
        apiFetch<{ settings: UserSettings }>('/api/settings'),
      ]);
      setMetrics(dashRes.metrics);
      setTimeline(dashRes.timeline);
      setRecentCampaigns(dashRes.recentCampaigns);
      setCampaigns(campRes.campaigns);
      setSettings(setRes.settings);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingData(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  // Background scheduler poller: dispatches due scheduled campaigns and 1/2/3/7-day follow-ups while Gmail session is active
  useEffect(() => {
    if (!user || !hasGmailToken) return;

    const runSchedulerCheck = async () => {
      if (schedulerRunningRef.current || !getAccessToken()) return;
      schedulerRunningRef.current = true;
      try {
        const due = await apiFetch<{
          dueCampaigns: Array<{ id: string; name: string }>;
          dueFollowups: Array<{ id: string; name: string }>;
        }>('/api/scheduler/due');

        let dispatchedAny = false;
        for (const c of due.dueCampaigns) {
          let done = false;
          while (!done) {
            const step = await apiFetch<{ done: boolean }>(`/api/campaigns/${c.id}/send-step`, {
              method: 'POST',
              body: { mode: 'initial' },
              requireGmailToken: true,
            });
            done = step.done;
          }
          setSchedulerToast(`Scheduled campaign "${c.name}" dispatched via Gmail.`);
          dispatchedAny = true;
        }

        for (const f of due.dueFollowups) {
          let done = false;
          while (!done) {
            const step = await apiFetch<{ done: boolean }>(`/api/campaigns/${f.id}/send-step`, {
              method: 'POST',
              body: { mode: 'followup' },
              requireGmailToken: true,
            });
            done = step.done;
          }
          setSchedulerToast(`Automatic follow-up for "${f.name}" sent via Gmail.`);
          dispatchedAny = true;
        }

        if (dispatchedAny) {
          await loadWorkspaceData();
        }
      } catch {
        // if Gmail token expired mid-session, update badge cleanly
        if (!getAccessToken()) {
          setHasGmailToken(false);
        }
      } finally {
        schedulerRunningRef.current = false;
      }
    };

    void runSchedulerCheck();
    const timer = window.setInterval(() => {
      void runSchedulerCheck();
    }, 15000);

    return () => window.clearInterval(timer);
  }, [user, hasGmailToken, loadWorkspaceData]);

  const handleGoogleSignIn = async (hintOverride?: string) => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const hint = hintOverride !== undefined ? hintOverride : loginHint;
      const result = await googleSignIn(hint);
      setUser(result.user);
      setHasGmailToken(Boolean(result.accessToken));
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or failed. Please try again.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleDisconnect = async () => {
    await logout();
    setUser(null);
    setHasGmailToken(false);
    setCampaigns([]);
    setMetrics(null);
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-sm text-slate-500">Loading Free SmartMail...</div>
      </div>
    );
  }

  // Signed-out Welcome & Gmail OAuth Gate
  if (!user) {
    const isInIframe = typeof window !== 'undefined' && window.top !== window.self;
    return (
      <div className="flex min-h-screen flex-col justify-between bg-slate-50 p-6">
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between py-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Mail className="h-4 w-4" />
            </div>
            <span className="font-display text-lg font-bold tracking-tight text-slate-900">
              Free SmartMail
            </span>
          </div>
          <span className="text-xs text-slate-500">100% Free Bulk Gmail Automation</span>
        </header>

        <main className="mx-auto my-12 grid w-full max-w-5xl grid-cols-1 items-center gap-10 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
              Send Bulk Gmail Campaigns &amp; Track Opens, Clicks, and Bounces for Free
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-slate-600">
              Import up to 100 recipients from Excel or CSV, attach multiple photos, PDFs, Word
              documents, and spreadsheets, schedule future sends or 1–7 day follow-ups, and
              monitor recipient-level engagement from one dashboard.
            </p>
            <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2 text-xs text-slate-600">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="font-semibold text-slate-900">Individual Privacy Delivery</div>
                <p className="mt-1">
                  Sends each recipient a separate Gmail message so addresses are never exposed in CC or BCC.
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="font-semibold text-slate-900">Mailtrack-Style Analytics</div>
                <p className="mt-1">
                  Unique tracking IDs, open timestamps, signed click redirects, bounce checks, and Excel exports.
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-5">
            <h2 className="text-lg font-semibold text-slate-900">Connect Your Gmail Account</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Authorize securely via Google OAuth 2.0. Free SmartMail never asks for or stores your
              Gmail password.
            </p>

            <div className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Gmail Account Hint (Optional)
                </label>
                <input
                  type="email"
                  value={loginHint}
                  onChange={(e) => setLoginHint(e.target.value)}
                  placeholder="Optional: yxman89990@gmail.com"
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Leave blank to choose any Google account in the sign-in popup.
                </p>
              </div>

              {authError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-relaxed text-red-700">
                  {authError}
                </div>
              )}

              <GoogleSignInButton
                onClick={() => void handleGoogleSignIn()}
                disabled={isSigningIn}
                label={isSigningIn ? 'Connecting Gmail...' : 'Sign in with Google'}
                className="w-full"
              />

              {isInIframe && (
                <div className="text-center">
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    Popup blocked in preview? Open Free SmartMail in a new tab
                  </a>
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
                <strong className="font-semibold text-slate-800">Using a different Gmail account?</strong>{' '}
                While your Google Cloud OAuth app is in <em>Testing</em> mode, Google blocks accounts
                other than the project owner unless they are listed under{' '}
                <strong>Google Cloud Console → APIs &amp; Services → OAuth consent screen → Test users</strong>{' '}
                (add <code>yxman89990@gmail.com</code> there if you see Error 403 <code>access_denied</code>).
              </div>
            </div>
          </div>
        </main>

        <footer className="mx-auto w-full max-w-5xl border-t border-slate-200 pt-4 text-xs text-slate-500">
          Free SmartMail · Uses Gmail API, SQLite, and open-source SheetJS · Consumer Gmail accounts
          allow up to ~500 recipients per 24 hours.
        </footer>
      </div>
    );
  }

  const navItems: Array<{ id: AppSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'compose', label: 'Compose & Import', icon: PenSquare },
    { id: 'scheduler', label: 'Scheduler', icon: CalendarClock },
    { id: 'analytics', label: 'Tracking Analytics', icon: BarChart2 },
    { id: 'history', label: 'Campaign History', icon: History },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const activeTitle = navItems.find((n) => n.id === section)?.label || 'Dashboard';

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-6">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Mail className="h-4 w-4" />
          </div>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Free SmartMail
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-4" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id !== 'compose') setEditingCampaign(null);
                  setSection(item.id);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs">
          <div className="truncate font-mono font-medium text-slate-900" title={user.email || ''}>
            {user.email}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
            {hasGmailToken ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span>Gmail connected</span>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleGoogleSignIn(user.email || undefined)}
                className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline"
              >
                <RefreshCw className="h-3 w-3" />
                Reconnect Gmail session
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/45"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
              <span className="font-display text-base font-bold text-slate-900">Free SmartMail</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-4">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id !== 'compose') setEditingCampaign(null);
                      setSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium whitespace-nowrap ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-base font-semibold text-slate-900">{activeTitle}</h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {!hasGmailToken && (
              <button
                type="button"
                onClick={() => void handleGoogleSignIn(user.email || undefined)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reconnect Gmail
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setEditingCampaign(null);
                setSection('compose');
              }}
              className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              New Campaign
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-8">
          {schedulerToast && (
            <div className="mb-6 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <span>{schedulerToast}</span>
              <button
                type="button"
                onClick={() => setSchedulerToast(null)}
                className="text-xs font-medium underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {section === 'dashboard' && (
            <DashboardView
              metrics={metrics}
              timeline={timeline}
              recentCampaigns={recentCampaigns}
              loading={loadingData}
              onNewCampaign={() => {
                setEditingCampaign(null);
                setSection('compose');
              }}
              onOpenCampaignAnalytics={(id) => {
                setSelectedAnalyticsId(id);
                setSection('analytics');
              }}
              onExportAllExcel={() =>
                void apiDownloadBlob('/api/dashboard/export', 'smartmail-all-campaigns.xlsx')
              }
              onGoToScheduler={() => setSection('scheduler')}
            />
          )}

          {section === 'compose' && (
            <ComposerView
              connectedEmail={user.email || ''}
              hasGmailToken={hasGmailToken}
              settings={settings}
              editingCampaign={editingCampaign}
              onRequireGmailAuth={() => void handleGoogleSignIn(user.email || undefined)}
              onSaved={(campaignId, action) => {
                setEditingCampaign(null);
                void loadWorkspaceData();
                if (action === 'sent') {
                  setSelectedAnalyticsId(campaignId);
                  setSection('analytics');
                } else if (action === 'scheduled') {
                  setSection('scheduler');
                } else {
                  setSection('history');
                }
              }}
              onCancelEdit={() => {
                setEditingCampaign(null);
                setSection('history');
              }}
            />
          )}

          {section === 'scheduler' && (
            <SchedulerView
              campaigns={campaigns}
              hasGmailToken={hasGmailToken}
              onEditCampaign={(c) => {
                setEditingCampaign(c);
                setSection('compose');
              }}
              onRequireGmailAuth={() => void handleGoogleSignIn(user.email || undefined)}
              onRefreshAll={() => void loadWorkspaceData()}
            />
          )}

          {section === 'analytics' && (
            <AnalyticsView
              campaigns={campaigns}
              selectedCampaignId={selectedAnalyticsId}
              hasGmailToken={hasGmailToken}
              onSelectCampaign={(id) => setSelectedAnalyticsId(id)}
              onRequireGmailAuth={() => void handleGoogleSignIn(user.email || undefined)}
              onRefreshAll={() => void loadWorkspaceData()}
            />
          )}

          {section === 'history' && (
            <HistoryView
              campaigns={campaigns}
              onOpenAnalytics={(id) => {
                setSelectedAnalyticsId(id);
                setSection('analytics');
              }}
              onEditCampaign={(c) => {
                setEditingCampaign(c);
                setSection('compose');
              }}
              onRefreshAll={() => void loadWorkspaceData()}
            />
          )}

          {section === 'settings' && (
            <SettingsView
              connectedEmail={user.email || ''}
              hasGmailToken={hasGmailToken}
              settings={settings}
              onSwitchGmail={(hint) => void handleGoogleSignIn(hint)}
              onDisconnectGmail={() => void handleDisconnect()}
              onSettingsUpdated={(updated) => setSettings(updated)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
