import React, { useState, useEffect, useMemo } from 'react';
import { Customer, RetentionMessage, Top5CustomerPriority, UserProfile } from '../types';
import {
  Sparkles,
  ArrowRight,
  Upload,
  Database,
  FileText,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Plug,
  RefreshCw,
  X,
  MessageSquare,
  TrendingDown,
  ShieldCheck
} from 'lucide-react';
import { formatCurrency } from '../utils/formatters';
import { setupWorkspace } from '../services/api';
import { summarizePortfolioTelemetry, assessCustomerTelemetry } from '../utils/telemetryCompleteness';

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser?: UserProfile | null;
  onUpdateUserProfile?: (partial: Partial<UserProfile>) => void;
  onLoadDemoData?: () => Promise<number | void>;
  onImportCsv?: (file: File) => Promise<void>;
  onOpenIntegrations?: (tab?: 'catalog' | 'import') => void;
  onRunRealAnalysis?: () => Promise<void>;
  onInspectCustomer?: (customer: Customer) => void;
  onGoToMessages?: () => void;
  onComplete?: () => void;
  customers?: Customer[];
  top5Priorities?: Top5CustomerPriority[];
  retentionMessages?: RetentionMessage[];
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onUpdateUserProfile,
  onLoadDemoData,
  onImportCsv,
  onOpenIntegrations,
  onRunRealAnalysis,
  onInspectCustomer,
  onGoToMessages,
  onComplete,
  customers = [],
  top5Priorities = [],
  retentionMessages = []
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1 Form — hydrated strictly from authenticated user profile
  const [fullName, setFullName] = useState(currentUser?.name || '');
  const [companyName, setCompanyName] = useState(currentUser?.company || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);

  // Step 2 Upload / Demo state
  const [isLoadingData, setIsLoadingData] = useState(false);

  // Step 3 Real Analysis state
  const [analysisStatus, setAnalysisStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setFullName(currentUser?.name || '');
      setCompanyName(currentUser?.company || '');
      setStepError(null);
      setAnalysisError(null);
      setStep(customers.length > 0 ? 3 : 1);
    }
  }, [isOpen, currentUser?.name, currentUser?.company]);

  const executeRealAnalysis = async () => {
    if (!onRunRealAnalysis) {
      setAnalysisStatus('done');
      return;
    }
    setAnalysisStatus('running');
    setAnalysisError(null);
    try {
      await onRunRealAnalysis();
      setAnalysisStatus('done');
    } catch (err: any) {
      setAnalysisStatus('error');
      setAnalysisError(err?.message || 'Could not complete churn analysis on your customer dataset.');
    }
  };

  useEffect(() => {
    if (isOpen && step === 3 && analysisStatus === 'idle') {
      executeRealAnalysis();
    }
  }, [isOpen, step, analysisStatus]);

  const portfolioTelemetry = useMemo(() => summarizePortfolioTelemetry(customers), [customers]);

  const activeCustomers = useMemo(
    () => customers.filter((c) => c.status !== 'churned'),
    [customers]
  );

  const highRiskAccounts = useMemo(
    () =>
      activeCustomers
        .filter((c) => (c.riskScore ?? 0) >= 61 && c.status !== 'saved')
        .sort((a, b) => (b.riskScore ?? 0) - (a.riskScore ?? 0) || (b.mrr ?? 0) - (a.mrr ?? 0)),
    [activeCustomers]
  );

  const atRiskMrr = useMemo(
    () => highRiskAccounts.reduce((sum, c) => sum + Number(c.mrr || 0), 0),
    [highRiskAccounts]
  );

  const topAtRiskCustomer = useMemo(() => {
    if (top5Priorities.length > 0) {
      const matched = activeCustomers.find((c) => c.id === top5Priorities[0].customerId);
      if (matched) return matched;
    }
    return highRiskAccounts[0] || activeCustomers[0] || null;
  }, [top5Priorities, highRiskAccounts, activeCustomers]);

  const topPriorityDraft = useMemo(() => {
    if (!topAtRiskCustomer) return null;
    return retentionMessages.find((m) => m.customerId === topAtRiskCustomer.id) || null;
  }, [topAtRiskCustomer, retentionMessages]);

  const topTelemetry = useMemo(
    () => (topAtRiskCustomer ? assessCustomerTelemetry(topAtRiskCustomer) : null),
    [topAtRiskCustomer]
  );

  if (!isOpen) return null;

  const handleSaveWorkspaceStep = async () => {
    setStepError(null);
    const trimmedCompany = companyName.trim();
    const trimmedName = fullName.trim();
    if (!trimmedCompany) {
      setStepError('Please enter your company or product name to continue.');
      return;
    }

    setSavingProfile(true);
    try {
      await setupWorkspace({
        fullName: trimmedName || undefined,
        companyName: trimmedCompany
      });
      if (onUpdateUserProfile) {
        onUpdateUserProfile({
          name: trimmedName || currentUser?.name,
          company: trimmedCompany
        });
      }
      setStep(customers.length > 0 ? 3 : 2);
    } catch (err: any) {
      setStepError(err?.message || 'Could not save workspace details. Please try again.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDownloadOfficialTemplate = () => {
    const csvCols = [
      'email',
      'mrr',
      'signup_date',
      'customer_id',
      'company_name',
      'plan',
      'last_login_days_ago',
      'open_support_tickets',
      'payment_status',
      'renewal_date'
    ].join(',');
    const sampleRows = [
      'founder@acmeworks.io,2400,2025-01-15,cust_101,Acme Corporation,Enterprise,22,3,Current,2026-06-15',
      'finance@apexcloud.co,1200,2024-11-20,cust_102,Apex Cloud Ltd,Growth,14,1,Failed,2026-06-01',
      'ops@streamline.dev,299,2025-06-01,cust_103,StreamLine App,Starter,2,0,Current,2026-08-01'
    ].join('\n');

    const blob = new Blob([`${csvCols}\n${sampleRows}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'churnveda_customer_import_template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleTriggerDemo = async () => {
    setStepError(null);
    setIsLoadingData(true);
    try {
      if (onLoadDemoData) {
        await onLoadDemoData();
      }
      setAnalysisStatus('idle');
      setStep(3);
    } catch (err: any) {
      setStepError(err?.message || 'Failed to load isolated sample dataset. Please try again.');
    } finally {
      setIsLoadingData(false);
    }
  };

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStepError(null);
    setIsLoadingData(true);
    try {
      if (onImportCsv) {
        await onImportCsv(file);
      }
      setAnalysisStatus('idle');
      setStep(3);
    } catch (err: any) {
      setStepError(
        err?.message ||
          'CSV import failed. Use the full CSV Column Mapper if your spreadsheet uses custom headers.'
      );
    } finally {
      setIsLoadingData(false);
      if (e.target) {
        e.target.value = '';
      }
    }
  };

  const hasDemoOnly = customers.length > 0 && customers.every((c) => c.isDemo === true || c.is_demo_data === true);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="p-5 bg-gradient-to-r from-blue-900 via-indigo-950 to-blue-900 text-white flex items-center justify-between border-b border-blue-800">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full bg-blue-700/80 text-[10px] font-extrabold uppercase tracking-wider text-blue-200 border border-blue-500/30">
                Customer Setup
              </span>
              <span className="text-xs text-blue-200">Step {step} of 4</span>
            </div>
            <h2 className="text-lg font-black tracking-tight mt-1">
              Get Started with Churnveda
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close setup wizard"
            className="p-1.5 rounded-lg hover:bg-white/10 text-blue-200 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Stepper Progress */}
        <div className="bg-blue-950 px-5 py-2.5 flex items-center justify-between text-xs font-semibold text-blue-300 border-b border-blue-900/60">
          {[
            { s: 1, label: '1. Workspace' },
            { s: 2, label: '2. Connect Data' },
            { s: 3, label: '3. Churn Analysis' },
            { s: 4, label: '4. Next Action' }
          ].map((item) => (
            <div
              key={item.s}
              className={`flex items-center gap-1.5 ${
                step === item.s
                  ? 'text-white font-bold'
                  : step > item.s
                  ? 'text-emerald-400'
                  : 'text-blue-400/60'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  step === item.s
                    ? 'bg-blue-600 text-white'
                    : step > item.s
                    ? 'bg-emerald-600 text-white'
                    : 'bg-blue-900 text-blue-400'
                }`}
              >
                {step > item.s ? '✓' : item.s}
              </div>
              <span className="hidden sm:inline">{item.label}</span>
            </div>
          ))}
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          {stepError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1.5">
                <p className="font-semibold">{stepError}</p>
                {step === 2 && onOpenIntegrations && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenIntegrations('import');
                    }}
                    className="text-blue-900 font-bold underline cursor-pointer"
                  >
                    Open CSV Column Mapper &amp; Row Validator →
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STEP 1: WELCOME & WORKSPACE CONFIRMATION */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-xl font-black text-gray-900">
                  Catch silent churn before customers cancel.
                </h3>
                <p className="text-xs text-gray-600 mt-1.5 leading-relaxed">
                  Churnveda connects your Stripe or Razorpay billing and customer spreadsheets to spot failed payments,
                  drop-offs in usage, and unresolved tickets—then drafts personalized recovery messages for your approval.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-slate-900">1. Connect or Import</div>
                  <p className="text-[11px] text-slate-600 mt-0.5">Sync Stripe, Razorpay, or upload a customer CSV.</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-slate-900">2. Explain Risk</div>
                  <p className="text-[11px] text-slate-600 mt-0.5">See why each account is at risk and what signals are missing.</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-slate-900">3. Approve Outreach</div>
                  <p className="text-[11px] text-slate-600 mt-0.5">Review drafts first—nothing is sent without your approval.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Your Name
                  </label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Priya Sharma"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-semibold text-gray-900 focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Company / SaaS Product
                  </label>
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="e.g. Acme Analytics"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-semibold text-gray-900 focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div className="pt-2 space-y-2">
                <button
                  type="button"
                  onClick={handleSaveWorkspaceStep}
                  disabled={savingProfile}
                  className="w-full py-2.5 bg-blue-900 hover:bg-blue-800 disabled:opacity-60 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  {savingProfile && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Workspace &amp; Choose Data Source</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <p className="text-[11px] text-center text-gray-500 flex items-center justify-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Workspace customers and API credentials are strictly tenant-isolated.</span>
                </p>
              </div>
            </div>
          )}

          {/* STEP 2: CONNECT BILLING, CSV UPLOAD, OR SAMPLE SANDBOX */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-xl font-black text-gray-900">
                  Connect billing or import your customers.
                </h3>
                <p className="text-xs text-gray-600 mt-1">
                  Start with live billing sync, upload a CSV export, or test Churnveda safely with removable sample data.
                </p>
              </div>

              {/* Primary Option: Connect Stripe or Razorpay */}
              <div className="border border-blue-200 rounded-xl p-4 bg-blue-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-bold text-blue-950">
                    <Plug className="w-4 h-4 text-blue-800" />
                    <span>Recommended: Connect Stripe or Razorpay</span>
                  </div>
                  <p className="text-[11px] text-blue-900">
                    Automatically sync customer subscriptions, MRR, failed charges, and upcoming renewals in under 2 minutes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onOpenIntegrations) onOpenIntegrations('catalog');
                  }}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-bold shrink-0 cursor-pointer flex items-center gap-1.5"
                >
                  <span>Open Integrations Hub</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Option B: Upload CSV */}
                <div className="border-2 border-dashed border-gray-300 hover:border-blue-500 rounded-xl p-4 bg-gray-50 flex flex-col justify-between transition-colors">
                  <div>
                    <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-800 flex items-center justify-center mb-2">
                      <Upload className="w-4 h-4" />
                    </div>
                    <h4 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                      Upload Customer CSV
                    </h4>
                    <p className="text-[11px] text-gray-600 mt-1">
                      Required columns: <code className="font-mono">email</code>, <code className="font-mono">mrr</code>, <code className="font-mono">signup_date</code>.
                    </p>
                  </div>

                  <div className="mt-4 space-y-2">
                    <label className="block w-full py-2 text-center text-xs font-bold bg-white border border-gray-300 hover:bg-gray-100 text-gray-800 rounded-lg cursor-pointer transition-colors shadow-xs">
                      <span>{isLoadingData ? 'Validating CSV...' : 'Choose .CSV File'}</span>
                      <input
                        type="file"
                        accept=".csv"
                        disabled={isLoadingData}
                        onChange={handleFileInput}
                        className="hidden"
                      />
                    </label>

                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={handleDownloadOfficialTemplate}
                        className="font-semibold text-blue-900 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Sample Template</span>
                      </button>
                      {onOpenIntegrations && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenIntegrations('import');
                          }}
                          className="font-semibold text-slate-700 hover:underline cursor-pointer"
                        >
                          Custom Column Mapper →
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Option C: Clearly Separated Sample Mode */}
                <div className="border border-amber-200 rounded-xl p-4 bg-amber-50/60 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <div className="w-8 h-8 rounded-lg bg-amber-600 text-white flex items-center justify-center">
                        <Database className="w-4 h-4" />
                      </div>
                      <span className="px-2 py-0.5 rounded bg-amber-200 text-amber-950 text-[10px] font-bold uppercase">
                        Sample Sandbox
                      </span>
                    </div>
                    <h4 className="text-xs font-bold text-amber-950 uppercase tracking-wider">
                      Explore Sample Data
                    </h4>
                    <p className="text-[11px] text-amber-900 mt-1">
                      Load labeled sample SaaS accounts to preview risk explanations. Sample accounts stay marked and can be cleared anytime.
                    </p>
                  </div>

                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={handleTriggerDemo}
                      disabled={isLoadingData}
                      className="w-full py-2 bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{isLoadingData ? 'Loading Sample Data...' : 'Load Sample Dataset'}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="font-semibold text-gray-600 hover:text-gray-900 cursor-pointer"
                >
                  ← Back
                </button>
                {customers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAnalysisStatus('idle');
                      setStep(3);
                    }}
                    className="font-bold text-blue-900 hover:underline cursor-pointer"
                  >
                    Analyze {customers.length} Existing Account(s) →
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: REAL CHURN RISK SCAN */}
          {step === 3 && (
            <div className="py-4 space-y-5">
              {analysisStatus === 'running' && (
                <div className="py-8 text-center space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-blue-100 text-blue-900 flex items-center justify-center mx-auto">
                    <RefreshCw className="w-7 h-7 animate-spin text-blue-800" />
                  </div>
                  <h3 className="text-lg font-black text-gray-900">
                    Analyzing {customers.length} workspace customer{customers.length === 1 ? '' : 's'}...
                  </h3>
                  <p className="text-xs text-gray-600 max-w-md mx-auto">
                    Evaluating payment history, renewal proximity, product usage, and support signals present in your workspace data.
                  </p>
                </div>
              )}

              {analysisStatus === 'error' && (
                <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 space-y-3">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">Analysis could not finish</p>
                      <p className="mt-0.5">{analysisError}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={executeRealAnalysis}
                      className="px-3.5 py-1.5 bg-red-700 hover:bg-red-800 text-white rounded-lg font-bold cursor-pointer"
                    >
                      Retry Analysis
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="px-3.5 py-1.5 bg-white border border-red-300 text-red-900 rounded-lg font-semibold cursor-pointer"
                    >
                      Back to Data Sources
                    </button>
                  </div>
                </div>
              )}

              {analysisStatus === 'done' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-black text-gray-900">
                        Workspace Churn Risk Summary
                      </h3>
                      <p className="text-xs text-gray-600">
                        Computed strictly from the signals currently available in your workspace.
                      </p>
                    </div>
                    {hasDemoOnly && (
                      <span className="px-2.5 py-1 rounded-md bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-bold uppercase">
                        Sample Sandbox Data
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <span className="text-[11px] font-semibold text-slate-500 block">Customers Analyzed</span>
                      <span className="text-2xl font-black text-slate-900 tabular-nums">{activeCustomers.length}</span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                      <span className="text-[11px] font-semibold text-amber-800 block">High / Critical Risk</span>
                      <span className="text-2xl font-black text-amber-950 tabular-nums">{highRiskAccounts.length}</span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200">
                      <span className="text-[11px] font-semibold text-blue-800 block">At-Risk MRR</span>
                      <span className="text-2xl font-black text-blue-950 tabular-nums">
                        {portfolioTelemetry.hasMrrValues ? formatCurrency(atRiskMrr) : 'Not tracked'}
                      </span>
                      {!portfolioTelemetry.hasMrrValues && (
                        <span className="text-[10px] text-blue-800 block mt-0.5">Connect Stripe or import MRR</span>
                      )}
                    </div>
                  </div>

                  {!portfolioTelemetry.hasUsageSignals && activeCustomers.length > 0 && (
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-slate-900">Some behavioral telemetry is missing</p>
                        <p className="mt-0.5">
                          Login/product usage signals are absent for {portfolioTelemetry.missingUsageCount} account(s). Churnveda marks missing usage honestly instead of assuming healthy activity—connect Mixpanel or import usage columns for deeper accuracy.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="text-xs font-semibold text-gray-600 hover:text-gray-900 cursor-pointer"
                    >
                      ← Connect Another Source
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <span>Review Priority Next Step</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 4: REAL TOP PRIORITY & NEXT STEPS */}
          {step === 4 && (
            <div className="space-y-4">
              {topAtRiskCustomer ? (
                <>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-red-100 text-red-800 font-bold text-[10px] uppercase">
                        {highRiskAccounts.length > 0 ? 'Top Priority Account' : 'Workspace Account Preview'}
                      </span>
                      {(topAtRiskCustomer.isDemo || topAtRiskCustomer.is_demo_data) && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 font-bold text-[10px] uppercase">
                          Sample Record
                        </span>
                      )}
                    </div>
                    <h3 className="text-xl font-black text-gray-900 mt-1">
                      {topAtRiskCustomer.company_name || topAtRiskCustomer.name}{' '}
                      <span className="text-sm font-semibold text-gray-600">
                        ({topAtRiskCustomer.mrr > 0 ? `${formatCurrency(topAtRiskCustomer.mrr)}/mo` : 'MRR not provided'})
                      </span>
                    </h3>
                    <p className="text-xs text-gray-700 mt-0.5">
                      Risk Score: <strong>{topAtRiskCustomer.riskScore}/100 ({topAtRiskCustomer.riskCategory})</strong>
                      {topAtRiskCustomer.topFactors?.[0]?.factor
                        ? ` · ${topAtRiskCustomer.topFactors[0].factor}`
                        : ''}
                    </p>
                  </div>

                  {topTelemetry && topTelemetry.missingSignals.length > 0 && (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-700">
                      <span className="font-bold text-slate-900">Signal completeness:</span>{' '}
                      {topTelemetry.completenessPercent}% available. Missing: {topTelemetry.missingSignals.join(', ')}.
                    </div>
                  )}

                  <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-gray-700">
                      <span>Draft Recovery Outreach (Requires Your Approval Before Sending)</span>
                    </div>
                    <div className="text-xs font-bold text-gray-900 bg-white p-2 rounded-lg border border-gray-200">
                      Subject:{' '}
                      {topPriorityDraft?.subject ||
                        `Quick check-in from ${companyName || 'your team'} for ${topAtRiskCustomer.company_name || topAtRiskCustomer.name}`}
                    </div>
                    <textarea
                      rows={5}
                      readOnly
                      value={
                        topPriorityDraft?.body ||
                        topAtRiskCustomer.recommendedAction ||
                        'Open Messages to customize and approve an email or WhatsApp draft before sending via Gmail, Resend, or WhatsApp Cloud API.'
                      }
                      className="w-full p-2.5 bg-white border border-gray-200 rounded-lg text-xs text-gray-800 leading-relaxed"
                    />
                  </div>
                </>
              ) : (
                <div className="p-6 bg-slate-50 border border-slate-200 rounded-xl text-center space-y-2">
                  <TrendingDown className="w-7 h-7 text-slate-400 mx-auto" />
                  <h3 className="text-sm font-bold text-slate-900">No customers imported yet</h3>
                  <p className="text-xs text-slate-600">
                    Connect Stripe, connect Razorpay, or upload a CSV in Integrations whenever you are ready.
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-200">
                <div className="flex items-center gap-2">
                  {topAtRiskCustomer && onInspectCustomer && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onInspectCustomer(topAtRiskCustomer);
                      }}
                      className="px-3 py-2 text-xs font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Inspect Customer Evidence
                    </button>
                  )}
                  {onGoToMessages && retentionMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onGoToMessages();
                      }}
                      className="px-3 py-2 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-xl transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>Review &amp; Approve Drafts</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (onComplete) {
                      onComplete();
                    } else {
                      onClose();
                    }
                  }}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Finish &amp; Open Dashboard</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
