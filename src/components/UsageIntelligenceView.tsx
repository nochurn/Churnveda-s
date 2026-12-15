import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpDown,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  Info,
  MousePointerClick,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
  XCircle
} from 'lucide-react';
import { apiService } from '../services/api';
import {
  Customer,
  CustomerUsageIntelligenceResponse,
  FeatureAdoptionStatus,
  FeatureUsageRow
} from '../types';
import { AnalyticsBrandLogo } from './AnalyticsBrandLogos';

interface UsageIntelligenceViewProps {
  customers: Customer[];
  onNavigate: (view: string) => void;
  onSelectCustomer: (customer: Customer) => void;
  onCustomersUpdated?: () => Promise<void> | void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type TableSortField =
  | 'customerName'
  | 'featureName'
  | 'currentPeriodUsage'
  | 'previousPeriodUsage'
  | 'usageChangePercent'
  | 'lastUsedAt'
  | 'adoptionStatus';

const ADOPTION_BADGE_MAP: Record<FeatureAdoptionStatus, string> = {
  Expanding: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Adopted: 'bg-blue-50 text-blue-700 border-blue-200',
  Declining: 'bg-amber-50 text-amber-800 border-amber-200',
  Abandoned: 'bg-rose-50 text-rose-700 border-rose-200',
  Unused: 'bg-slate-100 text-slate-600 border-slate-200'
};

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatProviderName(id: string): string {
  switch (id) {
    case 'posthog':
      return 'PostHog';
    case 'mixpanel':
      return 'Mixpanel';
    case 'amplitude':
      return 'Amplitude';
    case 'ga4':
      return 'Google Analytics 4';
    case 'clarity':
      return 'Microsoft Clarity';
    default:
      return id;
  }
}

export const UsageIntelligenceView: React.FC<UsageIntelligenceViewProps> = ({
  customers,
  onNavigate,
  onSelectCustomer,
  onCustomersUpdated,
  onShowToast
}) => {
  const [periodDays, setPeriodDays] = useState<7 | 30 | 60 | 90>(30);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [data, setData] = useState<CustomerUsageIntelligenceResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Feature Usage Table controls
  const [searchQuery, setSearchQuery] = useState('');
  const [adoptionFilter, setAdoptionFilter] = useState<'all' | FeatureAdoptionStatus>('all');
  const [sortField, setSortField] = useState<TableSortField>('currentPeriodUsage');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const loadData = async (selectedPeriod = periodDays, selectedProvider = providerFilter) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiService.fetchUsageIntelligence({
        periodDays: selectedPeriod,
        provider: selectedProvider
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Unable to load customer usage intelligence.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(periodDays, providerFilter);
  }, [periodDays, providerFilter]);

  const handleSyncNow = async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await apiService.syncUsageIntelligence({
        periodDays,
        providerId: providerFilter !== 'all' ? providerFilter : undefined
      });
      setData(res);
      if (onCustomersUpdated) {
        await onCustomersUpdated();
      }
      if (res.syncErrors && res.syncErrors.length > 0) {
        onShowToast?.(`Sync completed with warnings: ${res.syncErrors[0]}`, 'error');
      } else {
        onShowToast?.(`Synchronized ${res.syncedCount ?? 0} analytics events & metrics.`, 'success');
      }
    } catch (err: any) {
      const msg = err?.message || 'Analytics sync failed.';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleSort = (field: TableSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'customerName' || field === 'featureName' ? 'asc' : 'desc');
    }
  };

  const filteredUsageRows = useMemo<FeatureUsageRow[]>(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    const rows = data.featureUsageRows.filter((row) => {
      const matchesSearch =
        !q ||
        row.customerName.toLowerCase().includes(q) ||
        row.featureName.toLowerCase().includes(q) ||
        row.eventKey.toLowerCase().includes(q);
      const matchesStatus = adoptionFilter === 'all' || row.adoptionStatus === adoptionFilter;
      return matchesSearch && matchesStatus;
    });

    rows.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'customerName':
          cmp = a.customerName.localeCompare(b.customerName);
          break;
        case 'featureName':
          cmp = a.featureName.localeCompare(b.featureName);
          break;
        case 'currentPeriodUsage':
          cmp = a.currentPeriodUsage - b.currentPeriodUsage;
          break;
        case 'previousPeriodUsage':
          cmp = a.previousPeriodUsage - b.previousPeriodUsage;
          break;
        case 'usageChangePercent':
          cmp = (a.usageChangePercent ?? -999) - (b.usageChangePercent ?? -999);
          break;
        case 'lastUsedAt':
          cmp = (a.lastUsedAt || '').localeCompare(b.lastUsedAt || '');
          break;
        case 'adoptionStatus':
          cmp = a.adoptionStatus.localeCompare(b.adoptionStatus);
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return rows;
  }, [data, searchQuery, adoptionFilter, sortField, sortDir]);

  const connectedProviders = useMemo(
    () => (data?.connectedAnalyticsProviders || []).filter((p) => p.status === 'connected'),
    [data]
  );

  const errorProviders = useMemo(
    () => (data?.connectedAnalyticsProviders || []).filter((p) => p.status === 'error'),
    [data]
  );

  const hasAnyAnalyticsData = Boolean(
    data &&
      (data.allFeaturesSummary.length > 0 ||
        data.customerEngagement.length > 0 ||
        data.siteInsights.length > 0)
  );

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  return (
    <div className="space-y-6 pb-10">
      {/* Header Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-900 uppercase tracking-wider">
              <Activity className="w-4 h-4" />
              Product &amp; Web Analytics Telemetry
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 mt-1">
              Customer Usage Intelligence
            </h1>
            <p className="text-sm text-slate-600 mt-1 max-w-2xl">
              Track customer-level feature adoption, weekly active usage changes, dropped workflows, and aggregate website UX friction synced from PostHog, Mixpanel, Amplitude, GA4, and Clarity.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Analysis Date Range"
              value={periodDays}
              onChange={(e) => setPeriodDays(Number(e.target.value) as 7 | 30 | 60 | 90)}
              className="px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value={7}>Last 7 Days</option>
              <option value={30}>Last 30 Days</option>
              <option value={60}>Last 60 Days</option>
              <option value={90}>Last 90 Days</option>
            </select>

            <select
              aria-label="Analytics Provider Filter"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">All Analytics Sources</option>
              <option value="posthog">PostHog</option>
              <option value="mixpanel">Mixpanel</option>
              <option value="amplitude">Amplitude</option>
              <option value="ga4">Google Analytics 4</option>
              <option value="clarity">Microsoft Clarity</option>
            </select>

            <button
              onClick={handleSyncNow}
              disabled={syncing || connectedProviders.length === 0}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-900 text-white hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync Analytics'}
            </button>

            <button
              onClick={() => onNavigate('integrations')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Manage Integrations
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Connected Analytics Platforms Strip */}
        <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {(data?.connectedAnalyticsProviders || [
            { id: 'posthog', name: 'PostHog', status: 'not_connected', accountLabel: null, lastSyncAt: null, syncedRecordsCount: 0 },
            { id: 'mixpanel', name: 'Mixpanel', status: 'not_connected', accountLabel: null, lastSyncAt: null, syncedRecordsCount: 0 },
            { id: 'amplitude', name: 'Amplitude', status: 'not_connected', accountLabel: null, lastSyncAt: null, syncedRecordsCount: 0 },
            { id: 'ga4', name: 'Google Analytics 4', status: 'not_connected', accountLabel: null, lastSyncAt: null, syncedRecordsCount: 0 },
            { id: 'clarity', name: 'Microsoft Clarity', status: 'not_connected', accountLabel: null, lastSyncAt: null, syncedRecordsCount: 0 }
          ]).map((prov) => {
            const isConn = prov.status === 'connected';
            const isErr = prov.status === 'error';
            return (
              <div
                key={prov.id}
                className={`flex items-center justify-between p-2.5 rounded-xl border ${
                  isErr
                    ? 'bg-rose-50/50 border-rose-200'
                    : isConn
                    ? 'bg-emerald-50/40 border-emerald-200'
                    : 'bg-slate-50/60 border-slate-200'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <AnalyticsBrandLogo providerId={prov.id} className="w-7 h-7 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{prov.name}</div>
                    <div className="text-[11px] text-slate-500 truncate tabular-nums">
                      {isConn
                        ? prov.lastSyncAt
                          ? `Synced ${formatShortDate(prov.lastSyncAt)}`
                          : 'Connected'
                        : isErr
                        ? 'Sync Error'
                        : 'Not Connected'}
                    </div>
                  </div>
                </div>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                    isConn
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                      : isErr
                      ? 'bg-rose-100 text-rose-800 border-rose-200'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  {isConn ? 'Live' : isErr ? 'Error' : 'Off'}
                </span>
              </div>
            );
          })}
        </div>

        {/* Sync Error Alert Strip */}
        {errorProviders.length > 0 && (
          <div className="mt-3 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-rose-800">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Analytics sync error detected: </span>
                {errorProviders.map((ep) => `${ep.name} (${ep.lastError || 'check credentials'})`).join(' • ')}
              </div>
            </div>
            <button
              onClick={() => onNavigate('integrations')}
              className="text-xs font-semibold text-rose-700 hover:underline shrink-0 cursor-pointer"
            >
              Fix Connection
            </button>
          </div>
        )}
      </div>

      {/* Loading State */}
      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="bg-white rounded-2xl border border-slate-200 p-5 animate-pulse">
              <div className="h-3 w-24 bg-slate-200 rounded mb-3" />
              <div className="h-7 w-20 bg-slate-200 rounded mb-2" />
              <div className="h-3 w-32 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      )}

      {/* Error State */}
      {!loading && error && (
        <div className="bg-white rounded-2xl border border-rose-200 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">Unable to load usage intelligence</h3>
              <p className="text-xs text-slate-600 mt-1">{error}</p>
            </div>
          </div>
          <button
            onClick={() => loadData(periodDays, providerFilter)}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Empty State when no analytics source has synced yet */}
      {!loading && !error && !hasAnyAnalyticsData && (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-10 text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center mb-4">
            <Activity className="w-6 h-6 text-blue-900" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">
            {connectedProviders.length > 0
              ? 'Analytics connected — waiting for first usage sync'
              : 'Connect a product analytics platform to unlock Usage Intelligence'}
          </h2>
          <p className="text-sm text-slate-600 max-w-xl mx-auto mt-2">
            Churnveda never displays synthetic usage numbers. Connect <strong>PostHog</strong>,{' '}
            <strong>Mixpanel</strong>, or <strong>Amplitude</strong> for customer-level feature adoption, or add{' '}
            <strong>GA4</strong> &amp; <strong>Microsoft Clarity</strong> for aggregate website &amp; UX telemetry.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => onNavigate('integrations')}
              className="px-4 py-2.5 rounded-xl bg-blue-900 text-white text-xs font-semibold hover:bg-blue-800 transition-colors cursor-pointer"
            >
              Connect Analytics Integration
            </button>
            {connectedProviders.length > 0 && (
              <button
                onClick={handleSyncNow}
                disabled={syncing}
                className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer"
              >
                {syncing ? 'Syncing Events...' : 'Run Initial Sync'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Populated Intelligence View */}
      {!loading && !error && data && hasAnyAnalyticsData && (
        <>
          {/* Summary KPI Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Product Events ({periodDays}d)</span>
                <Activity className="w-4 h-4 text-blue-700" />
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="text-2xl font-bold text-slate-900 tabular-nums">
                  {data.summary.totalEventsCurrent.toLocaleString()}
                </span>
                {data.summary.overallUsageChangePercent !== null && (
                  <span
                    className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                      data.summary.overallUsageChangePercent >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {data.summary.overallUsageChangePercent >= 0 ? (
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    ) : (
                      <ArrowDownRight className="w-3.5 h-3.5" />
                    )}
                    {data.summary.overallUsageChangePercent > 0 ? '+' : ''}
                    {data.summary.overallUsageChangePercent}%
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                Prior {periodDays}d baseline: {data.summary.totalEventsPrevious.toLocaleString()}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Weekly Active Users (WAU)</span>
                <Users className="w-4 h-4 text-indigo-700" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                {data.summary.totalWau.toLocaleString()}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                {data.summary.matchedCustomersCount} matched accounts • {data.summary.trackedCustomersCount} tracked cohorts
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Active Tracked Features</span>
                <Sparkles className="w-4 h-4 text-emerald-700" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                {data.summary.activeFeaturesCount}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                {data.summary.abandonedFeaturesCount} abandoned feature-account workflows
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Declining Accounts</span>
                <TrendingDown className="w-4 h-4 text-rose-700" />
              </div>
              <div className="mt-2 text-2xl font-bold text-rose-700 tabular-nums">
                {data.summary.decliningCustomersCount}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Accounts with ≥25% usage contraction or dropped workflows
              </div>
            </div>
          </div>

          {/* Feature Adoption Panels */}
          {data.allFeaturesSummary.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Most-Used Features */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-emerald-600" />
                      Most-Used Features
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Top adopted workflows ranked by current period activity &amp; unique users
                    </p>
                  </div>
                </div>
                <div className="space-y-3">
                  {data.mostUsedFeatures.map((feat) => (
                    <div
                      key={`${feat.providerId}-${feat.eventKey}`}
                      className="p-3 rounded-xl border border-slate-100 bg-slate-50/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900 truncate">{feat.featureName}</span>
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                              {formatProviderName(feat.providerId)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            {feat.uniqueUsersCurrent} unique users • {feat.weeklyUsage} weekly / {feat.monthlyUsage} monthly
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs font-bold text-slate-900 tabular-nums">
                            {feat.totalCurrentUsage.toLocaleString()} events
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {feat.adoptionRatePercent}% account adoption
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-800 rounded-full"
                          style={{ width: `${Math.max(4, Math.min(100, feat.adoptionRatePercent))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Least-Used & Declining Features */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <TrendingDown className="w-4 h-4 text-amber-600" />
                      Least-Used &amp; Dropping Features
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Under-adopted or declining features needing onboarding or retention check-ins
                    </p>
                  </div>
                </div>
                <div className="space-y-3">
                  {data.leastUsedFeatures.map((feat) => (
                    <div
                      key={`${feat.providerId}-least-${feat.eventKey}`}
                      className="p-3 rounded-xl border border-slate-100 bg-slate-50/60 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-900 truncate">{feat.featureName}</span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                              ADOPTION_BADGE_MAP[feat.adoptionStatus]
                            }`}
                          >
                            {feat.adoptionStatus}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          {feat.customersUsingCount} of {feat.totalCustomersCount} customers • Last used{' '}
                          {formatShortDate(feat.lastUsedAt)}
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="text-xs font-bold text-slate-900">
                          {feat.totalCurrentUsage} / {feat.totalPreviousUsage} prev
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            (feat.usageChangePercent ?? 0) < 0 ? 'text-rose-700' : 'text-slate-600'
                          }`}
                        >
                          {feat.usageChangePercent === null
                            ? 'New baseline'
                            : `${feat.usageChangePercent > 0 ? '+' : ''}${feat.usageChangePercent}%`}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Customer Engagement & Risk Signals */}
          {data.customerEngagement.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Customer Engagement &amp; Missed Workflows
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Account-level engagement deltas matched deterministically to your Churnveda customer directory
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                {data.customerEngagement.slice(0, 12).map((ce) => {
                  const matchedCustomer = ce.customerId ? customerMap.get(ce.customerId) : undefined;
                  const isDown = ce.usageChangePercent !== null && ce.usageChangePercent <= -25;
                  return (
                    <div
                      key={ce.id}
                      className="p-4 rounded-xl border border-slate-200 bg-white hover:border-slate-300 transition-colors flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 truncate">{ce.customerName}</div>
                            <div className="text-[11px] text-slate-500 truncate mt-0.5">
                              {ce.externalIdentity} •{' '}
                              {ce.identityMatchMethod === 'unmatched'
                                ? 'Unmatched Identity'
                                : `Matched (${ce.identityMatchMethod})`}
                            </div>
                          </div>
                          {typeof ce.riskScore === 'number' && (
                            <span
                              className={`shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-md border tabular-nums ${
                                ce.riskScore >= 86
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : ce.riskScore >= 61
                                  ? 'bg-orange-50 text-orange-700 border-orange-200'
                                  : ce.riskScore >= 31
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              }`}
                            >
                              Risk {ce.riskScore}
                            </span>
                          )}
                        </div>

                        <div className="mt-3 grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-lg p-2 border border-slate-100 tabular-nums">
                          <div>
                            <div className="text-[10px] text-slate-500">Events</div>
                            <div className="text-xs font-bold text-slate-900">{ce.eventsCurrent}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">Change</div>
                            <div
                              className={`text-xs font-bold ${
                                isDown ? 'text-rose-700' : (ce.usageChangePercent ?? 0) > 0 ? 'text-emerald-700' : 'text-slate-700'
                              }`}
                            >
                              {ce.usageChangePercent === null
                                ? '—'
                                : `${ce.usageChangePercent > 0 ? '+' : ''}${ce.usageChangePercent}%`}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">WAU</div>
                            <div className="text-xs font-bold text-slate-900">
                              {ce.wauCurrent} <span className="text-slate-400 font-normal">/ {ce.wauPrevious}</span>
                            </div>
                          </div>
                        </div>

                        {(ce.missedWorkflows.length > 0 || ce.decliningFeatures.length > 0) && (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {ce.missedWorkflows.slice(0, 2).map((wf) => (
                              <span
                                key={`missed-${wf}`}
                                className="text-[10px] font-medium px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200"
                              >
                                Missed: {wf}
                              </span>
                            ))}
                            {ce.decliningFeatures.slice(0, 2).map((df) => (
                              <span
                                key={`dec-${df}`}
                                className="text-[10px] font-medium px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200"
                              >
                                Declining: {df}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
                        <span className="text-slate-500 flex items-center gap-1 tabular-nums">
                          <Clock className="w-3 h-3" />
                          Active {formatShortDate(ce.lastActiveAt)}
                        </span>
                        {matchedCustomer ? (
                          <button
                            onClick={() => onSelectCustomer(matchedCustomer)}
                            className="font-semibold text-blue-900 hover:underline cursor-pointer"
                          >
                            View Risk Profile →
                          </button>
                        ) : (
                          <span className="text-slate-400">No CRM match</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Feature Usage Breakdown Table */}
          {data.featureUsageRows.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Feature Usage Breakdown Table</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Period-over-period feature activity per customer account ({filteredUsageRows.length} rows)
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter customer or feature..."
                      className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <select
                    aria-label="Filter Adoption Status"
                    value={adoptionFilter}
                    onChange={(e) => setAdoptionFilter(e.target.value as 'all' | FeatureAdoptionStatus)}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="all">All Statuses</option>
                    <option value="Expanding">Expanding</option>
                    <option value="Adopted">Adopted</option>
                    <option value="Declining">Declining</option>
                    <option value="Abandoned">Abandoned</option>
                    <option value="Unused">Unused</option>
                  </select>
                </div>
              </div>

              {filteredUsageRows.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm font-medium text-slate-700">No feature rows match your current filters.</p>
                  <button
                    onClick={() => {
                      setSearchQuery('');
                      setAdoptionFilter('all');
                    }}
                    className="mt-2 text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                  >
                    Reset table filters
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                        {[
                          { key: 'customerName' as TableSortField, label: 'Customer Name' },
                          { key: 'featureName' as TableSortField, label: 'Feature Name' },
                          { key: 'currentPeriodUsage' as TableSortField, label: 'Current Period Usage' },
                          { key: 'previousPeriodUsage' as TableSortField, label: 'Previous Period Usage' },
                          { key: 'usageChangePercent' as TableSortField, label: 'Usage Change %' },
                          { key: 'lastUsedAt' as TableSortField, label: 'Last Used' },
                          { key: 'adoptionStatus' as TableSortField, label: 'Adoption Status' }
                        ].map((col) => (
                          <th key={col.key} className="py-3 px-4 whitespace-nowrap">
                            <button
                              onClick={() => handleSort(col.key)}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                            >
                              {col.label}
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredUsageRows.slice(0, 100).map((row) => {
                        const custObj = row.customerId ? customerMap.get(row.customerId) : undefined;
                        return (
                          <tr key={row.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-3 px-4 font-semibold text-slate-900">
                              {custObj ? (
                                <button
                                  onClick={() => onSelectCustomer(custObj)}
                                  className="hover:text-blue-900 hover:underline text-left cursor-pointer"
                                >
                                  {row.customerName}
                                </button>
                              ) : (
                                row.customerName
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-medium text-slate-800">{row.featureName}</div>
                              <div className="text-[11px] text-slate-400">
                                {formatProviderName(row.providerId)} • {row.uniqueUsersCurrent} users
                              </div>
                            </td>
                            <td className="py-3 px-4 font-bold text-slate-900 tabular-nums">
                              {row.currentPeriodUsage.toLocaleString()}
                              <span className="block text-[11px] font-normal text-slate-500">
                                {row.weeklyUsage}w / {row.monthlyUsage}m
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 tabular-nums">
                              {row.previousPeriodUsage.toLocaleString()}
                            </td>
                            <td className="py-3 px-4 font-semibold tabular-nums">
                              {row.usageChangePercent === null ? (
                                <span className="text-slate-400">—</span>
                              ) : (
                                <span
                                  className={
                                    row.usageChangePercent >= 15
                                      ? 'text-emerald-700'
                                      : row.usageChangePercent <= -25
                                      ? 'text-rose-700'
                                      : 'text-slate-700'
                                  }
                                >
                                  {row.usageChangePercent > 0 ? '+' : ''}
                                  {row.usageChangePercent}%
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-slate-600 whitespace-nowrap tabular-nums">
                              {formatShortDate(row.lastUsedAt)}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                                  ADOPTION_BADGE_MAP[row.adoptionStatus]
                                }`}
                              >
                                {row.adoptionStatus}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Website & UX Analytics Panel (Google Analytics 4 & Microsoft Clarity) */}
          {data.siteInsights.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-amber-600" />
                    Website Traffic &amp; UX Friction (GA4 &amp; Microsoft Clarity)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Aggregate web conversion &amp; usability telemetry — strictly separated from per-account B2B churn scoring
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {data.siteInsights.map((insight) => (
                  <div
                    key={insight.id}
                    className="rounded-xl border border-slate-200 p-4 bg-slate-50/40 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <AnalyticsBrandLogo providerId={insight.providerId} className="w-7 h-7" />
                        <div>
                          <div className="text-xs font-bold text-slate-900">
                            {formatProviderName(insight.providerId)}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {insight.propertyOrProjectId} • {insight.periodDays}d window • Updated{' '}
                            {formatShortDate(insight.syncedAt)}
                          </div>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" />
                        Aggregate Scope
                      </span>
                    </div>

                    {insight.providerId === 'ga4' ? (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">Sessions</div>
                          <div className="text-sm font-bold text-slate-900">
                            {insight.summary.sessions.toLocaleString()}
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">Active Users</div>
                          <div className="text-sm font-bold text-slate-900">
                            {(insight.summary.activeUsers ?? 0).toLocaleString()}
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">Engagement Rate</div>
                          <div className="text-sm font-bold text-emerald-700">
                            {insight.summary.engagementRatePercent ?? 0}%
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">Conversions</div>
                          <div className="text-sm font-bold text-blue-900">
                            {(insight.summary.conversions ?? 0).toLocaleString()}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">UX Sessions</div>
                          <div className="text-sm font-bold text-slate-900">
                            {insight.summary.sessions.toLocaleString()}
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500 flex items-center gap-1">
                            <Flame className="w-3 h-3 text-rose-600" />
                            Rage Clicks
                          </div>
                          <div className="text-sm font-bold text-rose-700">
                            {(insight.summary.rageClicksCount ?? 0).toLocaleString()}
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500 flex items-center gap-1">
                            <MousePointerClick className="w-3 h-3 text-amber-600" />
                            Dead Clicks
                          </div>
                          <div className="text-sm font-bold text-amber-800">
                            {(insight.summary.deadClicksCount ?? 0).toLocaleString()}
                          </div>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-500">Avg Scroll Depth</div>
                          <div className="text-sm font-bold text-slate-900">
                            {insight.summary.scrollDepthPercent ?? 0}%
                          </div>
                        </div>
                      </div>
                    )}

                    {insight.summary.topPages && insight.summary.topPages.length > 0 && (
                      <div className="bg-white rounded-lg border border-slate-200 p-3">
                        <div className="text-[11px] font-semibold text-slate-700 mb-2">
                          Top Observed Pages / URLs
                        </div>
                        <div className="space-y-1.5">
                          {insight.summary.topPages.slice(0, 4).map((pg) => (
                            <div
                              key={pg.path}
                              className="flex items-center justify-between text-[11px] text-slate-600 gap-2"
                            >
                              <span className="truncate font-mono">{pg.path}</span>
                              <span className="shrink-0 font-semibold text-slate-800 tabular-nums">
                                {pg.views.toLocaleString()} views
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-900 flex items-start gap-2">
                      <Info className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                      <span>{insight.summary.caveat}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
