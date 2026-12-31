import type { MessageStatus, RetentionMessage } from '../types';

export type MessageContentSource = 'generated' | 'user_edited';

/**
 * Pure deterministic 128-bit digest (4 independent 32-bit FNV/Murmur-mixed lanes)
 * safe for both Node.js and browser bundles with zero external dependencies.
 */
function deterministicHex32(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c ^ (i << 3)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((c * 31) + i), 0x27d4eb2f) >>> 0;
  }
  const mix = (x: number) => {
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return x >>> 0;
  };
  return (
    mix(h1 ^ h2).toString(16).padStart(8, '0') +
    mix(h2 ^ h3).toString(16).padStart(8, '0') +
    mix(h3 ^ h4).toString(16).padStart(8, '0') +
    mix(h4 ^ h1).toString(16).padStart(8, '0')
  );
}

/**
 * Normalizes an optional message lifecycle/scope key so distinct legitimate messages
 * for the same (workspaceId, customerId, channel) get stable non-colliding canonical IDs.
 * Empty / 'weekly_brief' / 'default' resolve to the default weekly brief slot (v1 compatible).
 */
export function normalizeMessageScopeKey(scopeKey?: string | null): string {
  const cleaned = String(scopeKey || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9:._-]/g, '_')
    .slice(0, 80);
  if (!cleaned || cleaned === 'default' || cleaned === 'weekly_brief' || cleaned === 'brief') {
    return '';
  }
  return cleaned;
}

/**
 * Produces one stable, canonical, workspace-scoped message ID per (workspaceId, customerId, channel, scopeKey?).
 * - When `scopeKey` is omitted (or 'weekly_brief'), produces the exact v1 digest for 100% backward compatibility
 *   with existing weekly brief drafts.
 * - When a distinct `scopeKey` (e.g. 'quick_email:2026-12-30' or 'follow_up:q1') is supplied, produces a
 *   deterministic v2 digest so multiple legitimate messages for one (customerId, channel) never collide.
 * Never uses Date.now() or randomness.
 */
export function buildCanonicalMessageId(
  workspaceId: string,
  customerId: string,
  channel: 'whatsapp' | 'email',
  scopeKey?: string | null
): string {
  const ws = String(workspaceId || 'ws-default').trim() || 'ws-default';
  const cust = String(customerId || 'unknown').trim() || 'unknown';
  const ch = channel === 'whatsapp' ? 'wa' : 'em';
  const normalizedScope = normalizeMessageScopeKey(scopeKey);
  const digest = normalizedScope
    ? deterministicHex32(`churnveda-msg-v2\0${ws}\0${cust}\0${channel}\0${normalizedScope}`)
    : deterministicHex32(`churnveda-msg-v1\0${ws}\0${cust}\0${channel}`);
  return `msg-${ch}-${digest}`;
}

/**
 * Normalizes backend/legacy status names into canonical RetentionMessage MessageStatus.
 * 'draft' -> 'ready', 'processing' -> 'sending', 'unknown'/'ambiguous' -> 'delivery_unknown'.
 */
export function normalizeMessageStatus(raw: unknown): MessageStatus {
  const val = String(raw || '').trim().toLowerCase();
  switch (val) {
    case 'draft':
    case 'ready':
      return 'ready';
    case 'approved':
      return 'approved';
    case 'queued':
      return 'queued';
    case 'processing':
    case 'sending':
      return 'sending';
    case 'delivery_unknown':
    case 'unknown':
    case 'ambiguous':
      return 'delivery_unknown';
    case 'sent':
      return 'sent';
    case 'failed':
      return 'failed';
    case 'rejected':
      return 'rejected';
    case 'copied':
      return 'copied';
    default:
      return 'ready';
  }
}

/**
 * Explicit allowed message state transitions.
 * 'sent' is terminal. 'rejected' never silently reverts to 'ready' on refresh.
 * 'delivery_unknown' CANNOT transition directly to 'queued' or 'sending' — an authorized human
 * must first reconcile it ('confirm_sent' -> 'sent', or 'confirm_not_sent' -> 'ready' requiring re-approval).
 * Editing or regenerating an 'approved' message must invalidate approval and transition back to 'ready'.
 */
export const ALLOWED_MESSAGE_TRANSITIONS: Record<MessageStatus, readonly MessageStatus[]> = {
  ready: ['ready', 'approved', 'rejected', 'copied'],
  approved: ['ready', 'approved', 'queued', 'sending', 'sent', 'failed', 'delivery_unknown', 'rejected', 'copied'],
  queued: ['queued', 'sending', 'sent', 'failed', 'delivery_unknown', 'ready', 'rejected'],
  sending: ['sending', 'sent', 'failed', 'delivery_unknown', 'queued'],
  delivery_unknown: ['delivery_unknown', 'sent', 'ready', 'failed'],
  copied: ['copied', 'ready', 'approved', 'rejected'],
  failed: ['failed', 'ready', 'approved', 'rejected', 'copied'],
  rejected: ['rejected', 'ready', 'approved'],
  sent: ['sent']
};

export function canTransitionMessageStatus(from: MessageStatus, to: MessageStatus): boolean {
  const allowed = ALLOWED_MESSAGE_TRANSITIONS[from];
  return Boolean(allowed && allowed.includes(to));
}

/**
 * Determines whether an existing message draft must be preserved verbatim (body/subject/purpose/id)
 * instead of replaced by newly generated brief text.
 */
export function shouldPreserveExistingDraftContent(msg?: Partial<RetentionMessage> | null): boolean {
  if (!msg) return false;
  if (msg.isUserEdited || msg.contentSource === 'user_edited') return true;
  if (
    msg.status === 'approved' ||
    msg.status === 'queued' ||
    msg.status === 'sending' ||
    msg.status === 'delivery_unknown' ||
    msg.status === 'sent' ||
    msg.status === 'rejected'
  ) {
    return true;
  }
  return false;
}

/**
 * Ranks workflow status precedence so brief refreshes never downgrade an active, ambiguous, or terminal state.
 */
export function getMessageStatusPrecedence(status?: string | null): number {
  switch (normalizeMessageStatus(status)) {
    case 'sent':
      return 9;
    case 'delivery_unknown':
      return 8;
    case 'sending':
      return 7;
    case 'queued':
      return 6;
    case 'approved':
      return 5;
    case 'rejected':
      return 4;
    case 'failed':
      return 3;
    case 'copied':
      return 2;
    case 'ready':
    default:
      return 1;
  }
}

/**
 * Computes combined account-level status for Top 5 cards from WhatsApp + Email draft statuses.
 */
export function computeAggregateDraftStatus(
  waStatus: MessageStatus,
  emStatus: MessageStatus
): MessageStatus {
  if (waStatus === 'sent' && emStatus === 'sent') return 'sent';
  if (waStatus === 'delivery_unknown' || emStatus === 'delivery_unknown') return 'delivery_unknown';
  if (waStatus === 'sending' || emStatus === 'sending') return 'sending';
  if (waStatus === 'queued' || emStatus === 'queued') return 'queued';
  if (waStatus === 'approved' || emStatus === 'approved') return 'approved';
  if (waStatus === 'failed' && emStatus === 'failed') return 'failed';
  if (waStatus === 'rejected' && emStatus === 'rejected') return 'rejected';
  if (waStatus === 'copied' || emStatus === 'copied') return 'copied';
  return 'ready';
}
