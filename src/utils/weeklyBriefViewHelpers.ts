import type { Customer, Top5CustomerPriority, WeeklyAttentionBrief } from '../types';
import {
  WEEKLY_TOP_LIMIT,
  assessUrgency,
  buildWeeklyAttentionBrief,
  compareRankedAttentionCandidates,
  computeUnifiedPriorityScore,
  evaluatesCustomerForWeeklyAttention,
  resolveEffectiveRiskScore,
  resolveRenewalDaysLeft
} from './weeklyAttentionEngine';

/**
 * Guard preventing stale asynchronous brief responses or cross-workspace payloads
 * from overwriting the active workspace's authoritative server brief.
 */
export function isBriefResponseAllowed(params: {
  requestSeq: number;
  latestSeq: number;
  expectedWorkspaceId: string | null;
  activeWorkspaceId: string | null;
  responseWorkspaceId?: string | null;
}): boolean {
  if (!params.expectedWorkspaceId || !params.activeWorkspaceId) return false;
  if (params.requestSeq !== params.latestSeq) return false;
  if (params.expectedWorkspaceId !== params.activeWorkspaceId) return false;
  if (params.responseWorkspaceId && params.responseWorkspaceId !== params.activeWorkspaceId) {
    return false;
  }
  return true;
}

export interface AuthoritativeHomeBriefState {
  hasAuthoritativeBrief: boolean;
  brief: WeeklyAttentionBrief | null;
  prioritizedAccounts: Top5CustomerPriority[];
  qualifyingCount: number;
  subtitle: string;
}

/**
 * Resolves the Home Dashboard brief strictly from the authoritative server brief.
 * Never falls back to stale `top5` props when the authoritative brief contains 0 qualifying accounts.
 */
export function resolveAuthoritativeHomeBriefState(params: {
  weeklyBrief?: WeeklyAttentionBrief | null;
  activeWorkspaceId?: string | null;
  isBriefLoading?: boolean;
  briefError?: string | null;
}): AuthoritativeHomeBriefState {
  const { weeklyBrief, activeWorkspaceId, isBriefLoading, briefError } = params;

  const matchesWorkspace =
    !activeWorkspaceId ||
    !weeklyBrief?.workspaceId ||
    weeklyBrief.workspaceId === activeWorkspaceId;

  if (weeklyBrief && Array.isArray(weeklyBrief.top5) && matchesWorkspace) {
    const cappedTop5 = weeklyBrief.top5.slice(0, WEEKLY_TOP_LIMIT);
    return {
      hasAuthoritativeBrief: true,
      brief: {
        ...weeklyBrief,
        top5: cappedTop5
      },
      prioritizedAccounts: cappedTop5,
      qualifyingCount:
        typeof weeklyBrief.qualifyingCount === 'number'
          ? weeklyBrief.qualifyingCount
          : cappedTop5.length,
      subtitle:
        weeklyBrief.subtitle ||
        (cappedTop5.length === 0
          ? '0 qualifying accounts require intervention this week.'
          : `Showing ${cappedTop5.length} of ${WEEKLY_TOP_LIMIT} max weekly slots.`)
    };
  }

  return {
    hasAuthoritativeBrief: false,
    brief: null,
    prioritizedAccounts: [],
    qualifyingCount: 0,
    subtitle: isBriefLoading
      ? 'Loading your server-persisted Weekly Top 5 Attention Brief...'
      : briefError
      ? 'Could not load your Weekly Attention Brief from the server.'
      : 'Waiting for your Weekly Attention Brief from the server.'
  };
}

/**
 * Renewal filter check for Action Queue:
 * - `renewalDaysLeft === 0` is a valid same-day renewal (must be included).
 * - `null` and `undefined` (missing renewal date) remain distinguishable from zero and are excluded.
 */
export function matchesRenewalWithin30Days(customer: Partial<Customer>): boolean {
  const renewalDays = resolveRenewalDaysLeft(customer);
  return renewalDays !== null && renewalDays <= 30;
}

export interface ActionQueueSortableItem {
  customer: Customer;
  priorityScore: number;
  urgencyRank: number;
  acuteCount: number;
  riskScore: number;
  mrr: number;
}

export function buildActionQueueSortItem(customer: Customer): ActionQueueSortableItem {
  const qualification = evaluatesCustomerForWeeklyAttention(customer);
  const urgency = assessUrgency(customer);
  const priorityScore = computeUnifiedPriorityScore(customer, urgency, qualification.acuteOverride);
  return {
    customer,
    priorityScore,
    urgencyRank: urgency.rank,
    acuteCount: urgency.acuteTriggers.length,
    riskScore: resolveEffectiveRiskScore(customer),
    mrr: Number(customer.mrr || 0)
  };
}

export function compareActionQueueItems(
  a: ActionQueueSortableItem,
  b: ActionQueueSortableItem
): number {
  return compareRankedAttentionCandidates(
    {
      priorityScore: a.priorityScore,
      urgencyRank: a.urgencyRank,
      riskScore: a.riskScore,
      acuteCount: a.acuteCount,
      mrr: a.mrr,
      id: a.customer.id
    },
    {
      priorityScore: b.priorityScore,
      urgencyRank: b.urgencyRank,
      riskScore: b.riskScore,
      acuteCount: b.acuteCount,
      mrr: b.mrr,
      id: b.customer.id
    }
  );
}

/**
 * Selects the single urgent highlight banner customer for DashboardView using
 * the authoritative Weekly Attention Engine ranking (never raw array order).
 * Returns `null` when zero qualifying accounts exist.
 */
export function selectDashboardUrgentAccount(
  allCustomers: Customer[],
  weeklyBrief?: WeeklyAttentionBrief | null,
  activeWorkspaceId?: string | null
): Customer | null {
  const matchesWorkspace =
    !activeWorkspaceId ||
    !weeklyBrief?.workspaceId ||
    weeklyBrief.workspaceId === activeWorkspaceId;

  if (weeklyBrief && Array.isArray(weeklyBrief.top5) && matchesWorkspace) {
    return weeklyBrief.top5[0]?.customer || null;
  }

  if (!Array.isArray(allCustomers) || allCustomers.length === 0) {
    return null;
  }

  const ranked = buildWeeklyAttentionBrief({
    customers: allCustomers,
    workspaceId: activeWorkspaceId || allCustomers[0]?.workspaceId || 'ws-default',
    maxResults: 1
  });
  return ranked.top5[0]?.customer || null;
}
