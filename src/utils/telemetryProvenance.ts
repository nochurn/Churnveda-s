import type { Customer } from '../types';

export type TelemetrySource =
  | 'stripe'
  | 'firestore'
  | 'product_analytics'
  | 'support_integration'
  | 'manual'
  | 'csv'
  | 'unknown';

export type TelemetryBasis = 'measured' | 'calculated' | 'manual' | 'unavailable';

export type TelemetryFieldKey =
  | 'mrr'
  | 'paymentStatus'
  | 'renewalDaysLeft'
  | 'lastLoginDays'
  | 'usageTrendPercentage'
  | 'openTicketsCount'
  | 'emailOpenRate'
  | 'npsScore';

export interface TelemetryFieldProvenance {
  source: TelemetrySource;
  basis: TelemetryBasis;
  updatedAt: string | null;
  provider?: string;
}

export type TelemetryProvenanceMap = Partial<Record<TelemetryFieldKey, TelemetryFieldProvenance>>;

export interface TelemetryFreshnessAssessment {
  isFresh: boolean;
  isStale: boolean;
  ageDays: number | null;
  maxFreshDays: number;
  label: 'current' | 'stale' | 'unknown';
}

export const TELEMETRY_FRESHNESS_MAX_DAYS: Record<TelemetryFieldKey, number> = {
  mrr: 14,
  paymentStatus: 7,
  renewalDaysLeft: 14,
  lastLoginDays: 30,
  usageTrendPercentage: 30,
  openTicketsCount: 14,
  emailOpenRate: 30,
  npsScore: 90
};

export function toNullableFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

export function evaluateTelemetryFreshness(
  field: TelemetryFieldKey,
  provenance?: TelemetryFieldProvenance | null,
  nowMs: number = Date.now()
): TelemetryFreshnessAssessment {
  const maxFreshDays = TELEMETRY_FRESHNESS_MAX_DAYS[field];
  if (!provenance || provenance.basis === 'unavailable' || !provenance.updatedAt) {
    return { isFresh: false, isStale: false, ageDays: null, maxFreshDays, label: 'unknown' };
  }
  const ts = Date.parse(provenance.updatedAt);
  if (!Number.isFinite(ts)) {
    return { isFresh: false, isStale: false, ageDays: null, maxFreshDays, label: 'unknown' };
  }
  const ageDays = Math.max(0, Math.floor((nowMs - ts) / 86400000));
  const isStale = ageDays > maxFreshDays;
  return {
    isFresh: !isStale,
    isStale,
    ageDays,
    maxFreshDays,
    label: isStale ? 'stale' : 'current'
  };
}

/**
 * Returns provenance metadata for a single field without inventing source labels or timestamps.
 */
export function getFieldProvenance(
  customer: Partial<Customer>,
  field: TelemetryFieldKey
): TelemetryFieldProvenance {
  const existing = customer.telemetryProvenance?.[field];
  if (existing && existing.source) {
    return existing;
  }
  return {
    source: 'unknown',
    basis: 'unavailable',
    updatedAt: null
  };
}

/**
 * True when a numeric telemetry field is present AND NOT explicitly marked unavailable
 * AND (if provenance timestamp exists) NOT stale beyond its freshness threshold.
 */
export function isUsableTelemetryNumber(
  customer: Partial<Customer>,
  field: TelemetryFieldKey,
  value: unknown,
  nowMs: number = Date.now()
): value is number {
  const num = toNullableFiniteNumber(value);
  if (num === null) return false;
  const prov = customer.telemetryProvenance?.[field];
  if (prov) {
    if (prov.basis === 'unavailable') return false;
    // Stripe never supplies product usage, login activity, or email engagement
    if (
      prov.source === 'stripe' &&
      (field === 'lastLoginDays' || field === 'usageTrendPercentage' || field === 'emailOpenRate' || field === 'openTicketsCount')
    ) {
      return false;
    }
    const freshness = evaluateTelemetryFreshness(field, prov, nowMs);
    if (freshness.isStale) return false;
  }
  return true;
}

/**
 * Safely merges partial sync customer data into an existing customer record without
 * overwriting existing measured telemetry with null/undefined values.
 */
export function mergeCustomerPreservingMeasuredTelemetry(
  existing: Customer,
  incoming: Partial<Customer>
): Customer {
  const merged: Customer = {
    ...existing,
    ...incoming,
    id: existing.id,
    customerId: existing.customerId || incoming.customerId || existing.id,
    workspaceId: existing.workspaceId || incoming.workspaceId
  };

  const preserveIfMissing = <K extends keyof Customer>(key: K) => {
    const incomingVal = incoming[key];
    if (incomingVal === undefined || incomingVal === null) {
      const existingVal = existing[key];
      if (existingVal !== undefined && existingVal !== null) {
        merged[key] = existingVal;
      } else {
        merged[key] = incomingVal as Customer[K];
      }
    }
  };

  // Preserve measured non-billing telemetry whenever incoming sync omits or nulls it
  preserveIfMissing('lastLoginDays');
  preserveIfMissing('last_login_days_ago');
  preserveIfMissing('lastLoginDate');
  preserveIfMissing('last_login_date');
  preserveIfMissing('last_activity_date');
  preserveIfMissing('usageTrendPercentage');
  preserveIfMissing('usage_score_percent');
  preserveIfMissing('active_users_7d');
  preserveIfMissing('openTicketsCount');
  preserveIfMissing('open_support_tickets');
  preserveIfMissing('tickets30Days');
  preserveIfMissing('support_tickets');
  preserveIfMissing('emailOpenRate');
  preserveIfMissing('npsScore');
  preserveIfMissing('satisfactionScore');
  preserveIfMissing('renewalDaysLeft');
  preserveIfMissing('renewal_date');
  preserveIfMissing('analyticsSummary');

  // Preserve non-empty arrays when incoming sync provides empty placeholder arrays
  if ((!Array.isArray(incoming.supportTickets) || incoming.supportTickets.length === 0) && Array.isArray(existing.supportTickets) && existing.supportTickets.length > 0) {
    merged.supportTickets = existing.supportTickets;
  }
  if ((!Array.isArray(incoming.loginHistory) || incoming.loginHistory.length === 0) && Array.isArray(existing.loginHistory) && existing.loginHistory.length > 0) {
    merged.loginHistory = existing.loginHistory;
  }
  if ((!Array.isArray(incoming.paymentHistory) || incoming.paymentHistory.length === 0) && Array.isArray(existing.paymentHistory) && existing.paymentHistory.length > 0) {
    merged.paymentHistory = existing.paymentHistory;
  }

  // Merge provenance map per field: only replace a field's provenance when the incoming sync actually supplies a usable value
  const nextProvenance: TelemetryProvenanceMap = {
    ...(existing.telemetryProvenance || {})
  };
  const incomingProv = incoming.telemetryProvenance || {};
  for (const [k, v] of Object.entries(incomingProv) as Array<[TelemetryFieldKey, TelemetryFieldProvenance | undefined]>) {
    if (!v) continue;
    if (v.basis === 'unavailable' && nextProvenance[k] && nextProvenance[k]!.basis !== 'unavailable') {
      continue;
    }
    nextProvenance[k] = v;
  }
  if (Object.keys(nextProvenance).length > 0) {
    merged.telemetryProvenance = nextProvenance;
  }

  return merged;
}
