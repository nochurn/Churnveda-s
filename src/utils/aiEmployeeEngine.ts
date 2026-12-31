import { Customer, Top5CustomerPriority, AiRetentionActionType, RetentionMessage } from '../types';
import {
  WEEKLY_TOP_LIMIT,
  assessUrgency,
  buildCustomerDraftMessages,
  buildEvidenceSummary,
  buildWeeklyAttentionBrief,
  computeUnifiedPriorityScore,
  evaluatesCustomerForWeeklyAttention,
  resolveLastLoginDays,
  resolveOpenTicketsCount,
  resolveEffectiveRiskScore,
  selectSpecificNextAction
} from './weeklyAttentionEngine';
import { assessCustomerTelemetry } from './telemetryCompleteness';

/**
 * Unified priority calculation delegated to weeklyAttentionEngine.
 * Risk likelihood and urgency tier are co-primary; MRR is strictly a bounded tie-breaker
 * and NEVER lets healthy high-MRR accounts outrank genuinely at-risk accounts.
 */
export function calculatePriorityComponents(customer: Customer, maxMrr: number = 3000): {
  priorityScore: number;
  riskPart: number;
  revenuePart: number;
  engagementPart: number;
  supportPart: number;
  riskScore: number;
} {
  const urgency = assessUrgency(customer);
  const qualification = evaluatesCustomerForWeeklyAttention(customer);
  const priorityScore = computeUnifiedPriorityScore(customer, urgency, qualification.acuteOverride);
  const riskScore = resolveEffectiveRiskScore(customer);
  const mrr = Math.max(0, Number(customer.mrr ?? 0));
  const boundedMrrTieBreaker = mrr > 0 ? Math.min(3, (mrr / Math.max(10000, maxMrr)) * 3) : 0;

  return {
    priorityScore,
    riskPart: Math.round(riskScore * 0.62),
    revenuePart: Math.round(boundedMrrTieBreaker),
    engagementPart: Math.round(urgency.level === 'immediate' ? 35 : urgency.level === 'this_week' ? 25 : urgency.level === 'soon' ? 16 : 5),
    supportPart: resolveOpenTicketsCount(customer) > 0 ? 10 : 0,
    riskScore
  };
}

/**
 * Evidence-backed plain English explanation of why a customer needs attention.
 * Never invents missing metrics or labels Insufficient Data as healthy.
 */
export function generatePlainEnglishRiskExplanation(customer: Customer): string {
  const telemetry = assessCustomerTelemetry(customer);
  if (telemetry.isInsufficientData || customer.riskConfidence === 'Insufficient Data' || customer.riskCategory === 'Insufficient Data') {
    return `Limited behavioral telemetry recorded (${telemetry.availableSignals.join(', ') || 'account profile only'}). Missing ${telemetry.missingSignals.join(', ') || 'telemetry signals'} — connect billing, product analytics, or support tickets to evaluate churn signals reliably.`;
  }

  const urgency = assessUrgency(customer);
  const evidence = buildEvidenceSummary(customer, urgency);
  if (evidence.evidencePoints.length > 0) {
    return `${evidence.evidencePoints.join('; ')}. ${evidence.behavioralBaselineContext}`;
  }
  if (customer.risk_reason) {
    return customer.risk_reason;
  }
  return `Connected telemetry matches this customer's normal baseline (${evidence.behavioralBaselineContext}).`;
}

/**
 * Objective, evidence-based "Why this customer?" summary using only verified signals
 * and customer-specific behavioral baselines.
 */
export function generateWhyAtRisk(customer: Customer): string {
  const telemetry = assessCustomerTelemetry(customer);
  if (telemetry.isInsufficientData || customer.riskConfidence === 'Insufficient Data' || customer.riskCategory === 'Insufficient Data') {
    return `Limited telemetry connected (${telemetry.availableSignals.join(', ') || 'basic profile only'}). Missing ${telemetry.missingSignals.join(', ')} — connect integrations or enrich CSV columns before prioritizing outreach.`;
  }

  const urgency = assessUrgency(customer);
  const evidence = buildEvidenceSummary(customer, urgency);
  const mrr = Number(customer.mrr ?? 0);
  const revenueClause =
    telemetry.hasBillingData && mrr > 0
      ? `$${mrr.toLocaleString('en-US')}/mo revenue at risk`
      : 'billing/MRR tracking not yet connected';

  return `${evidence.whyNeedsAttention} (${revenueClause}).`;
}

/**
 * Selects one specific next action grounded in the customer's verified triggers.
 */
export function selectRecommendedAction(customer: Customer): AiRetentionActionType {
  const urgency = assessUrgency(customer);
  return selectSpecificNextAction(customer, urgency).actionType;
}

/**
 * Generates honest, human-sounding draft messages based strictly on observed signals.
 * Never claims unverified benchmarks (e.g. "cut reporting time in half") and never leaks internal AI/risk jargon.
 */
export function generatePersonalizedDrafts(
  customer: Customer,
  action: AiRetentionActionType,
  tone: 'Empathetic' | 'Professional' | 'Direct' = 'Empathetic',
  senderName: string = 'Customer Success Team'
): {
  whatsappDraft: string;
  emailSubject: string;
  emailDraft: string;
} {
  const urgency = assessUrgency(customer);
  const { concreteNextAction } = selectSpecificNextAction(customer, urgency);
  return buildCustomerDraftMessages(customer, action, concreteNextAction, tone, senderName);
}

/**
 * Computes a deterministic rule-based risk score when AI analysis is unavailable,
 * strictly avoiding renewal proximity inflation and insufficient-data guessing.
 */
export function calculateDeterministicRiskScore(customer: Customer): number {
  const existingScore = Number(customer.risk_score ?? customer.riskScore);
  if (!isNaN(existingScore) && existingScore > 0) {
    return Math.min(99, Math.max(5, Math.round(existingScore)));
  }

  const telemetry = assessCustomerTelemetry(customer);
  if (telemetry.isInsufficientData) {
    return 0;
  }

  let score = 15;
  const openTickets = resolveOpenTicketsCount(customer);
  const lastLogin = telemetry.hasUsageTelemetry ? resolveLastLoginDays(customer) : null;
  const paymentStatus = String(customer.paymentStatus || customer.payment_status || '').toLowerCase();

  if (paymentStatus === 'disputed') score += 40;
  else if (paymentStatus === 'failed') score += 36;
  else if (paymentStatus === 'retried') score += 12;

  if (openTickets >= 3) score += 20;
  else if (openTickets > 0) score += 10;

  if (lastLogin !== null) {
    if (lastLogin >= 25) score += 24;
    else if (lastLogin >= 14) score += 14;
  }

  if (typeof customer.usageTrendPercentage === 'number' && customer.usageTrendPercentage <= -50) {
    score += 24;
  } else if (typeof customer.usageTrendPercentage === 'number' && customer.usageTrendPercentage <= -20) {
    score += 14;
  } else if (typeof customer.usageTrendPercentage === 'number' && customer.usageTrendPercentage >= 15) {
    score -= 6;
  }

  if (typeof customer.npsScore === 'number' && customer.npsScore <= 6) {
    score += 12;
  } else if (typeof customer.npsScore === 'number' && customer.npsScore >= 9) {
    score -= 4;
  }

  return Math.min(99, Math.max(5, score));
}

/**
 * Authoritative Weekly Top 5 prioritization entrypoint shared across views.
 * Hard-capped at strictly maximum 5 accounts and excludes saved, churned,
 * Insufficient Data, and healthy low-risk accounts (unless verified acute trigger applies).
 */
export function identifyTop5Priorities(
  customers: Customer[],
  tone: 'Empathetic' | 'Professional' | 'Direct' = 'Empathetic',
  existingMessages: RetentionMessage[] = [],
  limit: number = WEEKLY_TOP_LIMIT,
  senderName: string = 'Customer Success Team'
): Top5CustomerPriority[] {
  const brief = buildWeeklyAttentionBrief({
    customers,
    tone,
    existingMessages,
    senderName,
    maxResults: Math.min(WEEKLY_TOP_LIMIT, limit)
  });
  return brief.top5;
}
