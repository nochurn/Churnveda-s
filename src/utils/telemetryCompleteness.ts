import { Customer } from '../types';

export interface CustomerTelemetryCompleteness {
  completenessPercent: number;
  hasBillingData: boolean;
  hasUsageTelemetry: boolean;
  hasSupportTelemetry: boolean;
  hasEngagementTelemetry: boolean;
  isInsufficientData: boolean;
  availableSignals: string[];
  missingSignals: string[];
}

export interface PortfolioTelemetrySummary {
  totalCustomers: number;
  hasBillingData: boolean;
  hasMrrValues: boolean;
  hasUsageData: boolean;
  hasSupportData: boolean;
  avgCompletenessPercent: number;
  insufficientDataCount: number;
}

/**
 * Evaluates which real telemetry signals exist for a customer without
 * confusing missing telemetry with low churn risk.
 */
export function assessCustomerTelemetry(customer: Partial<Customer>): CustomerTelemetryCompleteness {
  const missing: string[] = [];
  const available: string[] = [];

  const hasMrr = typeof customer.mrr === 'number' && Number.isFinite(customer.mrr) && customer.mrr > 0;
  const hasPaymentHist = Array.isArray(customer.paymentHistory) && customer.paymentHistory.length > 0;
  const hasExplicitBilling =
    hasMrr ||
    hasPaymentHist ||
    Boolean(customer.payment_status) ||
    customer.paymentStatus === 'Failed' ||
    customer.paymentStatus === 'Retried' ||
    customer.paymentStatus === 'Disputed';

  if (hasExplicitBilling) {
    available.push('Billing & MRR');
  } else {
    missing.push('Billing / MRR');
  }

  const hasLoginSignal =
    Boolean(customer.last_login_date || customer.lastLoginDate || customer.last_activity_date) ||
    typeof customer.last_login_days_ago === 'number' ||
    (Array.isArray(customer.loginHistory) && customer.loginHistory.length > 0) ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    Boolean(customer.analyticsSummary) ||
    (typeof customer.lastLoginDays === 'number' && customer.lastLoginDays > 0 && customer.usageTrendPercentage !== undefined);

  const hasUsageTrend =
    (typeof customer.usageTrendPercentage === 'number' &&
      Number.isFinite(customer.usageTrendPercentage) &&
      (customer.usageTrendPercentage !== 0 || typeof customer.usage_score_percent === 'number')) ||
    Boolean(customer.analyticsSummary);

  const hasUsageTelemetry = hasLoginSignal || hasUsageTrend;
  if (hasUsageTelemetry) {
    available.push('Login & Product Activity');
  } else {
    missing.push('Product Login / Usage Activity');
  }

  const hasSupportTelemetry =
    (Array.isArray(customer.supportTickets) && customer.supportTickets.length > 0) ||
    typeof customer.open_support_tickets === 'number' ||
    typeof customer.tickets30Days === 'number' ||
    typeof customer.support_tickets === 'number' ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    (typeof customer.openTicketsCount === 'number' && customer.openTicketsCount > 0);

  if (hasSupportTelemetry) {
    available.push('Support Tickets');
  } else {
    missing.push('Support / Ticket History');
  }

  const hasEngagementTelemetry =
    typeof customer.npsScore === 'number' ||
    typeof customer.emailOpenRate === 'number' && (Boolean(customer.isDemo || customer.is_demo_data) || customer.emailOpenRate !== 40);

  if (hasEngagementTelemetry) {
    available.push('Email / NPS Engagement');
  } else {
    missing.push('Email / NPS Engagement');
  }

  const totalPillars = 4;
  const completenessPercent = Math.round((available.length / totalPillars) * 100);
  const isInsufficientData = available.length <= 1;

  return {
    completenessPercent,
    hasBillingData: hasExplicitBilling,
    hasUsageTelemetry,
    hasSupportTelemetry,
    hasEngagementTelemetry,
    isInsufficientData,
    availableSignals: available,
    missingSignals: missing
  };
}

export function summarizePortfolioTelemetry(customers: Customer[]): PortfolioTelemetrySummary {
  if (!Array.isArray(customers) || customers.length === 0) {
    return {
      totalCustomers: 0,
      hasBillingData: false,
      hasMrrValues: false,
      hasUsageData: false,
      hasSupportData: false,
      avgCompletenessPercent: 0,
      insufficientDataCount: 0
    };
  }

  let mrrCount = 0;
  let billingCount = 0;
  let usageCount = 0;
  let supportCount = 0;
  let totalCompleteness = 0;
  let insufficientDataCount = 0;

  for (const c of customers) {
    const t = assessCustomerTelemetry(c);
    if ((c.mrr || 0) > 0) mrrCount++;
    if (t.hasBillingData) billingCount++;
    if (t.hasUsageTelemetry) usageCount++;
    if (t.hasSupportTelemetry) supportCount++;
    if (t.isInsufficientData) insufficientDataCount++;
    totalCompleteness += t.completenessPercent;
  }

  return {
    totalCustomers: customers.length,
    hasBillingData: billingCount > 0 || mrrCount > 0,
    hasMrrValues: mrrCount > 0,
    hasUsageData: usageCount > 0,
    hasSupportData: supportCount > 0,
    avgCompletenessPercent: Math.round(totalCompleteness / customers.length),
    insufficientDataCount
  };
}
