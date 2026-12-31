import React, { useState, useMemo } from 'react';
import {
  Customer,
  Top5CustomerPriority,
  RetentionMessage,
  WeeklyAttentionBrief,
  UrgencyLevel
} from '../types';
import { formatCurrency } from '../utils/formatters';
import {
  Sparkles,
  AlertTriangle,
  Flame,
  CheckCircle2,
  Mail,
  ArrowRight,
  RefreshCw,
  UploadCloud,
  Check,
  Clock,
  ShieldCheck,
  ChevronRight,
  Info,
  Cpu
} from 'lucide-react';
import { aiEmployeeService } from '../services/aiEmployeeService';
import { ImportCustomerDataModal } from './ImportCustomerDataModal';
import { useCustomerStore } from '../context/CustomerContext';
import { CHURN_RISK_THRESHOLDS, isAtRiskScore, isCriticalRiskScore } from '../config/riskThresholds';
import { assessCustomerTelemetry, summarizePortfolioTelemetry } from '../utils/telemetryCompleteness';
import { WEEKLY_TOP_LIMIT } from '../utils/weeklyAttentionEngine';
import { resolveAuthoritativeHomeBriefState } from '../utils/weeklyBriefViewHelpers';

interface HomeDashboardViewProps {
  customers: Customer[];
  top5: Top5CustomerPriority[];
  weeklyBrief?: WeeklyAttentionBrief | null;
  activeWorkspaceId?: string | null;
  isBriefLoading?: boolean;
  briefError?: string | null;
  onRetryBrief?: () => Promise<void> | void;
  messages: RetentionMessage[];
  onNavigate: (view: string, params?: Record<string, string>) => void;
  onRunScan: () => Promise<void>;
  isScanning: boolean;
  onSelectCustomer: (customer: Customer) => void;
  onApproveMessage?: (messageId: string) => Promise<void>;
  onShowToast: (text: string, type?: 'success' | 'info' | 'error') => void;
  onImportCustomers?: (payload: { rawCsv?: string; rawPdfBase64?: string; fileType?: 'csv' | 'pdf'; fileName?: string }) => Promise<any>;
  onLoadDemoData?: () => Promise<number | void>;
}

function getUrgencyBadgeClasses(level?: UrgencyLevel, darkBg: boolean = false): string {
  switch (level) {
    case 'immediate':
      return darkBg
        ? 'bg-red-500/20 text-red-200 border border-red-400/40'
        : 'bg-red-100 text-red-800 border border-red-200';
    case 'this_week':
      return darkBg
        ? 'bg-orange-500/20 text-orange-200 border border-orange-400/40'
        : 'bg-orange-100 text-orange-800 border border-orange-200';
    case 'soon':
      return darkBg
        ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
        : 'bg-amber-100 text-amber-800 border border-amber-200';
    default:
      return darkBg
        ? 'bg-slate-700/80 text-slate-200 border border-slate-600'
        : 'bg-slate-100 text-slate-700 border border-slate-200';
  }
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  customers,
  top5,
  weeklyBrief,
  activeWorkspaceId,
  isBriefLoading = false,
  briefError = null,
  onRetryBrief,
  messages,
  onNavigate,
  onRunScan,
  isScanning,
  onSelectCustomer,
  onApproveMessage,
  onShowToast,
  onImportCustomers,
  onLoadDemoData
}) => {
  const customerStore = useCustomerStore();
  const handleImport = onImportCustomers || customerStore.importCustomers;
  const handleDemo = onLoadDemoData || customerStore.loadDemoData;

  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [approvingMsgId, setApprovingMsgId] = useState<string | null>(null);

  // Authoritative server-persisted brief only: never restore stale `top5` props when brief contains 0 qualifying accounts.
  const briefState = useMemo(
    () =>
      resolveAuthoritativeHomeBriefState({
        weeklyBrief,
        activeWorkspaceId,
        isBriefLoading,
        briefError
      }),
    [weeklyBrief, activeWorkspaceId, isBriefLoading, briefError]
  );

  const effectiveBrief = briefState.brief;
  const prioritizedAccounts = briefState.prioritizedAccounts;
  const excludedCounts = effectiveBrief?.excludedCounts || {
    saved: 0,
    churned: 0,
    insufficientData: 0,
    healthyLowRisk: 0
  };

  // Core KPIs strictly derived from live data (No fake data)
  const customersAtRisk = useMemo(() => {
    return customers.filter(
      (c) =>
        isAtRiskScore(c.risk_score ?? c.riskScore) &&
        c.status !== 'saved' &&
        c.status !== 'churned'
    );
  }, [customers]);

  const revenueAtRisk = useMemo(() => {
    return customersAtRisk.reduce((sum, c) => sum + (c.mrr || 0), 0);
  }, [customersAtRisk]);

  const telemetrySummary = useMemo(() => summarizePortfolioTelemetry(customers), [customers]);

  const messagesReady = useMemo(() => {
    return messages.filter((m) => m.status === 'ready');
  }, [messages]);

  const actionsPendingCount = useMemo(() => {
    return prioritizedAccounts.filter((p) => p.messageStatus !== 'sent').length || messagesReady.length;
  }, [prioritizedAccounts, messagesReady]);

  const employeeStatus = isScanning || isBriefLoading ? 'WORKING' : aiEmployeeService.getStatus();
  const lastScan = effectiveBrief?.generatedAt || aiEmployeeService.getLastScanAt();

  const handleApprove = async (msgId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setApprovingMsgId(msgId);
    try {
      if (onApproveMessage) {
        await onApproveMessage(msgId);
      } else {
        const approved = await aiEmployeeService.approveMessage(msgId);
        if (approved.status === 'queued') {
          onShowToast('Message approved and queued for delivery.', 'success');
        } else if (approved.status === 'sent') {
          onShowToast('Message approved and sent.', 'success');
        } else if (approved.failureReason) {
          onShowToast(`Message approved, but queue returned: ${approved.failureReason}`, 'error');
        } else {
          onShowToast('Message approved.', 'success');
        }
      }
    } catch (err: any) {
      if (!onApproveMessage) {
        onShowToast(err?.message || 'Failed to approve message', 'error');
      }
    } finally {
      setApprovingMsgId(null);
    }
  };

  // If no customers exist, show empty state
  if (customers.length === 0) {
    return (
      <div className="space-y-6">
        <div className="bg-white rounded-2xl border border-gray-200 p-8 text-center max-w-2xl mx-auto shadow-xs space-y-5 my-8">
          <div className="w-16 h-16 rounded-2xl bg-blue-50 text-blue-900 flex items-center justify-center mx-auto">
            <Sparkles className="w-8 h-8 text-blue-900" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-black text-gray-900 tracking-tight">No customer data yet.</h2>
            <p className="text-sm text-gray-600 max-w-md mx-auto leading-relaxed">
              Import your customer data via CSV or connect Stripe & product analytics to generate your Weekly Top 5 Attention Brief with evidence-backed urgency and next actions.
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              onClick={() => setIsImportModalOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-900 hover:bg-blue-800 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
            >
              <UploadCloud className="w-4 h-4" />
              <span>Import Customers (CSV)</span>
            </button>
            {onLoadDemoData && (
              <button
                onClick={onLoadDemoData}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-gray-50 hover:bg-gray-100 text-gray-700 font-semibold text-xs rounded-xl border border-gray-200 transition-colors cursor-pointer"
              >
                <span>Load Demo Dataset</span>
              </button>
            )}
          </div>
        </div>

        {isImportModalOpen && (
          <ImportCustomerDataModal
            isOpen={isImportModalOpen}
            onClose={() => setIsImportModalOpen(false)}
            onImportCustomers={handleImport}
            onLoadDemoData={handleDemo}
            onShowToast={onShowToast}
            onNavigate={onNavigate}
            onImportSuccess={() => {
              setIsImportModalOpen(false);
              onRunScan();
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 0. BILLING / TELEMETRY COMPLETENESS NOTICE */}
      {!telemetrySummary.hasMrrValues && (
        <div className="bg-blue-50/90 border border-blue-200 rounded-xl px-4 py-2.5 flex items-center justify-between text-xs text-blue-950 shadow-2xs gap-3">
          <div className="flex items-center gap-2 font-medium">
            <Info className="w-4 h-4 text-blue-800 shrink-0" />
            <span>
              <strong>Billing / MRR data not connected yet.</strong> Revenue context will populate once you connect Stripe or import MRR values via CSV.
            </span>
          </div>
          <button
            onClick={() => onNavigate('integrations')}
            className="text-blue-900 font-bold hover:underline flex items-center gap-1 cursor-pointer text-[11px] shrink-0"
          >
            <span>Connect Billing</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 1. WEEKLY BRIEF WORKFLOW BANNER */}
      <div className="bg-white rounded-2xl border border-gray-200 p-4 shadow-xs">
        <div className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-2.5 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-blue-900" />
          <span>Weekly Retention Brief Workflow</span>
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs font-semibold scrollbar-none text-gray-700">
          <span className="bg-blue-50 text-blue-900 px-2.5 py-1 rounded-lg shrink-0">Customer Telemetry</span>
          <span className="text-gray-300">→</span>
          <span className="bg-blue-50 text-blue-900 px-2.5 py-1 rounded-lg shrink-0">Risk &amp; Urgency Split</span>
          <span className="text-gray-300">→</span>
          <span className="bg-blue-50 text-blue-900 px-2.5 py-1 rounded-lg shrink-0">Evidence &amp; Baseline</span>
          <span className="text-gray-300">→</span>
          <span className="bg-blue-50 text-blue-900 px-2.5 py-1 rounded-lg shrink-0">Specific Next Action</span>
          <span className="text-gray-300">→</span>
          <span className="bg-amber-50 text-amber-900 px-2.5 py-1 rounded-lg shrink-0 font-bold border border-amber-200/60">Human Approval</span>
          <span className="text-gray-300">→</span>
          <span className="bg-emerald-50 text-emerald-900 px-2.5 py-1 rounded-lg shrink-0">Outreach</span>
        </div>
      </div>

      {/* 2. TOP GREETING & SCAN CONTROLS */}
      <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-gray-500 mb-1">
            <span className="font-semibold text-gray-900">Weekly Top 5 Attention Brief</span>
            <span>·</span>
            <span>
              Updated {lastScan ? new Date(lastScan).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Ready'}
            </span>
          </div>
          <h1 className="text-2xl font-black tracking-tight text-gray-900">
            {isScanning || (isBriefLoading && !briefState.hasAuthoritativeBrief)
              ? 'Loading your Weekly Top 5 Attention Brief...'
              : briefError && !briefState.hasAuthoritativeBrief
              ? 'Could not load Weekly Attention Brief.'
              : prioritizedAccounts.length > 0
              ? `${prioritizedAccounts.length} priority account${prioritizedAccounts.length === 1 ? '' : 's'} need your attention this week.`
              : 'No urgent at-risk accounts flagged this week.'}
          </h1>
          <p className="text-xs text-gray-600 mt-1">
            {briefState.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            onClick={() => setIsImportModalOpen(true)}
            className="px-3.5 py-2 bg-white hover:bg-gray-50 text-gray-800 border border-gray-200 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
          >
            <UploadCloud className="w-3.5 h-3.5 text-blue-900" />
            <span>Import Data</span>
          </button>

          <button
            onClick={onRunScan}
            disabled={isScanning || customers.length === 0}
            className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? 'Refreshing Brief...' : 'Refresh Weekly Brief'}</span>
          </button>
        </div>
      </div>

      {/* 3. 5 KEY PORTFOLIO SUMMARY CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span className="font-semibold uppercase tracking-wider text-[11px]">Weekly Focus</span>
            <Flame className="w-4 h-4 text-red-600" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-extrabold text-red-600 font-mono">
              {briefState.hasAuthoritativeBrief ? `${prioritizedAccounts.length} / ${WEEKLY_TOP_LIMIT}` : '—'}
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              {briefState.hasAuthoritativeBrief
                ? `${briefState.qualifyingCount} qualifying total`
                : isBriefLoading
                ? 'Syncing with server...'
                : 'Awaiting server brief'}
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span className="font-semibold uppercase tracking-wider text-[11px]">At-Risk Accounts</span>
            <AlertTriangle className="w-4 h-4 text-orange-600" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-extrabold text-orange-600 font-mono">
              {customersAtRisk.length}
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Risk score {CHURN_RISK_THRESHOLDS.AT_RISK_MIN}+ detected
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span className="font-semibold uppercase tracking-wider text-[11px]">MRR in Focus</span>
            <Mail className="w-4 h-4 text-blue-900" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-extrabold text-blue-900 font-mono">
              {telemetrySummary.hasMrrValues ? formatCurrency(revenueAtRisk) : 'Not connected'}
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              {telemetrySummary.hasMrrValues ? 'Supporting MRR context' : 'Connect Stripe or CSV MRR'}
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span className="font-semibold uppercase tracking-wider text-[11px]">Drafts Awaiting Review</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-extrabold text-amber-600 font-mono">
              {actionsPendingCount}
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              {messagesReady.length} message draft{messagesReady.length === 1 ? '' : 's'} ready
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span className="font-semibold uppercase tracking-wider text-[11px]">Insufficient Data</span>
            <Cpu className="w-4 h-4 text-slate-600" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-extrabold text-slate-800 font-mono">
              {briefState.hasAuthoritativeBrief ? excludedCounts.insufficientData : '—'}
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Excluded from Top 5 · {employeeStatus}
            </p>
          </div>
        </div>
      </div>

      {/* 4. WEEKLY BRIEF SNAPSHOT (SLATE EXECUTIVE VIEW) */}
      {prioritizedAccounts.length > 0 && (
        <div className="bg-slate-900 text-white rounded-2xl p-6 shadow-md border border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div>
              <span className="text-[10px] font-bold tracking-widest uppercase text-blue-400">
                Weekly Top 5 Attention Brief
              </span>
              <h2 className="text-lg font-bold text-white mt-0.5">
                {prioritizedAccounts.length} account{prioritizedAccounts.length === 1 ? '' : 's'} prioritized for intervention
              </h2>
            </div>
            <span className="text-xs text-slate-400">
              {new Date(effectiveBrief?.generatedAt || Date.now()).toLocaleDateString(undefined, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric'
              })}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {prioritizedAccounts.map((p, idx) => {
              const cust = p.customer;
              const custName = cust.company_name || cust.name || 'Account';

              return (
                <div
                  key={cust.id || idx}
                  onClick={() => onSelectCustomer(cust)}
                  className="bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 rounded-xl p-3.5 space-y-2.5 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold text-blue-300 font-mono">
                        #{p.rank || idx + 1}
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${getUrgencyBadgeClasses(p.urgencyLevel, true)}`}>
                        {p.urgencyLabel || 'Watch'} · {p.actionWindow || 'Monitor'}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-300 shrink-0">
                      {p.supportingMrrLabel || `${formatCurrency(p.revenueAtRisk)}/mo`}
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-bold text-white text-sm truncate">{custName}</h3>
                      <span className="text-[11px] font-mono font-bold text-red-300 shrink-0">
                        Risk {p.riskScore}/100
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 line-clamp-2 mt-1 leading-relaxed">
                      {p.whyAtRisk}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-slate-700/60 flex items-center justify-between gap-2 text-xs">
                    <span className="text-[11px] text-amber-300 font-medium truncate">
                      Next: {p.recommendedNextAction || p.recommendedAction}
                    </span>
                    <span className="text-blue-300 font-semibold hover:underline flex items-center gap-0.5 text-[11px] shrink-0">
                      <span>Review</span>
                      <ChevronRight className="w-3 h-3" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. DETAILED WEEKLY TOP 5 ATTENTION BRIEF CARDS */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
        <div className="p-5 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-gray-900">
              Weekly Top 5 Accounts Needing Attention
            </h2>
            <p className="text-xs text-gray-600 mt-0.5">
              Ranked by churn evidence &amp; intervention urgency (bounded MRR tie-breaker). Excludes saved, churned, and insufficient-data accounts.
            </p>
          </div>
          <button
            onClick={() => onNavigate('messages')}
            className="text-xs font-bold text-blue-900 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
          >
            <span>View Prepared Drafts</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Brief Error Notice */}
        {briefError && (
          <div className="px-5 py-3 bg-red-50 border-b border-red-200 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
            <span>{briefError}</span>
            {onRetryBrief && (
              <button
                type="button"
                onClick={onRetryBrief}
                className="px-2.5 py-1 bg-white hover:bg-red-100 border border-red-300 rounded-lg font-bold text-[11px] text-red-900 cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {/* Explicit notice when fewer than 5 accounts qualify or accounts were excluded */}
        {briefState.hasAuthoritativeBrief && (effectiveBrief?.insufficientDataNotice || prioritizedAccounts.length < WEEKLY_TOP_LIMIT) && (
          <div className="px-5 py-3 bg-slate-50 border-b border-gray-100 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span>
              {effectiveBrief?.insufficientDataNotice ||
                `Showing ${prioritizedAccounts.length} qualifying account${prioritizedAccounts.length === 1 ? '' : 's'} (no padding with healthy or low-confidence records).`}
            </span>
            <span className="text-[11px] text-slate-500 font-mono">
              Excluded: {excludedCounts.healthyLowRisk} healthy · {excludedCounts.insufficientData} insufficient data · {excludedCounts.saved} saved · {excludedCounts.churned} churned
            </span>
          </div>
        )}

        {isBriefLoading && !briefState.hasAuthoritativeBrief ? (
          <div className="p-8 text-center text-gray-500 space-y-2">
            <RefreshCw className="w-6 h-6 text-blue-900 mx-auto animate-spin" />
            <h3 className="text-sm font-bold text-gray-900">Loading Weekly Attention Brief...</h3>
            <p className="text-xs text-gray-500 max-w-md mx-auto">
              Fetching your authoritative server-persisted priority accounts.
            </p>
          </div>
        ) : briefError && !briefState.hasAuthoritativeBrief ? (
          <div className="p-8 text-center text-red-700 space-y-2">
            <AlertTriangle className="w-7 h-7 text-red-600 mx-auto" />
            <h3 className="text-sm font-bold text-red-950">Unable to load Weekly Attention Brief</h3>
            <p className="text-xs text-red-700 max-w-md mx-auto">{briefError}</p>
            {onRetryBrief && (
              <button
                type="button"
                onClick={onRetryBrief}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold cursor-pointer mt-1"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
          </div>
        ) : prioritizedAccounts.length === 0 ? (
          <div className="p-8 text-center text-gray-500 space-y-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
            <h3 className="text-sm font-bold text-gray-900">No Qualifying Accounts Need Intervention This Week</h3>
            <p className="text-xs text-gray-500 max-w-md mx-auto">
              All monitored accounts with sufficient telemetry are healthy and free of acute billing, support, or renewal triggers.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {prioritizedAccounts.map((p, idx) => {
              const cust = p.customer;
              const custName = cust.company_name || cust.name || 'Account';
              const isCritical = isCriticalRiskScore(p.riskScore);
              const custTelemetry = assessCustomerTelemetry(cust);
              const evidence = p.evidencePoints && p.evidencePoints.length > 0 ? p.evidencePoints : [p.whyAtRisk];
              const originLabel =
                p.analysisOriginLabel ||
                (p.analysisOrigin === 'gemini_ai' ? 'Gemini AI' : 'Deterministic Rule Engine');

              const relatedMsg = messages.find((m) => m.customerId === cust.id);

              return (
                <div
                  key={cust.id || idx}
                  className="p-5 hover:bg-gray-50/70 transition-colors flex flex-col lg:flex-row lg:items-start justify-between gap-4 text-xs"
                >
                  {/* Left Column: Who, Risk, Urgency, Evidence, Baseline, Next Action */}
                  <div className="space-y-2.5 flex-1 min-w-0">
                    {/* Row 1: Rank, Account Identity, Risk Badge, Urgency Badge, Supporting MRR */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="w-6 h-6 rounded-md bg-blue-900 text-white font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                        #{p.rank || idx + 1}
                      </span>
                      <strong className="text-sm font-bold text-gray-900 truncate">
                        {custName}
                      </strong>
                      <span className="text-gray-400">·</span>
                      <span className="text-gray-600">{cust.email}</span>
                      <span className="text-gray-400">·</span>
                      <span className="text-gray-500">
                        {cust.plan && cust.plan !== 'Unassigned' ? `${cust.plan} Tier` : 'Plan Unassigned'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Risk Badge (Likelihood) */}
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[11px] border ${
                          isCritical
                            ? 'bg-red-50 text-red-800 border-red-200'
                            : p.riskScore >= CHURN_RISK_THRESHOLDS.AT_RISK_MIN
                            ? 'bg-orange-50 text-orange-800 border-orange-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        Churn Risk: {p.riskScore}/100 ({p.riskCategory || p.riskLevel})
                      </span>

                      {/* Separate Urgency Badge (Action Window) */}
                      <span className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${getUrgencyBadgeClasses(p.urgencyLevel)}`}>
                        Urgency: {p.urgencyLabel || 'Watch'} · {p.actionWindow || 'Monitor'}
                      </span>

                      {/* Supporting MRR Context (Not Primary Ranker) */}
                      <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-800 border border-gray-200 font-mono text-[11px]">
                        Context: {p.supportingMrrLabel || (custTelemetry.hasBillingData || p.revenueAtRisk > 0 ? `${formatCurrency(p.revenueAtRisk)}/mo MRR` : 'MRR not connected')}
                      </span>

                      {/* Honest Analysis Origin Badge */}
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-semibold">
                        Source: {originLabel}
                      </span>

                      {/* Confidence & Signal Coverage */}
                      {p.confidence && (
                        <span className="px-2 py-0.5 rounded-md bg-slate-50 text-slate-600 border border-slate-200 text-[10px] font-medium">
                          {p.confidence} confidence ({p.completenessPercent ?? custTelemetry.completenessPercent}% telemetry)
                        </span>
                      )}
                    </div>

                    {/* Plain English Why + Urgency Reason */}
                    <div className="space-y-1 max-w-3xl">
                      <p className="text-gray-800 text-xs leading-relaxed">
                        <strong className="text-gray-900">Why it needs attention: </strong>
                        {p.whyAtRisk}
                      </p>
                      {p.urgencyReason && (
                        <p className="text-gray-600 text-[11px]">
                          <strong className="text-gray-800">Why act {p.actionWindow?.toLowerCase() || 'now'}: </strong>
                          {p.urgencyReason}
                        </p>
                      )}
                    </div>

                    {/* Evidence Bullets & Baseline Context */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-0.5 max-w-4xl">
                      <div className="bg-gray-50 rounded-xl border border-gray-200/80 p-3 space-y-1">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 block">
                          Supporting Evidence
                        </span>
                        <ul className="space-y-1 text-[11px] text-gray-700 list-disc pl-4">
                          {evidence.slice(0, 4).map((ev, i) => (
                            <li key={i}>{ev}</li>
                          ))}
                        </ul>
                        {p.missingSignals && p.missingSignals.length > 0 && (
                          <p className="text-[10px] text-amber-800 pt-1">
                            Missing telemetry (not assumed healthy): {p.missingSignals.join(', ')}
                          </p>
                        )}
                      </div>

                      <div className="bg-blue-50/50 rounded-xl border border-blue-200/70 p-3 space-y-1.5 flex flex-col justify-between">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-blue-900 block">
                            Customer Baseline &amp; Specific Next Action
                          </span>
                          {p.behavioralBaselineContext && (
                            <p className="text-[11px] text-slate-700 mt-1 leading-relaxed">
                              {p.behavioralBaselineContext}
                            </p>
                          )}
                        </div>
                        <p className="text-xs font-bold text-blue-950 pt-1 border-t border-blue-200/60">
                          Next Action: {p.recommendedNextAction || p.recommendedAction}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Actions */}
                  <div className="flex items-center gap-2.5 shrink-0 pt-2 lg:pt-1">
                    {relatedMsg && relatedMsg.status === 'ready' && (
                      <button
                        type="button"
                        onClick={(e) => handleApprove(relatedMsg.id, e)}
                        disabled={approvingMsgId === relatedMsg.id}
                        className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{approvingMsgId === relatedMsg.id ? 'Approving...' : 'Approve Draft'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onSelectCustomer(cust)}
                      className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                    >
                      <span>Review</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {isImportModalOpen && (
        <ImportCustomerDataModal
          isOpen={isImportModalOpen}
          onClose={() => setIsImportModalOpen(false)}
          onImportCustomers={handleImport}
          onLoadDemoData={handleDemo}
          onShowToast={onShowToast}
          onNavigate={onNavigate}
          onImportSuccess={() => {
            setIsImportModalOpen(false);
            onRunScan();
          }}
        />
      )}
    </div>
  );
};
