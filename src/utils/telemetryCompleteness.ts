import { Customer } from '../types';
import { isUsableTelemetryNumber, toNullableFiniteNumber } from './telemetryProvenance';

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
 * Evaluates which real, current telemetry signals exist for a customer without
 * confusing missing, unavailable, or stale telemetry with low churn risk.
 */
export function assessCustomerTelemetry(customer: Partial<Customer>): CustomerTelemetryCompleteness {
  const missing: string[] = [];
  const available: string[] = [];

  const mrrNum = toNullableFiniteNumber(customer.mrr);
  const hasMrr = mrrNum !== null && mrrNum > 0;
  const hasPaymentHist = Array.isArray(customer.paymentHistory) && customer.paymentHistory.length > 0;
  const paymentRaw = String(customer.payment_status || customer.paymentStatus || '').trim();
  const hasExplicitBilling =
    hasMrr ||
    hasPaymentHist ||
    (customer.payment_status !== undefined && paymentRaw.length > 0) ||
    paymentRaw === 'Failed' ||
    paymentRaw === 'Retried' ||
    paymentRaw === 'Disputed';

  if (hasExplicitBilling) {
    available.push('Billing & MRR');
  } else {
    missing.push('Billing / MRR');
  }

  const loginProv = customer.telemetryProvenance?.lastLoginDays;
  const hasMeasuredLoginProv = Boolean(
    loginProv && loginProv.basis !== 'unavailable' && loginProv.source !== 'stripe' && isUsableTelemetryNumber(customer, 'lastLoginDays', customer.lastLoginDays)
  );
  const hasLoginSignal =
    Boolean(customer.last_login_date || customer.lastLoginDate || customer.last_activity_date) ||
    (toNullableFiniteNumber(customer.last_login_days_ago) !== null && isUsableTelemetryNumber(customer, 'lastLoginDays', customer.last_login_days_ago)) ||
    (Array.isArray(customer.loginHistory) && customer.loginHistory.length > 0) ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    Boolean(customer.analyticsSummary) ||
    hasMeasuredLoginProv ||
    (isUsableTelemetryNumber(customer, 'lastLoginDays', customer.lastLoginDays) &&
      customer.lastLoginDays > 0 &&
      isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage));

  const hasUsageTrend =
    (isUsableTelemetryNumber(customer, 'usageTrendPercentage', customer.usageTrendPercentage) &&
      (customer.usageTrendPercentage !== 0 ||
        toNullableFiniteNumber(customer.usage_score_percent) !== null ||
        Boolean(customer.telemetryProvenance?.usageTrendPercentage && customer.telemetryProvenance.usageTrendPercentage.source !== 'stripe'))) ||
    Boolean(customer.analyticsSummary);

  const hasUsageTelemetry = hasLoginSignal || hasUsageTrend;
  if (hasUsageTelemetry) {
    available.push('Login & Product Activity');
  } else {
    missing.push('Product Login / Usage Activity');
  }

  const supportProv = customer.telemetryProvenance?.openTicketsCount;
  const hasMeasuredSupportProv = Boolean(
    supportProv && supportProv.basis !== 'unavailable' && supportProv.source !== 'stripe' && isUsableTelemetryNumber(customer, 'openTicketsCount', customer.openTicketsCount)
  );
  const hasSupportTelemetry =
    (Array.isArray(customer.supportTickets) && customer.supportTickets.length > 0) ||
    (toNullableFiniteNumber(customer.open_support_tickets) !== null && isUsableTelemetryNumber(customer, 'openTicketsCount', customer.open_support_tickets)) ||
    toNullableFiniteNumber(customer.tickets30Days) !== null ||
    toNullableFiniteNumber(customer.support_tickets) !== null ||
    Boolean(customer.isDemo || customer.is_demo_data) ||
    hasMeasuredSupportProv ||
    (isUsableTelemetryNumber(customer, 'openTicketsCount', customer.openTicketsCount) && customer.openTicketsCount > 0);

  if (hasSupportTelemetry) {
    available.push('Support Tickets');
  } else {
    missing.push('Support / Ticket History');
  }

  const emailProv = customer.telemetryProvenance?.emailOpenRate;
  const hasEmailRateSignal =
    isUsableTelemetryNumber(customer, 'emailOpenRate', customer.emailOpenRate) &&
    (Boolean(customer.isDemo || customer.is_demo_data) ||
      Boolean(emailProv && emailProv.source !== 'stripe' && emailProv.basis !== 'unavailable') ||
      customer.emailOpenRate !== 40);

  const hasEngagementTelemetry =
    isUsableTelemetryNumber(customer, 'npsScore', customer.npsScore) || hasEmailRateSignal;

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
