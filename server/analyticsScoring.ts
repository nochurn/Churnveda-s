import type { AnalysisOrigin, Customer, RiskCategory, RiskFactor, UrgencyAssessment, UrgencyLevel } from '../src/types.ts';
import { getCanonicalRiskCategory } from '../src/config/riskThresholds.ts';
import { assessUrgency, resolveAnalysisOrigin } from '../src/utils/weeklyAttentionEngine.ts';
import type { DbAnalyticsCustomerMetric } from './db.ts';
import { isUsableTelemetryNumber, toNullableFiniteNumber } from '../src/utils/telemetryProvenance.ts';

export type RiskConfidenceLevel = 'High' | 'Medium' | 'Low' | 'Insufficient Data';

export type CustomerLifecycleStage = 'onboarding_activation' | 'established' | 'renewal_window' | 'unknown';

export interface AnalyticsEnhancedRiskResult {
  riskScore: number;
  previousRiskScore: number;
  riskScoreDelta: number;
  riskCategory: RiskCategory;
  riskConfidence: RiskConfidenceLevel;
  lifecycleStage: CustomerLifecycleStage;
  usageBaselineNote: string;
  probabilityBasis: 'heuristic_rule_based_not_calibrated';
  scoringSource: Customer['scoringSource'];
  analysisOrigin: AnalysisOrigin;
  riskDataSource: string;
  urgencyLevel: UrgencyLevel;
  urgencyLabel: UrgencyAssessment['label'];
  actionWindow: UrgencyAssessment['actionWindow'];
  urgencyReason: string;
  topFactors: RiskFactor[];
  churnProbability: {
    day30: number;
    day60: number;
    day90: number;
  };
  recommendedAction: string;
}

function resolveLifecycleStage(customer: Partial<Customer>): CustomerLifecycleStage {
  const rawStart = customer.signup_date || customer.startDate || customer.customerSince || customer.created_at;
  let ageDays: number | null = null;
  if (rawStart) {
    const ms = new Date(rawStart).getTime();
    if (Number.isFinite(ms)) {
      ageDays = Math.max(0, Math.floor((Date.now() - ms) / 86400000));
    }
  }
  if (ageDays !== null && ageDays <= 30) {
    return 'onboarding_activation';
  }
  if (typeof customer.renewalDaysLeft === 'number' && customer.renewalDaysLeft >= 0 && customer.renewalDaysLeft <= 30) {
    return 'renewal_window';
  }
  if (ageDays !== null && ageDays > 30) {
    return 'established';
  }
  return 'unknown';
}

/**
 * Evaluates whether a customer actually has enough telemetry to score churn risk
 * vs. needing to report "Insufficient Data".
 */
export function evaluateCustomerSignalCoverage(
  customer: Partial<Customer>,
  analyticsMetric?: DbAnalyticsCustomerMetric | null
): {
  hasBillingSignal: boolean;
  hasAnalyticsSignal: boolean;
  hasLoginSignal: boolean;
  hasSupportSignal: boolean;
  hasRelationshipSignal: boolean;
  categoriesCount: number;
  confidence: RiskConfidenceLevel;
  sources: string[];
} {
  const sources: string[] = [];

  const hasMrr = typeof customer.mrr === 'number' && Number.isFinite(customer.mrr) && customer.mrr > 0;
  const hasPaymentHist = Array.isArray(customer.paymentHistory) && customer.paymentHistory.length > 0;
  const hasPaymentTrouble = ['Failed', 'Retried', 'Disputed'].includes(String(customer.paymentStatus || ''));
  const hasBillingSignal = hasMrr || hasPaymentHist || hasPaymentTrouble;
  if (hasBillingSignal) sources.push('Billing');

  const analyticsEventsTotal =
    (analyticsMetric ? analyticsMetric.events_current + analyticsMetric.events_previous : 0) ||
    (customer.analyticsSummary
      ? customer.analyticsSummary.totalEventsCurrent + customer.analyticsSummary.totalEventsPrevious
      : 0);
  const hasAnalyticsSignal = Boolean(analyticsMetric || customer.analyticsSummary) && analyticsEventsTotal > 0;
  if (hasAnalyticsSignal) {
    const prov = analyticsMetric?.provider_id || customer.analyticsSummary?.providerId || 'Analytics';
    sources.push(formatProviderLabel(prov));
  }

  const loginProv = customer.telemetryProvenance?.lastLoginDays;
  const hasMeasuredLoginProv = Boolean(
    loginProv && loginProv.basis !== 'unavailable' && loginProv.source !== 'stripe' && isUsableTelemetryNumber(customer, 'lastLoginDays', customer.lastLoginDays)
  );
  const hasLoginSignal =
    Boolean(customer.last_login_date || customer.lastLoginDate || customer.last_activity_date) ||
    (toNullableFiniteNumber(customer.last_login_days_ago) !== null && isUsableTelemetryNumber(customer, 'lastLoginDays', customer.last_login_days_ago)) ||
    toNullableFiniteNumber(customer.usage_score_percent) !== null ||
    (Array.isArray(customer.loginHistory) && customer.loginHistory.length > 0) ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    hasMeasuredLoginProv ||
    (isUsableTelemetryNumber(customer, 'lastLoginDays', customer.lastLoginDays) &&
      customer.lastLoginDays > 0 &&
      isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage)) ||
    (isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage) &&
      customer.usageTrendPercentage !== 0);
  if (hasLoginSignal && !hasAnalyticsSignal) sources.push('Product Login');

  const supportProv = customer.telemetryProvenance?.openTicketsCount;
  const hasMeasuredSupportProv = Boolean(
    supportProv && supportProv.basis !== 'unavailable' && supportProv.source !== 'stripe' && isUsableTelemetryNumber(customer, 'openTicketsCount', customer.openTicketsCount)
  );
  const hasSupportSignal =
    (Array.isArray(customer.supportTickets) && customer.supportTickets.length > 0) ||
    (toNullableFiniteNumber(customer.open_support_tickets) !== null && isUsableTelemetryNumber(customer, 'openTicketsCount', customer.open_support_tickets)) ||
    toNullableFiniteNumber(customer.tickets30Days) !== null ||
    toNullableFiniteNumber(customer.support_tickets) !== null ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    hasMeasuredSupportProv ||
    (isUsableTelemetryNumber(customer, 'openTicketsCount', customer.openTicketsCount) && customer.openTicketsCount > 0);
  if (hasSupportSignal) sources.push('Support');

  const emailProv = customer.telemetryProvenance?.emailOpenRate;
  const hasRelationshipSignal =
    isUsableTelemetryNumber(customer, 'npsScore', customer.npsScore) ||
    (isUsableTelemetryNumber(customer, 'emailOpenRate', customer.emailOpenRate) &&
      (Boolean(customer.isDemo || customer.is_demo_data) ||
        Boolean(emailProv && emailProv.source !== 'stripe' && emailProv.basis !== 'unavailable') ||
        customer.emailOpenRate !== 40));
  if (hasRelationshipSignal) sources.push('Engagement');

  const usageOrAnalyticsCount = hasAnalyticsSignal || hasLoginSignal ? 1 : 0;
  const categoriesCount =
    (hasBillingSignal ? 1 : 0) +
    usageOrAnalyticsCount +
    (hasSupportSignal ? 1 : 0) +
    (hasRelationshipSignal ? 1 : 0);

  let confidence: RiskConfidenceLevel = 'Insufficient Data';
  if (categoriesCount >= 3) {
    confidence = 'High';
  } else if (categoriesCount === 2 || (hasAnalyticsSignal && analyticsEventsTotal >= 5)) {
    confidence = 'Medium';
  } else if (categoriesCount === 1 && (hasPaymentTrouble || hasSupportSignal || hasAnalyticsSignal)) {
    confidence = 'Low';
  }

  return {
    hasBillingSignal,
    hasAnalyticsSignal,
    hasLoginSignal,
    hasSupportSignal,
    hasRelationshipSignal,
    categoriesCount,
    confidence,
    sources
  };
}

function formatProviderLabel(providerId: string): string {
  switch (providerId) {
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
      return providerId;
  }
}

/**
 * Computes baseline-relative churn risk integrating real product analytics signals
 * without penalizing low-volume steady customers or double-counting correlated signals.
 */
export function computeAnalyticsAwareRiskScore(
  customer: Customer,
  analyticsMetric?: DbAnalyticsCustomerMetric | null
): AnalyticsEnhancedRiskResult {
  const previousRiskScore =
    typeof customer.riskScore === 'number' && Number.isFinite(customer.riskScore)
      ? Math.round(customer.riskScore)
      : 20;

  const coverage = evaluateCustomerSignalCoverage(customer, analyticsMetric);
  const lifecycleStage = resolveLifecycleStage(customer);

  // If neither billing trouble, support tickets, login history, nor real analytics exist:
  // Never carry over a stale numeric score as if it were evidence-backed.
  if (coverage.confidence === 'Insufficient Data') {
    const insufficientUrgency = assessUrgency({
      ...customer,
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      riskConfidence: 'Insufficient Data',
      scoringSource: 'insufficient-data'
    });
    return {
      riskScore: 0,
      previousRiskScore,
      riskScoreDelta: 0 - previousRiskScore,
      riskCategory: 'Insufficient Data',
      riskConfidence: 'Insufficient Data',
      lifecycleStage,
      usageBaselineNote: 'No customer usage baseline established yet; connect billing, product analytics, or login telemetry.',
      probabilityBasis: 'heuristic_rule_based_not_calibrated',
      scoringSource: 'insufficient-data',
      analysisOrigin: 'insufficient_data',
      riskDataSource: coverage.sources.join(' + ') || 'Profile Only (Insufficient Telemetry)',
      urgencyLevel: insufficientUrgency.level,
      urgencyLabel: insufficientUrgency.label,
      actionWindow: insufficientUrgency.actionWindow,
      urgencyReason: insufficientUrgency.primaryReason,
      topFactors: [
        {
          factor: 'Insufficient telemetry data',
          points: 0,
          description:
            'Connect a product analytics source (PostHog, Mixpanel, Amplitude), billing, or support integration to evaluate reliable churn signals.',
          category: 'usage'
        }
      ],
      churnProbability: { day30: 0, day60: 0, day90: 0 },
      recommendedAction: 'Connect billing or product analytics to establish a usage baseline'
    };
  }

  let score = 15; // neutral healthy baseline
  const factors: RiskFactor[] = [];

  // ---------------------------------------------------------------------------
  // 1. Billing Signals (max 40 pts)
  // ---------------------------------------------------------------------------
  if (customer.paymentStatus === 'Failed') {
    score += 36;
    factors.push({
      factor: 'Subscription payment failed on current cycle',
      points: 36,
      description: 'Recurring payment failed; account faces involuntary churn unless payment details are updated.',
      category: 'payment'
    });
  } else if (customer.paymentStatus === 'Disputed') {
    score += 40;
    factors.push({
      factor: 'Chargeback dispute filed via card issuer',
      points: 40,
      description: 'Payment dispute detected; requires immediate billing and executive resolution.',
      category: 'payment'
    });
  } else if (customer.paymentStatus === 'Retried') {
    score += 18;
    factors.push({
      factor: 'Payment retry in progress',
      points: 18,
      description: 'Recent charge required retry after bank hold or card issue.',
      category: 'payment'
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Product Usage & Analytics Engagement Pillar (capped at 42 pts to prevent
  // double-counting correlated inactivity + event drop + feature decline)
  // Baseline-relative: low steady usage (e.g. 4 -> 4 events) is NOT penalized!
  // ---------------------------------------------------------------------------
  let usagePillarPoints = 0;

  const eventsCurr = analyticsMetric?.events_current ?? customer.analyticsSummary?.totalEventsCurrent ?? null;
  const eventsPrev = analyticsMetric?.events_previous ?? customer.analyticsSummary?.totalEventsPrevious ?? null;
  const analyticsChange =
    analyticsMetric?.usage_change_percent ?? customer.analyticsSummary?.usageChangePercent ?? null;
  const wauCurr = analyticsMetric?.wau_current ?? customer.analyticsSummary?.wauCurrent ?? null;
  const wauPrev = analyticsMetric?.wau_previous ?? customer.analyticsSummary?.wauPrevious ?? null;
  const decliningFeatures =
    analyticsMetric?.declining_features_json ?? customer.analyticsSummary?.decliningFeatures ?? [];
  const missedWorkflows =
    analyticsMetric?.missed_workflows_json ?? customer.analyticsSummary?.missedWorkflows ?? [];

  let lastActiveDays: number | null = isUsableTelemetryNumber(customer, 'lastLoginDays', customer.lastLoginDays)
    ? customer.lastLoginDays
    : null;
  const lastActiveAt = analyticsMetric?.last_active_at ?? customer.analyticsSummary?.lastActiveAt ?? null;
  if (lastActiveAt) {
    const ms = new Date(lastActiveAt).getTime();
    if (Number.isFinite(ms)) {
      lastActiveDays = Math.max(0, Math.floor((Date.now() - ms) / 86400000));
    }
  }

  // A. Baseline-relative event contraction (requires prior baseline >= 3 events)
  if (
    eventsCurr !== null &&
    eventsPrev !== null &&
    eventsPrev >= 3 &&
    analyticsChange !== null
  ) {
    if (analyticsChange <= -60) {
      usagePillarPoints += 26;
      factors.push({
        factor: `Sharp product activity contraction (${Math.round(analyticsChange)}% vs prior baseline)`,
        points: 26,
        description: `Tracked product events dropped from ${eventsPrev} to ${eventsCurr} compared to this customer's prior period baseline.`,
        category: 'usage'
      });
    } else if (analyticsChange <= -25) {
      usagePillarPoints += 15;
      factors.push({
        factor: `Declining product activity (${Math.round(analyticsChange)}% vs prior baseline)`,
        points: 15,
        description: `Tracked events fell from ${eventsPrev} to ${eventsCurr} against their own prior baseline.`,
        category: 'usage'
      });
    } else if (analyticsChange >= 15) {
      usagePillarPoints -= 6; // Healthy expansion offset
    }
  } else if (
    !coverage.hasAnalyticsSignal &&
    isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage) &&
    customer.usageTrendPercentage !== 0
  ) {
    const clampedTrend = Math.max(-100, customer.usageTrendPercentage);
    if (clampedTrend <= -50) {
      usagePillarPoints += 24;
      factors.push({
        factor: `Severe usage contraction (${clampedTrend}%)`,
        points: 24,
        description: 'Core product usage dropped over 50% compared to prior baseline.',
        category: 'usage'
      });
    } else if (clampedTrend <= -20) {
      usagePillarPoints += 14;
      factors.push({
        factor: `Usage decline (${clampedTrend}%)`,
        points: 14,
        description: 'Product engagement contracted compared to prior period.',
        category: 'usage'
      });
    } else if (clampedTrend > 15) {
      usagePillarPoints -= 6;
    }
  }

  // B. Inactivity vs customer's active history (avoid false positives for steady low-cadence/monthly customers)
  const hasSteadyBaseline =
    (eventsCurr !== null && eventsPrev !== null && eventsPrev >= 2 && eventsCurr >= Math.floor(eventsPrev * 0.75)) ||
    (!coverage.hasAnalyticsSignal &&
      typeof customer.usageTrendPercentage === 'number' &&
      customer.usageTrendPercentage >= -15);
  const isNewOnboardingAccount = lifecycleStage === 'onboarding_activation';

  if ((coverage.hasAnalyticsSignal || coverage.hasLoginSignal) && typeof lastActiveDays === 'number') {
    if (lastActiveDays >= 25 && !(hasSteadyBaseline && lastActiveDays < 35)) {
      const add = Math.min(isNewOnboardingAccount ? 16 : 24, Math.max(8, 36 - usagePillarPoints));
      if (add > 0) {
        usagePillarPoints += add;
        factors.push({
          factor: isNewOnboardingAccount
            ? `Onboarding activation gap (${lastActiveDays}d since activity)`
            : `No product activity in ${lastActiveDays} days`,
          points: add,
          description: isNewOnboardingAccount
            ? 'New account has limited early activation activity — guide them to first value rather than treating this as established churn.'
            : 'Customer has had zero recorded sessions or feature events beyond normal cadence.',
          category: 'usage'
        });
      }
    } else if (lastActiveDays >= 14 && !hasSteadyBaseline) {
      const add = Math.min(isNewOnboardingAccount ? 10 : 14, Math.max(5, 28 - usagePillarPoints));
      if (add > 0) {
        usagePillarPoints += add;
        factors.push({
          factor: isNewOnboardingAccount
            ? `Early onboarding check-in needed (${lastActiveDays}d quiet)`
            : `Account quiet for ${lastActiveDays} days`,
          points: add,
          description: isNewOnboardingAccount
            ? 'New workspace has not returned within the first two weeks; confirm onboarding blockers.'
            : 'Recency slipped past 14 days without matching steady baseline activity.',
          category: 'usage'
        });
      }
    }
  }

  // C. Core feature decline / missed recurring workflows / reduced WAU (additive within cap 48)
  if (missedWorkflows.length > 0 && usagePillarPoints < 48) {
    const add = Math.min(12, 48 - usagePillarPoints);
    if (add > 0) {
      usagePillarPoints += add;
      factors.push({
        factor: `Missed recurring workflow (${missedWorkflows.slice(0, 2).join(', ')})`,
        points: add,
        description: `Previously repeated feature workflow(s) (${missedWorkflows.slice(0, 3).join(', ')}) had zero usage in the current period.`,
        category: 'usage'
      });
    }
  } else if (decliningFeatures.length > 0 && usagePillarPoints < 48) {
    const add = Math.min(9, 48 - usagePillarPoints);
    if (add > 0) {
      usagePillarPoints += add;
      factors.push({
        factor: `Declining adoption in ${decliningFeatures.slice(0, 2).join(', ')}`,
        points: add,
        description: `Usage dropped significantly across key feature(s): ${decliningFeatures.slice(0, 3).join(', ')}.`,
        category: 'usage'
      });
    }
  }

  if (wauPrev !== null && wauCurr !== null && wauPrev >= 2 && wauCurr < wauPrev && usagePillarPoints < 48) {
    const wauDropPct = Math.round(((wauPrev - wauCurr) / wauPrev) * 100);
    if (wauDropPct >= 30) {
      const add = Math.min(8, 48 - usagePillarPoints);
      if (add > 0) {
        usagePillarPoints += add;
        factors.push({
          factor: `Active users contracted (${wauPrev} → ${wauCurr} WAU)`,
          points: add,
          description: `Weekly active team members declined by ${wauDropPct}% vs prior period.`,
          category: 'usage'
        });
      }
    }
  }

  score += Math.max(-10, Math.min(48, usagePillarPoints));

  // ---------------------------------------------------------------------------
  // 3. Support Friction Pillar (max 22 pts)
  // ---------------------------------------------------------------------------
  const safeOpenTickets =
    coverage.hasSupportSignal && isUsableTelemetryNumber(customer, 'openTicketsCount', customer.openTicketsCount)
      ? customer.openTicketsCount
      : null;
  if (safeOpenTickets !== null && safeOpenTickets >= 3) {
    score += 20;
    factors.push({
      factor: `${safeOpenTickets} unresolved support tickets`,
      points: 20,
      description: 'Multiple open support conversations indicate unresolved product friction.',
      category: 'support'
    });
  } else if (safeOpenTickets !== null && safeOpenTickets > 0) {
    score += 10;
    factors.push({
      factor: `${safeOpenTickets} open support ticket${safeOpenTickets > 1 ? 's' : ''}`,
      points: 10,
      description: 'Active support inquiry requires timely follow-up.',
      category: 'support'
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Relationship Signals (Renewal proximity drives Urgency ONLY, never churn risk probability)
  // ---------------------------------------------------------------------------
  if (typeof customer.npsScore === 'number' && customer.npsScore <= 6) {
    score += 12;
    factors.push({
      factor: `Detractor NPS (${customer.npsScore}/10)`,
      points: 12,
      description: 'Low satisfaction feedback indicates elevated churn likelihood.',
      category: 'engagement'
    });
  }

  const finalScore = Math.min(100, Math.max(5, Math.round(score)));
  const riskCategory = getCanonicalRiskCategory(finalScore);
  const topFactors: RiskFactor[] =
    factors.length > 0
      ? factors.sort((a, b) => b.points - a.points).slice(0, 4)
      : [
          {
            factor: 'Steady baseline engagement across connected sources',
            points: 0,
            description: `Observed signals (${coverage.sources.join(', ')}) match or exceed prior baseline thresholds.`,
            category: 'usage'
          }
        ];

  const usageBaselineNote =
    isNewOnboardingAccount
      ? 'Account is in its first 30 days (onboarding/activation stage) — interpret risk as activation friction until baseline stabilizes.'
      : hasSteadyBaseline
      ? 'Activity is consistent with this customer’s own prior baseline; low-volume steady cadence is not penalized.'
      : eventsPrev !== null && eventsPrev >= 3
      ? `Evaluated against this customer's prior period baseline (${eventsPrev} → ${eventsCurr ?? 0} events).`
      : 'Partial baseline available; connect product analytics for customer-specific cadence comparisons.';

  const urgency = assessUrgency({
    ...customer,
    riskScore: finalScore,
    riskCategory,
    riskConfidence: coverage.confidence,
    scoringSource: coverage.hasAnalyticsSignal ? 'analytics-enhanced' : 'rule-based-fallback'
  });

  const scoringSource: Customer['scoringSource'] = coverage.hasAnalyticsSignal ? 'analytics-enhanced' : 'rule-based-fallback';
  const origin = resolveAnalysisOrigin({
    ...customer,
    isAiAnalyzed: false,
    scoringSource
  }).origin;

  const recommendedAction =
    customer.paymentStatus === 'Failed' || customer.paymentStatus === 'Disputed'
      ? 'Send payment update link & schedule immediate billing check-in'
      : isNewOnboardingAccount && (finalScore >= 40 || (typeof lastActiveDays === 'number' && lastActiveDays >= 10))
      ? 'Offer guided onboarding session to help the team reach first value'
      : missedWorkflows.length > 0
      ? `Re-engage team on dropped workflow (${missedWorkflows[0]}) with quick walkthrough`
      : decliningFeatures.length > 0
      ? `Share targeted workflow guide for declining feature (${decliningFeatures[0]})`
      : (customer.openTicketsCount || 0) >= 2
      ? 'Escalate open support tickets & follow up personally'
      : finalScore >= 61
      ? 'Schedule founder check-in and value review ahead of renewal'
      : 'Maintain proactive lifecycle check-ins and monitor usage baseline';

  return {
    riskScore: finalScore,
    previousRiskScore,
    riskScoreDelta: finalScore - previousRiskScore,
    riskCategory,
    riskConfidence: coverage.confidence,
    lifecycleStage,
    usageBaselineNote,
    probabilityBasis: 'heuristic_rule_based_not_calibrated',
    scoringSource,
    analysisOrigin: origin,
    riskDataSource: coverage.sources.join(' + '),
    urgencyLevel: urgency.level,
    urgencyLabel: urgency.label,
    actionWindow: urgency.actionWindow,
    urgencyReason: urgency.primaryReason,
    topFactors,
    churnProbability: {
      day30: Math.min(95, Math.round(finalScore * 0.72)),
      day60: Math.min(97, Math.round(finalScore * 0.86)),
      day90: finalScore
    },
    recommendedAction
  };
}
