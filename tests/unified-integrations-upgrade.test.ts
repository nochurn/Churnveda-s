import test from 'node:test';
import assert from 'node:assert/strict';
import type { Customer, UnifiedCustomerSignal } from '../src/types.ts';
import {
  computeSignalHash,
  normalizeTelemetryBatch,
  resolveCanonicalSignalsForCustomer,
  applyUnifiedSignalsToCustomer,
  resolveStrictCustomerMatch
} from '../server/telemetryEngine.ts';
import {
  computeAnalyticsAwareRiskScore,
  SCORING_MODEL_VERSION
} from '../server/analyticsScoring.ts';
import {
  INTEGRATION_CATALOG,
  buildWhatsAppOutboundPayload,
  fetchWhatsAppMessageTemplates,
  validateSafeSubdomainHost,
  verifyFreshdeskCredentials,
  syncFreshdeskWorkspaceSignals,
  verifyZendeskCredentials,
  syncZendeskWorkspaceSignals
} from '../server/integrationsService.ts';
import {
  buildWeeklyAttentionBrief
} from '../src/utils/weeklyAttentionEngine.ts';
import {
  calculateDeterministicRiskScore,
  identifyTop5Priorities
} from '../src/utils/aiEmployeeEngine.ts';

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString();
}

function daysAheadIso(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function makeCustomer(overrides: Partial<Customer> & { id: string; email: string }): Customer {
  return {
    workspaceId: 'ws-test',
    name: overrides.company_name || overrides.id,
    company_name: overrides.company_name || overrides.id,
    plan: 'Growth',
    mrr: 199,
    currency: 'USD',
    signupDate: daysAgoIso(120).slice(0, 10),
    status: 'active',
    riskScore: 0,
    risk_score: 0,
    ...overrides
  } as Customer;
}

const nowIso = new Date().toISOString();

// 22 synthetic customers covering every required scenario
const syntheticCustomers: Customer[] = [
  makeCustomer({
    id: 'c01_healthy',
    email: 'healthy@acme.test',
    mrr: 499,
    paymentStatus: 'Current',
    lastLoginDays: 1,
    usageTrendPercentage: 22,
    openTicketsCount: 0,
    npsScore: 10,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c02_declining_usage',
    email: 'decline@beta.test',
    mrr: 299,
    paymentStatus: 'Current',
    lastLoginDays: 9,
    usageTrendPercentage: -58,
    openTicketsCount: 1,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c03_ticket_spike',
    email: 'tickets@gamma.test',
    mrr: 349,
    paymentStatus: 'Current',
    lastLoginDays: 4,
    usageTrendPercentage: -12,
    openTicketsCount: 5,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c04_failed_payment',
    email: 'failed@delta.test',
    mrr: 599,
    paymentStatus: 'Failed',
    lastLoginDays: 3,
    usageTrendPercentage: -5,
    openTicketsCount: 0,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c05_retried_payment',
    email: 'retried@epsilon.test',
    mrr: 599,
    paymentStatus: 'Retried',
    lastLoginDays: 3,
    usageTrendPercentage: -5,
    openTicketsCount: 0,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c06_disputed_chargeback',
    email: 'disputed@zeta.test',
    mrr: 899,
    paymentStatus: 'Disputed',
    lastLoginDays: 6,
    usageTrendPercentage: -25,
    openTicketsCount: 2,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c07_upcoming_renewal_healthy',
    email: 'renew-ok@eta.test',
    mrr: 1200,
    paymentStatus: 'Current',
    renewal_date: daysAheadIso(5),
    lastLoginDays: 2,
    usageTrendPercentage: 10,
    openTicketsCount: 0,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c08_upcoming_renewal_at_risk',
    email: 'renew-risk@theta.test',
    mrr: 699,
    paymentStatus: 'Current',
    renewal_date: daysAheadIso(4),
    lastLoginDays: 18,
    usageTrendPercentage: -45,
    openTicketsCount: 2,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c09_inactive_champion',
    email: 'champ@iota.test',
    mrr: 499,
    paymentStatus: 'Current',
    lastLoginDays: 32,
    usageTrendPercentage: -65,
    openTicketsCount: 0,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c10_missing_telemetry',
    email: 'empty@kappa.test',
    mrr: 0
  }),
  makeCustomer({
    id: 'c11_stale_analytics',
    email: 'stale@lambda.test',
    mrr: 299,
    paymentStatus: 'Current',
    lastLoginDays: 2,
    usageTrendPercentage: -10,
    lastSyncedAt: daysAgoIso(45)
  }),
  makeCustomer({
    id: 'c12_improving_customer',
    email: 'improving@mu.test',
    mrr: 349,
    paymentStatus: 'Current',
    lastLoginDays: 1,
    usageTrendPercentage: 34,
    openTicketsCount: 0,
    npsScore: 9,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c13_critical_compound',
    email: 'critical@nu.test',
    mrr: 999,
    paymentStatus: 'Failed',
    lastLoginDays: 28,
    usageTrendPercentage: -70,
    openTicketsCount: 4,
    npsScore: 3,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c14_medium_risk',
    email: 'medium@xi.test',
    mrr: 199,
    paymentStatus: 'Current',
    lastLoginDays: 16,
    usageTrendPercentage: -28,
    openTicketsCount: 1,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c15_saved_customer',
    email: 'saved@omicron.test',
    status: 'saved',
    mrr: 499,
    paymentStatus: 'Failed',
    lastLoginDays: 20,
    usageTrendPercentage: -40,
    openTicketsCount: 2,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c16_churned_customer',
    email: 'churned@pi.test',
    status: 'churned',
    mrr: 499,
    paymentStatus: 'Failed',
    lastLoginDays: 45,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c17_detractor_nps',
    email: 'npslow@rho.test',
    mrr: 249,
    paymentStatus: 'Current',
    lastLoginDays: 5,
    usageTrendPercentage: -15,
    npsScore: 4,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c18_zero_mrr_risk',
    email: 'free@sigma.test',
    mrr: 0,
    paymentStatus: 'Current',
    lastLoginDays: 27,
    usageTrendPercentage: -55,
    openTicketsCount: 2,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c19_conflict_target',
    email: 'conflict@tau.test',
    mrr: 399,
    openTicketsCount: 0,
    lastLoginDays: 1,
    paymentStatus: 'Current'
  }),
  makeCustomer({
    id: 'c20_workspace_other',
    workspaceId: 'ws-other',
    email: 'isolated@upsilon.test',
    mrr: 999,
    paymentStatus: 'Failed',
    openTicketsCount: 5
  }),
  makeCustomer({
    id: 'c21_fresh_high_tickets',
    email: 'fresh@phi.test',
    mrr: 299,
    paymentStatus: 'Current',
    lastLoginDays: 6,
    openTicketsCount: 3,
    lastSyncedAt: nowIso
  }),
  makeCustomer({
    id: 'c22_low_usage_drop',
    email: 'mild@chi.test',
    mrr: 199,
    paymentStatus: 'Current',
    lastLoginDays: 3,
    usageTrendPercentage: -8,
    openTicketsCount: 0,
    lastSyncedAt: nowIso
  })
];

test('1. Integration catalog keeps Stripe as coming_soon and upgrades Zendesk/Freshdesk', () => {
  const stripe = INTEGRATION_CATALOG.find((i) => i.id === 'stripe');
  assert.ok(stripe, 'Stripe must exist in catalog');
  assert.equal(stripe.connectionType, 'coming_soon');
  assert.equal(stripe.recommended, false);

  const zendesk = INTEGRATION_CATALOG.find((i) => i.id === 'zendesk');
  assert.ok(zendesk);
  assert.equal(zendesk.connectionType, 'api_key');

  const freshdesk = INTEGRATION_CATALOG.find((i) => i.id === 'freshdesk');
  assert.ok(freshdesk);
  assert.equal(freshdesk.connectionType, 'api_key');

  const cashfree = INTEGRATION_CATALOG.find((i) => i.id === 'cashfree');
  assert.ok(cashfree);
  assert.equal(cashfree.connectionType, 'infrastructure');

  assert.ok(INTEGRATION_CATALOG.find((i) => i.id === 'neon_postgres'));
  assert.ok(INTEGRATION_CATALOG.find((i) => i.id === 'firebase_firestore'));
});

test('2. Evidence-based risk scoring v2.0 covers all bands, dimensions, positive signals, and retried vs failed distinction', () => {
  const byId = (id: string) => syntheticCustomers.find((c) => c.id === id)!;

  const healthy = computeAnalyticsAwareRiskScore(byId('c01_healthy'));
  assert.equal(healthy.scoringModelVersion, SCORING_MODEL_VERSION);
  assert.equal(healthy.riskCategory, 'Low');
  assert.equal(healthy.trendDirection, 'improving');
  assert.ok(healthy.riskDimensions, 'riskDimensions must be returned');

  const improving = computeAnalyticsAwareRiskScore(byId('c12_improving_customer'));
  assert.equal(improving.riskCategory, 'Low');
  assert.equal(improving.trendDirection, 'improving');

  const failed = computeAnalyticsAwareRiskScore(byId('c04_failed_payment'));
  const retried = computeAnalyticsAwareRiskScore(byId('c05_retried_payment'));
  assert.ok((failed.riskScore ?? 0) > (retried.riskScore ?? 0), 'Failed payment must score higher than Retried hold');
  assert.ok(
    (failed.riskDimensions.billing ?? 0) > (retried.riskDimensions.billing ?? 0),
    'Billing risk dimension must separate Failed vs Retried'
  );
  assert.equal(
    calculateDeterministicRiskScore({ ...byId('c04_failed_payment'), riskScore: 0, risk_score: 0 }) >
      calculateDeterministicRiskScore({ ...byId('c05_retried_payment'), riskScore: 0, risk_score: 0 }),
    true
  );

  const critical = computeAnalyticsAwareRiskScore(byId('c13_critical_compound'));
  assert.equal(critical.riskCategory, 'Critical');
  assert.ok((critical.riskScore ?? 0) >= 86);
  assert.ok(critical.topFactors.every((f) => Boolean(f.evidenceRef) && Boolean(f.source)));

  const missing = computeAnalyticsAwareRiskScore(byId('c10_missing_telemetry'));
  assert.equal(missing.riskCategory, 'Insufficient Data');
  assert.equal(missing.riskScore, 0);
  assert.equal(missing.trendDirection, 'insufficient_data');

  const healthyRenew = computeAnalyticsAwareRiskScore(byId('c07_upcoming_renewal_healthy'));
  assert.equal(healthyRenew.riskCategory, 'Low', 'Upcoming renewal alone must NOT inflate risk score');
  assert.ok(healthyRenew.riskDimensions.urgency > 0, 'Urgency dimension captures renewal timing separately');

  const atRiskRenew = computeAnalyticsAwareRiskScore(byId('c08_upcoming_renewal_at_risk'));
  assert.ok((atRiskRenew.riskScore ?? 0) > (healthyRenew.riskScore ?? 0));

  const disputed = computeAnalyticsAwareRiskScore(byId('c06_disputed_chargeback'));
  assert.ok((disputed.riskDimensions.billing ?? 0) >= 90);
});

test('3. Unified telemetry engine enforces SHA-256 dedup, aggregate GA4/Clarity rejection, strict workspace isolation, and conflict resolution', () => {
  const wsCustomers = syntheticCustomers.filter((c) => c.workspaceId === 'ws-test');
  const ts = nowIso;

  // Cross-workspace match must fail
  const crossMatch = resolveStrictCustomerMatch(wsCustomers, 'ws-test', {
    customerEmail: 'isolated@upsilon.test'
  });
  assert.equal(crossMatch.customer, null);

  const existingHash = computeSignalHash({
    workspaceId: 'ws-test',
    customerId: 'c19_conflict_target',
    sourceIntegration: 'freshdesk',
    signalKey: 'support_ticket_frequency',
    value: 4,
    eventTimestamp: ts
  });

  const batch = normalizeTelemetryBatch({
    workspaceId: 'ws-test',
    workspaceCustomers: wsCustomers,
    existingHashes: new Set([existingHash]),
    inputs: [
      // Duplicate already in DB
      {
        customerEmail: 'conflict@tau.test',
        sourceIntegration: 'freshdesk',
        signalKey: 'support_ticket_frequency',
        value: 4,
        eventTimestamp: ts,
        confidence: 'measured'
      },
      // Duplicate within same batch
      {
        customerEmail: 'conflict@tau.test',
        sourceIntegration: 'zendesk',
        signalKey: 'support_ticket_frequency',
        value: 3,
        eventTimestamp: ts,
        confidence: 'measured'
      },
      {
        customerEmail: 'conflict@tau.test',
        sourceIntegration: 'zendesk',
        signalKey: 'support_ticket_frequency',
        value: 3,
        eventTimestamp: ts,
        confidence: 'measured'
      },
      // Anonymous GA4 aggregate metric (must be rejected)
      {
        customerEmail: 'conflict@tau.test',
        sourceIntegration: 'ga4',
        signalKey: 'usage_decline_percentage',
        value: -20,
        isAggregateWebsiteMetric: true,
        eventTimestamp: ts
      },
      // Unmatched customer in another workspace (must not match)
      {
        customerEmail: 'isolated@upsilon.test',
        sourceIntegration: 'intercom',
        signalKey: 'support_ticket_frequency',
        value: 5,
        eventTimestamp: ts
      }
    ]
  });

  assert.equal(batch.accepted.length, 1);
  assert.equal(batch.deduplicatedCount, 2);
  assert.equal(batch.rejectedAggregateCount, 1);
  assert.equal(batch.unmatchedIdentityCount, 1);

  // Conflict resolution: fresh measured > stale manual
  const staleManual: UnifiedCustomerSignal = {
    id: 'sig-old',
    workspaceId: 'ws-test',
    customerId: 'c19_conflict_target',
    sourceIntegration: 'csv_manual',
    signalKey: 'support_ticket_frequency',
    signalValue: 9,
    numericValue: 9,
    eventTimestamp: daysAgoIso(60),
    ingestionTimestamp: daysAgoIso(60),
    confidence: 'manual',
    freshness: 'stale',
    evidenceRef: 'csv:old',
    identityMatchMethod: 'manual',
    signalHash: 'hash-old'
  };
  const freshMeasured: UnifiedCustomerSignal = {
    id: 'sig-new',
    workspaceId: 'ws-test',
    customerId: 'c19_conflict_target',
    sourceIntegration: 'zendesk',
    signalKey: 'support_ticket_frequency',
    signalValue: 3,
    numericValue: 3,
    eventTimestamp: nowIso,
    ingestionTimestamp: nowIso,
    confidence: 'measured',
    freshness: 'current',
    evidenceRef: 'zendesk:new',
    identityMatchMethod: 'email',
    signalHash: 'hash-new'
  };
  const resolved = resolveCanonicalSignalsForCustomer([staleManual, freshMeasured]);
  assert.equal(resolved.get('support_ticket_frequency')?.numericValue, 3);
  assert.equal(resolved.get('support_ticket_frequency')?.sourceIntegration, 'zendesk');

  const merged = applyUnifiedSignalsToCustomer(
    wsCustomers.find((c) => c.id === 'c19_conflict_target')!,
    [staleManual, freshMeasured]
  );
  assert.equal(merged.openTicketsCount, 3);
});

test('4. WhatsApp template retrieval and outbound payload builder work cleanly', async () => {
  const textPayload = buildWhatsAppOutboundPayload({
    toNormalized: '15551234567',
    textBody: 'Quick check-in from Customer Success'
  }) as any;
  assert.equal(textPayload.type, 'text');
  assert.equal(textPayload.text.body, 'Quick check-in from Customer Success');

  const tplPayload = buildWhatsAppOutboundPayload({
    toNormalized: '15551234567',
    textBody: 'ignored when template present',
    templateName: 'retention_checkin',
    templateLanguage: 'en_US',
    templateParams: ['Acme Corp']
  }) as any;
  assert.equal(tplPayload.type, 'template');
  assert.equal(tplPayload.template.name, 'retention_checkin');
  assert.equal(tplPayload.template.components[0].parameters[0].text, 'Acme Corp');

  const mockFetch = (async () => ({
    ok: true,
    json: async () => ({
      data: [
        {
          id: 'tpl_1',
          name: 'retention_checkin',
          language: 'en_US',
          category: 'UTILITY',
          status: 'APPROVED',
          components: [{ type: 'BODY', text: 'Hi {{1}}, checking in on your workspace.' }]
        }
      ]
    })
  })) as unknown as typeof fetch;

  const { templates } = await fetchWhatsAppMessageTemplates({
    accessToken: 'tok_test',
    businessAccountId: '12345',
    fetchFn: mockFetch
  });
  assert.equal(templates.length, 1);
  assert.equal(templates[0].status, 'APPROVED');
  assert.equal(templates[0].name, 'retention_checkin');
});

test('5. Freshdesk & Zendesk connectors validate subdomains safely and sync open tickets', async () => {
  assert.equal(validateSafeSubdomainHost('acme', '.freshdesk.com'), 'acme.freshdesk.com');
  assert.equal(validateSafeSubdomainHost('https://acme.zendesk.com/', '.zendesk.com'), 'acme.zendesk.com');
  assert.throws(() => validateSafeSubdomainHost('evil.example.com', '.freshdesk.com'));
  assert.throws(() => validateSafeSubdomainHost('169.254.169.254', '.zendesk.com'));

  const fdFetch = (async (url: string) => {
    if (url.includes('/agents/me')) {
      return { ok: true, json: async () => ({ contact: { email: 'agent@acme.test', name: 'Alice' } }) };
    }
    return {
      ok: true,
      json: async () => [
        { status: 2, requester: { email: 'decline@beta.test' } },
        { status: 3, requester: { email: 'decline@beta.test' } },
        { status: 5, requester: { email: 'decline@beta.test' } } // Closed - excluded from openTicketsCount
      ]
    };
  }) as unknown as typeof fetch;

  const fdAuth = await verifyFreshdeskCredentials('acme', 'fd_test_key_12345', fdFetch);
  assert.equal(fdAuth.host, 'acme.freshdesk.com');
  const fdSync = await syncFreshdeskWorkspaceSignals(
    'ws-test',
    'acme',
    'fd_test_key_12345',
    syntheticCustomers.filter((c) => c.workspaceId === 'ws-test'),
    fdFetch
  );
  assert.equal(fdSync.syncedCount, 3);
  assert.equal(fdSync.updatedCustomers[0].openTicketsCount, 2);

  const zdFetch = (async (url: string) => {
    if (url.includes('/users/me.json')) {
      return { ok: true, json: async () => ({ user: { name: 'Bob', email: 'bob@acme.test' } }) };
    }
    return {
      ok: true,
      json: async () => ({
        tickets: [
          { status: 'open', requester_id: 101 },
          { status: 'pending', requester_id: 101 },
          { status: 'solved', requester_id: 101 } // Solved - excluded from openTicketsCount
        ],
        users: [{ id: 101, email: 'tickets@gamma.test' }]
      })
    };
  }) as unknown as typeof fetch;

  const zdAuth = await verifyZendeskCredentials('acme', 'bob@acme.test', 'zd_test_token_12345', zdFetch);
  assert.equal(zdAuth.host, 'acme.zendesk.com');
  const zdSync = await syncZendeskWorkspaceSignals(
    'ws-test',
    'acme',
    'bob@acme.test',
    'zd_test_token_12345',
    syntheticCustomers.filter((c) => c.workspaceId === 'ws-test'),
    zdFetch
  );
  assert.equal(zdSync.syncedCount, 3);
  assert.equal(zdSync.updatedCustomers[0].openTicketsCount, 2);
});

test('6. AI Employee Weekly Attention Brief scores & excludes properly across 22 synthetic accounts', () => {
  const scored = syntheticCustomers
    .filter((c) => c.workspaceId === 'ws-test')
    .map((c) => {
      const res = computeAnalyticsAwareRiskScore(c);
      return {
        ...c,
        riskScore: res.riskScore ?? 0,
        risk_score: res.riskScore ?? 0,
        riskCategory: res.riskCategory,
        riskConfidence: res.riskConfidence,
        topFactors: res.topFactors,
        riskDimensions: res.riskDimensions,
        trendDirection: res.trendDirection,
        scoringModelVersion: res.scoringModelVersion
      } as Customer;
    });

  const brief = buildWeeklyAttentionBrief({ customers: scored, maxResults: 5 });
  assert.ok(brief.top5.length <= 5 && brief.top5.length > 0);
  const topIds = brief.top5.map((t) => t.customer.id);
  assert.ok(!topIds.includes('c10_missing_telemetry'), 'Insufficient Data must be excluded');
  assert.ok(!topIds.includes('c15_saved_customer'), 'Saved accounts must be excluded');
  assert.ok(!topIds.includes('c16_churned_customer'), 'Churned accounts must be excluded');
  assert.ok(!topIds.includes('c01_healthy'), 'Healthy accounts must be excluded');
  assert.ok(brief.top5.every((t) => Boolean(t.renewalSituation) && Boolean(t.humanApprovalStatus)));

  const viaAiEmployee = identifyTop5Priorities(scored);
  assert.deepEqual(
    viaAiEmployee.map((x) => x.customer.id),
    topIds
  );
});

test('7. Migration version is bumped and dual-key decryption safely reads legacy SESSION_SECRET-encrypted credentials', async () => {
  const { CURRENT_SCHEMA_VERSION } = await import('../server/db.ts');
  assert.equal(CURRENT_SCHEMA_VERSION, '2026_12_31_v6_unified_telemetry_signals');

  const { encryptIntegrationCredentials, decryptIntegrationCredentials } = await import('../server/integrationCrypto.ts');
  const prevEnc = process.env.INTEGRATION_ENCRYPTION_KEY;
  const prevLegacy = process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY;
  const prevSess = process.env.SESSION_SECRET;
  try {
    delete process.env.INTEGRATION_ENCRYPTION_KEY;
    delete process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY;
    process.env.SESSION_SECRET = 'legacy_session_secret_for_test_0123456789';

    const legacyCipher = encryptIntegrationCredentials({ token: 'legacy-tok' });
    assert.ok(legacyCipher.startsWith('v1:'));

    // Rotate to dedicated INTEGRATION_ENCRYPTION_KEY
    process.env.INTEGRATION_ENCRYPTION_KEY = 'new_dedicated_integration_key_0123456789abcdef';
    const newCipher = encryptIntegrationCredentials({ token: 'new-tok' });
    assert.ok(newCipher.startsWith('v2:'), 'New dedicated-key ciphertexts must use v2: prefix');

    assert.deepEqual(decryptIntegrationCredentials(legacyCipher), { token: 'legacy-tok' });
    assert.deepEqual(decryptIntegrationCredentials(newCipher), { token: 'new-tok' });

    // v2: ciphertext must NEVER fall back to SESSION_SECRET
    process.env.SESSION_SECRET = 'new_dedicated_integration_key_0123456789abcdef';
    process.env.INTEGRATION_ENCRYPTION_KEY = 'rotated_wrong_integration_key_0123456789abcdef';
    assert.equal(decryptIntegrationCredentials(newCipher), null);

    // Wrong key & no matching fallback still fails closed (returns null) for legacy v1:
    process.env.SESSION_SECRET = 'different_session_secret_0123456789abcdef';
    assert.equal(decryptIntegrationCredentials(legacyCipher), null);

    // Explicit legacy key override restores readability cleanly for legacy v1:
    process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY = 'legacy_session_secret_for_test_0123456789';
    assert.deepEqual(decryptIntegrationCredentials(legacyCipher), { token: 'legacy-tok' });
  } finally {
    if (prevEnc === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY;
    else process.env.INTEGRATION_ENCRYPTION_KEY = prevEnc;
    if (prevLegacy === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY;
    else process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY = prevLegacy;
    if (prevSess === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSess;
  }
});
