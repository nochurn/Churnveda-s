import {
  Customer,
  CustomerRetentionAction,
  HealthPillars,
  CohortMonthRecord,
  ChurnReasonStats
} from '../types';
import { isAtRiskScore, isInsufficientDataCustomer } from '../config/riskThresholds';
import { assessCustomerTelemetry } from './telemetryCompleteness';
import {
  assessUrgency,
  buildCustomerDraftMessages,
  buildEvidenceSummary,
  computeUnifiedPriorityScore,
  evaluatesCustomerForWeeklyAttention,
  resolveLastLoginDays,
  resolveOpenTicketsCount,
  resolveRenewalDaysLeft,
  selectSpecificNextAction
} from './weeklyAttentionEngine';

/**
 * Bounded MRR supporting factor (never lets healthy high-MRR outrank at-risk customers).
 * Preserved as a helper export for compatibility while removing old 2.5x/5x domination.
 */
export function calculateMrrWeight(mrr: number): number {
  const safe = Math.max(0, Number(mrr || 0));
  return Math.min(1.08, 1.0 + (safe / 10000) * 0.08);
}

/**
 * Delegates urgency evaluation to the authoritative weeklyAttentionEngine.
 * Fixes renewalDaysLeft === 0 falsy bug and keeps churn risk separate from urgency.
 */
export function calculateUrgencyMultiplier(customer: Partial<Customer>): { multiplier: number; reason: string } {
  const u = assessUrgency(customer);
  const multiplier =
    u.level === 'immediate'
      ? 1.5
      : u.level === 'this_week'
      ? 1.3
      : u.level === 'soon'
      ? 1.1
      : 1.0;
  return { multiplier, reason: u.primaryReason };
}

/**
 * Unified Priority Score (1 - 100) backed by weeklyAttentionEngine.
 * Replaces legacy "Risk * MRR Weight * Urgency" formula so MRR never distorts risk ranking.
 */
export function calculatePriorityScore(customer: Customer): number {
  const u = assessUrgency(customer);
  const q = evaluatesCustomerForWeeklyAttention(customer);
  return computeUnifiedPriorityScore(customer, u, q.acuteOverride);
}

/**
 * Honest 5-Pillar Health Calculator.
 * Missing telemetry yields `null` pillar values instead of fabricating fake defaults
 * like `lastLoginDays || 10`, `emailOpenRate || 15`, `npsScore || 50`, or `renewalDaysLeft || 45`.
 */
export function calculateHealthPillars(customer: Customer): HealthPillars {
  if (customer.healthPillars) return customer.healthPillars;

  const telemetry = assessCustomerTelemetry(customer);
  const lastLogin = resolveLastLoginDays(customer);
  const openTickets = resolveOpenTicketsCount(customer);
  const renewalDays = resolveRenewalDaysLeft(customer);

  // 1. Product Adoption (null when usage/analytics telemetry unavailable)
  let productScore: number | null = null;
  let seatUtilizationRate: number | null = null;
  if (telemetry.hasUsageTelemetry) {
    const usageChange = customer.analyticsSummary?.usageChangePercent ?? customer.usageTrendPercentage;
    const usageDrop = typeof usageChange === 'number' ? Math.max(0, -usageChange) : 0;
    const loginInactivity = lastLogin !== null ? Math.min(100, (lastLogin / 30) * 100) : 0;
    seatUtilizationRate =
      typeof customer.activeSeats === 'number' && typeof customer.totalSeats === 'number' && customer.totalSeats > 0
        ? Math.round((customer.activeSeats / customer.totalSeats) * 100)
        : null;
    const seatPenalty = seatUtilizationRate !== null ? (100 - seatUtilizationRate) * 0.2 : 0;
    const divisor = seatUtilizationRate !== null ? 1.0 : 0.8;
    productScore = Math.min(100, Math.round(((loginInactivity * 0.45) + (usageDrop * 0.35) + seatPenalty) / divisor));
  }

  // 2. Billing Health (null if neither payment status nor billing telemetry connected)
  let billingScore: number | null = null;
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '');
  if (paymentStatus === 'Failed' || paymentStatus === 'Disputed') {
    billingScore = 95;
  } else if (paymentStatus === 'Retried') {
    billingScore = 65;
  } else if (telemetry.hasBillingData) {
    billingScore = 15;
  }

  // 3. Support Health (null if no support telemetry recorded)
  let supportScore: number | null = null;
  if (telemetry.hasSupportTelemetry) {
    const ticketPenalty = Math.min(70, openTickets * 22);
    supportScore = Math.min(100, Math.max(10, ticketPenalty + (lastLogin !== null && lastLogin > 14 ? 20 : 5)));
  }

  // 4. Relationship Health (null when neither NPS nor real login recency exists)
  let relationshipScore: number | null = null;
  if (typeof customer.npsScore === 'number' || (telemetry.hasUsageTelemetry && lastLogin !== null)) {
    const npsDeficit = typeof customer.npsScore === 'number' ? Math.max(0, (10 - customer.npsScore) * 10) : null;
    const inactivityRisk = lastLogin !== null ? Math.min(100, lastLogin * 2.5) : null;
    if (npsDeficit !== null && inactivityRisk !== null) {
      relationshipScore = Math.min(100, Math.round(inactivityRisk * 0.6 + npsDeficit * 0.4));
    } else if (npsDeficit !== null) {
      relationshipScore = Math.min(100, Math.round(npsDeficit));
    } else if (inactivityRisk !== null) {
      relationshipScore = Math.min(100, Math.round(inactivityRisk));
    }
  }

  // 5. Engagement Health (null when emailOpenRate/engagement telemetry missing)
  let engagementScore: number | null = null;
  if (
    telemetry.hasEngagementTelemetry &&
    typeof customer.emailOpenRate === 'number' &&
    (Boolean(customer.isDemo || customer.is_demo_data) || customer.emailOpenRate !== 40)
  ) {
    engagementScore = Math.min(100, Math.max(10, Math.round(100 - customer.emailOpenRate * 2.2)));
  }

  let rootCauseDiagnosis = 'Connected telemetry is within normal customer baseline thresholds.';
  if (telemetry.isInsufficientData || isInsufficientDataCustomer(customer)) {
    rootCauseDiagnosis = `Insufficient telemetry (${telemetry.availableSignals.join(', ') || 'basic profile only'}). Missing ${telemetry.missingSignals.join(', ')}.`;
  } else if ((billingScore ?? 0) >= 80) {
    rootCauseDiagnosis = 'Recent payment charge failed or requires immediate billing recovery to prevent involuntary churn.';
  } else if ((productScore ?? 0) >= 75) {
    rootCauseDiagnosis = 'Significant contraction in active usage or recurring product workflows against prior baseline.';
  } else if ((supportScore ?? 0) >= 70) {
    rootCauseDiagnosis = 'Multiple unresolved support tickets indicate active product friction.';
  } else if ((relationshipScore ?? 0) >= 70) {
    rootCauseDiagnosis = 'Low NPS or prolonged disengagement recorded across customer contacts.';
  } else if (isAtRiskScore(customer.riskScore)) {
    rootCauseDiagnosis = 'Verified risk indicators across connected telemetry warrant timely Customer Success outreach.';
  }

  return {
    productScore,
    billingScore,
    supportScore,
    relationshipScore,
    engagementScore,
    rootCauseDiagnosis,
    seatUtilizationRate,
    activeSeats: typeof customer.activeSeats === 'number' ? customer.activeSeats : null,
    totalSeats: typeof customer.totalSeats === 'number' ? customer.totalSeats : null,
    renewalDaysLeft: renewalDays,
    championLastActiveDays: telemetry.hasUsageTelemetry ? lastLogin : null
  };
}

/**
 * Generates Ranked Action Queue Items aligned with the authoritative weeklyAttentionEngine.
 * Excludes saved, churned, Insufficient Data, and healthy non-acute customers.
 */
export function generateActionQueue(customers: Customer[]): CustomerRetentionAction[] {
  const qualifiedList = customers.filter((c) => evaluatesCustomerForWeeklyAttention(c).qualifies);

  const scored = qualifiedList.map((c) => {
    const urgency = assessUrgency(c);
    const evidence = buildEvidenceSummary(c, urgency);
    const nextAction = selectSpecificNextAction(c, urgency);
    const priorityScore = computeUnifiedPriorityScore(c, urgency, evaluatesCustomerForWeeklyAttention(c).acuteOverride);
    const drafts = buildCustomerDraftMessages(c, nextAction.actionType, nextAction.concreteNextAction);

    const draft = c.retentionRecommendation
      ? {
          subject:
            c.retentionRecommendation.emailScript.split('\n')[0].replace(/^Subject:\s*/i, '') ||
            drafts.emailSubject,
          body: c.retentionRecommendation.emailScript,
          channel: c.retentionRecommendation.suggestedChannel || 'Email',
          effortMinutes: c.retentionRecommendation.effortMinutes || 20
        }
      : {
          subject: drafts.emailSubject,
          body: drafts.emailDraft,
          channel: 'Email',
          effortMinutes: urgency.level === 'immediate' ? 15 : 20
        };

    const daysForDue = urgency.level === 'immediate' ? 0 : urgency.level === 'this_week' ? 3 : 7;

    return {
      id: `act-${c.id}`,
      customerId: c.id,
      customerName: c.name,
      companyCity: c.companyCity || '',
      adminName: c.adminName || (c.email ? c.email.split('@')[0] : c.name),
      ownerEmail: c.owner || '',
      priorityRank: 0,
      priorityScore,
      urgencyLevel: urgency.level,
      urgencyLabel: urgency.label,
      actionWindow: urgency.actionWindow,
      urgencyReason: urgency.primaryReason,
      mrr: c.mrr,
      riskScore: c.riskScore,
      whyAtRisk: evidence.whyNeedsAttention,
      recommendedAction: nextAction.concreteNextAction,
      actionEmailDraft: draft,
      status: 'pending' as const,
      assignedTo: c.owner || 'Unassigned',
      dueDate: new Date(Date.now() + 86400000 * daysForDue).toISOString().split('T')[0]
    };
  });

  scored.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
    return b.mrr - a.mrr;
  });

  return scored.map((item, index) => ({
    ...item,
    priorityRank: index + 1
  }));
}

/**
 * Closed-loop cohort and churn attribution records are derived from real workspace customer data.
 */
export const INITIAL_COHORTS: CohortMonthRecord[] = [];
export const INITIAL_CHURN_REASONS: ChurnReasonStats[] = [];
