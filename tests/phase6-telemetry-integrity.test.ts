import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Customer } from '../src/types';
import {
  mapStripeCustomerToChurnveda,
} from '../server/integrationsService';
import {
  extractCustomerTelemetryColumns,
  normalizeCustomerFromDb,
} from '../server/db';
import {
  mergeCustomerPreservingMeasuredTelemetry
} from '../src/utils/telemetryProvenance';
import {
  buildWeeklyAttentionBrief,
  evaluatesCustomerForWeeklyAttention
} from '../src/utils/weeklyAttentionEngine';
import { assessCustomerTelemetry } from '../src/utils/telemetryCompleteness';

describe('Phase 6: Stripe & Firestore Telemetry Integrity Regression Tests', () => {
  test('1-3. Stripe sync does not fabricate login activity, product usage, or email engagement', () => {
    const stripeCust = {
      id: 'cus_stripe_123',
      email: 'founder@stripecompany.com',
      name: 'Stripe Company LLC',
      created: Math.floor(Date.now() / 1000) - 86400 * 30
    };
    const subs = [
      {
        id: 'sub_123',
        status: 'active',
        current_period_end: Math.floor(Date.now() / 1000) + 86400 * 15,
        items: {
          data: [
            {
              price: {
                id: 'price_growth',
                unit_amount: 15000,
                recurring: { interval: 'month' }
              },
              quantity: 1
            }
          ]
        }
      }
    ];
    const invoices = [
      {
        id: 'inv_123',
        created: Math.floor(Date.now() / 1000) - 86400 * 5,
        amount_due: 15000,
        paid: true,
        status: 'paid'
      }
    ];

    const mapped = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: stripeCust,
      subscriptions: subs,
      invoices
    });

    assert.ok(mapped !== null);
    assert.equal(mapped!.lastLoginDays, null);
    assert.equal(mapped!.openTicketsCount, null);
    assert.equal(mapped!.usageTrendPercentage, null);
    assert.equal(mapped!.emailOpenRate, null);
    assert.equal(mapped!.paymentStatus, 'Current');
    assert.equal(mapped!.mrr, 150);

    const telemetry = assessCustomerTelemetry(mapped!);
    assert.equal(telemetry.hasUsageTelemetry, false);
    assert.equal(telemetry.hasEngagementTelemetry, false);
    assert.equal(telemetry.hasSupportTelemetry, false);
    assert.equal(telemetry.hasBillingData, true);
  });

  test('4. Renewal timing calculated only from a real renewal date and preserves genuine zero', () => {
    const futureSec = Math.floor(Date.now() / 1000) + 86400 * 10;
    const mappedFuture = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: { id: 'cus_renew_1', email: 'r1@example.com', name: 'R1' },
      subscriptions: [{ id: 'sub_1', status: 'active', current_period_end: futureSec, items: { data: [] } }],
      invoices: []
    });
    assert.equal(mappedFuture!.renewalDaysLeft, 10);

    const zeroSec = Math.floor(Date.now() / 1000);
    const mappedZero = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: { id: 'cus_renew_2', email: 'r2@example.com', name: 'R2' },
      subscriptions: [{ id: 'sub_2', status: 'active', current_period_end: zeroSec, items: { data: [] } }],
      invoices: []
    });
    assert.equal(mappedZero!.renewalDaysLeft, 0);

    const noSub = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: { id: 'cus_renew_3', email: 'r3@example.com', name: 'R3' },
      subscriptions: [],
      invoices: []
    });
    assert.equal(noSub!.renewalDaysLeft, null);
  });

  test('5. Payment failure or past-due status is not automatically classified as churn', () => {
    const pastDueCust = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: { id: 'cus_pd_1', email: 'pd@example.com', name: 'Past Due Co' },
      subscriptions: [{ id: 'sub_pd', status: 'past_due', current_period_end: Math.floor(Date.now() / 1000) + 86400 * 5, items: { data: [] } }],
      invoices: [{ id: 'inv_pd', status: 'open', attempt_count: 2 }]
    });

    assert.equal(pastDueCust!.status, 'active');
    assert.equal(pastDueCust!.paymentStatus, 'Failed');

    const canceledCust = mapStripeCustomerToChurnveda({
      workspaceId: 'ws-test',
      stripeCustomer: { id: 'cus_canc_1', email: 'canc@example.com', name: 'Canceled Co' },
      subscriptions: [{ id: 'sub_canc', status: 'canceled', items: { data: [] } }],
      invoices: []
    });
    assert.equal(canceledCust!.status, 'churned');
  });

  test('6. Missing Stripe fields preserve existing measured telemetry via mergeCustomerPreservingMeasuredTelemetry', () => {
    const existing: Customer = {
      id: 'stripe_cus_1',
      customerId: 'stripe_cus_1',
      workspaceId: 'ws-test',
      name: 'Existing Co',
      email: 'exist@example.com',
      companyDomain: 'example.com',
      plan: 'Growth',
      mrr: 1000,
      ltv: 12000,
      customerSince: '2025-01-01',
      lastLoginDays: 4,
      openTicketsCount: 2,
      paymentStatus: 'Current',
      usageTrendPercentage: -15,
      emailOpenRate: 45,
      riskScore: 35,
      riskCategory: 'Medium',
      topFactors: [],
      churnProbability: { day30: 10, day60: 20, day90: 30 },
      recommendedAction: 'Check in',
      lastAnalyzedAt: new Date().toISOString(),
      isAiAnalyzed: false,
      supportTickets: [{ id: 't1', subject: 'Issue', status: 'Open', priority: 'Medium', createdAt: '2025-01-01', category: 'Bug' }],
      loginHistory: [],
      paymentHistory: [],
      riskTrend: [],
      status: 'active',
      isDemo: false
    };

    const incoming: Partial<Customer> = {
      mrr: 1200,
      paymentStatus: 'Current',
      lastLoginDays: undefined,
      openTicketsCount: null,
      usageTrendPercentage: undefined,
      supportTickets: []
    };

    const merged = mergeCustomerPreservingMeasuredTelemetry(existing, incoming);
    assert.equal(merged.mrr, 1200);
    assert.equal(merged.lastLoginDays, 4);
    assert.equal(merged.openTicketsCount, 2);
    assert.equal(merged.usageTrendPercentage, -15);
    assert.equal(merged.supportTickets.length, 1);
  });

  test('7-9. Database extraction and normalization preserve null vs 0 across SQLite/PG paths', () => {
    const custNulls: Customer = {
      id: 'cust_nulls',
      customerId: 'cust_nulls',
      workspaceId: 'ws-test',
      name: 'Nulls Co',
      email: 'nulls@example.com',
      companyDomain: 'example.com',
      plan: 'Starter',
      mrr: 200,
      ltv: 2400,
      customerSince: '2025-01-01',
      lastLoginDays: null,
      openTicketsCount: null,
      paymentStatus: 'Current',
      usageTrendPercentage: null,
      emailOpenRate: null,
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      topFactors: [],
      churnProbability: { day30: 0, day60: 0, day90: 0 },
      recommendedAction: '',
      lastAnalyzedAt: new Date().toISOString(),
      isAiAnalyzed: false,
      supportTickets: [],
      paymentHistory: [],
      loginHistory: [],
      riskTrend: [],
      status: 'active',
      isDemo: false
    };

    const cols = extractCustomerTelemetryColumns(custNulls);
    assert.equal(cols.last_login_days, null);
    assert.equal(cols.open_tickets_count, null);
    assert.equal(cols.usage_drop_percent, null);
    assert.equal(cols.contract_renewal_days, null);

    const normalized = normalizeCustomerFromDb(JSON.stringify(custNulls), {
      last_login_days: null,
      usage_drop_percent: null,
      open_tickets_count: null,
      contract_renewal_days: null
    });
    assert.equal(normalized.lastLoginDays, null);
    assert.equal(normalized.openTicketsCount, null);
    assert.equal(normalized.usageTrendPercentage, null);
    assert.equal(normalized.renewalDaysLeft, null);

    const custZero: Customer = {
      ...custNulls,
      lastLoginDays: 0,
      openTicketsCount: 0,
      renewalDaysLeft: 0
    };
    const colsZero = extractCustomerTelemetryColumns(custZero);
    assert.equal(colsZero.last_login_days, 0);
    assert.equal(colsZero.open_tickets_count, 0);
    assert.equal(colsZero.contract_renewal_days, 0);
  });

  test('10-12. Weekly Top 5 and Risk Scoring handle insufficient evidence and missing telemetry correctly without fabricated explanations', () => {
    const insufficientCust: Customer = {
      id: 'cust_insuff',
      customerId: 'cust_insuff',
      workspaceId: 'ws-test',
      name: 'Insufficient Evidence Co',
      email: 'insuff@example.com',
      companyDomain: 'example.com',
      plan: 'Growth',
      mrr: 500,
      ltv: 6000,
      customerSince: '2025-01-01',
      lastLoginDays: null,
      openTicketsCount: null,
      paymentStatus: 'Current',
      usageTrendPercentage: null,
      emailOpenRate: null,
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      riskConfidence: 'Insufficient Data',
      scoringSource: 'insufficient-data',
      topFactors: [],
      churnProbability: { day30: 0, day60: 0, day90: 0 },
      recommendedAction: 'Connect telemetry signals',
      lastAnalyzedAt: new Date().toISOString(),
      isAiAnalyzed: false,
      supportTickets: [],
      paymentHistory: [],
      loginHistory: [],
      riskTrend: [],
      status: 'active',
      isDemo: false
    };

    const telemetry = assessCustomerTelemetry(insufficientCust);
    assert.equal(telemetry.isInsufficientData, true);

    const q = evaluatesCustomerForWeeklyAttention(insufficientCust);
    assert.equal(q.qualifies, false);
    assert.equal(q.exclusionReason, 'insufficient_data');

    const brief = buildWeeklyAttentionBrief({
      customers: [insufficientCust],
      workspaceId: 'ws-test'
    });
    assert.equal(brief.top5.length, 0);
    assert.equal(brief.excludedCounts.insufficientData, 1);
  });
});
