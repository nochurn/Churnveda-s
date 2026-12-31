/**
 * Churnveda Enterprise Outbound Retention Sending Queue (Durable & DB-Backed)
 *
 * Implements:
 * 1. Durable database persistence via `outbound_queue_items` (survives restarts).
 * 2. Strict approval gate enforcement (only APPROVED unchanged messages enter QUEUED / SENDING).
 * 3. Atomic DB-backed worker claiming (`FOR UPDATE SKIP LOCKED` on PG, synchronous conditional
 *    UPDATE on SQLite) + token-guarded completion + idempotency log to prevent duplicate sends.
 * 4. Safe handling of interrupted/ambiguous SENDING items: expired worker leases and ambiguous
 *    provider outcomes transition to DELIVERY_UNKNOWN (not FAILED) and are NEVER auto-retried,
 *    preventing duplicate external sends until an authorized admin reconciles delivery.
 * 5. Safe retry logic with exponential backoff only for definite pre-acceptance transient errors.
 *    Permanent 4xx validation errors fail immediately without infinite retry loops.
 * 6. Workspace ownership isolation for multi-tenant security.
 */

import crypto from 'crypto';
import { db, type DbOutboundQueueItem } from './db.ts';
import { getEffectiveWhatsAppConfig, getEffectiveResendConfig, buildWhatsAppOutboundPayload } from './integrationsService.ts';
import { checkStagingEmailRecipientAllowed, checkStagingWhatsappRecipientAllowed } from './stagingGuard.ts';
import { resolveCanonicalSiteUrl } from './supabaseServer.ts';

export interface OutboundQueueItem {
  id: string; // Internal queue ID
  messageId: string; // Canonical retention message ID
  workspaceId: string;
  channel: 'whatsapp' | 'email';
  customerId: string;
  customerName: string;
  recipientPhone?: string;
  recipientEmail?: string;
  subject?: string;
  content: string;
  status: 'QUEUED' | 'SENDING' | 'DELIVERY_UNKNOWN' | 'SENT' | 'FAILED';
  attempts: number;
  maxAttempts: number;
  idempotencyKey: string;
  claimToken?: string | null;
  workerId?: string | null;
  lockedAt?: number | null;
  leaseExpiresAt?: number | null;
  nextAttemptAt?: number;
  providerMessageId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  queuedAt?: string;
  sentAt?: string;
  failedAt?: string;
}

export interface QueueProcessingResult {
  processed: number;
  succeeded: number;
  failed: number;
  deliveryUnknown?: number;
  skippedUnconfigured: number;
  duplicatesBlocked: number;
  recoveredInterrupted?: number;
}

const DEFAULT_WORKER_ID = `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
const DEFAULT_LEASE_MS = 60_000;

// In-process cache mirrors DB strictly as a fast lookup; DB is ALWAYS the source of truth.
const completedIdempotencyMap: Map<string, { providerMessageId: string; sentAt: string; channel: string }> = new Map();
// Per-(workspaceId, messageId) async mutex so concurrent enqueue requests serialize cleanly in-process
// (complemented by UNIQUE(workspace_id, message_id) and atomic DB upserts across instances).
const enqueueKeyLocks: Map<string, Promise<void>> = new Map();
let duplicateSuppressedCount = 0;

function toDbQueueItem(item: OutboundQueueItem): DbOutboundQueueItem {
  return {
    id: item.id,
    workspace_id: item.workspaceId,
    message_id: item.messageId,
    channel: item.channel,
    customer_id: item.customerId,
    customer_name: item.customerName,
    recipient_phone: item.recipientPhone ?? null,
    recipient_email: item.recipientEmail ?? null,
    subject: item.subject ?? null,
    content: item.content,
    status: item.status,
    attempts: item.attempts,
    max_attempts: item.maxAttempts,
    idempotency_key: item.idempotencyKey,
    claim_token: item.claimToken ?? null,
    worker_id: item.workerId ?? null,
    locked_at: item.lockedAt ?? null,
    lease_expires_at: item.leaseExpiresAt ?? null,
    next_attempt_at: item.nextAttemptAt ?? null,
    provider_message_id: item.providerMessageId ?? null,
    error: item.error ?? null,
    queued_at: item.queuedAt ?? null,
    sent_at: item.sentAt ?? null,
    failed_at: item.failedAt ?? null,
    created_at: item.createdAt,
    updated_at: item.updatedAt
  };
}

function fromDbQueueItem(row: DbOutboundQueueItem): OutboundQueueItem {
  return {
    id: row.id,
    messageId: row.message_id,
    workspaceId: row.workspace_id,
    channel: row.channel,
    customerId: row.customer_id,
    customerName: row.customer_name,
    recipientPhone: row.recipient_phone ?? undefined,
    recipientEmail: row.recipient_email ?? undefined,
    subject: row.subject ?? undefined,
    content: row.content,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    idempotencyKey: row.idempotency_key,
    claimToken: row.claim_token ?? null,
    workerId: row.worker_id ?? null,
    lockedAt: row.locked_at ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
    nextAttemptAt: row.next_attempt_at ?? undefined,
    providerMessageId: row.provider_message_id ?? undefined,
    error: row.error ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    queuedAt: row.queued_at ?? undefined,
    sentAt: row.sent_at ?? undefined,
    failedAt: row.failed_at ?? undefined
  };
}

export function makeQueueKey(workspaceId: string, messageId: string): string {
  return `${workspaceId}\0${messageId}`;
}

export async function withEnqueueKeyLock<T>(
  workspaceId: string,
  messageId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = makeQueueKey(workspaceId, messageId);
  const previous = enqueueKeyLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  enqueueKeyLocks.set(key, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (enqueueKeyLocks.get(key) === chained) {
      enqueueKeyLocks.delete(key);
    }
  }
}

// Opt-out suppression lists (hydrated from DB + live API opt-outs)
const unsubscribedEmails = new Set<string>();
const optedOutPhones = new Set<string>();

export function markEmailUnsubscribed(email: string): void {
  const norm = String(email || '').trim().toLowerCase();
  if (norm) unsubscribedEmails.add(norm);
}

export function isEmailUnsubscribed(email?: string | null): boolean {
  if (!email) return false;
  return unsubscribedEmails.has(String(email).trim().toLowerCase());
}

export function markPhoneOptedOut(phone: string): void {
  const norm = String(phone || '').replace(/[\s\(\)\-\.]/g, '').replace(/^\+/, '');
  if (norm) optedOutPhones.add(norm);
}

export function isPhoneOptedOut(phone?: string | null): boolean {
  if (!phone) return false;
  const norm = String(phone).replace(/[\s\(\)\-\.]/g, '').replace(/^\+/, '');
  return optedOutPhones.has(norm);
}

export function removeWorkspaceQueueItems(workspaceId: string): number {
  const removed = db.outboundQueue.removeWorkspaceSqliteSync(workspaceId);
  db.outboundQueue.removeWorkspace(workspaceId).catch(() => {});
  return removed;
}

/**
 * Strips secret tokens from error messages so they never reach client bundles or logs.
 */
export function sanitizeOutboundError(rawError: string): string {
  if (!rawError) return 'Unknown provider error';
  let sanitized = String(rawError);
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (waToken && waToken.length > 5) {
    sanitized = sanitized.split(waToken).join('[REDACTED_WHATSAPP_TOKEN]');
  }
  if (resendKey && resendKey.length > 5) {
    sanitized = sanitized.split(resendKey).join('[REDACTED_RESEND_KEY]');
  }
  sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
  sanitized = sanitized.replace(/re_[A-Za-z0-9_]{16,}/gi, 're_[REDACTED]');
  return sanitized;
}

/**
 * Validates international E.164 phone numbers for WhatsApp Business Cloud API.
 */
export function validateWhatsAppPhone(phone?: string | null): { isValid: boolean; normalized?: string; error?: string } {
  if (!phone || typeof phone !== 'string') {
    return { isValid: false, error: 'Customer phone number is missing.' };
  }
  const cleaned = phone.replace(/[\s\(\)\-\.]/g, '');
  const e164Regex = /^\+?[1-9]\d{9,14}$/;
  if (!e164Regex.test(cleaned)) {
    return {
      isValid: false,
      error: `Invalid phone number format: "${phone}". WhatsApp Business API requires a valid international E.164 phone number (10-15 digits, e.g. +14155552671).`
    };
  }
  const normalizedForApi = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  return { isValid: true, normalized: normalizedForApi };
}

/**
 * Validates customer email format for Resend API.
 */
export function validateCustomerEmail(email?: string | null): { isValid: boolean; error?: string } {
  if (!email || typeof email !== 'string') {
    return { isValid: false, error: 'Customer email address is missing.' };
  }
  const trimmed = email.trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(trimmed)) {
    return { isValid: false, error: `Invalid email address format: "${email}".` };
  }
  return { isValid: true };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Computes deterministic SHA-256 idempotency key.
 */
export function computeIdempotencyKey(workspaceId: string, messageId: string, channel: string, content: string): string {
  return crypto
    .createHash('sha256')
    .update(`${workspaceId}:${messageId}:${channel}:${content.trim()}`)
    .digest('hex');
}

export async function checkPersistentIdempotencyOrDailyDuplicate(params: {
  workspaceId: string;
  messageId: string;
  channel: 'whatsapp' | 'email';
  customerId?: string;
  content: string;
}): Promise<{ isDuplicate: boolean; reason?: string; existingProviderId?: string; existingSentAt?: string }> {
  const key = computeIdempotencyKey(params.workspaceId, params.messageId, params.channel, params.content);
  const mem = completedIdempotencyMap.get(key);
  if (mem) {
    return {
      isDuplicate: true,
      reason: `Duplicate send suppressed. Message already delivered via ${params.channel}.`,
      existingProviderId: mem.providerMessageId,
      existingSentAt: mem.sentAt
    };
  }
  const dbRec = await db.outboundLog.getByIdempotencyKey(key).catch(() => null);
  if (dbRec) {
    completedIdempotencyMap.set(key, {
      providerMessageId: dbRec.provider_message_id,
      sentAt: dbRec.sent_at,
      channel: dbRec.channel
    });
    return {
      isDuplicate: true,
      reason: `Duplicate send suppressed. Message already delivered via ${params.channel}.`,
      existingProviderId: dbRec.provider_message_id,
      existingSentAt: dbRec.sent_at
    };
  }
  if (params.customerId && params.customerId !== 'cust-generic') {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const alreadySentToday = await db.outboundLog.hasCustomerSentToday(
      params.workspaceId,
      params.customerId,
      params.channel,
      todayPrefix
    ).catch(() => false);
    if (alreadySentToday) {
      return {
        isDuplicate: true,
        reason: `Customer ${params.customerId} already received a ${params.channel} outreach message today (${todayPrefix}). Duplicate outreach blocked.`
      };
    }
  }
  return { isDuplicate: false };
}

export async function recordPersistentOutboundSend(params: {
  workspaceId: string;
  messageId: string;
  channel: 'whatsapp' | 'email';
  customerId?: string;
  recipient: string;
  content: string;
  providerMessageId: string;
}): Promise<void> {
  const key = computeIdempotencyKey(params.workspaceId, params.messageId, params.channel, params.content);
  const nowIso = new Date().toISOString();
  completedIdempotencyMap.set(key, {
    providerMessageId: params.providerMessageId,
    sentAt: nowIso,
    channel: params.channel
  });
  await db.outboundLog.recordSent({
    idempotency_key: key,
    workspace_id: params.workspaceId,
    message_id: params.messageId,
    channel: params.channel,
    customer_id: params.customerId || 'cust-generic',
    recipient: params.recipient,
    provider_message_id: params.providerMessageId,
    status: 'SENT',
    sent_at: nowIso,
    created_at: nowIso
  }).catch(() => {});
}

/**
 * Checks if WhatsApp Business Cloud API has required server environment variables.
 */
export function isWhatsAppConfigured(): boolean {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const accountId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
  return Boolean(token && phoneId && accountId);
}

/**
 * Checks if Resend Email API has required server environment variables.
 */
export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

function buildQueueId(workspaceId: string, messageId: string): string {
  const digest = crypto.createHash('sha256').update(`${workspaceId}\0${messageId}`).digest('hex').slice(0, 32);
  return `q_${digest}`;
}

function prepareEnqueueDecision(
  payload: {
    messageId: string;
    workspaceId: string;
    channel: 'whatsapp' | 'email';
    customerId: string;
    customerName: string;
    recipientPhone?: string;
    recipientEmail?: string;
    subject?: string;
    content: string;
    isApproved: boolean;
  },
  existingRow: DbOutboundQueueItem | null
): { queueItem: OutboundQueueItem; isDuplicate: boolean; shouldPersist: boolean; statusMessage: string } {
  if (!payload.isApproved) {
    throw new Error('Message approval required. Unapproved drafts cannot enter the sending queue.');
  }

  const now = new Date().toISOString();
  const idempotencyKey = computeIdempotencyKey(payload.workspaceId, payload.messageId, payload.channel, payload.content);

  // 1. Check in-memory idempotency cache for already-sent items
  const existingSent = completedIdempotencyMap.get(idempotencyKey);
  if (existingSent) {
    duplicateSuppressedCount++;
    const duplicateItem: OutboundQueueItem = {
      id: existingRow?.id || buildQueueId(payload.workspaceId, payload.messageId),
      messageId: payload.messageId,
      workspaceId: payload.workspaceId,
      channel: payload.channel,
      customerId: payload.customerId,
      customerName: payload.customerName,
      recipientPhone: payload.recipientPhone,
      recipientEmail: payload.recipientEmail,
      subject: payload.subject,
      content: payload.content,
      status: 'SENT',
      attempts: existingRow?.attempts || 1,
      maxAttempts: 3,
      idempotencyKey,
      providerMessageId: existingSent.providerMessageId,
      sentAt: existingSent.sentAt,
      createdAt: existingRow?.created_at || existingSent.sentAt,
      updatedAt: now
    };
    return {
      queueItem: duplicateItem,
      isDuplicate: true,
      shouldPersist: false,
      statusMessage: `Duplicate send suppressed. Message already delivered via ${payload.channel} (Provider ID: ${existingSent.providerMessageId}).`
    };
  }

  // 2. Check durable DB row for existing queue item within this workspace
  if (existingRow) {
    const existingItem = fromDbQueueItem(existingRow);
    if (existingItem.status === 'SENT') {
      duplicateSuppressedCount++;
      return {
        queueItem: existingItem,
        isDuplicate: true,
        shouldPersist: false,
        statusMessage: 'Message already sent.'
      };
    }
    if (existingItem.status === 'SENDING') {
      duplicateSuppressedCount++;
      return {
        queueItem: existingItem,
        isDuplicate: true,
        shouldPersist: false,
        statusMessage: 'Message is currently being dispatched to external provider.'
      };
    }
    if (existingItem.status === 'DELIVERY_UNKNOWN') {
      duplicateSuppressedCount++;
      return {
        queueItem: existingItem,
        isDuplicate: true,
        shouldPersist: false,
        statusMessage: 'Delivery status is unknown from a prior attempt. Automatic retry is blocked — reconcile delivery status before retrying.'
      };
    }
    if (existingItem.status === 'QUEUED') {
      duplicateSuppressedCount++;
      return {
        queueItem: existingItem,
        isDuplicate: true,
        shouldPersist: false,
        statusMessage: 'Message is already queued for delivery.'
      };
    }
    // Previously FAILED (confirmed not sent / rejected) and user explicitly re-approved -> requeue while preserving attempt history counter
    const preservedAttempts = Math.max(0, existingItem.attempts || 0);
    const requeued: OutboundQueueItem = {
      ...existingItem,
      channel: payload.channel,
      customerId: payload.customerId,
      customerName: payload.customerName,
      recipientPhone: payload.recipientPhone,
      recipientEmail: payload.recipientEmail,
      subject: payload.subject,
      content: payload.content,
      status: 'QUEUED',
      attempts: preservedAttempts,
      maxAttempts: preservedAttempts + 3,
      error: undefined,
      claimToken: null,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      nextAttemptAt: undefined,
      queuedAt: now,
      failedAt: undefined,
      updatedAt: now,
      idempotencyKey
    };
    return {
      queueItem: requeued,
      isDuplicate: false,
      shouldPersist: true,
      statusMessage: 'Message re-queued for delivery after explicit re-approval.'
    };
  }

  // 3. Create fresh durable queue item with deterministic workspace+message queue ID
  const newItem: OutboundQueueItem = {
    id: buildQueueId(payload.workspaceId, payload.messageId),
    messageId: payload.messageId,
    workspaceId: payload.workspaceId,
    channel: payload.channel,
    customerId: payload.customerId,
    customerName: payload.customerName,
    recipientPhone: payload.recipientPhone,
    recipientEmail: payload.recipientEmail,
    subject: payload.subject,
    content: payload.content,
    status: 'QUEUED',
    attempts: 0,
    maxAttempts: 3,
    idempotencyKey,
    claimToken: null,
    workerId: null,
    lockedAt: null,
    leaseExpiresAt: null,
    createdAt: now,
    updatedAt: now,
    queuedAt: now
  };
  return {
    queueItem: newItem,
    isDuplicate: false,
    shouldPersist: true,
    statusMessage: 'Message successfully placed into durable outbound dispatch queue.'
  };
}

/**
 * Synchronous enqueue helper backed by SQLite (keeps compatibility with synchronous callers/tests).
 * For HTTP routes and PostgreSQL, prefer `enqueueApprovedMessageDurable`.
 */
export function enqueueApprovedMessage(payload: {
  messageId: string;
  workspaceId: string;
  channel: 'whatsapp' | 'email';
  customerId: string;
  customerName: string;
  recipientPhone?: string;
  recipientEmail?: string;
  subject?: string;
  content: string;
  isApproved: boolean;
}): { success: boolean; queueItem: OutboundQueueItem; isDuplicate: boolean; statusMessage: string } {
  const existingRow = db.outboundQueue.getSqliteSync(payload.workspaceId, payload.messageId);
  const decision = prepareEnqueueDecision(payload, existingRow);
  if (decision.shouldPersist) {
    db.outboundQueue.upsertSqliteSync(toDbQueueItem(decision.queueItem));
  }
  return {
    success: true,
    queueItem: decision.queueItem,
    isDuplicate: decision.isDuplicate,
    statusMessage: decision.statusMessage
  };
}

/**
 * Async durable enqueue helper (PostgreSQL + SQLite safe).
 * Checks persistent idempotency log before enqueueing and syncs retention_messages status.
 */
export async function enqueueApprovedMessageDurable(payload: {
  messageId: string;
  workspaceId: string;
  channel: 'whatsapp' | 'email';
  customerId: string;
  customerName: string;
  recipientPhone?: string;
  recipientEmail?: string;
  subject?: string;
  content: string;
  isApproved: boolean;
}): Promise<{ success: boolean; queueItem: OutboundQueueItem; isDuplicate: boolean; statusMessage: string }> {
  if (!payload.isApproved) {
    throw new Error('Message approval required. Unapproved drafts cannot enter the sending queue.');
  }

  const idempotencyKey = computeIdempotencyKey(payload.workspaceId, payload.messageId, payload.channel, payload.content);
  const persistedSent = await db.outboundLog.getByIdempotencyKey(idempotencyKey).catch(() => null);
  if (persistedSent) {
    completedIdempotencyMap.set(idempotencyKey, {
      providerMessageId: persistedSent.provider_message_id,
      sentAt: persistedSent.sent_at,
      channel: persistedSent.channel
    });
  }

  const existingRow = await db.outboundQueue.get(payload.workspaceId, payload.messageId);
  const decision = prepareEnqueueDecision(payload, existingRow);
  if (decision.shouldPersist) {
    const saved = await db.outboundQueue.upsert(toDbQueueItem(decision.queueItem));
    await db.retentionMessages.syncStatusFromQueue({
      workspaceId: payload.workspaceId,
      messageId: payload.messageId,
      status: 'queued',
      queuedAt: saved.queued_at || saved.updated_at
    }).catch(() => {});
    return {
      success: true,
      queueItem: fromDbQueueItem(saved),
      isDuplicate: decision.isDuplicate,
      statusMessage: decision.statusMessage
    };
  }
  return {
    success: true,
    queueItem: decision.queueItem,
    isDuplicate: decision.isDuplicate,
    statusMessage: decision.statusMessage
  };
}

/**
 * Dispatches an individual queue item to Meta WhatsApp Cloud API or Resend API.
 */
async function dispatchQueueItem(
  item: OutboundQueueItem
): Promise<{ success: boolean; providerMessageId?: string; error?: string; isPermanentError?: boolean; isAmbiguous?: boolean }> {
  // 1. WhatsApp Channel
  if (item.channel === 'whatsapp') {
    const waCfg = await getEffectiveWhatsAppConfig(item.workspaceId);
    if (!waCfg.configured) {
      return {
        success: false,
        error: 'WhatsApp integration is not configured yet for this workspace.',
        isPermanentError: false
      };
    }

    const phoneValidation = validateWhatsAppPhone(item.recipientPhone);
    if (!phoneValidation.isValid) {
      return {
        success: false,
        error: phoneValidation.error || 'Invalid customer phone number format.',
        isPermanentError: true
      };
    }

    if (isPhoneOptedOut(phoneValidation.normalized)) {
      return {
        success: false,
        error: 'Recipient has opted out of WhatsApp retention messages (STOP).',
        isPermanentError: true
      };
    }

    const stagingWaGate = checkStagingWhatsappRecipientAllowed(phoneValidation.normalized);
    if (!stagingWaGate.allowed) {
      return {
        success: false,
        error: stagingWaGate.reason || 'WhatsApp recipient blocked by staging sandbox guard.',
        isPermanentError: true
      };
    }

    const phoneId = waCfg.phoneNumberId;
    const token = waCfg.accessToken;
    const waEndpoint = `https://graph.facebook.com/v18.0/${phoneId}/messages`;

    try {
      const response = await fetch(waEndpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(
          buildWhatsAppOutboundPayload({
            toNormalized: phoneValidation.normalized,
            textBody: item.content,
            templateName: (item as any).templateName,
            templateLanguage: (item as any).templateLanguage,
            templateParams: (item as any).templateParams
          })
        )
      });

      const responseData = await response.json().catch(() => ({}));

      if (!response.ok) {
        const rawErr = responseData?.error?.message || responseData?.error?.error_user_msg || `Meta API HTTP ${response.status}`;
        const safeError = sanitizeOutboundError(rawErr);
        const isPermanent = response.status >= 400 && response.status < 500;
        const isAmbiguous = response.status >= 502 && response.status <= 504;
        return {
          success: false,
          error: `WhatsApp Cloud API error: ${safeError}`,
          isPermanentError: isPermanent,
          isAmbiguous
        };
      }

      const providerMessageId = typeof responseData?.messages?.[0]?.id === 'string'
        ? responseData.messages[0].id.trim()
        : '';
      if (!providerMessageId) {
        // Never fabricate a provider receipt when Meta returns HTTP 2xx without a message ID.
        return {
          success: false,
          error: 'WhatsApp API returned HTTP 2xx without a provider message ID. Delivery status is unknown — reconcile before retrying.',
          isPermanentError: false,
          isAmbiguous: true
        };
      }
      return {
        success: true,
        providerMessageId
      };
    } catch (networkErr: any) {
      const safeError = sanitizeOutboundError(networkErr?.message || 'Network error connecting to Meta WhatsApp API');
      return {
        success: false,
        error: `WhatsApp network outcome unknown (request may have reached provider): ${safeError}`,
        isPermanentError: false,
        isAmbiguous: true
      };
    }
  }

  // 2. Email Channel (Resend)
  if (item.channel === 'email') {
    const resendCfg = await getEffectiveResendConfig(item.workspaceId);
    if (!resendCfg.configured) {
      return {
        success: false,
        error: 'Resend email integration is not configured yet for this workspace.',
        isPermanentError: false
      };
    }

    const emailValidation = validateCustomerEmail(item.recipientEmail);
    if (!emailValidation.isValid) {
      return {
        success: false,
        error: emailValidation.error || 'Invalid customer email address format.',
        isPermanentError: true
      };
    }

    const recipientEmailClean = item.recipientEmail!.trim().toLowerCase();
    if (isEmailUnsubscribed(recipientEmailClean)) {
      return {
        success: false,
        error: 'Recipient has unsubscribed from outbound emails.',
        isPermanentError: true
      };
    }

    const stagingEmailGate = checkStagingEmailRecipientAllowed(recipientEmailClean);
    if (!stagingEmailGate.allowed) {
      return {
        success: false,
        error: stagingEmailGate.reason || 'Email recipient blocked by staging sandbox guard.',
        isPermanentError: true
      };
    }

    const apiKey = resendCfg.apiKey;
    const fromAddress = resendCfg.fromEmail || 'Churnveda <onboarding@resend.dev>';
    const emailSubject = item.subject || `Checking in regarding your ${item.customerName || 'account'}`;
    const siteBase = resolveCanonicalSiteUrl();
    const unsubscribeUrl = `${siteBase}/api/communications/unsubscribe?email=${encodeURIComponent(recipientEmailClean)}`;
    const postalAddress = (process.env.POSTAL_ADDRESS || 'Churnveda Support · [Business Postal Address Required for CAN-SPAM — Set POSTAL_ADDRESS env var]').trim();

    const textWithFooter = item.content.includes('/unsubscribe')
      ? item.content
      : `${item.content}\n\n---\nUnsubscribe: ${unsubscribeUrl}\n${postalAddress}`;

    const htmlBody = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #111827;">
  <div style="white-space: pre-wrap;">${escapeHtml(item.content)}</div>
  <hr style="margin: 24px 0 12px; border: 0; border-top: 1px solid #e5e7eb;" />
  <div style="font-size: 12px; color: #6b7280; line-height: 1.5;">
    <p style="margin: 0 0 4px;">You are receiving this retention outreach email because you are an active or recent customer.</p>
    <p style="margin: 0 0 4px;"><a href="${unsubscribeUrl}" style="color: #1e3a8a; text-decoration: underline;">Unsubscribe from future emails</a></p>
    <p style="margin: 0;">${escapeHtml(postalAddress)}</p>
  </div>
</div>`;

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': item.idempotencyKey
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [recipientEmailClean],
          subject: emailSubject,
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
          },
          text: textWithFooter,
          html: htmlBody
        })
      });

      const responseData = await response.json().catch(() => ({}));

      if (!response.ok) {
        const rawErr = responseData?.message || responseData?.name || `Resend API HTTP ${response.status}`;
        const safeError = sanitizeOutboundError(rawErr);
        const isPermanent = response.status >= 400 && response.status < 500;
        const isAmbiguous = response.status >= 502 && response.status <= 504;
        return {
          success: false,
          error: `Resend API error: ${safeError}`,
          isPermanentError: isPermanent,
          isAmbiguous
        };
      }

      const providerMessageId = typeof responseData?.id === 'string'
        ? responseData.id.trim()
        : '';
      if (!providerMessageId) {
        // Never fabricate a provider receipt when Resend returns HTTP 2xx without an email ID.
        return {
          success: false,
          error: 'Resend API returned HTTP 2xx without a provider email ID. Delivery status is unknown — reconcile before retrying.',
          isPermanentError: false,
          isAmbiguous: true
        };
      }
      return {
        success: true,
        providerMessageId
      };
    } catch (networkErr: any) {
      const safeError = sanitizeOutboundError(networkErr?.message || 'Network error connecting to Resend API');
      return {
        success: false,
        error: `Resend network outcome unknown (request may have reached provider): ${safeError}`,
        isPermanentError: false,
        isAmbiguous: true
      };
    }
  }

  return { success: false, error: 'Unknown outbound channel', isPermanentError: true };
}

/**
 * Processes due queued items using atomic database-backed worker claims.
 * Safe to call concurrently from multiple workers/instances without relying on in-memory locks.
 */
export async function processOutboundQueue(options?: {
  workerId?: string;
  leaseMs?: number;
  maxItems?: number;
  dispatcher?: (item: OutboundQueueItem) => Promise<{ success: boolean; providerMessageId?: string; error?: string; isPermanentError?: boolean; isAmbiguous?: boolean }>;
}): Promise<QueueProcessingResult> {
  const workerId = options?.workerId || DEFAULT_WORKER_ID;
  const leaseMs = Math.max(5000, options?.leaseMs ?? DEFAULT_LEASE_MS);
  const maxItems = Math.max(1, Math.min(200, options?.maxItems ?? 50));
  const dispatchFn = options?.dispatcher || dispatchQueueItem;

  const result: QueueProcessingResult = {
    processed: 0,
    succeeded: 0,
    failed: 0,
    deliveryUnknown: 0,
    skippedUnconfigured: 0,
    duplicatesBlocked: 0,
    recoveredInterrupted: 0
  };

  // 1. Safely transition interrupted SENDING rows whose worker lease expired to DELIVERY_UNKNOWN (never auto-retry!).
  const recovered = await db.outboundQueue.recoverInterruptedSending(Date.now()).catch(() => []);
  result.recoveredInterrupted = recovered.length;
  result.deliveryUnknown = (result.deliveryUnknown || 0) + recovered.length;
  for (const r of recovered) {
    await db.retentionMessages.syncStatusFromQueue({
      workspaceId: r.workspace_id,
      messageId: r.message_id,
      status: 'delivery_unknown',
      deliveryStatus: 'unknown',
      error: r.error || 'Worker lease expired before provider confirmation. Delivery status is unknown.',
      lastAttemptAt: r.updated_at
    }).catch(() => {});
  }

  // Track items released as unconfigured within this pass so we don't spin on the same row.
  const skippedIds = new Set<string>();

  for (let i = 0; i < maxItems; i++) {
    const claimed = await db.outboundQueue.claimNextDue(workerId, Date.now(), leaseMs);
    if (!claimed) break;

    const item = fromDbQueueItem(claimed.item);
    const queueClaimToken = claimed.claimToken;
    const nowIso = new Date().toISOString();

    if (skippedIds.has(item.id)) {
      await db.outboundQueue.releaseUnconfigured(
        item.workspaceId,
        item.messageId,
        queueClaimToken,
        item.error || 'Integration not configured yet.'
      ).catch(() => {});
      break;
    }

    // Re-verify persisted server-side approval BEFORE checking credentials or calling provider
    const approvalRecipient =
      item.channel === 'email' ? String(item.recipientEmail || '') : String(item.recipientPhone || '');
    const approvalPrecheck = await db.messageApprovals.verifyForDispatch({
      workspaceId: item.workspaceId,
      messageId: item.messageId,
      channel: item.channel,
      recipient: approvalRecipient,
      subject: item.subject,
      content: item.content
    });

    if (!approvalPrecheck.allowed) {
      const denied = approvalPrecheck as { allowed: false; statusCode: number; code: string; error: string };
      if (denied.code === 'MESSAGE_SEND_IN_PROGRESS') {
        await db.outboundQueue.releaseUnconfigured(
          item.workspaceId,
          item.messageId,
          queueClaimToken,
          denied.error
        ).catch(() => {});
        skippedIds.add(item.id);
        continue;
      }
      if (denied.code === 'MESSAGE_ALREADY_SENT') {
        duplicateSuppressedCount++;
        result.duplicatesBlocked++;
        await db.outboundQueue.markSent(
          item.workspaceId,
          item.messageId,
          queueClaimToken,
          item.providerMessageId || 'already_sent',
          item.sentAt || nowIso
        ).catch(() => {});
        await db.retentionMessages.syncStatusFromQueue({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          status: 'sent',
          sentAt: item.sentAt || nowIso
        }).catch(() => {});
        continue;
      }
      await db.outboundQueue.markFailed(item.workspaceId, item.messageId, queueClaimToken, denied.error, nowIso).catch(() => {});
      await db.retentionMessages.syncStatusFromQueue({
        workspaceId: item.workspaceId,
        messageId: item.messageId,
        status: 'failed',
        error: denied.error,
        failedAt: nowIso
      }).catch(() => {});
      result.failed++;
      continue;
    }

    // Skip provider credential check only when custom mock dispatcher is NOT injected
    if (!options?.dispatcher) {
      const waCheck = item.channel === 'whatsapp' ? await getEffectiveWhatsAppConfig(item.workspaceId) : null;
      const emailCheck = item.channel === 'email' ? await getEffectiveResendConfig(item.workspaceId) : null;
      const configured = item.channel === 'whatsapp' ? Boolean(waCheck?.configured) : Boolean(emailCheck?.configured);
      if (!configured) {
        result.skippedUnconfigured++;
        skippedIds.add(item.id);
        const msg = item.channel === 'whatsapp'
          ? 'WhatsApp integration is not configured yet.'
          : 'Email integration is not configured yet.';
        await db.outboundQueue.releaseUnconfigured(item.workspaceId, item.messageId, queueClaimToken, msg).catch(() => {});
        // Keep in QUEUED / APPROVED state; never mark SENT!
        continue;
      }
    }

    // Check persistent idempotency & daily customer cap
    const dupCheck = await checkPersistentIdempotencyOrDailyDuplicate({
      workspaceId: item.workspaceId,
      messageId: item.messageId,
      channel: item.channel,
      customerId: item.customerId,
      content: item.content
    });
    if (dupCheck.isDuplicate) {
      duplicateSuppressedCount++;
      result.duplicatesBlocked++;
      if (dupCheck.existingProviderId) {
        await db.outboundQueue.markSent(
          item.workspaceId,
          item.messageId,
          queueClaimToken,
          dupCheck.existingProviderId,
          dupCheck.existingSentAt || nowIso
        ).catch(() => {});
        await db.retentionMessages.syncStatusFromQueue({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          status: 'sent',
          providerMessageId: dupCheck.existingProviderId,
          sentAt: dupCheck.existingSentAt || nowIso
        }).catch(() => {});
      } else {
        const reason = dupCheck.reason || 'Duplicate daily customer outreach suppressed.';
        await db.outboundQueue.markFailed(item.workspaceId, item.messageId, queueClaimToken, reason, nowIso).catch(() => {});
        await db.retentionMessages.syncStatusFromQueue({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          status: 'failed',
          error: reason,
          failedAt: nowIso
        }).catch(() => {});
      }
      continue;
    }

    // Atomically claim the server approval record before calling external provider
    const approvalClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: item.workspaceId,
      messageId: item.messageId,
      channel: item.channel,
      recipient: approvalRecipient,
      subject: item.subject,
      content: item.content
    });
    if (!approvalClaim.allowed) {
      const denied = approvalClaim as { allowed: false; statusCode: number; code: string; error: string };
      if (denied.code === 'MESSAGE_SEND_IN_PROGRESS') {
        await db.outboundQueue.releaseUnconfigured(item.workspaceId, item.messageId, queueClaimToken, denied.error).catch(() => {});
        skippedIds.add(item.id);
        continue;
      }
      if (denied.code === 'MESSAGE_ALREADY_SENT') {
        duplicateSuppressedCount++;
        result.duplicatesBlocked++;
        await db.outboundQueue.markSent(
          item.workspaceId,
          item.messageId,
          queueClaimToken,
          item.providerMessageId || 'already_sent',
          item.sentAt || nowIso
        ).catch(() => {});
        continue;
      }
      await db.outboundQueue.markFailed(item.workspaceId, item.messageId, queueClaimToken, denied.error, nowIso).catch(() => {});
      await db.retentionMessages.syncStatusFromQueue({
        workspaceId: item.workspaceId,
        messageId: item.messageId,
        status: 'failed',
        error: denied.error,
        failedAt: nowIso
      }).catch(() => {});
      result.failed++;
      continue;
    }

    await db.retentionMessages.syncStatusFromQueue({
      workspaceId: item.workspaceId,
      messageId: item.messageId,
      status: 'sending'
    }).catch(() => {});
    result.processed++;

    let finalizedSent = false;
    const attemptStartedAt = new Date().toISOString();
    const providerName = item.channel === 'whatsapp' ? 'whatsapp' : 'resend';
    try {
      const dispatchResult = await dispatchFn(item);

      if (dispatchResult.success && dispatchResult.providerMessageId) {
        const sentAt = new Date().toISOString();
        await db.messageApprovals.markSent(
          item.workspaceId,
          item.messageId,
          dispatchResult.providerMessageId,
          approvalClaim.claimToken
        ).catch(() => {});
        finalizedSent = true;

        await db.outboundQueue.markSent(
          item.workspaceId,
          item.messageId,
          queueClaimToken,
          dispatchResult.providerMessageId,
          sentAt
        ).catch(() => {});

        await recordPersistentOutboundSend({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          channel: item.channel,
          customerId: item.customerId,
          recipient: item.recipientEmail || item.recipientPhone || 'recipient',
          content: item.content,
          providerMessageId: dispatchResult.providerMessageId
        });

        await db.outboundAttempts.record({
          workspace_id: item.workspaceId,
          message_id: item.messageId,
          attempt_number: Math.max(1, item.attempts),
          worker_id: workerId,
          channel: item.channel,
          provider: providerName,
          outcome: 'sent',
          provider_message_id: dispatchResult.providerMessageId,
          started_at: attemptStartedAt,
          completed_at: sentAt
        }).catch(() => {});

        await db.retentionMessages.syncStatusFromQueue({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          status: 'sent',
          sentVia: providerName,
          deliveryStatus: 'accepted',
          providerMessageId: dispatchResult.providerMessageId,
          sentAt,
          lastAttemptAt: sentAt
        }).catch(() => {});

        result.succeeded++;
      } else if (dispatchResult.isAmbiguous || (dispatchResult.success && !dispatchResult.providerMessageId)) {
        const attemptEndedAt = new Date().toISOString();
        const errText =
          dispatchResult.error ||
          'Provider outcome is unknown (no confirmed message ID returned). Automatic retry is blocked — reconcile delivery status before retrying.';
        await db.outboundQueue.markDeliveryUnknown(item.workspaceId, item.messageId, queueClaimToken, errText, attemptEndedAt).catch(() => {});
        await db.outboundAttempts.record({
          workspace_id: item.workspaceId,
          message_id: item.messageId,
          attempt_number: Math.max(1, item.attempts),
          worker_id: workerId,
          channel: item.channel,
          provider: providerName,
          outcome: 'ambiguous_unknown',
          error: errText,
          started_at: attemptStartedAt,
          completed_at: attemptEndedAt
        }).catch(() => {});
        await db.retentionMessages.syncStatusFromQueue({
          workspaceId: item.workspaceId,
          messageId: item.messageId,
          status: 'delivery_unknown',
          sentVia: providerName,
          deliveryStatus: 'unknown',
          error: errText,
          lastAttemptAt: attemptEndedAt
        }).catch(() => {});
        // Do NOT release the approval claim to 'approved' — keep it locked in 'sending' with expired/unknown
        // semantics so nothing can automatically retry an ambiguous send until a human reconciles it!
        finalizedSent = true;
        result.deliveryUnknown = (result.deliveryUnknown || 0) + 1;
      } else {
        const isPermanent = Boolean(dispatchResult.isPermanentError);
        const reachedMaxAttempts = item.attempts >= item.maxAttempts;

        if (isPermanent || reachedMaxAttempts) {
          const failedAt = new Date().toISOString();
          const errText = dispatchResult.error || 'Outbound send request rejected by provider.';
          await db.outboundQueue.markFailed(item.workspaceId, item.messageId, queueClaimToken, errText, failedAt).catch(() => {});
          await db.outboundAttempts.record({
            workspace_id: item.workspaceId,
            message_id: item.messageId,
            attempt_number: Math.max(1, item.attempts),
            worker_id: workerId,
            channel: item.channel,
            provider: providerName,
            outcome: 'failed',
            error: errText,
            started_at: attemptStartedAt,
            completed_at: failedAt
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: item.workspaceId,
            messageId: item.messageId,
            status: 'failed',
            sentVia: providerName,
            deliveryStatus: 'failed',
            error: errText,
            failedAt,
            lastAttemptAt: failedAt
          }).catch(() => {});
          result.failed++;
        } else {
          const backoffMs = 5000 * Math.pow(3, Math.max(0, item.attempts - 1));
          const errText = `Temporary failure (Attempt ${item.attempts}/${item.maxAttempts}): ${dispatchResult.error || 'Retrying soon'}`;
          await db.outboundQueue.requeueTransient(
            item.workspaceId,
            item.messageId,
            queueClaimToken,
            errText,
            Date.now() + backoffMs
          ).catch(() => {});
          await db.outboundAttempts.record({
            workspace_id: item.workspaceId,
            message_id: item.messageId,
            attempt_number: Math.max(1, item.attempts),
            worker_id: workerId,
            channel: item.channel,
            provider: providerName,
            outcome: 'requeued',
            error: errText,
            started_at: attemptStartedAt,
            completed_at: new Date().toISOString()
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: item.workspaceId,
            messageId: item.messageId,
            status: 'queued',
            error: errText,
            lastAttemptAt: new Date().toISOString()
          }).catch(() => {});
        }
      }
    } catch (unexpectedErr: any) {
      const attemptEndedAt = new Date().toISOString();
      const errText = `Dispatcher threw before confirmation: ${sanitizeOutboundError(unexpectedErr?.message || 'Unknown error')}. Delivery status is unknown — manual reconciliation required before retrying.`;
      await db.outboundQueue.markDeliveryUnknown(item.workspaceId, item.messageId, queueClaimToken, errText, attemptEndedAt).catch(() => {});
      await db.outboundAttempts.record({
        workspace_id: item.workspaceId,
        message_id: item.messageId,
        attempt_number: Math.max(1, item.attempts),
        worker_id: workerId,
        channel: item.channel,
        provider: providerName,
        outcome: 'ambiguous_unknown',
        error: errText,
        started_at: attemptStartedAt,
        completed_at: attemptEndedAt
      }).catch(() => {});
      await db.retentionMessages.syncStatusFromQueue({
        workspaceId: item.workspaceId,
        messageId: item.messageId,
        status: 'delivery_unknown',
        sentVia: providerName,
        deliveryStatus: 'unknown',
        error: errText,
        lastAttemptAt: attemptEndedAt
      }).catch(() => {});
      finalizedSent = true;
      result.deliveryUnknown = (result.deliveryUnknown || 0) + 1;
    } finally {
      if (!finalizedSent) {
        await db.messageApprovals.releaseClaim(item.workspaceId, item.messageId, approvalClaim.claimToken).catch(() => {});
      }
    }
  }

  return result;
}

/**
 * Returns outbound queue statistics scoped to workspace when provided (sync SQLite mirror).
 */
export function getOutboundQueueStatus(workspaceId?: string): {
  totalItems: number;
  queued: number;
  sending: number;
  deliveryUnknown: number;
  sent: number;
  failed: number;
  duplicateProtectionActive: boolean;
  duplicateSuppressedCount: number;
  lastProcessedAt: string;
} {
  const rows = db.outboundQueue.listSqliteSync(workspaceId);
  let queued = 0;
  let sending = 0;
  let deliveryUnknown = 0;
  let sent = 0;
  let failed = 0;
  for (const item of rows) {
    if (item.status === 'QUEUED') queued++;
    else if (item.status === 'SENDING') sending++;
    else if (item.status === 'DELIVERY_UNKNOWN') deliveryUnknown++;
    else if (item.status === 'SENT') sent++;
    else if (item.status === 'FAILED') failed++;
  }
  return {
    totalItems: rows.length,
    queued,
    sending,
    deliveryUnknown,
    sent,
    failed,
    duplicateProtectionActive: true,
    duplicateSuppressedCount,
    lastProcessedAt: new Date().toISOString()
  };
}

export async function getOutboundQueueStatusAsync(workspaceId?: string): Promise<{
  totalItems: number;
  queued: number;
  sending: number;
  deliveryUnknown: number;
  sent: number;
  failed: number;
  duplicateProtectionActive: boolean;
  duplicateSuppressedCount: number;
  lastProcessedAt: string;
}> {
  const rows = await db.outboundQueue.list(workspaceId);
  let queued = 0;
  let sending = 0;
  let deliveryUnknown = 0;
  let sent = 0;
  let failed = 0;
  for (const item of rows) {
    if (item.status === 'QUEUED') queued++;
    else if (item.status === 'SENDING') sending++;
    else if (item.status === 'DELIVERY_UNKNOWN') deliveryUnknown++;
    else if (item.status === 'SENT') sent++;
    else if (item.status === 'FAILED') failed++;
  }
  return {
    totalItems: rows.length,
    queued,
    sending,
    deliveryUnknown,
    sent,
    failed,
    duplicateProtectionActive: true,
    duplicateSuppressedCount,
    lastProcessedAt: new Date().toISOString()
  };
}

/**
 * Gets a specific queue item by message ID (sync SQLite lookup).
 */
export function getQueueItem(messageId: string, workspaceId?: string): OutboundQueueItem | null {
  const row = workspaceId
    ? db.outboundQueue.getSqliteSync(workspaceId, messageId)
    : db.outboundQueue.getAnySqliteSync(messageId);
  return row ? fromDbQueueItem(row) : null;
}

export async function getQueueItemAsync(messageId: string, workspaceId: string): Promise<OutboundQueueItem | null> {
  const row = await db.outboundQueue.get(workspaceId, messageId);
  return row ? fromDbQueueItem(row) : null;
}

/**
 * Lists queue items for a workspace (sync SQLite lookup).
 */
export function listQueueItems(workspaceId?: string): OutboundQueueItem[] {
  return db.outboundQueue.listSqliteSync(workspaceId).map(fromDbQueueItem);
}

export async function listQueueItemsAsync(workspaceId?: string): Promise<OutboundQueueItem[]> {
  const rows = await db.outboundQueue.list(workspaceId);
  return rows.map(fromDbQueueItem);
}

// Background Queue Processor (runs every 6 seconds)
let queueIntervalTimer: NodeJS.Timeout | null = null;

export function startOutboundQueueRunner(): void {
  if (queueIntervalTimer) return;
  queueIntervalTimer = setInterval(() => {
    processOutboundQueue().catch(() => {});
  }, 6000);
  if (queueIntervalTimer.unref) {
    queueIntervalTimer.unref();
  }
}
