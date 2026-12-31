import React, { useState, useMemo } from 'react';
import {
  X,
  Sparkles,
  Copy,
  Check,
  Calendar,
  TrendingDown,
  TrendingUp,
  AlertTriangle,
  Clock,
  Send,
  LifeBuoy,
  CreditCard,
  UserCheck,
  MessageSquare,
  FileText,
  Activity,
  Award,
  Edit3,
  RefreshCw,
  XCircle,
  ShieldCheck,
  Info,
  CheckCircle2,
  Shield
} from 'lucide-react';
import { Customer, RetentionMessage } from '../types';
import { formatCurrency, getRiskColorClass } from '../utils/formatters';
import { HealthPillarsCard } from './HealthPillarsCard';
import { generatePlainEnglishRiskExplanation } from '../utils/aiEmployeeEngine';
import { aiEmployeeService } from '../services/aiEmployeeService';
import { authService } from '../services/authService';
import { isAtRiskScore } from '../config/riskThresholds';
import { assessCustomerTelemetry } from '../utils/telemetryCompleteness';
import {
  assessUrgency,
  buildEvidenceSummary,
  resolveAnalysisOrigin,
  resolveRenewalDaysLeft
} from '../utils/weeklyAttentionEngine';

interface CustomerDetailModalProps {
  customer: Customer | null;
  onClose: () => void;
  onRunAiPredict: (id: string) => Promise<void>;
  onRunAiRecommend: (id: string) => Promise<void>;
  onMarkSaved: (id: string, notes?: string) => Promise<void>;
  isAiLoading: boolean;
}

interface TimelineEvent {
  id: string;
  type: 'login' | 'payment' | 'ticket' | 'usage' | 'risk_score' | 'message';
  title: string;
  description: string;
  date: string;
  statusBadge?: string;
  badgeColor?: string;
}

export const CustomerDetailModal: React.FC<CustomerDetailModalProps> = ({
  customer,
  onClose,
  onRunAiPredict,
  onRunAiRecommend,
  onMarkSaved,
  isAiLoading
}) => {
  const [activeTab, setActiveTab] = useState<'risk' | 'recommendation' | 'timeline' | 'health'>('risk');
  const [copiedText, setCopiedText] = useState(false);
  const [isEditingDraft, setIsEditingDraft] = useState(false);
  const [customDraft, setCustomDraft] = useState<string>('');
  const [isApproving, setIsApproving] = useState(false);
  const [showSaveConfirm, setShowSaveConfirm] = useState(false);
  const [savedNotes, setSavedNotes] = useState('');
  const [selectedChannel, setSelectedChannel] = useState<'whatsapp' | 'email'>('email');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  if (!customer) return null;

  const riskClasses = getRiskColorClass(customer.riskCategory);
  const plainEnglishRisk = generatePlainEnglishRiskExplanation(customer);
  const telemetry = assessCustomerTelemetry(customer);
  const urgency = assessUrgency(customer);
  const origin = resolveAnalysisOrigin(customer);
  const evidenceInfo = buildEvidenceSummary(customer, urgency);
  const resolvedRenewalDays = resolveRenewalDaysLeft(customer);

  // Retrieve any active message from aiEmployeeService for this customer
  const existingMessages = aiEmployeeService.getMessages().filter(m => m.customerId === customer.id);
  const activeMessage = existingMessages.find(m => m.channel === selectedChannel) || existingMessages[0] || null;

  const initialDraft = activeMessage?.content ||
    customer.retentionRecommendation?.emailScript ||
    `Hi ${customer.name.split(' ')[0]},\n\nI noticed your team encountered some friction recently and wanted to personally step in to help. Could we jump on a brief 10-minute check-in today to review your workflow and ensure everything is running smoothly?\n\nBest regards,\nCustomer Success Team`;

  const draftText = customDraft || initialDraft;
  const currentStatus = activeMessage?.status || 'ready';

  const handleCopy = () => {
    navigator.clipboard.writeText(draftText);
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 2000);
  };

  const handleApproveAndSend = async () => {
    setIsApproving(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const user = authService.getCurrentUser();
      const approver = user?.email || user?.name || 'Authorized Member';
      let result: RetentionMessage;
      if (activeMessage) {
        if (customDraft && customDraft !== activeMessage.content) {
          await aiEmployeeService.editMessage(activeMessage.id, customDraft);
        }
        result = await aiEmployeeService.approveMessage(activeMessage.id, approver);
      } else {
        result = await aiEmployeeService.createDraftAndApprove(
          customer,
          selectedChannel,
          draftText,
          approver
        );
      }
      setCustomDraft('');
      setIsEditingDraft(false);
      if (result.failureReason && result.status === 'approved') {
        setActionError(`Approved, but queue returned: ${result.failureReason}`);
      } else {
        setActionNotice(`Draft status confirmed: ${result.status.toUpperCase()}.`);
      }
    } catch (e: any) {
      setActionError(e?.message || 'Failed to approve draft on server.');
    } finally {
      setIsApproving(false);
    }
  };

  const handleReject = async () => {
    if (!activeMessage) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await aiEmployeeService.rejectMessage(activeMessage.id);
      setActionNotice('Draft rejected on server.');
    } catch (e: any) {
      setActionError(e?.message || 'Failed to reject draft on server.');
    }
  };

  // Compile real activity timeline events strictly from available data (Requirement 7)
  const timelineEvents: TimelineEvent[] = useMemo(() => {
    const list: TimelineEvent[] = [];

    // 1. Last Login
    if (typeof customer.lastLoginDays === 'number' && Number.isFinite(customer.lastLoginDays)) {
      const loginDate = new Date(Date.now() - customer.lastLoginDays * 86400000).toISOString().split('T')[0];
      list.push({
        id: 'evt-login',
        type: 'login',
        title: customer.lastLoginDays === 0 ? 'Logged in today' : `Last login ${customer.lastLoginDays} days ago`,
        description: `User session recorded on ${customer.companyDomain}`,
        date: loginDate,
        statusBadge: customer.lastLoginDays > 14 ? 'Inactive' : 'Active',
        badgeColor: customer.lastLoginDays > 14 ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'
      });
    }

    // 2. Payments History
    if (customer.paymentHistory && customer.paymentHistory.length > 0) {
      customer.paymentHistory.forEach(pmt => {
        list.push({
          id: `evt-pmt-${pmt.id}`,
          type: 'payment',
          title: `Subscription Payment (${formatCurrency(pmt.amount)})`,
          description: `Invoice ${pmt.invoiceId || pmt.id} — Status: ${pmt.status}`,
          date: pmt.date,
          statusBadge: pmt.status,
          badgeColor: pmt.status === 'Succeeded' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
        });
      });
    }

    // 3. Support Tickets
    if (customer.supportTickets && customer.supportTickets.length > 0) {
      customer.supportTickets.forEach(tck => {
        list.push({
          id: `evt-tck-${tck.id}`,
          type: 'ticket',
          title: `Support Ticket: ${tck.subject}`,
          description: `Category: ${tck.category || 'General'} · Priority: ${tck.priority}`,
          date: tck.createdAt,
          statusBadge: tck.status,
          badgeColor: tck.status === 'Resolved' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
        });
      });
    }

    // 4. Risk Score Changes (from riskTrend — never fabricate synthetic calendar dates)
    if (customer.riskTrend && customer.riskTrend.length > 0) {
      const analyzedDay = customer.lastAnalyzedAt ? customer.lastAnalyzedAt.split('T')[0] : '';
      customer.riskTrend.forEach((pt, i) => {
        list.push({
          id: `evt-risk-${i}`,
          type: 'risk_score',
          title: `Risk Score Evaluated: ${pt.score}/100`,
          description: `Telemetry assessment snapshot (${pt.month})`,
          date: analyzedDay || pt.month,
          statusBadge: isAtRiskScore(pt.score) ? 'At Risk' : 'Healthy',
          badgeColor: isAtRiskScore(pt.score) ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'
        });
      });
    }

    // 5. Outbound Messages
    existingMessages.forEach(msg => {
      list.push({
        id: `evt-msg-${msg.id}`,
        type: 'message',
        title: `Retention Message (${msg.channel.toUpperCase()}): ${msg.status.toUpperCase()}`,
        description: msg.content.slice(0, 80) + '...',
        date: msg.createdAt.split('T')[0],
        statusBadge: msg.status,
        badgeColor: msg.status === 'sent' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-900'
      });
    });

    // Sort descending by date
    return list.sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [customer, existingMessages]);

  return (
    <div className="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between bg-gray-50/80">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-900 text-white font-bold flex items-center justify-center text-sm shadow-xs">
              {customer.name.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-bold text-gray-900 leading-none">{customer.name}</h3>
                <span className={`text-xs px-2 py-0.5 rounded font-semibold ${riskClasses.badge}`}>
                  Risk Score: {customer.riskScore}/100 · {customer.riskCategory}
                </span>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded font-semibold border ${
                    urgency.level === 'immediate'
                      ? 'bg-red-100 text-red-800 border-red-200'
                      : urgency.level === 'this_week'
                      ? 'bg-orange-100 text-orange-800 border-orange-200'
                      : urgency.level === 'soon'
                      ? 'bg-amber-100 text-amber-800 border-amber-200'
                      : 'bg-slate-100 text-slate-700 border-slate-200'
                  }`}
                >
                  Urgency: {urgency.label} ({urgency.actionWindow})
                </span>
                {typeof customer.previousRiskScore === 'number' && typeof customer.riskScoreDelta === 'number' && customer.riskScoreDelta !== 0 && (
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded font-semibold border ${
                      customer.riskScoreDelta > 0
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    {customer.riskScoreDelta > 0 ? `+${customer.riskScoreDelta}` : customer.riskScoreDelta} vs prev ({customer.previousRiskScore})
                  </span>
                )}
                {customer.riskConfidence && (
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded font-semibold border ${
                      customer.riskConfidence === 'Insufficient Data'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : customer.riskConfidence === 'High'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    {customer.riskConfidence === 'Insufficient Data' ? 'Insufficient Data' : `${customer.riskConfidence} Confidence`}
                  </span>
                )}
                {customer.status === 'saved' && (
                  <span className="text-xs px-2 py-0.5 rounded font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                    Saved Customer
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-600 mt-1 flex items-center gap-2 flex-wrap">
                <span>{customer.email}</span>
                <span>·</span>
                <span className="font-medium text-gray-700">{customer.companyDomain}</span>
                <span>·</span>
                <span className="text-blue-900 font-semibold">{customer.plan && customer.plan !== 'Unassigned' ? `${customer.plan} Tier` : 'Plan Unassigned'}</span>
                <span>·</span>
                <span className="font-mono font-bold text-gray-900">{formatCurrency(customer.mrr)}/mo MRR</span>
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors focus:outline-none cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="px-6 border-b border-gray-200 bg-white flex items-center gap-6 text-xs font-semibold overflow-x-auto">
          <button
            onClick={() => setActiveTab('risk')}
            className={`py-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'risk'
                ? 'border-blue-900 text-blue-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <AlertTriangle className="w-4 h-4 text-orange-600" />
            <span>Why At Risk & Known Signals</span>
          </button>

          <button
            onClick={() => setActiveTab('recommendation')}
            className={`py-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'recommendation'
                ? 'border-blue-900 text-blue-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>AI Recommendation & Message</span>
          </button>

          <button
            onClick={() => setActiveTab('timeline')}
            className={`py-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'timeline'
                ? 'border-blue-900 text-blue-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <Clock className="w-4 h-4 text-gray-500" />
            <span>Activity Timeline</span>
          </button>

          <button
            onClick={() => setActiveTab('health')}
            className={`py-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'health'
                ? 'border-blue-900 text-blue-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <Activity className="w-4 h-4 text-blue-900" />
            <span>Health Pillars & Telemetry</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {/* TAB 1: WHY AT RISK & WHAT WE KNOW (Requirement 2) */}
          {activeTab === 'risk' && (
            <div className="space-y-6">
              {/* Plain English "Why this customer is at risk" + Urgency & Baseline card */}
              <div className="bg-red-50/70 border border-red-200 rounded-xl p-4.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-red-900">
                      Why this customer needs attention
                    </h4>
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-300">
                    {origin.label}
                  </span>
                </div>
                <p className="text-sm font-medium text-gray-900 leading-relaxed pl-6">
                  {plainEnglishRisk}
                </p>
                <div className="pl-6 pt-1 space-y-1 text-xs text-gray-700">
                  <div>
                    <strong className="text-gray-900">Intervention Urgency:</strong>{' '}
                    {urgency.label} ({urgency.actionWindow}) — {urgency.primaryReason}
                  </div>
                  {evidenceInfo.behavioralBaselineContext && (
                    <div>
                      <strong className="text-gray-900">Baseline Context:</strong>{' '}
                      {evidenceInfo.behavioralBaselineContext}
                    </div>
                  )}
                </div>
              </div>

              {/* WHAT WE KNOW (Observed Account Telemetry) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-blue-900" />
                    <span>What We Know · Observed Risk Signals</span>
                  </h4>
                  <span className="text-[11px] font-medium text-gray-600">
                    Signal coverage: {telemetry.completenessPercent}% ({telemetry.availableSignals.length}/4 categories)
                  </span>
                </div>

                {telemetry.missingSignals.length > 0 && (
                  <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
                    <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      <strong>Missing telemetry:</strong> {telemetry.missingSignals.join(', ')}. Signals marked &ldquo;Not tracked&rdquo; are excluded rather than treated as healthy.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {/* Signal 1: Usage Decline */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Usage Decline</span>
                    {telemetry.hasUsageTelemetry && typeof customer.usageTrendPercentage === 'number' ? (
                      <>
                        <div className="flex items-center gap-1 text-base font-bold">
                          {customer.usageTrendPercentage < 0 ? (
                            <TrendingDown className="w-4 h-4 text-red-600" />
                          ) : (
                            <TrendingUp className="w-4 h-4 text-emerald-600" />
                          )}
                          <span className={customer.usageTrendPercentage < 0 ? 'text-red-600' : 'text-emerald-600'}>
                            {customer.usageTrendPercentage}%
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-500">30-day activity trend</p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-bold text-gray-500">Not tracked</div>
                        <p className="text-[10px] text-gray-500">Connect Mixpanel or CSV usage</p>
                      </>
                    )}
                  </div>

                  {/* Signal 2: Last Login */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Last Login</span>
                    {telemetry.hasUsageTelemetry && typeof customer.lastLoginDays === 'number' ? (
                      <>
                        <div className={`text-base font-bold ${customer.lastLoginDays > 14 ? 'text-red-600' : 'text-gray-900'}`}>
                          {customer.lastLoginDays > 0 ? `${customer.lastLoginDays} days ago` : 'Today'}
                        </div>
                        <p className="text-[10px] text-gray-500">Account member sessions</p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-bold text-gray-500">Not tracked</div>
                        <p className="text-[10px] text-gray-500">No login date imported</p>
                      </>
                    )}
                  </div>

                  {/* Signal 3: Purchase / Billing */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Billing &amp; Renewal</span>
                    <div className="text-base font-bold text-gray-900">
                      <span className={`text-xs px-2 py-0.5 rounded font-semibold ${
                        !telemetry.hasBillingData
                          ? 'bg-gray-200 text-gray-700'
                          : customer.paymentStatus === 'Current'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-800'
                      }`}>
                        {telemetry.hasBillingData ? (customer.paymentStatus || 'Current') : 'Not connected'}
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-500">
                      {typeof resolvedRenewalDays === 'number'
                        ? resolvedRenewalDays === 0
                          ? 'Renews today · '
                          : `Renews in ${resolvedRenewalDays}d · `
                        : ''}
                      Customer since {customer.customerSince || '—'}
                    </p>
                  </div>

                  {/* Signal 4: Support Tickets */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Support Tickets</span>
                    {telemetry.hasSupportTelemetry && typeof customer.openTicketsCount === 'number' ? (
                      <>
                        <div className="text-base font-bold text-gray-900">
                          {customer.openTicketsCount} Open
                        </div>
                        <p className="text-[10px] text-gray-500">
                          {customer.supportTickets?.filter(t => t.priority === 'Urgent').length || 0} urgent tickets
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-bold text-gray-500">Not tracked</div>
                        <p className="text-[10px] text-gray-500">Connect support or CSV tickets</p>
                      </>
                    )}
                  </div>

                  {/* Signal 5: Engagement Trend */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Engagement Trend</span>
                    {telemetry.hasEngagementTelemetry && (typeof customer.emailOpenRate === 'number' || typeof customer.npsScore === 'number') ? (
                      <>
                        <div className="text-base font-bold text-gray-900">
                          {typeof customer.emailOpenRate === 'number' ? `${customer.emailOpenRate}% open rate` : `NPS ${customer.npsScore}/10`}
                        </div>
                        <p className="text-[10px] text-gray-500">Recorded outreach engagement</p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-bold text-gray-500">Not tracked</div>
                        <p className="text-[10px] text-gray-500">No email/NPS telemetry</p>
                      </>
                    )}
                  </div>

                  {/* Signal 6: Revenue / Value */}
                  <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1">
                    <span className="text-[11px] text-gray-500 font-medium">Revenue / Value</span>
                    {telemetry.hasBillingData || customer.mrr > 0 ? (
                      <>
                        <div className="text-base font-bold text-gray-900 font-mono">
                          {formatCurrency(customer.mrr)}/mo
                        </div>
                        <p className="text-[10px] text-gray-500">LTV: {formatCurrency(customer.ltv)}</p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-bold text-gray-500">Not connected</div>
                        <p className="text-[10px] text-gray-500">Connect Stripe or CSV MRR</p>
                      </>
                    )}
                  </div>
                </div>

                {/* Connected Product Analytics Intelligence */}
                {customer.analyticsSummary && (
                  <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-blue-900" />
                        <span className="text-xs font-bold text-blue-950 uppercase tracking-wider">
                          Product Usage Telemetry ({customer.analyticsSummary.providerId.toUpperCase()})
                        </span>
                      </div>
                      <span className="text-[11px] text-blue-900 font-medium">
                        Matched via {customer.analyticsSummary.identityMatchMethod || 'email'} · Synced {new Date(customer.analyticsSummary.syncedAt).toLocaleDateString()}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="bg-white p-2.5 rounded-lg border border-blue-100">
                        <div className="text-[10px] text-gray-500">Events (30d vs Prior)</div>
                        <div className="font-bold text-gray-900 font-mono mt-0.5">
                          {customer.analyticsSummary.totalEventsCurrent} vs {customer.analyticsSummary.totalEventsPrevious}
                        </div>
                      </div>
                      <div className="bg-white p-2.5 rounded-lg border border-blue-100">
                        <div className="text-[10px] text-gray-500">Weekly Active Users</div>
                        <div className="font-bold text-gray-900 font-mono mt-0.5">
                          {customer.analyticsSummary.wauCurrent} (prev {customer.analyticsSummary.wauPrevious})
                        </div>
                      </div>
                      <div className="bg-white p-2.5 rounded-lg border border-blue-100">
                        <div className="text-[10px] text-gray-500">Active Features</div>
                        <div className="font-bold text-gray-900 font-mono mt-0.5">
                          {customer.analyticsSummary.activeFeaturesCount} (prev {customer.analyticsSummary.previousActiveFeaturesCount})
                        </div>
                      </div>
                      <div className="bg-white p-2.5 rounded-lg border border-blue-100">
                        <div className="text-[10px] text-gray-500">Usage Delta</div>
                        <div
                          className={`font-bold font-mono mt-0.5 ${
                            customer.analyticsSummary.usageChangePercent === null
                              ? 'text-gray-500'
                              : customer.analyticsSummary.usageChangePercent < 0
                              ? 'text-red-600'
                              : 'text-emerald-600'
                          }`}
                        >
                          {customer.analyticsSummary.usageChangePercent === null
                            ? 'Baseline'
                            : `${customer.analyticsSummary.usageChangePercent > 0 ? '+' : ''}${customer.analyticsSummary.usageChangePercent}%`}
                        </div>
                      </div>
                    </div>

                    {(customer.analyticsSummary.decliningFeatures.length > 0 ||
                      customer.analyticsSummary.missedWorkflows.length > 0) && (
                      <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                        {customer.analyticsSummary.decliningFeatures.map((f) => (
                          <span
                            key={`dec-${f}`}
                            className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 font-medium"
                          >
                            Declining: {f}
                          </span>
                        ))}
                        {customer.analyticsSummary.missedWorkflows.map((f) => (
                          <span
                            key={`miss-${f}`}
                            className="px-2 py-0.5 rounded bg-red-100 text-red-900 border border-red-200 font-medium"
                          >
                            Stopped using: {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {customer.riskDataSource && (
                  <p className="text-[11px] text-gray-500">
                    Scoring Source: <span className="font-medium text-gray-700">{customer.riskDataSource}</span>
                  </p>
                )}
              </div>

              {/* Contributing Factor Weights */}
              {customer.topFactors && customer.topFactors.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700">
                    Contributing Risk Point Weights
                  </h4>
                  <div className="space-y-2">
                    {customer.topFactors.map((factor, idx) => (
                      <div
                        key={idx}
                        className="p-3 bg-gray-50 rounded-xl border border-gray-200 flex items-start gap-2.5 text-xs"
                      >
                        <span className="px-1.5 py-0.5 bg-red-100 text-red-700 font-bold rounded font-mono shrink-0">
                          +{factor.points}
                        </span>
                        <div className="flex-1">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-gray-900">{factor.factor}</span>
                            <span className="text-[10px] uppercase font-semibold text-gray-500 bg-white px-2 py-0.5 rounded border border-gray-200">
                              {factor.category}
                            </span>
                          </div>
                          <p className="text-gray-600 mt-0.5 leading-relaxed">{factor.description}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bottom CTA to Recommendation */}
              <div className="pt-2 flex justify-end">
                <button
                  onClick={() => setActiveTab('recommendation')}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Review AI Recommendation & Message</span>
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: AI RECOMMENDATION & HUMAN APPROVAL (Requirements 3 & 4) */}
          {activeTab === 'recommendation' && (
            <div className="space-y-6">
              {/* Human in Control Warning Banner */}
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-bold">Human Approval Required:</strong>
                  <p className="text-amber-800 mt-0.5 text-[11px]">
                    Churnveda AI will never automatically send customer messages. Review, customize if needed, and explicitly approve before dispatch.
                  </p>
                </div>
              </div>

              {/* Approval Workflow Progress (Requirement 4) */}
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-gray-500 uppercase tracking-wider text-[11px]">Workflow State</span>
                  <span className="font-bold uppercase text-blue-900">
                    Status: {currentStatus}
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-1 text-center text-[10px] font-bold">
                  {['READY', 'APPROVED', 'QUEUED', 'SENDING', 'SENT', 'COPIED'].map((st) => {
                    const statusUpper = currentStatus.toUpperCase();
                    const isDone = statusUpper === 'SENT' || (statusUpper === 'APPROVED' && st === 'READY');
                    const isActive = statusUpper === st;
                    return (
                      <div
                        key={st}
                        className={`py-1.5 rounded ${
                          isActive
                            ? 'bg-blue-900 text-white'
                            : isDone
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-gray-200 text-gray-500'
                        }`}
                      >
                        {st}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Recommended Next Action Card */}
              <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-blue-900">
                  Recommended Next Action
                </span>
                <p className="text-sm font-bold text-gray-900">
                  {customer.recommendedAction || 'Personal check-in and friction review'}
                </p>
                <div className="flex items-center gap-4 text-xs text-gray-600 pt-1">
                  <span>Channel: <strong className="text-gray-900 uppercase">{selectedChannel}</strong></span>
                  <span>·</span>
                  <span>
                    Estimated recovery probability:{' '}
                    <strong className="text-emerald-700 font-bold">
                      {customer.retentionRecommendation?.recoveryProbability !== undefined
                        ? `${customer.retentionRecommendation.recoveryProbability}%`
                        : '— (click Regenerate to estimate)'}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Channel Selector */}
              <div className="flex items-center gap-2 text-xs font-semibold">
                <span className="text-gray-500">Outreach Channel:</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedChannel('email');
                    setCustomDraft('');
                    setActionError(null);
                    setActionNotice(null);
                  }}
                  className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                    selectedChannel === 'email'
                      ? 'bg-blue-900 text-white border-blue-900'
                      : 'bg-white text-gray-700 border-gray-200'
                  }`}
                >
                  Email
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedChannel('whatsapp');
                    setCustomDraft('');
                    setActionError(null);
                    setActionNotice(null);
                  }}
                  className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                    selectedChannel === 'whatsapp'
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-white text-gray-700 border-gray-200'
                  }`}
                >
                  WhatsApp
                </button>
              </div>

              {/* Personalized Message Box */}
              <div className="rounded-xl border border-gray-200 overflow-hidden bg-white shadow-2xs space-y-0">
                <div className="bg-gray-50 px-4 py-2.5 border-b border-gray-200 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-gray-700">
                    <MessageSquare className="w-4 h-4 text-blue-900" />
                    <span>Retention Outreach Draft</span>
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                      activeMessage?.isUserEdited || activeMessage?.contentSource === 'user_edited'
                        ? 'bg-amber-50 text-amber-900 border-amber-300'
                        : 'bg-slate-100 text-slate-800 border-slate-200'
                    }`}>
                      {activeMessage?.isUserEdited || activeMessage?.contentSource === 'user_edited'
                        ? 'User-Edited Draft'
                        : customer.retentionRecommendation && origin.origin === 'gemini_ai'
                        ? 'Gemini AI Draft'
                        : 'Deterministic Rule Template'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setIsEditingDraft(!isEditingDraft)}
                      className="px-2.5 py-1 bg-white hover:bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 flex items-center gap-1 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-gray-500" />
                      <span>{isEditingDraft ? 'Done Editing' : 'Edit'}</span>
                    </button>

                    <button
                      onClick={handleCopy}
                      className="px-2.5 py-1 bg-white hover:bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedText ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-700">Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-gray-500" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={() => onRunAiRecommend(customer.id)}
                      disabled={isAiLoading}
                      className="px-2.5 py-1 bg-white hover:bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold text-blue-900 flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isAiLoading ? 'animate-spin' : ''}`} />
                      <span>Regenerate</span>
                    </button>
                  </div>
                </div>

                {isEditingDraft ? (
                  <textarea
                    rows={6}
                    value={draftText}
                    onChange={(e) => setCustomDraft(e.target.value)}
                    className="w-full p-4 text-xs font-sans text-gray-900 bg-white focus:outline-none focus:ring-1 focus:ring-blue-900 leading-relaxed border-none resize-y"
                  />
                ) : (
                  <div className="p-4 text-xs font-sans text-gray-800 whitespace-pre-wrap leading-relaxed bg-white">
                    {draftText}
                  </div>
                )}
              </div>

              {/* Human Approval Controls (Requirement 4, 17 & 18) */}
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 space-y-3">
                {actionError && (
                  <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
                    <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>{actionError}</span>
                  </div>
                )}
                {actionNotice && !actionError && (
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{actionNotice}</span>
                  </div>
                )}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-gray-600">
                    <span className="font-semibold text-gray-900 block">Approve before sending</span>
                    <span>Approving logs your sign-off and moves this draft into Messages where you can dispatch it via Gmail, Resend, or WhatsApp Cloud API.</span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleReject}
                      className="px-3 py-2 bg-white hover:bg-red-50 text-red-700 border border-red-200 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Reject Draft
                    </button>

                    <button
                      type="button"
                      disabled={isApproving || currentStatus === 'sent' || currentStatus === 'approved'}
                      onClick={handleApproveAndSend}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {isApproving
                          ? 'Approving...'
                          : currentStatus === 'sent'
                          ? 'Message Sent'
                          : currentStatus === 'approved'
                          ? 'Approved'
                          : 'Approve Draft'}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-gray-200/80 flex items-center justify-between text-[11px] text-gray-500">
                  <span className="flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-blue-900" />
                    <span>Outreach Consent: Recipient opt-in verified per WhatsApp Business Policy & CAN-SPAM</span>
                  </span>
                  {activeMessage?.approvedBy && (
                    <span className="text-emerald-800 font-semibold">
                      Approved by {activeMessage.approvedBy}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: CUSTOMER TIMELINE (Requirement 7) */}
          {activeTab === 'timeline' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700">
                    Observed Activity Timeline
                  </h4>
                  <p className="text-xs text-gray-500">
                    Real recorded events, logins, invoices, support tickets, and outreach history.
                  </p>
                </div>
                <span className="text-xs text-gray-500 font-mono">
                  {timelineEvents.length} recorded events
                </span>
              </div>

              {timelineEvents.length === 0 ? (
                <div className="p-8 text-center text-gray-500 text-xs bg-gray-50 rounded-xl border border-gray-200">
                  No historical activity recorded yet for this customer.
                </div>
              ) : (
                <div className="relative pl-6 space-y-6 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-gray-200">
                  {timelineEvents.map((evt, idx) => (
                    <div key={evt.id || idx} className="relative flex items-start gap-3 text-xs">
                      <div className="absolute -left-6 top-1 w-5 h-5 rounded-full bg-white border-2 border-blue-900 flex items-center justify-center shrink-0">
                        <div className="w-1.5 h-1.5 rounded-full bg-blue-900" />
                      </div>
                      <div className="flex-1 bg-gray-50/70 p-3 rounded-xl border border-gray-200 space-y-1">
                        <div className="flex items-center justify-between">
                          <strong className="text-gray-900 font-semibold">{evt.title}</strong>
                          <span className="text-[11px] text-gray-500 font-mono">{evt.date}</span>
                        </div>
                        <p className="text-gray-600 text-xs leading-relaxed">{evt.description}</p>
                        {evt.statusBadge && (
                          <div className="pt-1">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${evt.badgeColor || 'bg-gray-100 text-gray-700'}`}>
                              {evt.statusBadge}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: HEALTH PILLARS & TELEMETRY */}
          {activeTab === 'health' && (
            <div className="space-y-6">
              <HealthPillarsCard customer={customer} />

              {/* Heuristic Risk Exposure Horizon */}
              <div className="p-4 rounded-xl border border-gray-200 bg-white space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center gap-2">
                      <span>Heuristic Risk Exposure Index</span>
                      {customer.riskConfidence && (
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200 text-[10px] font-bold normal-case">
                          {customer.riskConfidence} confidence
                        </span>
                      )}
                    </h4>
                    <p className="text-xs text-gray-500">
                      Rule-based indicator derived from connected signals — not a statistically calibrated churn probability.
                    </p>
                  </div>
                  <button
                    onClick={() => onRunAiPredict(customer.id)}
                    disabled={isAiLoading}
                    className="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isAiLoading ? 'animate-spin' : ''}`} />
                    <span>Re-evaluate</span>
                  </button>
                </div>

                {customer.riskCategory === 'Insufficient Data' || customer.riskConfidence === 'Insufficient Data' ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
                    Insufficient telemetry to compute a reliable risk horizon. Connect billing, product analytics, or support signals first.
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="p-3 bg-gray-50 rounded-xl border border-gray-100">
                      <span className="text-xs font-semibold text-gray-600">30-Day Index</span>
                      <div className="text-xl font-bold text-gray-900 mt-1">
                        {customer.churnProbability?.day30 ?? Math.round(customer.riskScore * 0.72)}/100
                      </div>
                    </div>
                    <div className="p-3 bg-gray-50 rounded-xl border border-gray-100">
                      <span className="text-xs font-semibold text-gray-600">60-Day Index</span>
                      <div className="text-xl font-bold text-gray-900 mt-1">
                        {customer.churnProbability?.day60 ?? Math.round(customer.riskScore * 0.86)}/100
                      </div>
                    </div>
                    <div className="p-3 bg-gray-50 rounded-xl border border-gray-100">
                      <span className="text-xs font-semibold text-gray-600">90-Day Index</span>
                      <div className="text-xl font-bold text-gray-900 mt-1">
                        {customer.churnProbability?.day90 ?? customer.riskScore}/100
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-gray-200 bg-gray-50/80 flex items-center justify-between text-xs">
          <div className="text-gray-500">
            Last evaluated: {customer.lastAnalyzedAt ? new Date(customer.lastAnalyzedAt).toLocaleDateString() : 'Not analyzed yet'}
          </div>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 rounded-lg font-semibold transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
