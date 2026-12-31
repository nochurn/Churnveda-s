import {
  AiRetentionActionType,
  AnalysisOrigin,
  Customer,
  RetentionMessage,
  RiskCategory,
  Top5CustomerPriority,
  UrgencyAssessment,
  UrgencyLevel,
  WeeklyAttentionBrief
} from '../types';
import {
  getCanonicalRiskCategory,
  isInsufficientDataCustomer,
  isLowRiskScore
} from '../config/riskThresholds';
import { assessCustomerTelemetry } from './telemetryCompleteness';
import { isUsableTelemetryNumber } from './telemetryProvenance';
import {
  buildCanonicalMessageId,
  computeAggregateDraftStatus,
  getMessageStatusPrecedence,
  normalizeMessageStatus,
  shouldPreserveExistingDraftContent
} from './messageIdentity';

export const WEEKLY_TOP_LIMIT = 5;

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function resolveRenewalDaysLeft(customer: Partial<Customer>): number | null {
  const direct = toFiniteNumber(customer.renewalDaysLeft);
  if (direct !== null) {
    return Math.max(0, Math.round(direct));
  }
  const rawDate = customer.renewal_date;
  if (rawDate && typeof rawDate === 'string') {
    const ms = Date.parse(rawDate);
    if (Number.isFinite(ms)) {
      return Math.max(0, Math.round((ms - Date.now()) / 86400000));
    }
  }
  return null;
}

export function resolveLastLoginDays(customer: Partial<Customer>): number | null {
  const lastActiveAt = customer.analyticsSummary?.lastActiveAt;
  if (lastActiveAt) {
    const ms = Date.parse(lastActiveAt);
    if (Number.isFinite(ms)) {
      return Math.max(0, Math.floor((Date.now() - ms) / 86400000));
    }
  }
  const direct = toFiniteNumber(customer.last_login_days_ago ?? customer.lastLoginDays);
  const rawDate = customer.last_login_date || customer.lastLoginDate || customer.last_activity_date;
  if (rawDate) {
    const ms = Date.parse(rawDate);
    if (Number.isFinite(ms)) {
      return Math.max(0, Math.floor((Date.now() - ms) / 86400000));
    }
  }
  return direct !== null ? Math.max(0, Math.round(direct)) : null;
}

export function resolveOpenTicketsCount(customer: Partial<Customer>): number {
  const explicit = toFiniteNumber(
    customer.openTicketsCount ?? customer.open_support_tickets ?? customer.tickets30Days ?? customer.support_tickets
  );
  if (explicit !== null) return Math.max(0, Math.round(explicit));
  if (Array.isArray(customer.supportTickets)) {
    return customer.supportTickets.filter((t) => t.status !== 'Resolved').length;
  }
  return 0;
}

export function resolveEffectiveRiskScore(customer: Partial<Customer>): number {
  if (isInsufficientDataCustomer(customer)) return 0;
  const raw = toFiniteNumber(customer.risk_score ?? customer.riskScore);
  if (raw === null) return 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export function resolveAnalysisOrigin(customer: Partial<Customer>): {
  origin: AnalysisOrigin;
  label: string;
} {
  if (isInsufficientDataCustomer(customer) || customer.scoringSource === 'insufficient-data') {
    return { origin: 'insufficient_data', label: 'Insufficient Telemetry' };
  }
  const hasRealGeminiSource =
    customer.isAiAnalyzed === true &&
    typeof customer.scoringSource === 'string' &&
    customer.scoringSource.startsWith('gemini');
  if (hasRealGeminiSource) {
    return { origin: 'gemini_ai', label: `Gemini AI (${customer.scoringSource})` };
  }
  if (customer.analysisOrigin === 'gemini_ai' && customer.isAiAnalyzed === true) {
    return { origin: 'gemini_ai', label: 'Gemini AI Analysis' };
  }
  return { origin: 'deterministic_rules', label: 'Deterministic Rule Engine' };
}

function hasSteadyCustomerBaseline(customer: Partial<Customer>, hasAnalytics: boolean): boolean {
  const eventsCurr = customer.analyticsSummary?.totalEventsCurrent ?? null;
  const eventsPrev = customer.analyticsSummary?.totalEventsPrevious ?? null;
  if (eventsCurr !== null && eventsPrev !== null && eventsPrev >= 2) {
    return eventsCurr >= Math.floor(eventsPrev * 0.75);
  }
  if (!hasAnalytics && typeof customer.usageTrendPercentage === 'number') {
    return customer.usageTrendPercentage >= -15;
  }
  return false;
}

function hasOnboardingStage(customer: Partial<Customer>): boolean {
  const rawStart = customer.signup_date || customer.startDate || customer.customerSince || customer.created_at;
  if (!rawStart) return false;
  const ms = Date.parse(rawStart);
  if (!Number.isFinite(ms)) return false;
  const ageDays = Math.max(0, Math.floor((Date.now() - ms) / 86400000));
  return ageDays <= 30;
}

/**
 * Separately evaluates urgency (how fast intervention must occur) WITHOUT inflating churn risk probability.
 */
export function assessUrgency(customer: Partial<Customer>): UrgencyAssessment {
  const telemetry = assessCustomerTelemetry(customer);
  const riskScore = resolveEffectiveRiskScore(customer);
  const renewalDays = resolveRenewalDaysLeft(customer);
  const openTickets = telemetry.hasSupportTelemetry ? resolveOpenTicketsCount(customer) : 0;
  const urgentTicketCount = Array.isArray(customer.supportTickets)
    ? customer.supportTickets.filter((t) => t.priority === 'Urgent' && t.status !== 'Resolved').length
    : 0;
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  const paymentFailed =
    paymentStatus === 'Failed' ||
    paymentStatus === 'Disputed' ||
    (toFiniteNumber(customer.failedPaymentsCount) || 0) >= 1;
  const paymentRetried = paymentStatus === 'Retried';

  const analyticsChange = customer.analyticsSummary?.usageChangePercent ?? null;
  const trendChange =
    !customer.analyticsSummary &&
    telemetry.hasUsageTelemetry &&
    isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage)
      ? customer.usageTrendPercentage
      : null;
  const effectiveUsageDrop = analyticsChange ?? trendChange;
  const wauPrev = customer.analyticsSummary?.wauPrevious ?? null;
  const wauCurr = customer.analyticsSummary?.wauCurrent ?? null;
  const wauDropPct =
    wauPrev !== null && wauCurr !== null && wauPrev >= 2 && wauCurr < wauPrev
      ? Math.round(((wauPrev - wauCurr) / wauPrev) * 100)
      : 0;
  const missedWorkflows = customer.analyticsSummary?.missedWorkflows || [];
  const decliningFeatures = customer.analyticsSummary?.decliningFeatures || [];
  const rawLastLoginDays = resolveLastLoginDays(customer);
  const lastLoginDays =
    telemetry.hasUsageTelemetry && isUsableTelemetryNumber(customer, 'lastLoginDays', rawLastLoginDays)
      ? rawLastLoginDays
      : null;
  const steadyBaseline = hasSteadyCustomerBaseline(customer, Boolean(customer.analyticsSummary));

  const immediateReasons: string[] = [];
  const thisWeekReasons: string[] = [];
  const soonReasons: string[] = [];
  const acuteTriggers: string[] = [];

  if (paymentStatus === 'Disputed') {
    immediateReasons.push('Payment chargeback/dispute active');
    acuteTriggers.push('payment_disputed');
  } else if (paymentFailed) {
    immediateReasons.push('Recent payment failed (involuntary churn risk)');
    acuteTriggers.push('payment_failed');
  }

  if (renewalDays !== null && renewalDays <= 3) {
    immediateReasons.push(
      renewalDays === 0 ? 'Contract renews today / overdue' : `Contract renews in ${renewalDays} day${renewalDays === 1 ? '' : 's'}`
    );
    acuteTriggers.push('renewal_imminent');
  } else if (renewalDays !== null && renewalDays <= 7) {
    thisWeekReasons.push(`Renewal due within ${renewalDays} days`);
  } else if (renewalDays !== null && renewalDays <= 14) {
    soonReasons.push(`Renewal approaching in ${renewalDays} days`);
  }

  if (urgentTicketCount > 0 || openTickets >= 3) {
    immediateReasons.push(
      urgentTicketCount > 0
        ? `${urgentTicketCount} urgent unresolved support escalation${urgentTicketCount > 1 ? 's' : ''}`
        : `${openTickets} open support tickets require escalation`
    );
    acuteTriggers.push('urgent_support');
  } else if (openTickets === 2) {
    thisWeekReasons.push('2 open support tickets awaiting resolution');
  } else if (openTickets === 1) {
    soonReasons.push('1 active support ticket');
  }

  if (effectiveUsageDrop !== null && effectiveUsageDrop <= -50) {
    const label = `Usage dropped ${Math.abs(Math.round(effectiveUsageDrop))}% vs prior period`;
    if (riskScore >= 86) {
      immediateReasons.push(label);
    } else {
      thisWeekReasons.push(label);
    }
    acuteTriggers.push('severe_usage_drop');
  } else if (effectiveUsageDrop !== null && effectiveUsageDrop <= -35) {
    thisWeekReasons.push(`Significant usage decline (${Math.round(effectiveUsageDrop)}%)`);
  } else if (effectiveUsageDrop !== null && effectiveUsageDrop <= -20) {
    soonReasons.push(`Moderate usage decline (${Math.round(effectiveUsageDrop)}%)`);
  }

  if (paymentRetried) {
    thisWeekReasons.push('Subscription payment currently retrying');
  }

  if (wauDropPct >= 30) {
    thisWeekReasons.push(`Weekly active users dropped ${wauDropPct}%`);
  }

  if (missedWorkflows.length > 0) {
    thisWeekReasons.push(`Paused recurring workflow (${missedWorkflows[0]})`);
  } else if (decliningFeatures.length > 0) {
    soonReasons.push(`Declining adoption in ${decliningFeatures[0]}`);
  }

  if (lastLoginDays !== null && lastLoginDays >= 21 && !steadyBaseline) {
    if (riskScore >= 86) {
      immediateReasons.push(`No product activity for ${lastLoginDays} days`);
    } else {
      thisWeekReasons.push(`Inactive for ${lastLoginDays} days`);
    }
  } else if (lastLoginDays !== null && lastLoginDays >= 14 && !steadyBaseline) {
    soonReasons.push(`Quiet for ${lastLoginDays} days`);
  }

  if (immediateReasons.length > 0) {
    return {
      level: 'immediate',
      label: 'Immediate',
      actionWindow: 'Act today',
      rank: 4,
      primaryReason: immediateReasons[0],
      reasons: [...immediateReasons, ...thisWeekReasons, ...soonReasons],
      acuteTriggers
    };
  }

  if (thisWeekReasons.length > 0 || riskScore >= 61) {
    const reasons = thisWeekReasons.length > 0
      ? [...thisWeekReasons, ...soonReasons]
      : [`Elevated churn risk (${riskScore}/100) requires outreach this week`];
    return {
      level: 'this_week',
      label: 'This Week',
      actionWindow: 'Within 7 days',
      rank: 3,
      primaryReason: reasons[0],
      reasons,
      acuteTriggers
    };
  }

  if (soonReasons.length > 0 || riskScore >= 31) {
    const reasons = soonReasons.length > 0
      ? soonReasons
      : [`Moderate risk signals (${riskScore}/100) warrant proactive check-in`];
    return {
      level: 'soon',
      label: 'Soon',
      actionWindow: 'Within 14 days',
      rank: 2,
      primaryReason: reasons[0],
      reasons,
      acuteTriggers
    };
  }

  return {
    level: 'watch',
    label: 'Watch',
    actionWindow: 'Monitor',
    rank: 1,
    primaryReason: 'Signals steady; monitor without immediate intervention',
    reasons: ['No urgent intervention triggers present'],
    acuteTriggers
  };
}

export interface CustomerQualificationResult {
  qualifies: boolean;
  exclusionReason?: 'saved' | 'churned' | 'insufficient_data' | 'healthy_low_risk';
  acuteOverride: boolean;
}

export function evaluatesCustomerForWeeklyAttention(customer: Partial<Customer>): CustomerQualificationResult {
  if (customer.status === 'saved' || customer.outcomeStatus === 'recovered') {
    return { qualifies: false, exclusionReason: 'saved', acuteOverride: false };
  }
  if (customer.status === 'churned') {
    return { qualifies: false, exclusionReason: 'churned', acuteOverride: false };
  }

  const telemetry = assessCustomerTelemetry(customer);
  const openTickets = telemetry.hasSupportTelemetry ? resolveOpenTicketsCount(customer) : 0;
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  const hasFailedOrDisputedPayment =
    paymentStatus === 'Failed' ||
    paymentStatus === 'Disputed' ||
    (toFiniteNumber(customer.failedPaymentsCount) || 0) >= 1;
  const hasUrgentTickets =
    openTickets >= 3 ||
    (Array.isArray(customer.supportTickets) &&
      customer.supportTickets.some((t) => t.priority === 'Urgent' && t.status !== 'Resolved'));
  const analyticsChange = customer.analyticsSummary?.usageChangePercent ?? null;
  const severeUsageContraction =
    (analyticsChange !== null && analyticsChange <= -50) ||
    (telemetry.hasUsageTelemetry &&
      isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage) &&
      customer.usageTrendPercentage <= -50);

  const acuteOverride = Boolean(hasFailedOrDisputedPayment || hasUrgentTickets || severeUsageContraction);

  if (isInsufficientDataCustomer(customer)) {
    return { qualifies: false, exclusionReason: 'insufficient_data', acuteOverride: false };
  }

  if (telemetry.isInsufficientData && !acuteOverride) {
    return { qualifies: false, exclusionReason: 'insufficient_data', acuteOverride: false };
  }

  const riskScore = resolveEffectiveRiskScore(customer);
  if (isLowRiskScore(riskScore) && !acuteOverride) {
    return { qualifies: false, exclusionReason: 'healthy_low_risk', acuteOverride: false };
  }

  return { qualifies: true, acuteOverride };
}

export function buildEvidenceSummary(customer: Partial<Customer>, urgency: UrgencyAssessment): {
  evidencePoints: string[];
  missingSignals: string[];
  whyNeedsAttention: string;
  behavioralBaselineContext: string;
} {
  const telemetry = assessCustomerTelemetry(customer);
  const evidencePoints: string[] = [];
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  const openTickets = resolveOpenTicketsCount(customer);
  const renewalDays = resolveRenewalDaysLeft(customer);
  const lastLoginDays = resolveLastLoginDays(customer);
  const steadyBaseline = hasSteadyCustomerBaseline(customer, Boolean(customer.analyticsSummary));
  const onboarding = hasOnboardingStage(customer);

  if (paymentStatus === 'Failed' || paymentStatus === 'Disputed' || paymentStatus === 'Retried') {
    evidencePoints.push(
      `Payment status: ${paymentStatus}${(customer.failedPaymentsCount || 0) > 1 ? ` (${customer.failedPaymentsCount} failed attempts)` : ''}`
    );
  } else if (telemetry.hasBillingData && paymentStatus === 'Current') {
    evidencePoints.push('Billing is Current');
  }

  if (customer.analyticsSummary) {
    const a = customer.analyticsSummary;
    if (a.totalEventsPrevious >= 3 && a.usageChangePercent !== null) {
      evidencePoints.push(
        `Product events: ${a.totalEventsCurrent} vs ${a.totalEventsPrevious} prior baseline (${a.usageChangePercent > 0 ? '+' : ''}${Math.round(a.usageChangePercent)}%)`
      );
    } else if (a.totalEventsCurrent > 0) {
      evidencePoints.push(`${a.totalEventsCurrent} tracked product events in current window`);
    }
    if (a.wauPrevious >= 2 && a.wauCurrent < a.wauPrevious) {
      evidencePoints.push(`Weekly active users dropped from ${a.wauPrevious} to ${a.wauCurrent}`);
    }
    if (a.missedWorkflows.length > 0) {
      evidencePoints.push(`Stopped recurring workflow(s): ${a.missedWorkflows.slice(0, 2).join(', ')}`);
    } else if (a.decliningFeatures.length > 0) {
      evidencePoints.push(`Declining feature usage: ${a.decliningFeatures.slice(0, 2).join(', ')}`);
    }
  } else if (telemetry.hasUsageTelemetry) {
    if (
      isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage) &&
      customer.usageTrendPercentage <= -20
    ) {
      evidencePoints.push(`Usage trend down ${Math.abs(customer.usageTrendPercentage)}% vs prior period`);
    }
    if (lastLoginDays !== null && isUsableTelemetryNumber(customer, 'lastLoginDays', lastLoginDays)) {
      evidencePoints.push(
        lastLoginDays === 0
          ? 'Active login recorded today'
          : steadyBaseline
          ? `Last login ${lastLoginDays} days ago (consistent with prior cadence)`
          : `Last recorded login ${lastLoginDays} days ago`
      );
    }
  }

  if (telemetry.hasSupportTelemetry && openTickets > 0) {
    const urgent = Array.isArray(customer.supportTickets)
      ? customer.supportTickets.filter((t) => t.priority === 'Urgent' && t.status !== 'Resolved').length
      : 0;
    evidencePoints.push(
      urgent > 0
        ? `${openTickets} open support ticket${openTickets > 1 ? 's' : ''} (${urgent} marked urgent)`
        : `${openTickets} open support ticket${openTickets > 1 ? 's' : ''}`
    );
  }

  if (typeof customer.npsScore === 'number' && customer.npsScore <= 6) {
    evidencePoints.push(`Detractor NPS feedback: ${customer.npsScore}/10`);
  } else if (typeof customer.satisfactionScore === 'number' && customer.satisfactionScore <= 5) {
    evidencePoints.push(`Low CSAT feedback: ${customer.satisfactionScore}/10`);
  }

  if (renewalDays !== null && renewalDays <= 30) {
    evidencePoints.push(
      renewalDays === 0 ? 'Contract renewal is due today' : `Contract renews in ${renewalDays} day${renewalDays === 1 ? '' : 's'}`
    );
  }

  if (evidencePoints.length === 0 && customer.risk_reason) {
    evidencePoints.push(customer.risk_reason);
  }

  if (evidencePoints.length === 0 && Array.isArray(customer.topFactors) && customer.topFactors.length > 0) {
    customer.topFactors.slice(0, 2).forEach((f) => {
      if (f.factor && f.factor !== 'Account health benchmark') {
        evidencePoints.push(f.factor);
      }
    });
  }

  let behavioralBaselineContext = '';
  if (onboarding) {
    behavioralBaselineContext = 'Early onboarding account (<= 30 days) — interpret activity gaps as activation support opportunities.';
  } else if (
    customer.analyticsSummary &&
    customer.analyticsSummary.totalEventsPrevious >= 3
  ) {
    const a = customer.analyticsSummary;
    behavioralBaselineContext = steadyBaseline
      ? `Customer usage (${a.totalEventsCurrent} events vs ${a.totalEventsPrevious} baseline) matches their normal cadence.`
      : `Compared against customer's own prior baseline (${a.totalEventsPrevious} → ${a.totalEventsCurrent} events).`;
  } else if (steadyBaseline && telemetry.hasUsageTelemetry) {
    behavioralBaselineContext = 'Recent cadence aligns with this customer’s historical baseline rather than a sudden drop.';
  } else if (telemetry.missingSignals.length > 0) {
    behavioralBaselineContext = `Evaluated from connected signals (${telemetry.availableSignals.join(', ') || 'limited'}); unavailable: ${telemetry.missingSignals.join(', ')}.`;
  } else {
    behavioralBaselineContext = 'Evaluated across connected billing, usage, support, and engagement telemetry.';
  }

  const riskSignalsOnly = evidencePoints.filter((e) => e !== 'Billing is Current');
  const headlineSignals = riskSignalsOnly.length > 0 ? riskSignalsOnly.slice(0, 3) : evidencePoints.slice(0, 2);

  let whyNeedsAttention = '';
  if (headlineSignals.length > 0) {
    whyNeedsAttention = `${headlineSignals.join('; ')}. Urgency: ${urgency.label} (${urgency.actionWindow}) — ${urgency.primaryReason}.`;
  } else if (telemetry.isInsufficientData) {
    whyNeedsAttention = `Insufficient behavioral telemetry (${telemetry.missingSignals.join(', ') || 'missing signals'} unavailable).`;
  } else {
    whyNeedsAttention = `Risk indicators (${resolveEffectiveRiskScore(customer)}/100) warrant ${urgency.label.toLowerCase()} outreach (${urgency.actionWindow}).`;
  }

  return {
    evidencePoints,
    missingSignals: telemetry.missingSignals,
    whyNeedsAttention,
    behavioralBaselineContext
  };
}

export function selectSpecificNextAction(
  customer: Partial<Customer>,
  urgency: UrgencyAssessment
): {
  actionType: AiRetentionActionType;
  concreteNextAction: string;
} {
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  const renewalDays = resolveRenewalDaysLeft(customer);
  const missedWorkflow = customer.analyticsSummary?.missedWorkflows?.[0];
  const decliningFeature = customer.analyticsSummary?.decliningFeatures?.[0];
  const telemetry = assessCustomerTelemetry(customer);
  const openTickets = telemetry.hasSupportTelemetry ? resolveOpenTicketsCount(customer) : 0;
  const rawLastLoginDays = resolveLastLoginDays(customer);
  const lastLoginDays =
    telemetry.hasUsageTelemetry && isUsableTelemetryNumber(customer, 'lastLoginDays', rawLastLoginDays)
      ? rawLastLoginDays
      : null;
  const riskScore = resolveEffectiveRiskScore(customer);
  const onboarding = hasOnboardingStage(customer);

  if (paymentStatus === 'Failed' || paymentStatus === 'Disputed') {
    return {
      actionType: 'Support Recovery',
      concreteNextAction:
        paymentStatus === 'Disputed'
          ? 'Contact billing owner today to resolve chargeback dispute and confirm account continuity.'
          : 'Send updated payment link today and confirm card recovery with billing contact.'
    };
  }
  if (paymentStatus === 'Retried') {
    return {
      actionType: 'Support Recovery',
      concreteNextAction: 'Alert billing contact proactively about payment retry before invoice fails.'
    };
  }
  if (openTickets >= 3 || urgency.acuteTriggers.includes('urgent_support')) {
    return {
      actionType: 'Support Recovery',
      concreteNextAction: `Escalate the ${openTickets || 1} open support ticket${openTickets === 1 ? '' : 's'} with engineering and send a status update today.`
    };
  }
  if (openTickets > 0) {
    return {
      actionType: 'Support Recovery',
      concreteNextAction: `Follow up directly on the ${openTickets} open support ticket${openTickets > 1 ? 's' : ''} to close remaining friction.`
    };
  }
  if (renewalDays !== null && renewalDays <= 14) {
    return {
      actionType: 'Renewal Reminder',
      concreteNextAction:
        renewalDays === 0
          ? 'Confirm contract renewal status and review value priorities with the account owner today.'
          : `Schedule a 15-minute renewal alignment call ahead of renewal in ${renewalDays} day${renewalDays === 1 ? '' : 's'}.`
    };
  }
  if (missedWorkflow) {
    return {
      actionType: 'Product Education',
      concreteNextAction: `Reach out with a targeted check-in on paused "${missedWorkflow}" workflow to unblock adoption.`
    };
  }
  if (decliningFeature) {
    return {
      actionType: 'Product Education',
      concreteNextAction: `Share a short walkthrough focused on declining "${decliningFeature}" usage.`
    };
  }
  if (onboarding) {
    return {
      actionType: 'Product Education',
      concreteNextAction: 'Offer a 15-minute guided onboarding session to help the team reach first value.'
    };
  }
  if (lastLoginDays !== null && lastLoginDays >= 21) {
    return {
      actionType: 'Re-engagement',
      concreteNextAction: `Send a personalized check-in referencing ${lastLoginDays} days of quiet activity and offer a setup review.`
    };
  }
  if (typeof customer.npsScore === 'number' && customer.npsScore <= 6) {
    return {
      actionType: 'Feedback Request',
      concreteNextAction: `Follow up personally on their ${customer.npsScore}/10 NPS score to understand friction and prioritize fixes.`
    };
  }
  if (riskScore >= 86 || (customer.mrr || 0) >= 1500 || customer.plan === 'Enterprise') {
    return {
      actionType: 'VIP Outreach',
      concreteNextAction: 'Book an executive check-in this week to review goals and resolve any adoption blockers.'
    };
  }
  return {
    actionType: 'Personal Check-in',
    concreteNextAction: 'Send a brief personal check-in confirming current priorities and support needs.'
  };
}

/**
 * Computes bounded attention score (0-100):
 * - Risk likelihood is primary (62%)
 * - Urgency tier is co-primary (35%)
 * - Acute multi-signal override bonus (+0-3)
 * - Secondary compounding urgency & narrowing renewal window tie-breaker (max +3.5)
 * - MRR is ONLY a bounded tie-breaker (max +2 points across >= $10k MRR), NEVER allowing healthy high-MRR to beat critical accounts.
 */
export function computeUnifiedPriorityScore(
  customer: Partial<Customer>,
  urgency: UrgencyAssessment,
  acuteOverride: boolean
): number {
  const riskScore = resolveEffectiveRiskScore(customer);
  const urgencyScore =
    urgency.level === 'immediate'
      ? 100
      : urgency.level === 'this_week'
      ? 72
      : urgency.level === 'soon'
      ? 45
      : 15;
  const acuteBonus = acuteOverride ? Math.min(3, Math.max(1, urgency.acuteTriggers.length)) : 0;
  const secondaryUrgencyBoost =
    urgency.reasons.length > 1 ? Math.min(3.5, (urgency.reasons.length - 1) * 0.75) : 0;
  const mrr = Math.max(0, Number(customer.mrr || 0));
  const boundedMrrTieBreaker = mrr > 0 ? Math.min(2, (mrr / 10000) * 2) : 0;

  const raw =
    riskScore * 0.62 +
    urgencyScore * 0.35 +
    acuteBonus +
    secondaryUrgencyBoost +
    boundedMrrTieBreaker;
  return Math.max(1, Math.min(100, Math.round(raw)));
}

export function buildCustomerDraftMessages(
  customer: Partial<Customer>,
  action: AiRetentionActionType,
  concreteNextAction: string,
  tone: 'Empathetic' | 'Professional' | 'Direct' = 'Empathetic',
  senderName: string = 'Customer Success Team'
): {
  whatsappDraft: string;
  emailSubject: string;
  emailDraft: string;
} {
  const firstName = (customer.name || customer.company_name || 'there').split(' ')[0] || 'there';
  const companyName = customer.company_name || customer.name || 'your team';
  const focusFeature =
    customer.analyticsSummary?.missedWorkflows?.[0] ||
    customer.analyticsSummary?.decliningFeatures?.[0] ||
    null;
  const featureClause = focusFeature ? ` around ${focusFeature}` : '';
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  const hasFailedPayment = ['Failed', 'Retried', 'Disputed'].includes(paymentStatus);
  const telemetry = assessCustomerTelemetry(customer);
  const openTickets = telemetry.hasSupportTelemetry ? resolveOpenTicketsCount(customer) : 0;

  let whatsappDraft = '';
  let emailSubject = '';
  let emailDraft = '';

  switch (action) {
    case 'Support Recovery': {
      if (hasFailedPayment && openTickets === 0) {
        whatsappDraft = `Hi ${firstName}, quick heads-up—we noticed a recent billing status update on the ${companyName} account (${paymentStatus}). Let me know if you need an updated payment link so there is no interruption.`;
        emailSubject = `Action needed: Recent payment status for ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nI noticed a recent payment status update (${paymentStatus}) on your ${companyName} account and wanted to reach out directly before it impacts your team's access.\n\nIf you need an updated payment link, invoice copy, or help updating your billing method, reply here and I will help get that resolved.\n\nBest regards,\n${senderName}`;
      } else if (hasFailedPayment && openTickets > 0) {
        whatsappDraft = `Hi ${firstName}, noticed ${companyName} has both a billing update (${paymentStatus}) and an open support ticket. Wanted to follow up personally so we get both resolved cleanly.`;
        emailSubject = `Following up on payment status and open support ticket for ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nI saw your team has an open support request as well as a recent payment update (${paymentStatus}) on the ${companyName} account.\n\nI wanted to follow up personally to help get both sorted smoothly so your workflow${featureClause} continues without disruption.\n\nBest regards,\n${senderName}`;
      } else {
        whatsappDraft = `Hi ${firstName}, following up on your open support ticket${openTickets > 1 ? 's' : ''} for ${companyName}. Want to make sure everything is moving forward and ask if you need anything else right now.`;
        emailSubject = `Following up on your support request for ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nI noticed your team has an open support ticket and wanted to follow up personally to make sure any blockers${featureClause} are being resolved cleanly.\n\nAre you still waiting on anything from our side, or would a brief call help move this forward?\n\nBest regards,\n${senderName}`;
      }
      break;
    }

    case 'Renewal Reminder': {
      const renewalDays = resolveRenewalDaysLeft(customer);
      const timingNote =
        renewalDays === 0
          ? 'is due today'
          : renewalDays !== null
          ? `is coming up in ${renewalDays} day${renewalDays === 1 ? '' : 's'}`
          : 'is coming up soon';
      whatsappDraft = `Hi ${firstName}, your renewal for ${companyName} ${timingNote}. Wanted to check in to ensure your workspace setup aligns with what your team needs next.`;
      emailSubject = `Renewal check-in for ${companyName}`;
      emailDraft = `Hi ${firstName},\n\nYour subscription renewal for ${companyName} ${timingNote}, and I wanted to check in ahead of it to make sure everything is working smoothly for your team${featureClause}.\n\nDo you have 15 minutes this week to review your setup or answer any plan questions?\n\nBest regards,\n${senderName}`;
      break;
    }

    case 'Product Education':
      whatsappDraft = focusFeature
        ? `Hi ${firstName}, quick check-in—did your team hit any friction with ${focusFeature} on ${companyName}? Happy to share a brief walkthrough if helpful.`
        : `Hi ${firstName}, checking in to see if a brief workflow walkthrough for ${companyName} would help your team get set up smoothly this week.`;
      emailSubject = focusFeature
        ? `Quick walkthrough for ${focusFeature} on ${companyName}`
        : `Checking in on your setup for ${companyName}`;
      emailDraft = focusFeature
        ? `Hi ${firstName},\n\nI noticed activity around ${focusFeature} has dipped on ${companyName}'s workspace and wanted to check if your team hit any setup friction.\n\nIf a short walkthrough or configuration check would help, just reply and I will send one over or hop on a quick call.\n\nBest regards,\n${senderName}`
        : `Hi ${firstName},\n\nWanted to check in on how your team's setup for ${companyName} is progressing and share a brief walkthrough if any part of the workflow feels unclear.\n\nLet me know what would be most useful this week.\n\nBest regards,\n${senderName}`;
      break;

    case 'Re-engagement':
      whatsappDraft = `Hi ${firstName}, noticed things have been quieter on ${companyName}'s workspace lately${featureClause}. Did anything block your team, or can we help simplify your workflow?`;
      emailSubject = `Checking in on ${companyName}'s workspace`;
      emailDraft = `Hi ${firstName},\n\nI noticed things have been quieter on ${companyName}'s account recently${featureClause} and wanted to check whether priorities shifted or if any friction got in the way.\n\nIf there is a workflow we can simplify or review together, just reply here.\n\nBest regards,\n${senderName}`;
      break;

    case 'Feedback Request':
      whatsappDraft = `Hi ${firstName}, thank you for sharing feedback recently. What is the single improvement that would make ${companyName}'s experience noticeably better right now?`;
      emailSubject = `Following up on your feedback for ${companyName}`;
      emailDraft = `Hi ${firstName},\n\nI wanted to follow up personally on your recent feedback for ${companyName}. Your perspective helps shape what we fix and improve next.\n\nIf there is a specific workflow blocker or missing capability impacting your team, I would appreciate hearing the details directly.\n\nBest regards,\n${senderName}`;
      break;

    case 'VIP Outreach':
      whatsappDraft = `Hi ${firstName}, reaching out directly to review how ${companyName} is progressing this quarter and confirm nothing is blocking your team.`;
      emailSubject = `Account check-in for ${companyName}`;
      emailDraft = `Hi ${firstName},\n\nI wanted to reach out directly regarding ${companyName}'s workspace${featureClause} to review how the platform is supporting your goals this quarter and check if anything needs immediate attention.\n\nDo you have 15 minutes this week for a focused review?\n\nBest regards,\n${senderName}`;
      break;

    case 'Personal Check-in':
    default:
      if (tone === 'Direct') {
        whatsappDraft = `Hi ${firstName}, checking in on ${companyName}. ${concreteNextAction}`;
        emailSubject = `Quick check-in regarding ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nChecking in briefly on ${companyName}'s workspace. Please let me know if there is any blocker our team can resolve for you this week.\n\nBest regards,\n${senderName}`;
      } else if (tone === 'Professional') {
        whatsappDraft = `Hello ${firstName}, checking in on ${companyName} to ensure your team has everything needed right now.`;
        emailSubject = `Account check-in for ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nI wanted to check in on ${companyName}'s workspace and make sure your team is well supported. Please feel free to reply with any questions or blockers.\n\nBest regards,\n${senderName}`;
      } else {
        whatsappDraft = `Hi ${firstName}, hope your week is going well. Wanted to check in on ${companyName} and see if our team can help with anything right now.`;
        emailSubject = `Quick check-in for ${companyName}`;
        emailDraft = `Hi ${firstName},\n\nI hope your week is going well. I wanted to reach out personally to check in on ${companyName} and make sure nothing is blocking your team.\n\nIf there is anything we can improve or clarify, feel free to reply directly.\n\nBest regards,\n${senderName}`;
      }
      break;
  }

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const emailUnsubscribeFooter = `\n\n---\nTo unsubscribe or manage email preferences, visit: ${origin}/api/communications/unsubscribe?email=${encodeURIComponent(customer.email || '')}`;
  const whatsappOptOutSuffix = `\n\n(Reply STOP to unsubscribe from WhatsApp updates)`;

  return {
    whatsappDraft: whatsappDraft + whatsappOptOutSuffix,
    emailSubject,
    emailDraft: emailDraft + emailUnsubscribeFooter
  };
}

export interface RankedAttentionSortKey {
  priorityScore: number;
  urgencyRank: number;
  riskScore: number;
  acuteCount: number;
  mrr: number;
  id?: string;
}

/**
 * Shared deterministic comparator used across Weekly Brief generation and Action Queue sorting.
 * Priority score (Risk + Urgency primary) -> urgency tier -> risk score -> acute trigger count -> MRR -> stable id.
 */
export function compareRankedAttentionCandidates(
  a: RankedAttentionSortKey,
  b: RankedAttentionSortKey
): number {
  if (b.priorityScore !== a.priorityScore) {
    return b.priorityScore - a.priorityScore;
  }
  if (b.urgencyRank !== a.urgencyRank) return b.urgencyRank - a.urgencyRank;
  if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
  if (b.acuteCount !== a.acuteCount) return b.acuteCount - a.acuteCount;
  if (b.mrr !== a.mrr) return b.mrr - a.mrr;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

export function buildWeeklyAttentionBrief(params: {
  customers: Customer[];
  workspaceId?: string;
  tone?: 'Empathetic' | 'Professional' | 'Direct';
  existingMessages?: RetentionMessage[];
  senderName?: string;
  existingBriefId?: string;
  generatedAt?: string;
  maxResults?: number;
}): WeeklyAttentionBrief {
  const {
    customers = [],
    workspaceId = 'ws-default',
    tone = 'Empathetic',
    existingMessages = [],
    senderName = 'Customer Success Team',
    existingBriefId,
    generatedAt,
    maxResults = WEEKLY_TOP_LIMIT
  } = params;

  const excludedCounts = {
    saved: 0,
    churned: 0,
    insufficientData: 0,
    healthyLowRisk: 0
  };

  interface RankedCandidate {
    item: Top5CustomerPriority;
    urgencyRank: number;
    acuteCount: number;
    riskScore: number;
    mrr: number;
  }

  const qualified: RankedCandidate[] = [];

  for (const customer of customers) {
    const q = evaluatesCustomerForWeeklyAttention(customer);
    if (!q.qualifies) {
      if (q.exclusionReason === 'saved') excludedCounts.saved++;
      else if (q.exclusionReason === 'churned') excludedCounts.churned++;
      else if (q.exclusionReason === 'insufficient_data') excludedCounts.insufficientData++;
      else excludedCounts.healthyLowRisk++;
      continue;
    }

    const telemetry = assessCustomerTelemetry(customer);
    const urgency = assessUrgency(customer);
    const riskScore = resolveEffectiveRiskScore(customer);
    const riskCategory: RiskCategory = isInsufficientDataCustomer(customer)
      ? 'Insufficient Data'
      : getCanonicalRiskCategory(riskScore);
    const originInfo = resolveAnalysisOrigin(customer);
    const evidence = buildEvidenceSummary(customer, urgency);
    const nextActionInfo = selectSpecificNextAction(customer, urgency);
    const priorityScore = computeUnifiedPriorityScore(customer, urgency, q.acuteOverride);
    const drafts = buildCustomerDraftMessages(customer, nextActionInfo.actionType, nextActionInfo.concreteNextAction, tone, senderName);

    const canonicalWaId = buildCanonicalMessageId(workspaceId, customer.id, 'whatsapp');
    const canonicalEmId = buildCanonicalMessageId(workspaceId, customer.id, 'email');
    const isBriefCompatible = (m: RetentionMessage) => {
      const lk = String(m.lifecycleKey || '').trim().toLowerCase();
      return !lk || lk === 'weekly_brief' || lk === 'default' || lk === 'brief';
    };
    const pickBriefMessage = (channel: 'whatsapp' | 'email', canonicalId: string): RetentionMessage | undefined => {
      const candidates = existingMessages.filter(
        (m) => m.id === canonicalId || (m.customerId === customer.id && m.channel === channel && isBriefCompatible(m))
      );
      if (candidates.length === 0) return undefined;
      candidates.sort((a, b) => {
        const precDiff = getMessageStatusPrecedence(b.status) - getMessageStatusPrecedence(a.status);
        if (precDiff !== 0) return precDiff;
        const editDiff = Number(Boolean(b.isUserEdited || b.contentSource === 'user_edited')) - Number(Boolean(a.isUserEdited || a.contentSource === 'user_edited'));
        if (editDiff !== 0) return editDiff;
        if (a.id === canonicalId && b.id !== canonicalId) return -1;
        if (b.id === canonicalId && a.id !== canonicalId) return 1;
        return 0;
      });
      return candidates[0];
    };
    const existingWa = pickBriefMessage('whatsapp', canonicalWaId);
    const existingEm = pickBriefMessage('email', canonicalEmId);

    const whatsappMessageId = existingWa?.id || canonicalWaId;
    const emailMessageId = existingEm?.id || canonicalEmId;

    const preserveWa = Boolean(existingWa && existingWa.content && shouldPreserveExistingDraftContent(existingWa));
    const preserveEm = Boolean(existingEm && existingEm.content && shouldPreserveExistingDraftContent(existingEm));

    const whatsappDraft = preserveWa ? existingWa!.content : drafts.whatsappDraft;
    const emailSubject = preserveEm && existingEm!.subject !== undefined && existingEm!.subject !== ''
      ? existingEm!.subject
      : drafts.emailSubject;
    const emailDraft = preserveEm ? existingEm!.content : drafts.emailDraft;

    const whatsappContentSource: 'generated' | 'user_edited' =
      existingWa?.isUserEdited || existingWa?.contentSource === 'user_edited' ? 'user_edited' : 'generated';
    const emailContentSource: 'generated' | 'user_edited' =
      existingEm?.isUserEdited || existingEm?.contentSource === 'user_edited' ? 'user_edited' : 'generated';

    const whatsappDraftStatus = existingWa ? normalizeMessageStatus(existingWa.status) : 'ready';
    const emailDraftStatus = existingEm ? normalizeMessageStatus(existingEm.status) : 'ready';
    const messageStatus = computeAggregateDraftStatus(whatsappDraftStatus, emailDraftStatus);

    const mrr = Number(customer.mrr ?? 0);
    const supportingMrrLabel =
      telemetry.hasBillingData || mrr > 0 ? `$${mrr.toLocaleString('en-US')}/mo MRR` : 'MRR not connected';

    const enrichedCustomer: Customer = {
      ...customer,
      urgencyLevel: urgency.level,
      urgencyLabel: urgency.label,
      actionWindow: urgency.actionWindow,
      urgencyReason: urgency.primaryReason,
      evidencePoints: evidence.evidencePoints,
      missingSignals: evidence.missingSignals,
      behavioralBaselineContext: evidence.behavioralBaselineContext,
      analysisOrigin: originInfo.origin,
      telemetryCompletenessPercent: telemetry.completenessPercent
    };

    const item: Top5CustomerPriority = {
      customer: enrichedCustomer,
      priorityScore,
      riskScore,
      riskLevel: riskCategory,
      riskCategory,
      urgencyLevel: urgency.level,
      urgencyLabel: urgency.label,
      actionWindow: urgency.actionWindow,
      urgencyReason: urgency.primaryReason,
      revenueAtRisk: mrr,
      supportingMrrLabel,
      whyAtRisk: evidence.whyNeedsAttention,
      evidencePoints: evidence.evidencePoints,
      missingSignals: evidence.missingSignals,
      behavioralBaselineContext: evidence.behavioralBaselineContext,
      recommendedAction: nextActionInfo.actionType,
      recommendedNextAction: nextActionInfo.concreteNextAction,
      confidence: customer.riskConfidence || (telemetry.isInsufficientData ? 'Insufficient Data' : riskScore >= 61 ? 'Medium' : 'Low'),
      completenessPercent: telemetry.completenessPercent,
      analysisOrigin: originInfo.origin,
      analysisOriginLabel: originInfo.label,
      acuteOverride: q.acuteOverride,
      whatsappMessageId,
      whatsappDraft,
      whatsappDraftStatus,
      whatsappContentSource,
      emailMessageId,
      emailSubject,
      emailDraft,
      emailDraftStatus,
      emailContentSource,
      messageStatus,
      riskDimensions: customer.riskDimensions,
      trendDirection: customer.trendDirection,
      signalsChanged: evidence.evidencePoints.slice(0, 4),
      renewalSituation: (() => {
        const renewalDays = resolveRenewalDaysLeft(customer);
        if (renewalDays === null) return 'No renewal date connected';
        if (renewalDays < 0) return `Renewal overdue by ${Math.abs(renewalDays)}d`;
        if (renewalDays === 0) return 'Renewal due today';
        return `Renews in ${renewalDays}d`;
      })(),
      humanApprovalStatus:
        messageStatus === 'sent'
          ? 'sent'
          : messageStatus === 'approved'
          ? 'approved'
          : messageStatus === 'rejected'
          ? 'rejected'
          : 'awaiting_approval'
    };

    qualified.push({
      item,
      urgencyRank: urgency.rank,
      acuteCount: urgency.acuteTriggers.length,
      riskScore,
      mrr
    });
  }

  // Deterministic ranking using shared comparator
  qualified.sort((a, b) =>
    compareRankedAttentionCandidates(
      {
        priorityScore: a.item.priorityScore,
        urgencyRank: a.urgencyRank,
        riskScore: a.riskScore,
        acuteCount: a.acuteCount,
        mrr: a.mrr,
        id: a.item.customer.id
      },
      {
        priorityScore: b.item.priorityScore,
        urgencyRank: b.urgencyRank,
        riskScore: b.riskScore,
        acuteCount: b.acuteCount,
        mrr: b.mrr,
        id: b.item.customer.id
      }
    )
  );

  const hardMax = Math.min(WEEKLY_TOP_LIMIT, Math.max(1, Math.floor(maxResults || WEEKLY_TOP_LIMIT)));
  const selected = qualified.slice(0, hardMax).map((entry, idx) => ({
    ...entry.item,
    rank: idx + 1
  }));

  const nowIso = new Date().toISOString();
  const revenueAtRiskTotal = Math.round(selected.reduce((sum, item) => sum + (item.revenueAtRisk || 0), 0));

  let subtitle = '';
  if (customers.length === 0) {
    subtitle = 'No customer accounts evaluated yet.';
  } else if (selected.length === 0) {
    subtitle = '0 qualifying accounts require intervention this week.';
  } else if (qualified.length < WEEKLY_TOP_LIMIT) {
    subtitle = `Showing ${selected.length} of ${WEEKLY_TOP_LIMIT} max weekly slots — only ${selected.length} account${selected.length === 1 ? '' : 's'} qualified; healthy, saved, churned, and insufficient-data accounts were excluded.`;
  } else {
    subtitle = `Top ${selected.length} prioritized from ${qualified.length} qualifying account${qualified.length === 1 ? '' : 's'} this week.`;
  }

  const insufficientDataNotice =
    excludedCounts.insufficientData > 0
      ? `${excludedCounts.insufficientData} account${excludedCounts.insufficientData === 1 ? ' was' : 's were'} excluded due to Insufficient Data (connect billing, analytics, login, or support telemetry).`
      : undefined;

  return {
    id: existingBriefId || `wkly_${workspaceId}_${nowIso.slice(0, 10)}`,
    workspaceId,
    periodType: 'weekly',
    title:
      selected.length > 0
        ? `Weekly Top ${selected.length} Attention Brief`
        : 'Weekly Attention Brief',
    subtitle,
    generatedAt: generatedAt || nowIso,
    updatedAt: nowIso,
    evaluatedCount: customers.length,
    qualifyingCount: qualified.length,
    excludedCounts,
    revenueAtRiskTotal,
    insufficientDataNotice,
    top5: selected
  };
}
