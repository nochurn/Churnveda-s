/**
 * Unified Customer Telemetry Engine (Phase 6)
 *
 * Normalizes incoming events from analytics, billing, support, and manual/CSV sources
 * into a single canonical customer signal model with:
 * - Strict workspace isolation
 * - Deterministic SHA-256 deduplication (idempotent ingestion)
 * - UTC ISO-8601 timestamp normalization
 * - Freshness tracking (current / stale / unknown)
 * - Explicit aggregate-only guard (GA4 & Clarity anonymous web metrics are NEVER
 *   attributed to individual SaaS customers without verified identity mapping)
 * - Conflict resolution (newer measured signal overrides stale/manual value)
 */

import crypto from 'node:crypto';
import type { Customer, UnifiedCustomerSignal, UnifiedSignalKey } from '../src/types.ts';
import type { TelemetryFieldKey, TelemetryProvenanceMap } from '../src/utils/telemetryProvenance.ts';

export const UNIFIED_SIGNAL_MAX_FRESH_DAYS: Record<UnifiedSignalKey, number> = {
  last_active_date: 30,
  login_frequency: 30,
  feature_usage_frequency: 30,
  usage_decline_percentage: 30,
  important_feature_adoption: 30,
  session_activity: 30,
  support_ticket_frequency: 14,
  repeated_unresolved_issues: 14,
  billing_failures: 7,
  payment_status: 7,
  renewal_date: 14,
  engagement_trend: 30
};

const AGGREGATE_ONLY_PROVIDERS = new Set(['ga4', 'clarity']);

const ALLOWED_SIGNAL_KEYS = new Set<UnifiedSignalKey>([
  'last_active_date',
  'login_frequency',
  'feature_usage_frequency',
  'usage_decline_percentage',
  'important_feature_adoption',
  'session_activity',
  'support_ticket_frequency',
  'repeated_unresolved_issues',
  'billing_failures',
  'payment_status',
  'renewal_date',
  'engagement_trend'
]);

export interface RawTelemetrySignalInput {
  customerId?: string | null;
  customerEmail?: string | null;
  sourceIntegration: string;
  signalKey: UnifiedSignalKey;
  value: string | number | boolean | null;
  eventTimestamp?: string | number | Date | null;
  confidence?: 'measured' | 'calculated' | 'manual' | 'unavailable';
  evidenceRef?: string | null;
  identityMatchMethod?: 'email' | 'customer_id' | 'verified_domain' | 'manual' | 'unmatched';
  isAggregateWebsiteMetric?: boolean;
}

export interface NormalizedBatchResult {
  accepted: UnifiedCustomerSignal[];
  deduplicatedCount: number;
  rejectedAggregateCount: number;
  unmatchedIdentityCount: number;
  invalidCount: number;
  reasons: string[];
}

export function normalizeUtcIsoTimestamp(raw?: string | number | Date | null, fallbackIso?: string): string {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    if (Number.isFinite(d.getTime())) return d.toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso || new Date().toISOString();
}

export function computeSignalFreshness(
  signalKey: UnifiedSignalKey,
  eventTimestampIso: string,
  nowMs: number = Date.now()
): 'current' | 'stale' | 'unknown' {
  const ts = Date.parse(eventTimestampIso);
  if (!Number.isFinite(ts)) return 'unknown';
  const ageDays = Math.max(0, Math.floor((nowMs - ts) / 86400000));
  const maxDays = UNIFIED_SIGNAL_MAX_FRESH_DAYS[signalKey] ?? 30;
  return ageDays > maxDays ? 'stale' : 'current';
}

export function computeSignalHash(params: {
  workspaceId: string;
  customerId: string;
  sourceIntegration: string;
  signalKey: UnifiedSignalKey;
  value: string | number | boolean | null;
  eventTimestamp: string;
}): string {
  const payload = [
    params.workspaceId.trim().toLowerCase(),
    params.customerId.trim().toLowerCase(),
    params.sourceIntegration.trim().toLowerCase(),
    params.signalKey,
    params.value === null || params.value === undefined ? 'null' : String(params.value).trim(),
    params.eventTimestamp.slice(0, 19) // second-precision UTC for idempotent dedup
  ].join('|');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 32);
}

/**
 * Resolves a customer identity strictly within the authenticated workspace.
 * Never matches anonymous aggregate analytics or freemail domains.
 */
export function resolveStrictCustomerMatch(
  customers: Customer[],
  workspaceId: string,
  input: Pick<RawTelemetrySignalInput, 'customerId' | 'customerEmail' | 'identityMatchMethod'>
): { customer: Customer | null; method: UnifiedCustomerSignal['identityMatchMethod'] } {
  const wsCustomers = customers.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);

  const rawId = String(input.customerId || '').trim();
  if (rawId) {
    const byId = wsCustomers.find(
      (c) => c.id === rawId || c.customerId === rawId || c.customer_id === rawId
    );
    if (byId) {
      return { customer: byId, method: 'customer_id' };
    }
  }

  const rawEmail = String(input.customerEmail || '').trim().toLowerCase();
  if (rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    const byEmail = wsCustomers.find((c) => String(c.email || '').trim().toLowerCase() === rawEmail);
    if (byEmail) {
      return { customer: byEmail, method: 'email' };
    }
  }

  return { customer: null, method: 'unmatched' };
}

/**
 * Validates, deduplicates, and normalizes a batch of telemetry signals for a single workspace.
 */
export function normalizeTelemetryBatch(params: {
  workspaceId: string;
  inputs: RawTelemetrySignalInput[];
  workspaceCustomers: Customer[];
  existingHashes?: Set<string>;
  nowMs?: number;
}): NormalizedBatchResult {
  const nowMs = params.nowMs ?? Date.now();
  const ingestionTimestamp = new Date(nowMs).toISOString();
  const seenHashes = new Set<string>(params.existingHashes || []);

  const accepted: UnifiedCustomerSignal[] = [];
  const reasons: string[] = [];
  let deduplicatedCount = 0;
  let rejectedAggregateCount = 0;
  let unmatchedIdentityCount = 0;
  let invalidCount = 0;

  for (const input of params.inputs) {
    const source = String(input?.sourceIntegration || '').trim().toLowerCase();
    if (!source || !ALLOWED_SIGNAL_KEYS.has(input?.signalKey)) {
      invalidCount += 1;
      reasons.push(`Skipped invalid signal entry (source="${source}", key="${String(input?.signalKey)}")`);
      continue;
    }

    // Strict guard: never attach anonymous GA4/Clarity website aggregates to individual SaaS accounts
    const isAggregateSource =
      Boolean(input.isAggregateWebsiteMetric) ||
      (AGGREGATE_ONLY_PROVIDERS.has(source) &&
        input.identityMatchMethod !== 'customer_id' &&
        input.identityMatchMethod !== 'email');

    if (isAggregateSource) {
      rejectedAggregateCount += 1;
      reasons.push(
        `Rejected ${source} signal "${input.signalKey}" from individual customer mapping (aggregate website metric without verified identity).`
      );
      continue;
    }

    const match = resolveStrictCustomerMatch(params.workspaceCustomers, params.workspaceId, input);
    if (!match.customer) {
      unmatchedIdentityCount += 1;
      reasons.push(
        `Unmatched identity for ${source} signal "${input.signalKey}" (id="${input.customerId || ''}", email="${input.customerEmail || ''}").`
      );
      continue;
    }

    const eventTimestamp = normalizeUtcIsoTimestamp(input.eventTimestamp, ingestionTimestamp);
    const freshness = computeSignalFreshness(input.signalKey, eventTimestamp, nowMs);
    const confidence = input.confidence || (source === 'manual' || source === 'csv' ? 'manual' : 'measured');
    const numericValue =
      typeof input.value === 'number' && Number.isFinite(input.value)
        ? input.value
        : typeof input.value === 'string' && input.value.trim() !== '' && Number.isFinite(Number(input.value))
        ? Number(input.value)
        : null;

    const signalHash = computeSignalHash({
      workspaceId: params.workspaceId,
      customerId: match.customer.id,
      sourceIntegration: source,
      signalKey: input.signalKey,
      value: input.value,
      eventTimestamp
    });

    if (seenHashes.has(signalHash)) {
      deduplicatedCount += 1;
      continue;
    }
    seenHashes.add(signalHash);

    const evidenceRef =
      String(input.evidenceRef || '').trim() ||
      `${source}:${input.signalKey}:${eventTimestamp.slice(0, 10)}:${signalHash.slice(0, 8)}`;

    accepted.push({
      id: `sig_${signalHash}`,
      workspaceId: params.workspaceId,
      customerId: match.customer.id,
      sourceIntegration: source,
      signalKey: input.signalKey,
      signalValue: input.value,
      numericValue,
      eventTimestamp,
      ingestionTimestamp,
      freshness,
      confidence,
      evidenceRef,
      identityMatchMethod: input.identityMatchMethod || match.method,
      signalHash
    });
  }

  // Chronological ordering (newest event first)
  accepted.sort((a, b) => Date.parse(b.eventTimestamp) - Date.parse(a.eventTimestamp));

  return {
    accepted,
    deduplicatedCount,
    rejectedAggregateCount,
    unmatchedIdentityCount,
    invalidCount,
    reasons: reasons.slice(0, 20)
  };
}

function mapSourceToProvenanceSource(
  sourceIntegration: string
): 'stripe' | 'firestore' | 'product_analytics' | 'support_integration' | 'manual' | 'csv' | 'unknown' {
  const s = sourceIntegration.toLowerCase();
  if (s === 'stripe' || s === 'billing' || s === 'cashfree') return 'stripe';
  if (['posthog', 'mixpanel', 'amplitude', 'ga4', 'clarity'].includes(s)) return 'product_analytics';
  if (['intercom', 'freshdesk', 'zendesk', 'crisp'].includes(s)) return 'support_integration';
  if (s === 'csv') return 'csv';
  if (s === 'manual') return 'manual';
  if (s === 'firestore') return 'firestore';
  return 'unknown';
}

function confidenceWeight(c: UnifiedCustomerSignal['confidence']): number {
  switch (c) {
    case 'measured':
      return 3;
    case 'calculated':
      return 2;
    case 'manual':
      return 1;
    default:
      return 0;
  }
}

/**
 * Resolves conflicts across multiple signals for the same customer & key.
 * Prefers: fresh over stale, higher confidence (measured > calculated > manual), then newest UTC eventTimestamp.
 */
export function resolveCanonicalSignalsForCustomer(
  signals: UnifiedCustomerSignal[],
  nowMs: number = Date.now()
): Map<UnifiedSignalKey, UnifiedCustomerSignal> {
  const byKey = new Map<UnifiedSignalKey, UnifiedCustomerSignal>();
  for (const sig of signals) {
    if (sig.confidence === 'unavailable') continue;
    const freshness = computeSignalFreshness(sig.signalKey, sig.eventTimestamp, nowMs);
    const enriched: UnifiedCustomerSignal = { ...sig, freshness };
    const prev = byKey.get(sig.signalKey);
    if (!prev) {
      byKey.set(sig.signalKey, enriched);
      continue;
    }
    const prevFreshScore = prev.freshness === 'current' ? 1 : 0;
    const currFreshScore = enriched.freshness === 'current' ? 1 : 0;
    if (currFreshScore !== prevFreshScore) {
      if (currFreshScore > prevFreshScore) byKey.set(sig.signalKey, enriched);
      continue;
    }
    const prevConf = confidenceWeight(prev.confidence);
    const currConf = confidenceWeight(enriched.confidence);
    if (currConf !== prevConf) {
      if (currConf > prevConf) byKey.set(sig.signalKey, enriched);
      continue;
    }
    if (Date.parse(enriched.eventTimestamp) > Date.parse(prev.eventTimestamp)) {
      byKey.set(sig.signalKey, enriched);
    }
  }
  return byKey;
}

/**
 * Applies resolved canonical signals onto a Customer record while strictly preserving
 * provenance and never letting stale/missing values overwrite fresh measured data.
 */
export function applyUnifiedSignalsToCustomer(
  customer: Customer,
  customerSignals: UnifiedCustomerSignal[],
  nowMs: number = Date.now()
): Customer {
  if (!customerSignals.length) return customer;
  const resolved = resolveCanonicalSignalsForCustomer(customerSignals, nowMs);
  const next: Customer = { ...customer };
  const provenance: TelemetryProvenanceMap = { ...(customer.telemetryProvenance || {}) };

  const shouldOverwriteField = (field: TelemetryFieldKey, incomingTs: string): boolean => {
    const existingProv = provenance[field];
    if (!existingProv || existingProv.basis === 'unavailable' || !existingProv.updatedAt) return true;
    const existingMs = Date.parse(existingProv.updatedAt);
    const incomingMs = Date.parse(incomingTs);
    if (!Number.isFinite(existingMs)) return true;
    return Number.isFinite(incomingMs) && incomingMs >= existingMs;
  };

  const lastActive = resolved.get('last_active_date');
  if (lastActive && shouldOverwriteField('lastLoginDays', lastActive.eventTimestamp)) {
    const parsedMs =
      typeof lastActive.signalValue === 'string'
        ? Date.parse(lastActive.signalValue)
        : Date.parse(lastActive.eventTimestamp);
    if (Number.isFinite(parsedMs)) {
      const daysAgo = Math.max(0, Math.floor((nowMs - parsedMs) / 86400000));
      next.lastLoginDays = daysAgo;
      next.last_login_days_ago = daysAgo;
      next.lastLoginDate = new Date(parsedMs).toISOString().split('T')[0];
      next.last_activity_date = new Date(parsedMs).toISOString();
      provenance.lastLoginDays = {
        source: mapSourceToProvenanceSource(lastActive.sourceIntegration),
        basis: lastActive.confidence === 'manual' ? 'manual' : 'measured',
        updatedAt: lastActive.eventTimestamp,
        provider: lastActive.sourceIntegration
      };
    }
  }

  const usageDecline = resolved.get('usage_decline_percentage');
  if (
    usageDecline &&
    usageDecline.numericValue !== null &&
    shouldOverwriteField('usageTrendPercentage', usageDecline.eventTimestamp)
  ) {
    next.usageTrendPercentage = Math.max(-100, Math.min(500, Math.round(usageDecline.numericValue)));
    provenance.usageTrendPercentage = {
      source: mapSourceToProvenanceSource(usageDecline.sourceIntegration),
      basis: usageDecline.confidence === 'manual' ? 'manual' : 'calculated',
      updatedAt: usageDecline.eventTimestamp,
      provider: usageDecline.sourceIntegration
    };
  }

  const supportTickets = resolved.get('support_ticket_frequency') || resolved.get('repeated_unresolved_issues');
  if (
    supportTickets &&
    supportTickets.numericValue !== null &&
    shouldOverwriteField('openTicketsCount', supportTickets.eventTimestamp)
  ) {
    const count = Math.max(0, Math.round(supportTickets.numericValue));
    next.openTicketsCount = count;
    next.open_support_tickets = count;
    provenance.openTicketsCount = {
      source: mapSourceToProvenanceSource(supportTickets.sourceIntegration),
      basis: supportTickets.confidence === 'manual' ? 'manual' : 'measured',
      updatedAt: supportTickets.eventTimestamp,
      provider: supportTickets.sourceIntegration
    };
  }

  const paymentStatusSig = resolved.get('payment_status');
  if (paymentStatusSig && shouldOverwriteField('paymentStatus', paymentStatusSig.eventTimestamp)) {
    const raw = String(paymentStatusSig.signalValue || '').trim().toLowerCase();
    const mapped: Customer['paymentStatus'] | null =
      raw === 'failed' || raw === 'past_due' || raw === 'unpaid'
        ? 'Failed'
        : raw === 'disputed' || raw === 'chargeback'
        ? 'Disputed'
        : raw === 'retried' || raw === 'delayed' || raw === 'pending'
        ? 'Retried'
        : raw === 'current' || raw === 'paid' || raw === 'succeeded'
        ? 'Current'
        : null;
    if (mapped) {
      next.paymentStatus = mapped;
      next.payment_status = mapped;
      provenance.paymentStatus = {
        source: mapSourceToProvenanceSource(paymentStatusSig.sourceIntegration),
        basis: paymentStatusSig.confidence === 'manual' ? 'manual' : 'measured',
        updatedAt: paymentStatusSig.eventTimestamp,
        provider: paymentStatusSig.sourceIntegration
      };
    }
  }

  const billingFail = resolved.get('billing_failures');
  if (billingFail && billingFail.numericValue !== null) {
    next.failedPaymentsCount = Math.max(0, Math.round(billingFail.numericValue));
  }

  const renewal = resolved.get('renewal_date');
  if (renewal && shouldOverwriteField('renewalDaysLeft', renewal.eventTimestamp)) {
    const parsedMs =
      typeof renewal.signalValue === 'string'
        ? Date.parse(renewal.signalValue)
        : NaN;
    if (Number.isFinite(parsedMs)) {
      const daysLeft = Math.max(0, Math.round((parsedMs - nowMs) / 86400000));
      next.renewalDaysLeft = daysLeft;
      next.renewal_date = new Date(parsedMs).toISOString().split('T')[0];
      provenance.renewalDaysLeft = {
        source: mapSourceToProvenanceSource(renewal.sourceIntegration),
        basis: 'calculated',
        updatedAt: renewal.eventTimestamp,
        provider: renewal.sourceIntegration
      };
    }
  }

  next.telemetryProvenance = provenance;
  next.lastSyncedAt = new Date(nowMs).toISOString();
  return next;
}
