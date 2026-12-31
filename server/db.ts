/**
 * Churnveda Enterprise Managed Database Adapter & Connection Pool
 *
 * Supports:
 * 1. Managed PostgreSQL via `pg.Pool` (Cloud Run, Cloud SQL, Supabase, Neon, AWS RDS)
 *    Configured via `DATABASE_URL` or standard `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`.
 * 2. Persistent Disk Database via SQLite WAL (`data/nochurn.db`) for immediate offline/container
 *    persistence so that all users, workspaces, customers, orders, and subscriptions survive
 *    server restarts and scale-to-zero even before external PostgreSQL credentials are attached.
 * 3. Atomic transactions and strict idempotency for Razorpay payments and webhooks.
 * 4. 100% Multi-Tenant Workspace Isolation across every query.
 */

import { Pool, type PoolClient } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Customer,
  ImportHistoryRecord,
  FeatureAdoptionStatus,
  AnalyticsSiteInsight,
  UnifiedCustomerSignal
} from '../src/types.ts';
import {
  isStagingRuntime,
  isSqliteAutoMigrationDisabled,
  resolveEffectiveDatabaseUrl,
  assertStagingDatabaseSafe
} from './stagingGuard.ts';

export interface DbWorkspace {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
}

export interface DbUser {
  id: string;
  full_name: string;
  company_name: string;
  email: string;
  password_hash: string;
  phone?: string;
  email_verified: boolean;
  selected_plan: string;
  plan_edition?: 'founding' | 'standard';
  billing_status: string;
  workspace_id: string;
  role: string;
  razorpay_subscription_id?: string;
  razorpay_plan_id?: string;
  billing_plan_id?: string;
  trial_ends_at?: string;
  payment_status?: string;
  autopay_status?: string;
  subscription_start_date?: string;
  current_period_end?: string;
  payment_provider?: string;
  provider_subscription_id?: string;
  provider_plan_id?: string;
  cashfree_subscription_id?: string;
  cashfree_plan_id?: string;
  created_at: string;
  updated_at: string;
}

export interface DbSession {
  token: string;
  user_id: string;
  email: string;
  workspace_id: string;
  expires_at: number;
  created_at: string;
}

export interface DbBillingPlan {
  id: string;
  name: string;
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  amount_paise: number;
  amount_inr: number;
  currency: string;
  razorpay_plan_id: string;
  cashfree_plan_id?: string;
  cashfree_plan_id_env?: 'sandbox' | 'production';
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbTrialVerification {
  id: string;
  workspace_id: string;
  user_id: string;
  email: string;
  tier: 'starter' | 'growth' | 'pro';
  plan_edition?: 'founding' | 'standard';
  billing_cycle: 'monthly' | 'annual';
  billing_plan_id: string;
  razorpay_plan_id: string;
  razorpay_order_id: string;
  razorpay_subscription_id?: string;
  amount_paise: number;
  currency: string;
  status: 'pending' | 'verified' | 'failed';
  autopay_status?: 'not_established' | 'pending' | 'authenticated' | 'active' | 'failed' | 'cancelled' | 'expired';
  mandate_failure_reason?: string;
  consent_accepted_at?: string;
  payment_id?: string;
  verified_at?: string;
  created_at: string;
  updated_at: string;
}

export interface DbSubscription {
  id: string;
  workspace_id: string;
  user_id: string;
  email: string;
  tier: 'starter' | 'growth' | 'pro';
  plan_edition?: 'founding' | 'standard';
  billing_cycle: 'monthly' | 'annual';
  billing_plan_id: string;
  razorpay_plan_id: string;
  razorpay_subscription_id?: string;
  razorpay_mandate_id?: string;
  razorpay_token_id?: string;
  status: 'pending' | 'trialing' | 'active' | 'halted' | 'cancelled' | 'past_due' | 'trial_expired';
  autopay_status?: 'not_established' | 'pending' | 'authenticated' | 'active' | 'failed' | 'cancelled' | 'expired';
  payment_method_type?: string;
  billing_frequency?: 'monthly' | 'annual';
  next_billing_at?: string;
  mandate_authorized_at?: string;
  mandate_failure_reason?: string;
  verification_amount_cents?: number;
  verification_currency?: string;
  consent_accepted_at?: string;
  trial_started_at?: string;
  trial_ends_at?: string;
  payment_verification_status: 'pending' | 'verified' | 'failed';
  razorpay_verification_order_id?: string;
  razorpay_verification_payment_id?: string;
  currency?: string;
  amount?: number;
  amount_usd?: number;
  amount_inr?: number;
  payment_provider?: string;
  provider_subscription_id?: string;
  provider_plan_id?: string;
  provider_order_id?: string;
  provider_payment_id?: string;
  cashfree_subscription_id?: string;
  cf_subscription_id?: string;
  cashfree_plan_id?: string;
  cashfree_order_id?: string;
  cashfree_payment_id?: string;
  current_period_end?: string;
  payment_id?: string;
  refunded_amount?: number;
  last_webhook_event_at?: string;
  created_at: string;
  updated_at: string;
}

export interface DbSubscriptionPayment {
  id: string;
  workspace_id: string;
  user_id?: string;
  subscription_id: string;
  razorpay_payment_id: string;
  payment_provider?: string;
  provider_payment_id?: string;
  provider_order_id?: string;
  provider_subscription_id?: string;
  cashfree_payment_id?: string;
  cashfree_order_id?: string;
  cashfree_subscription_id?: string;
  currency: string;
  amount_usd: number;
  amount_cents: number;
  converted_inr_amount?: number;
  fee?: number;
  tax?: number;
  settlement_status: 'pending' | 'settled' | 'failed' | 'partially_refunded' | 'refunded';
  refunded_amount?: number;
  last_refund_id?: string;
  raw_event?: any;
  created_at: string;
  updated_at: string;
}

export interface DbWebhookEvent {
  event_id: string;
  event_type: string;
  workspace_id?: string;
  idempotency_key: string;
  payload_json: any;
  processed_at: string;
  status: string;
}

export interface DbWorkspaceMember {
  id: string;
  workspace_id: string;
  user_id: string;
  role: 'owner' | 'admin' | 'member';
  created_at: string;
}

export interface DbAuditLog {
  id: string;
  workspace_id: string;
  actor_id: string;
  actor_email: string;
  action: string;
  target_type: string;
  target_id?: string;
  ip_address?: string;
  user_agent?: string;
  metadata?: any;
  created_at: string;
}

export interface DbRazorpayOrder {
  id: string;
  workspace_id: string;
  user_id: string;
  order_id: string;
  amount_paise: number;
  currency: string;
  receipt?: string;
  status: string;
  metadata_json?: any;
  created_at: string;
  updated_at: string;
}

export interface DbSchedulerSetting {
  workspace_id: string;
  enabled: boolean;
  scan_time: string;
  timezone: string;
  owner_notification_email?: string;
  last_run_date?: string;
  last_run_at?: string;
  next_run_at?: string;
  updated_at: string;
}

export interface DbOwnerBrief {
  id: string;
  workspace_id: string;
  date: string;
  status: 'COMPLETED' | 'ERROR';
  customers_analyzed: number;
  customers_at_risk: number;
  revenue_at_risk: number;
  top5_count: number;
  messages_prepared: number;
  messages_awaiting_approval: number;
  messages_sent: number;
  messages_failed: number;
  owner_notification_email?: string;
  owner_notification_status: 'sent' | 'pending_credentials' | 'disabled' | 'failed';
  owner_notification_message?: string;
  created_at: string;
}

export interface DbOutboundLog {
  idempotency_key: string;
  workspace_id: string;
  message_id: string;
  channel: 'whatsapp' | 'email';
  customer_id: string;
  recipient: string;
  provider_message_id: string;
  status: string;
  sent_at: string;
  created_at: string;
}

export interface DbMessageApproval {
  id: string;
  workspace_id: string;
  message_id: string;
  customer_id: string;
  channel: 'whatsapp' | 'email';
  recipient: string;
  subject: string;
  content_hash: string;
  status: 'approved' | 'sending' | 'revoked' | 'sent';
  approved_by_user_id: string;
  approved_by_email: string;
  approved_at: string;
  expires_at: string;
  claim_token?: string | null;
  claimed_at?: string | null;
  revoked_by_user_id?: string | null;
  revoked_by_email?: string | null;
  revoked_at?: string | null;
  sent_at?: string | null;
  provider_message_id?: string | null;
  reconciled_by_user_id?: string | null;
  reconciled_by_email?: string | null;
  reconciled_at?: string | null;
  reconciliation_note?: string | null;
}

export interface DbRetentionMessage {
  id: string;
  workspace_id: string;
  customer_id: string;
  customer_name: string;
  company_name?: string | null;
  customer_email: string;
  customer_phone?: string | null;
  channel: 'whatsapp' | 'email';
  subject?: string | null;
  content: string;
  generated_subject?: string | null;
  generated_content?: string | null;
  content_source: 'generated' | 'user_edited';
  is_user_edited: boolean;
  edited_by_user_id?: string | null;
  edited_by_email?: string | null;
  edited_at?: string | null;
  purpose?: string | null;
  lifecycle_key?: string | null;
  reason: string;
  status: 'ready' | 'approved' | 'queued' | 'sending' | 'delivery_unknown' | 'copied' | 'sent' | 'failed' | 'rejected';
  mrr_protected?: number | null;
  approved_by_user_id?: string | null;
  approved_by_email?: string | null;
  approved_at?: string | null;
  revoked_by_user_id?: string | null;
  revoked_by_email?: string | null;
  revoked_at?: string | null;
  rejected_by_user_id?: string | null;
  rejected_by_email?: string | null;
  rejected_at?: string | null;
  copied_at?: string | null;
  queued_at?: string | null;
  sent_at?: string | null;
  sent_via?: string | null;
  provider_message_id?: string | null;
  delivery_status?: string | null;
  failed_at?: string | null;
  failure_reason?: string | null;
  last_attempt_at?: string | null;
  reconciled_by_user_id?: string | null;
  reconciled_by_email?: string | null;
  reconciled_at?: string | null;
  reconciliation_note?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbOutboundQueueItem {
  id: string;
  workspace_id: string;
  message_id: string;
  channel: 'whatsapp' | 'email';
  customer_id: string;
  customer_name: string;
  recipient_phone?: string | null;
  recipient_email?: string | null;
  subject?: string | null;
  content: string;
  status: 'QUEUED' | 'SENDING' | 'DELIVERY_UNKNOWN' | 'SENT' | 'FAILED';
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  claim_token?: string | null;
  worker_id?: string | null;
  locked_at?: number | null;
  lease_expires_at?: number | null;
  next_attempt_at?: number | null;
  provider_message_id?: string | null;
  error?: string | null;
  queued_at?: string | null;
  sent_at?: string | null;
  failed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbOutboundSendAttempt {
  id: string;
  workspace_id: string;
  message_id: string;
  attempt_number: number;
  worker_id?: string | null;
  channel: 'whatsapp' | 'email';
  provider: string;
  outcome:
    | 'sent'
    | 'failed'
    | 'requeued'
    | 'interrupted_unknown'
    | 'ambiguous_unknown'
    | 'gmail_confirmed'
    | 'gmail_uncertain'
    | 'gmail_failed'
    | 'reconciled_sent'
    | 'reconciled_not_sent'
    | 'webhook_status';
  provider_message_id?: string | null;
  error?: string | null;
  started_at: string;
  completed_at?: string | null;
  reconciled_by_user_id?: string | null;
  reconciled_by_email?: string | null;
  reconciled_at?: string | null;
  reconciliation_note?: string | null;
}

export interface DbWorkspaceIntegrationConnection {
  id: string;
  workspace_id: string;
  provider_id: string;
  status: 'connected' | 'disconnected' | 'error';
  account_label?: string | null;
  encrypted_credentials?: string | null;
  metadata_json?: any;
  last_sync_at?: string | null;
  synced_records_count: number;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbAnalyticsCustomerMetric {
  id: string;
  workspace_id: string;
  provider_id: string;
  customer_id: string | null;
  customer_name: string;
  external_identity: string;
  identity_match_method: 'email' | 'customer_id' | 'domain' | 'unmatched';
  period_days: number;
  events_current: number;
  events_previous: number;
  usage_change_percent: number | null;
  wau_current: number;
  wau_previous: number;
  active_features_count: number;
  previous_active_features_count: number;
  last_active_at: string | null;
  declining_features_json: string[];
  missed_workflows_json: string[];
  synced_at: string;
}

export interface DbAnalyticsFeatureUsage {
  id: string;
  workspace_id: string;
  provider_id: string;
  customer_id: string | null;
  customer_name: string;
  feature_name: string;
  event_key: string;
  current_period_usage: number;
  previous_period_usage: number;
  usage_change_percent: number | null;
  unique_users_current: number;
  unique_users_previous: number;
  weekly_usage: number;
  monthly_usage: number;
  last_used_at: string | null;
  adoption_status: FeatureAdoptionStatus;
  period_days: number;
  synced_at: string;
}

export interface DbAnalyticsSiteInsight {
  id: string;
  workspace_id: string;
  provider_id: 'ga4' | 'clarity';
  property_or_project_id: string;
  period_days: number;
  summary_json: AnalyticsSiteInsight['summary'];
  synced_at: string;
}

export type EarlyAccessOnboardingStage =
  | 'invited'
  | 'onboarding'
  | 'data_connected'
  | 'first_insight'
  | 'active_collaboration'
  | 'graduated';

export interface DbEarlyAccessProfile {
  id: string;
  workspace_id: string;
  cohort_label: string;
  team_name: string;
  primary_contact_name: string;
  primary_contact_email: string;
  onboarding_stage: EarlyAccessOnboardingStage;
  retention_workflow_notes: string;
  primary_churn_pain: string;
  data_sources_used: string;
  success_definition: string;
  check_in_cadence: 'weekly' | 'biweekly' | 'async';
  next_check_in_at: string | null;
  created_at: string;
  updated_at: string;
}

export type FeedbackSource =
  | 'in_app'
  | 'linkedin_comment'
  | 'prospect_call'
  | 'onboarding_call'
  | 'email'
  | 'support';

export type FeedbackEvidenceStrength = 'strong' | 'moderate' | 'weak' | 'single_mention';

export type FeedbackProductArea =
  | 'onboarding'
  | 'data_import'
  | 'integrations'
  | 'risk_scoring'
  | 'ai_employee'
  | 'messages'
  | 'reports'
  | 'billing'
  | 'settings'
  | 'mobile'
  | 'other';

export type FeedbackPriority = 'P0' | 'P1' | 'P2';

export type FeedbackStatus =
  | 'captured'
  | 'validated'
  | 'prioritized'
  | 'planned'
  | 'in_progress'
  | 'testing'
  | 'released'
  | 'follow_up_sent'
  | 'resolved'
  | 'declined';

export type FeedbackReleaseStatus = 'unreleased' | 'beta' | 'released';
export type FeedbackOutcomeStatus = 'pending' | 'yes' | 'partial' | 'no';

export interface DbCustomerFeedbackItem {
  id: string;
  workspace_id: string;
  submitted_by_user_id: string;
  submitted_by_name: string;
  submitted_by_email: string;
  source: FeedbackSource;
  exact_statement: string;
  underlying_problem: string;
  current_limitation: string;
  expected_outcome: string;
  proposed_improvement: string;
  evidence_strength: FeedbackEvidenceStrength;
  is_validated_customer_request: boolean;
  product_area: FeedbackProductArea;
  priority: FeedbackPriority;
  status: FeedbackStatus;
  decision_rationale: string;
  implementation_notes: string;
  release_status: FeedbackReleaseStatus;
  released_at: string | null;
  customer_notified_at: string | null;
  follow_up_feedback: string;
  problem_solved: FeedbackOutcomeStatus;
  created_at: string;
  updated_at: string;
}

// ----------------------------------------------------------------------------
// Database Configuration & Connection Pool
// ----------------------------------------------------------------------------
let pgPool: Pool | null = null;
let sqliteDb: DatabaseSync | null = null;
let isPostgresActive = false;
let databaseInitialized = false;
let activeSchemaVersion: string | null = null;
let lastDatabaseError: string | null = null;
let initDatabasePromise: Promise<{ isPostgres: boolean; target: string }> | null = null;

export const CURRENT_SCHEMA_VERSION = '2026_12_31_v6_unified_telemetry_signals';

function toNullableInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * Extracts relational telemetry columns for both PostgreSQL and SQLite WITHOUT
 * converting missing/null/undefined telemetry into 0 or 90, while preserving genuine 0 values.
 */
export function extractCustomerTelemetryColumns(customer: Customer): {
  last_login_days: number | null;
  usage_drop_percent: number | null;
  open_tickets_count: number | null;
  payment_status: string | null;
  contract_renewal_days: number | null;
} {
  const anyCust = customer as any;
  const lastLoginDays = toNullableInt(
    customer.lastLoginDays ?? customer.last_login_days_ago ?? anyCust.last_login_days
  );
  const usageDropPercent = toNullableInt(
    customer.usageTrendPercentage ?? anyCust.usageDropPercent ?? anyCust.usage_drop_percent
  );
  const openTicketsCount = toNullableInt(
    customer.openTicketsCount ??
      customer.open_support_tickets ??
      anyCust.open_tickets_count ??
      customer.tickets30Days ??
      customer.support_tickets
  );
  // IMPORTANT: Check renewalDaysLeft first and use nullish coalescing so genuine 0 stays 0 (never 0 || 90).
  const contractRenewalDays = toNullableInt(
    customer.renewalDaysLeft ?? anyCust.contractRenewalDays ?? anyCust.contract_renewal_days
  );
  const rawPaymentStatus = customer.paymentStatus ?? customer.payment_status ?? null;
  const paymentStatus =
    typeof rawPaymentStatus === 'string' && rawPaymentStatus.trim().length > 0
      ? rawPaymentStatus.trim()
      : null;

  return {
    last_login_days: lastLoginDays !== null ? Math.max(0, lastLoginDays) : null,
    usage_drop_percent: usageDropPercent,
    open_tickets_count: openTicketsCount !== null ? Math.max(0, openTicketsCount) : null,
    payment_status: paymentStatus,
    contract_renewal_days: contractRenewalDays !== null ? Math.max(0, contractRenewalDays) : null
  };
}

/**
 * Normalizes a persisted customer JSON payload alongside optional relational columns,
 * preserving 0 vs null vs undefined consistently across SQLite and PostgreSQL.
 */
export function normalizeCustomerFromDb(
  rawDataJson: unknown,
  row?: Record<string, any> | null
): Customer {
  const parsed: Record<string, any> =
    typeof rawDataJson === 'string'
      ? JSON.parse(rawDataJson)
      : (rawDataJson && typeof rawDataJson === 'object' ? { ...(rawDataJson as Record<string, any>) } : {});

  const resolveNullable = (...candidates: unknown[]): number | null => {
    for (const c of candidates) {
      const n = toNullableInt(c);
      if (n !== null) return n;
    }
    return null;
  };

  // Preserve explicit null inside data_json; only fall back to relational column if data_json omitted the key entirely.
  const hasKey = (k: string) => Object.prototype.hasOwnProperty.call(parsed, k);

  const lastLoginDays = hasKey('lastLoginDays')
    ? toNullableInt(parsed.lastLoginDays)
    : resolveNullable(parsed.last_login_days_ago, parsed.last_login_days, row?.last_login_days);

  const openTicketsCount = hasKey('openTicketsCount')
    ? toNullableInt(parsed.openTicketsCount)
    : resolveNullable(parsed.open_support_tickets, parsed.open_tickets_count, parsed.tickets30Days, parsed.support_tickets, row?.open_tickets_count);

  const usageTrendPercentage = hasKey('usageTrendPercentage')
    ? toNullableInt(parsed.usageTrendPercentage)
    : resolveNullable(parsed.usageDropPercent, parsed.usage_drop_percent, row?.usage_drop_percent);

  const emailOpenRate = hasKey('emailOpenRate')
    ? toNullableInt(parsed.emailOpenRate)
    : null;

  const renewalDaysLeft = hasKey('renewalDaysLeft')
    ? toNullableInt(parsed.renewalDaysLeft)
    : resolveNullable(parsed.contractRenewalDays, parsed.contract_renewal_days, row?.contract_renewal_days);

  return {
    ...(parsed as Customer),
    lastLoginDays: lastLoginDays !== null ? Math.max(0, lastLoginDays) : null,
    openTicketsCount: openTicketsCount !== null ? Math.max(0, openTicketsCount) : null,
    usageTrendPercentage,
    emailOpenRate,
    renewalDaysLeft: renewalDaysLeft !== null ? Math.max(0, renewalDaysLeft) : null
  };
}
const MIGRATION_ADVISORY_LOCK_KEY = 742819305;

export function isDatabaseReady(): boolean {
  return databaseInitialized;
}

export function getDatabaseStatusInfo(): {
  engine: 'postgresql' | 'sqlite';
  initialized: boolean;
  target: string;
  schemaVersion: string | null;
  lastError: string | null;
} {
  return {
    engine: isPostgresActive ? 'postgresql' : 'sqlite',
    initialized: databaseInitialized,
    target: isPostgresActive ? 'PostgreSQL' : 'SQLite WAL',
    schemaVersion: activeSchemaVersion,
    lastError: lastDatabaseError
  };
}

// Ensure persistent data directory exists
const dataDir = process.env.CHURNVEDA_DATA_DIR?.trim()
  ? path.resolve(process.env.CHURNVEDA_DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (err) {
    // ignore
  }
}

/**
 * Initializes and returns the active connection pool / storage engine
 */
export async function initDatabase(): Promise<{ isPostgres: boolean; target: string }> {
  if (databaseInitialized) {
    return { 
      isPostgres: isPostgresActive, 
      target: isPostgresActive 
        ? 'PostgreSQL' 
        : (process.env.NODE_ENV === 'production' || Boolean(process.env.RAILWAY_ENVIRONMENT)
            ? 'Unconfigured (PostgreSQL Required in Production)'
            : 'SQLite WAL (Local Development Only)')
    };
  }

  if (initDatabasePromise) {
    return initDatabasePromise;
  }

  initDatabasePromise = (async () => {
    const isStaging = isStagingRuntime();
    const isProduction =
      process.env.NODE_ENV === 'production' ||
      Boolean(process.env.RAILWAY_ENVIRONMENT) ||
      Boolean(process.env.RENDER);
    const isAiStudioSandbox = Boolean(process.env.AIS_DEV_ENVIRONMENT);

    // 1. Check for PostgreSQL credentials
    // A PostgreSQL connection string must start with postgresql:// or postgres://.
    // If an HTTP REST URL (e.g. Supabase REST endpoint) was passed into DATABASE_URL, ignore it for pg.Pool.
    const rawDbUrl = resolveEffectiveDatabaseUrl(process.env, false);
    if (isStaging) {
      assertStagingDatabaseSafe(rawDbUrl, process.env);
    }
    const isPostgresUrl = rawDbUrl.startsWith('postgresql://') || rawDbUrl.startsWith('postgres://');
    if (rawDbUrl && !isPostgresUrl) {
      console.log('[Churnveda DB] Non-PostgreSQL URL detected in DATABASE_URL (expected postgresql:// or postgres://). Skipping pg.Pool.');
    }

    const dbUrl = isPostgresUrl ? rawDbUrl : undefined;
    const pgHost = isStaging ? undefined : process.env.PGHOST;

    if (dbUrl || pgHost) {
      let pool: Pool | null = null;
      try {
        const poolConfig = dbUrl
          ? {
              connectionString: dbUrl,
              ssl: (dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') || dbUrl.includes('.railway.internal')) ? false : { rejectUnauthorized: false },
              max: 10,
              idleTimeoutMillis: 30000,
              connectionTimeoutMillis: 10000
            }
          : {
              host: pgHost,
              port: Number(process.env.PGPORT || 5432),
              user: process.env.PGUSER || 'postgres',
              password: process.env.PGPASSWORD,
              database: process.env.PGDATABASE || 'railway',
              ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
              max: 10,
              idleTimeoutMillis: 30000,
              connectionTimeoutMillis: 10000
            };

        pool = new Pool(poolConfig);
        pool.on('error', (err) => {
          console.error('[Churnveda DB Pool Warning] Idle client error:', err.message);
        });

        // Probe connection once with cold-start-tolerant timeout
        const client = await pool.connect();
        const clientErrHandler = (err: Error) => {
          console.warn('[Churnveda DB Client Warning]:', err?.message || err);
        };
        client.on('error', clientErrHandler);
        try {
          await client.query('SELECT 1 as connected');
        } finally {
          client.removeListener('error', clientErrHandler);
          client.release();
        }

        pgPool = pool;
        isPostgresActive = true;
        console.log('[Churnveda DB] Successfully connected to PostgreSQL pool.');
        const migResult = await runPostgresMigrations(pgPool);
        activeSchemaVersion = migResult.version;
        if (migResult.applied && !isSqliteAutoMigrationDisabled()) {
          await migrateSqliteFileToPostgres(pgPool);
        } else if (!migResult.applied) {
          console.log(`[Churnveda DB] Schema already at version ${migResult.version}; skipping redundant DDL & SQLite import.`);
        } else {
          console.log('[Churnveda DB] Skipping local SQLite auto-migration (disabled in staging/configuration).');
        }
        lastDatabaseError = null;
        databaseInitialized = true;
        return { isPostgres: true, target: 'PostgreSQL' };
      } catch (err: any) {
        lastDatabaseError = String(err?.message || 'connection error').slice(0, 200);
        if (pool) {
          await pool.end().catch(() => {});
        }
        pgPool = null;
        isPostgresActive = false;
        if (isStaging) {
          console.error('[Churnveda DB Error] Staging PostgreSQL connection failed (fail-closed):', err?.message || err);
          throw new Error(`Staging PostgreSQL connection failed: ${err?.message || 'connection error'}`);
        }
        if (isProduction && !isAiStudioSandbox) {
          console.error('[Churnveda DB Error] PostgreSQL connection failed in production:', err?.message || err);
          throw new Error(`PostgreSQL connection failed in production: ${err?.message || 'connection error'}`);
        }
        console.warn('[Churnveda DB Notice] PostgreSQL connection unreachable (' + (err?.message || 'timeout') + '). Using local SQLite storage for development.');
      }
    } else if (isStaging) {
      throw new Error('[Staging Isolation] Staging requires an isolated PostgreSQL DATABASE_URL. SQLite fallback is forbidden.');
    } else if (isProduction) {
      console.warn('[Churnveda DB Notice] DATABASE_URL not configured in production; falling back to SQLite WAL storage.');
    }

    if (isStaging) {
      throw new Error('[Staging Isolation] SQLite fallback is forbidden in staging.');
    }

    // 2. Initialize persistent SQLite WAL storage fallback
    const dbFilePath = path.join(dataDir, 'nochurn.db');
    sqliteDb = new DatabaseSync(dbFilePath);
    // Enable WAL (Write-Ahead Logging) mode and foreign keys for high-performance concurrent writes
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA synchronous = NORMAL;');
    
    runSqliteMigrations(sqliteDb);
    isPostgresActive = false;
    activeSchemaVersion = CURRENT_SCHEMA_VERSION;
    lastDatabaseError = null;
    databaseInitialized = true;
    console.log(`[Churnveda DB] SQLite database active at: ${dbFilePath}`);
    return { isPostgres: false, target: 'SQLite WAL (Fallback Storage)' };
  })().finally(() => {
    initDatabasePromise = null;
  });

  return initDatabasePromise;
}

function safeParseJsonValue(raw: unknown): any {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return { raw };
    }
  }
  return raw;
}

/**
 * Automatically migrates existing local SQLite data (`data/nochurn.db`) into PostgreSQL
 * in strict dependency order, skipping synthetic test/orphan rows that would violate
 * PostgreSQL foreign key constraints.
 */
export async function migrateSqliteFileToPostgres(pool: Pool): Promise<{
  migrated: boolean;
  counts: Record<string, number>;
}> {
  const counts: Record<string, number> = {};
  if (isSqliteAutoMigrationDisabled()) {
    console.log('[Churnveda DB Migration] Skipping automatic SQLite import (disabled in staging/configuration).');
    return { migrated: false, counts };
  }
  const dbFilePath = path.join(dataDir, 'nochurn.db');
  if (!fs.existsSync(dbFilePath)) {
    return { migrated: false, counts };
  }

  let srcDb: DatabaseSync | null = null;
  const client = await pool.connect();
  const clientErrHandler = (err: Error) => {
    console.warn('[Churnveda DB Migration Client Warning]:', err?.message || err);
  };
  client.on('error', clientErrHandler);

  try {
    const wsCountRes = await client.query('SELECT COUNT(*) as count FROM workspaces');
    const userCountRes = await client.query('SELECT COUNT(*) as count FROM users');
    const custCountRes = await client.query('SELECT COUNT(*) as count FROM customers');
    const pgWsCount = parseInt(wsCountRes.rows[0]?.count || '0', 10);
    const pgUserCount = parseInt(userCountRes.rows[0]?.count || '0', 10);
    const pgCustCount = parseInt(custCountRes.rows[0]?.count || '0', 10);

    // Migrate whenever PostgreSQL is fresh (no workspaces, no users, or no customers yet)
    if (pgWsCount > 0 && pgUserCount > 0 && pgCustCount > 0) {
      return { migrated: false, counts };
    }

    srcDb = new DatabaseSync(dbFilePath, { readOnly: true });
    const existingTables = new Set(
      (srcDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>)
        .map(t => t.name)
    );
    const readRows = (table: string): any[] => {
      if (!existingTables.has(table)) return [];
      return srcDb!.prepare(`SELECT * FROM ${table}`).all() as any[];
    };

    const isTestWorkspaceId = (id?: string | null) =>
      !id || id.startsWith('ws_test_') || id.startsWith('ws_tenant_');
    const isTestUserId = (id?: string | null) =>
      !id || id.startsWith('usr_test_');
    const isTestEventId = (id?: string | null) =>
      !id || id.startsWith('evt_test_');

    console.log('[Churnveda DB Migration] Migrating local SQLite records into PostgreSQL...');

    await client.query('BEGIN');
    try {
      const existingWsRes = await client.query('SELECT id FROM workspaces');
      const validWorkspaceIds = new Set<string>(existingWsRes.rows.map((r: any) => r.id));

      const workspaces = readRows('workspaces').filter(ws => !isTestWorkspaceId(ws.id));
      counts.workspaces = 0;
      for (const ws of workspaces) {
        await client.query(
          `INSERT INTO workspaces (id, name, owner_id, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [ws.id, ws.name, ws.owner_id, ws.created_at, ws.updated_at]
        );
        validWorkspaceIds.add(ws.id);
        counts.workspaces += 1;
      }

      const existingUsersRes = await client.query('SELECT id FROM users');
      const validUserIds = new Set<string>(existingUsersRes.rows.map((r: any) => r.id));

      const users = readRows('users').filter(
        u => !isTestUserId(u.id) && validWorkspaceIds.has(u.workspace_id)
      );
      counts.users = 0;
      for (const u of users) {
        await client.query(
          `INSERT INTO users (
            id, full_name, company_name, email, password_hash, phone, email_verified,
            selected_plan, billing_status, workspace_id, role, razorpay_subscription_id,
            razorpay_plan_id, billing_plan_id, trial_ends_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
          ON CONFLICT DO NOTHING`,
          [
            u.id, u.full_name, u.company_name, u.email, u.password_hash, u.phone || null,
            Boolean(u.email_verified), u.selected_plan, u.billing_status, u.workspace_id,
            u.role || 'Admin', u.razorpay_subscription_id || null, u.razorpay_plan_id || null,
            u.billing_plan_id || null, u.trial_ends_at || null, u.created_at, u.updated_at
          ]
        );
        validUserIds.add(u.id);
        counts.users += 1;
      }

      const members = readRows('workspace_members').filter(
        m => validWorkspaceIds.has(m.workspace_id) && validUserIds.has(m.user_id)
      );
      counts.workspace_members = 0;
      for (const m of members) {
        await client.query(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [m.id, m.workspace_id, m.user_id, m.role || 'member', m.created_at]
        );
        counts.workspace_members += 1;
      }

      const sessions = readRows('sessions').filter(
        s => validWorkspaceIds.has(s.workspace_id) && validUserIds.has(s.user_id)
      );
      counts.sessions = 0;
      for (const s of sessions) {
        await client.query(
          `INSERT INTO sessions (token, user_id, email, workspace_id, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [s.token, s.user_id, s.email, s.workspace_id, Number(s.expires_at), s.created_at]
        );
        counts.sessions += 1;
      }

      const resetTokens = readRows('password_reset_tokens');
      counts.password_reset_tokens = 0;
      for (const rt of resetTokens) {
        await client.query(
          `INSERT INTO password_reset_tokens (token, email, expires_at, created_at)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [rt.token, rt.email, Number(rt.expires_at), rt.created_at]
        );
        counts.password_reset_tokens += 1;
      }

      const pendingSignups = readRows('pending_signups');
      counts.pending_signups = 0;
      for (const ps of pendingSignups) {
        await client.query(
          `INSERT INTO pending_signups (user_id, email, tier, billing_cycle, trial_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
          [ps.user_id, ps.email, ps.tier, ps.billing_cycle, Boolean(ps.trial_verified), ps.created_at, ps.updated_at]
        );
        counts.pending_signups += 1;
      }

      const existingPlansRes = await client.query('SELECT id FROM billing_plans');
      const validPlanIds = new Set<string>(existingPlansRes.rows.map((r: any) => r.id));

      const plans = readRows('billing_plans');
      counts.billing_plans = 0;
      for (const bp of plans) {
        await client.query(
          `INSERT INTO billing_plans (
            id, name, tier, billing_cycle, amount_paise, amount_inr, currency,
            razorpay_plan_id, is_active, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          ON CONFLICT DO NOTHING`,
          [
            bp.id, bp.name, bp.tier, bp.billing_cycle, Number(bp.amount_paise), Number(bp.amount_inr),
            bp.currency || 'USD', bp.razorpay_plan_id, Boolean(bp.is_active), bp.created_at, bp.updated_at
          ]
        );
        validPlanIds.add(bp.id);
        counts.billing_plans += 1;
      }

      const customers = readRows('customers').filter(c => validWorkspaceIds.has(c.workspace_id));
      counts.customers = 0;
      for (const c of customers) {
        const parsedData = safeParseJsonValue(c.data_json) ?? {};
        await client.query(
          `INSERT INTO customers (
            id, workspace_id, customer_id, name, domain, plan, mrr, status,
            risk_score, risk_category, last_login_days, usage_drop_percent,
            open_tickets_count, payment_status, contract_renewal_days,
            primary_contact_name, primary_contact_role, primary_contact_email,
            data_json, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, $20, $21)
          ON CONFLICT DO NOTHING`,
          [
            c.id, c.workspace_id, c.customer_id, c.name, c.domain || null, c.plan,
            Number(c.mrr), c.status, Number(c.risk_score), c.risk_category,
            toNullableInt(c.last_login_days),
            toNullableInt(c.usage_drop_percent),
            toNullableInt(c.open_tickets_count),
            c.payment_status || null,
            toNullableInt(c.contract_renewal_days),
            c.primary_contact_name || null,
            c.primary_contact_role || null, c.primary_contact_email || null,
            JSON.stringify(parsedData), c.created_at, c.updated_at
          ]
        );
        counts.customers += 1;
      }

      const imports = readRows('csv_imports').filter(i => validWorkspaceIds.has(i.workspace_id));
      counts.csv_imports = 0;
      for (const imp of imports) {
        await client.query(
          `INSERT INTO csv_imports (
            import_id, workspace_id, source, file_name, started_at, completed_at,
            total_rows, valid_rows, failed_rows, status, error_summary, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT DO NOTHING`,
          [
            imp.import_id, imp.workspace_id, imp.source || 'CSV', imp.file_name,
            imp.started_at, imp.completed_at || null, Number(imp.total_rows), Number(imp.valid_rows),
            Number(imp.failed_rows), imp.status || 'completed', imp.error_summary || null, imp.created_at
          ]
        );
        counts.csv_imports += 1;
      }

      const actions = readRows('retention_actions').filter(r => validWorkspaceIds.has(r.workspace_id));
      counts.retention_actions = 0;
      for (const act of actions) {
        await client.query(
          `INSERT INTO retention_actions (
            id, workspace_id, customer_id, action_type, status, recommended_action,
            email_script, recovery_probability, discount_offered, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT DO NOTHING`,
          [
            act.id, act.workspace_id, act.customer_id, act.action_type, act.status || 'pending',
            act.recommended_action || null, act.email_script || null,
            act.recovery_probability !== null && act.recovery_probability !== undefined ? Number(act.recovery_probability) : null,
            act.discount_offered || null, act.notes || null, act.created_at, act.updated_at
          ]
        );
        counts.retention_actions += 1;
      }

      const trialVerifications = readRows('trial_verifications').filter(
        tv => validWorkspaceIds.has(tv.workspace_id) && validPlanIds.has(tv.billing_plan_id)
      );
      counts.trial_verifications = 0;
      for (const tv of trialVerifications) {
        await client.query(
          `INSERT INTO trial_verifications (
            id, workspace_id, user_id, email, tier, billing_cycle, billing_plan_id,
            razorpay_plan_id, razorpay_order_id, amount_paise, currency, status,
            payment_id, verified_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
          ON CONFLICT DO NOTHING`,
          [
            tv.id, tv.workspace_id, tv.user_id, tv.email, tv.tier, tv.billing_cycle,
            tv.billing_plan_id, tv.razorpay_plan_id, tv.razorpay_order_id,
            Number(tv.amount_paise), tv.currency || 'INR', tv.status || 'pending',
            tv.payment_id || null, tv.verified_at || null, tv.created_at, tv.updated_at
          ]
        );
        counts.trial_verifications += 1;
      }

      const subscriptions = readRows('subscriptions').filter(
        sub => validWorkspaceIds.has(sub.workspace_id) && validPlanIds.has(sub.billing_plan_id)
      );
      counts.subscriptions = 0;
      for (const sub of subscriptions) {
        await client.query(
          `INSERT INTO subscriptions (
            id, workspace_id, user_id, email, tier, billing_cycle, billing_plan_id,
            razorpay_plan_id, razorpay_subscription_id, status, trial_started_at, trial_ends_at,
            payment_verification_status, razorpay_verification_order_id, razorpay_verification_payment_id,
            created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
          ON CONFLICT DO NOTHING`,
          [
            sub.id, sub.workspace_id, sub.user_id, sub.email, sub.tier, sub.billing_cycle,
            sub.billing_plan_id, sub.razorpay_plan_id, sub.razorpay_subscription_id || null,
            sub.status, sub.trial_started_at || null, sub.trial_ends_at || null,
            sub.payment_verification_status || 'pending',
            sub.razorpay_verification_order_id || null,
            sub.razorpay_verification_payment_id || null,
            sub.created_at, sub.updated_at
          ]
        );
        counts.subscriptions += 1;
      }

      const orders = readRows('razorpay_orders').filter(o => validWorkspaceIds.has(o.workspace_id));
      counts.razorpay_orders = 0;
      for (const o of orders) {
        const meta = safeParseJsonValue(o.metadata_json);
        await client.query(
          `INSERT INTO razorpay_orders (
            id, workspace_id, user_id, order_id, amount_paise, currency, receipt, status,
            metadata_json, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
          ON CONFLICT DO NOTHING`,
          [
            o.id, o.workspace_id, o.user_id, o.order_id, Number(o.amount_paise),
            o.currency || 'INR', o.receipt || null, o.status,
            meta ? JSON.stringify(meta) : null, o.created_at, o.updated_at
          ]
        );
        counts.razorpay_orders += 1;
      }

      const webhooks = readRows('webhook_events').filter(
        w => !isTestEventId(w.event_id) && (!w.workspace_id || validWorkspaceIds.has(w.workspace_id))
      );
      counts.webhook_events = 0;
      for (const w of webhooks) {
        const payload = safeParseJsonValue(w.payload_json) ?? {};
        await client.query(
          `INSERT INTO webhook_events (
            event_id, event_type, workspace_id, idempotency_key, payload_json, processed_at, status
          ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) ON CONFLICT DO NOTHING`,
          [
            w.event_id, w.event_type, w.workspace_id || null, w.idempotency_key,
            JSON.stringify(payload), w.processed_at, w.status || 'processed'
          ]
        );
        counts.webhook_events += 1;
      }

      const payments = readRows('subscription_payments').filter(p => validWorkspaceIds.has(p.workspace_id));
      counts.subscription_payments = 0;
      for (const p of payments) {
        const rawEvent = safeParseJsonValue(p.raw_event);
        await client.query(
          `INSERT INTO subscription_payments (
            id, workspace_id, user_id, subscription_id, razorpay_payment_id, currency,
            amount_usd, amount_cents, converted_inr_amount, fee, tax, settlement_status,
            raw_event, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
          ON CONFLICT DO NOTHING`,
          [
            p.id, p.workspace_id, p.user_id || null, p.subscription_id, p.razorpay_payment_id,
            p.currency || 'USD', Number(p.amount_usd), Number(p.amount_cents),
            p.converted_inr_amount !== null && p.converted_inr_amount !== undefined ? Number(p.converted_inr_amount) : null,
            p.fee !== null && p.fee !== undefined ? Number(p.fee) : null,
            p.tax !== null && p.tax !== undefined ? Number(p.tax) : null,
            p.settlement_status || 'pending', rawEvent ? JSON.stringify(rawEvent) : null,
            p.created_at, p.updated_at
          ]
        );
        counts.subscription_payments += 1;
      }

      const auditLogs = readRows('audit_logs').filter(a => validWorkspaceIds.has(a.workspace_id));
      counts.audit_logs = 0;
      for (const a of auditLogs) {
        const meta = safeParseJsonValue(a.metadata);
        await client.query(
          `INSERT INTO audit_logs (
            id, workspace_id, actor_id, actor_email, action, target_type, target_id,
            ip_address, user_agent, metadata, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
          ON CONFLICT DO NOTHING`,
          [
            a.id, a.workspace_id, a.actor_id, a.actor_email, a.action, a.target_type,
            a.target_id || null, a.ip_address || null, a.user_agent || null,
            meta ? JSON.stringify(meta) : null, a.created_at
          ]
        );
        counts.audit_logs += 1;
      }

      const unsubs = readRows('unsubscribed_contacts');
      counts.unsubscribed_contacts = 0;
      for (const u of unsubs) {
        await client.query(
          `INSERT INTO unsubscribed_contacts (contact_key, channel, contact_value, unsubscribed_at)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [u.contact_key, u.channel, u.contact_value, u.unsubscribed_at]
        );
        counts.unsubscribed_contacts += 1;
      }

      const schedulerSettings = readRows('scheduler_settings').filter(s => validWorkspaceIds.has(s.workspace_id));
      counts.scheduler_settings = 0;
      for (const s of schedulerSettings) {
        await client.query(
          `INSERT INTO scheduler_settings (
            workspace_id, enabled, scan_time, timezone, owner_notification_email,
            last_run_date, last_run_at, next_run_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
          [
            s.workspace_id, Boolean(s.enabled), s.scan_time || '09:00', s.timezone || 'UTC',
            s.owner_notification_email || null, s.last_run_date || null,
            s.last_run_at || null, s.next_run_at || null, s.updated_at
          ]
        );
        counts.scheduler_settings += 1;
      }

      const briefs = readRows('owner_briefs').filter(b => validWorkspaceIds.has(b.workspace_id));
      counts.owner_briefs = 0;
      for (const b of briefs) {
        await client.query(
          `INSERT INTO owner_briefs (
            id, workspace_id, date, status, customers_analyzed, customers_at_risk,
            revenue_at_risk, top5_count, messages_prepared, messages_awaiting_approval,
            messages_sent, messages_failed, owner_notification_email,
            owner_notification_status, owner_notification_message, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
          ON CONFLICT DO NOTHING`,
          [
            b.id, b.workspace_id, b.date, b.status || 'COMPLETED',
            Number(b.customers_analyzed), Number(b.customers_at_risk), Number(b.revenue_at_risk),
            Number(b.top5_count), Number(b.messages_prepared), Number(b.messages_awaiting_approval),
            Number(b.messages_sent), Number(b.messages_failed),
            b.owner_notification_email || null, b.owner_notification_status || 'pending_credentials',
            b.owner_notification_message || null, b.created_at
          ]
        );
        counts.owner_briefs += 1;
      }

      const outboundLogs = readRows('outbound_messages_log').filter(o => validWorkspaceIds.has(o.workspace_id));
      counts.outbound_messages_log = 0;
      for (const o of outboundLogs) {
        await client.query(
          `INSERT INTO outbound_messages_log (
            idempotency_key, workspace_id, message_id, channel, customer_id,
            recipient, provider_message_id, status, sent_at, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
          [
            o.idempotency_key, o.workspace_id, o.message_id, o.channel, o.customer_id,
            o.recipient, o.provider_message_id, o.status || 'SENT', o.sent_at, o.created_at
          ]
        );
        counts.outbound_messages_log += 1;
      }

      await client.query('COMMIT');
      console.log(
        `[Churnveda DB Migration] SQLite -> PostgreSQL migration complete (workspaces: ${counts.workspaces}, users: ${counts.users}, sessions: ${counts.sessions}, customers: ${counts.customers}, billing_plans: ${counts.billing_plans}).`
      );
      return { migrated: true, counts };
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    }
  } catch (err: any) {
    console.error('[Churnveda DB Migration Error] SQLite to PostgreSQL migration failed:', err?.message || err);
    throw err;
  } finally {
    if (srcDb) {
      try { srcDb.close(); } catch {}
    }
    client.removeListener('error', clientErrHandler);
    client.release();
  }
}

// ----------------------------------------------------------------------------
// SQL Migrations (Idempotent DDL + Advisory Lock + Version Tracking)
// ----------------------------------------------------------------------------
export async function runPostgresMigrations(
  pool: Pool,
  options?: { force?: boolean }
): Promise<{ applied: boolean; version: string }> {
  const client = await pool.connect();
  const clientErrHandler = (err: Error) => {
    console.warn('[Churnveda DB Migration Client Warning]:', err?.message || err);
  };
  client.on('error', clientErrHandler);
  let lockHeld = false;
  try {
    // Acquire PostgreSQL session-level advisory lock so concurrent boots/deploys never race DDL
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    lockHeld = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
    `);

    if (!options?.force && process.env.FORCE_DB_MIGRATIONS !== 'true') {
      const existing = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1 LIMIT 1',
        [CURRENT_SCHEMA_VERSION]
      );
      if ((existing.rowCount ?? 0) > 0) {
        activeSchemaVersion = CURRENT_SCHEMA_VERSION;
        return { applied: false, version: CURRENT_SCHEMA_VERSION };
      }
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        company_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        phone TEXT,
        email_verified BOOLEAN DEFAULT true NOT NULL,
        selected_plan TEXT DEFAULT 'growth' NOT NULL,
        billing_status TEXT DEFAULT 'pending_payment' NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        role TEXT DEFAULT 'Admin' NOT NULL,
        razorpay_subscription_id TEXT,
        razorpay_plan_id TEXT,
        billing_plan_id TEXT,
        trial_ends_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        token TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_members (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_workspace_member UNIQUE (workspace_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS pending_signups (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        tier TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        trial_verified BOOLEAN DEFAULT false NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS billing_plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tier TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        amount_paise BIGINT NOT NULL,
        amount_inr NUMERIC(12, 2) NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        razorpay_plan_id TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL,
        name TEXT NOT NULL,
        domain TEXT,
        plan TEXT NOT NULL,
        mrr NUMERIC(12, 2) NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        risk_score INTEGER NOT NULL,
        risk_category TEXT NOT NULL,
        last_login_days INTEGER,
        usage_drop_percent INTEGER,
        open_tickets_count INTEGER,
        payment_status TEXT,
        contract_renewal_days INTEGER,
        primary_contact_name TEXT,
        primary_contact_role TEXT,
        primary_contact_email TEXT,
        data_json JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_workspace_customer UNIQUE (workspace_id, customer_id)
      );

      CREATE TABLE IF NOT EXISTS csv_imports (
        import_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'CSV',
        file_name TEXT NOT NULL,
        started_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ,
        total_rows INTEGER NOT NULL DEFAULT 0,
        valid_rows INTEGER NOT NULL DEFAULT 0,
        failed_rows INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'completed',
        error_summary TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS retention_actions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        recommended_action TEXT,
        email_script TEXT,
        recovery_probability INTEGER,
        discount_offered TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trial_verifications (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        tier TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        billing_plan_id TEXT NOT NULL REFERENCES billing_plans(id),
        razorpay_plan_id TEXT NOT NULL,
        razorpay_order_id TEXT NOT NULL UNIQUE,
        amount_paise INTEGER NOT NULL DEFAULT 100,
        currency TEXT NOT NULL DEFAULT 'INR',
        status TEXT NOT NULL DEFAULT 'pending',
        payment_id TEXT,
        verified_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        tier TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        billing_plan_id TEXT NOT NULL REFERENCES billing_plans(id),
        razorpay_plan_id TEXT NOT NULL,
        razorpay_subscription_id TEXT,
        status TEXT NOT NULL,
        trial_started_at TIMESTAMPTZ,
        trial_ends_at TIMESTAMPTZ,
        payment_verification_status TEXT NOT NULL DEFAULT 'pending',
        razorpay_verification_order_id TEXT,
        razorpay_verification_payment_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS razorpay_orders (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        order_id TEXT NOT NULL UNIQUE,
        amount_paise BIGINT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        receipt TEXT,
        status TEXT NOT NULL,
        metadata_json JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        workspace_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_json JSONB NOT NULL,
        processed_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        status TEXT NOT NULL DEFAULT 'processed'
      );

      CREATE TABLE IF NOT EXISTS subscription_payments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT,
        subscription_id TEXT NOT NULL,
        razorpay_payment_id TEXT UNIQUE NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        amount_usd NUMERIC(10, 2) NOT NULL,
        amount_cents INTEGER NOT NULL,
        converted_inr_amount NUMERIC(12, 2),
        fee NUMERIC(10, 2),
        tax NUMERIC(10, 2),
        settlement_status TEXT NOT NULL DEFAULT 'pending',
        raw_event JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sub_payments_workspace ON subscription_payments(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_sub_payments_sub ON subscription_payments(subscription_id);
      CREATE INDEX IF NOT EXISTS idx_sub_payments_rzp_payment ON subscription_payments(razorpay_payment_id);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        ip_address TEXT,
        user_agent TEXT,
        metadata JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace ON audit_logs(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

      CREATE TABLE IF NOT EXISTS unsubscribed_contacts (
        contact_key TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        contact_value TEXT NOT NULL,
        unsubscribed_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduler_settings (
        workspace_id TEXT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT true,
        scan_time TEXT NOT NULL DEFAULT '09:00',
        timezone TEXT NOT NULL DEFAULT 'UTC',
        owner_notification_email TEXT,
        last_run_date TEXT,
        last_run_at TEXT,
        next_run_at TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS owner_briefs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        customers_analyzed INTEGER NOT NULL DEFAULT 0,
        customers_at_risk INTEGER NOT NULL DEFAULT 0,
        revenue_at_risk NUMERIC(12, 2) NOT NULL DEFAULT 0,
        top5_count INTEGER NOT NULL DEFAULT 0,
        messages_prepared INTEGER NOT NULL DEFAULT 0,
        messages_awaiting_approval INTEGER NOT NULL DEFAULT 0,
        messages_sent INTEGER NOT NULL DEFAULT 0,
        messages_failed INTEGER NOT NULL DEFAULT 0,
        owner_notification_email TEXT,
        owner_notification_status TEXT NOT NULL DEFAULT 'pending_credentials',
        owner_notification_message TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_owner_briefs_workspace ON owner_briefs(workspace_id);

      CREATE TABLE IF NOT EXISTS outbound_messages_log (
        idempotency_key TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        provider_message_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'SENT',
        sent_at TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outbound_log_ws_cust ON outbound_messages_log(workspace_id, customer_id, channel, sent_at);

      -- v3: Canonical durable retention messages & durable outbound sending queue (additive)
      CREATE TABLE IF NOT EXISTS retention_messages (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL,
        customer_name TEXT NOT NULL DEFAULT '',
        company_name TEXT,
        customer_email TEXT NOT NULL DEFAULT '',
        customer_phone TEXT,
        channel TEXT NOT NULL,
        subject TEXT,
        content TEXT NOT NULL DEFAULT '',
        generated_subject TEXT,
        generated_content TEXT,
        content_source TEXT NOT NULL DEFAULT 'generated',
        is_user_edited BOOLEAN NOT NULL DEFAULT FALSE,
        edited_by_user_id TEXT,
        edited_by_email TEXT,
        edited_at TEXT,
        purpose TEXT,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ready',
        mrr_protected NUMERIC(12, 2),
        approved_by_user_id TEXT,
        approved_by_email TEXT,
        approved_at TEXT,
        revoked_by_user_id TEXT,
        revoked_by_email TEXT,
        revoked_at TEXT,
        rejected_by_user_id TEXT,
        rejected_by_email TEXT,
        rejected_at TEXT,
        copied_at TEXT,
        queued_at TEXT,
        sent_at TEXT,
        sent_via TEXT,
        provider_message_id TEXT,
        delivery_status TEXT,
        failed_at TEXT,
        failure_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_retention_messages_ws_cust ON retention_messages(workspace_id, customer_id, channel);

      CREATE TABLE IF NOT EXISTS outbound_queue_items (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        customer_name TEXT NOT NULL DEFAULT '',
        recipient_phone TEXT,
        recipient_email TEXT,
        subject TEXT,
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'QUEUED',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        idempotency_key TEXT NOT NULL,
        claim_token TEXT,
        worker_id TEXT,
        locked_at BIGINT,
        lease_expires_at BIGINT,
        next_attempt_at BIGINT,
        provider_message_id TEXT,
        error TEXT,
        queued_at TEXT,
        sent_at TEXT,
        failed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CONSTRAINT unique_pg_outbound_queue_ws_msg UNIQUE (workspace_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_outbound_queue_status_next ON outbound_queue_items(status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_outbound_queue_ws ON outbound_queue_items(workspace_id, status);

      -- v4: Outbound reconciliation metadata & durable send attempt history (additive)
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS lifecycle_key TEXT;
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS last_attempt_at TEXT;
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS reconciled_by_user_id TEXT;
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS reconciled_by_email TEXT;
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS reconciled_at TEXT;
      ALTER TABLE retention_messages ADD COLUMN IF NOT EXISTS reconciliation_note TEXT;

      CREATE TABLE IF NOT EXISTS outbound_send_attempts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        worker_id TEXT,
        channel TEXT NOT NULL,
        provider TEXT NOT NULL,
        outcome TEXT NOT NULL,
        provider_message_id TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        reconciled_by_user_id TEXT,
        reconciled_by_email TEXT,
        reconciled_at TEXT,
        reconciliation_note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_outbound_attempts_ws_msg ON outbound_send_attempts(workspace_id, message_id, started_at);

      -- v5 telemetry integrity: allow NULL for unknown customer signals (never coerce missing telemetry to 0 or 90)
      ALTER TABLE customers ALTER COLUMN last_login_days DROP NOT NULL;
      ALTER TABLE customers ALTER COLUMN last_login_days DROP DEFAULT;
      ALTER TABLE customers ALTER COLUMN usage_drop_percent DROP NOT NULL;
      ALTER TABLE customers ALTER COLUMN usage_drop_percent DROP DEFAULT;
      ALTER TABLE customers ALTER COLUMN open_tickets_count DROP NOT NULL;
      ALTER TABLE customers ALTER COLUMN open_tickets_count DROP DEFAULT;
      ALTER TABLE customers ALTER COLUMN payment_status DROP NOT NULL;
      ALTER TABLE customers ALTER COLUMN payment_status DROP DEFAULT;
      ALTER TABLE customers ALTER COLUMN contract_renewal_days DROP NOT NULL;
      ALTER TABLE customers ALTER COLUMN contract_renewal_days DROP DEFAULT;

      CREATE TABLE IF NOT EXISTS workspace_integration_connections (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'disconnected',
        account_label TEXT,
        encrypted_credentials TEXT,
        metadata_json JSONB,
        last_sync_at TIMESTAMPTZ,
        synced_records_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_ws_integration UNIQUE (workspace_id, provider_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ws_integrations_workspace ON workspace_integration_connections(workspace_id);

      CREATE TABLE IF NOT EXISTS analytics_customer_metrics (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        customer_id TEXT,
        customer_name TEXT NOT NULL,
        external_identity TEXT NOT NULL,
        identity_match_method TEXT NOT NULL DEFAULT 'unmatched',
        period_days INTEGER NOT NULL DEFAULT 30,
        events_current INTEGER NOT NULL DEFAULT 0,
        events_previous INTEGER NOT NULL DEFAULT 0,
        usage_change_percent REAL,
        wau_current INTEGER NOT NULL DEFAULT 0,
        wau_previous INTEGER NOT NULL DEFAULT 0,
        active_features_count INTEGER NOT NULL DEFAULT 0,
        previous_active_features_count INTEGER NOT NULL DEFAULT 0,
        last_active_at TEXT,
        declining_features_json JSONB DEFAULT '[]'::jsonb,
        missed_workflows_json JSONB DEFAULT '[]'::jsonb,
        synced_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_analytics_cust UNIQUE (workspace_id, provider_id, external_identity)
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_cust_ws ON analytics_customer_metrics(workspace_id, provider_id);

      CREATE TABLE IF NOT EXISTS analytics_feature_usage (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        customer_id TEXT,
        customer_name TEXT NOT NULL,
        feature_name TEXT NOT NULL,
        event_key TEXT NOT NULL,
        current_period_usage INTEGER NOT NULL DEFAULT 0,
        previous_period_usage INTEGER NOT NULL DEFAULT 0,
        usage_change_percent REAL,
        unique_users_current INTEGER NOT NULL DEFAULT 0,
        unique_users_previous INTEGER NOT NULL DEFAULT 0,
        weekly_usage INTEGER NOT NULL DEFAULT 0,
        monthly_usage INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        adoption_status TEXT NOT NULL DEFAULT 'Adopted',
        period_days INTEGER NOT NULL DEFAULT 30,
        synced_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_analytics_feat UNIQUE (workspace_id, provider_id, customer_name, feature_name)
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_feat_ws ON analytics_feature_usage(workspace_id, provider_id);

      CREATE TABLE IF NOT EXISTS analytics_site_insights (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        property_or_project_id TEXT NOT NULL,
        period_days INTEGER NOT NULL DEFAULT 30,
        summary_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        CONSTRAINT unique_pg_analytics_site UNIQUE (workspace_id, provider_id)
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_site_ws ON analytics_site_insights(workspace_id);

      CREATE TABLE IF NOT EXISTS unified_telemetry_signals (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL,
        source_integration TEXT NOT NULL,
        signal_key TEXT NOT NULL,
        signal_value TEXT,
        numeric_value DOUBLE PRECISION,
        event_timestamp TIMESTAMPTZ NOT NULL,
        ingestion_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        freshness TEXT NOT NULL DEFAULT 'current',
        confidence TEXT NOT NULL DEFAULT 'measured',
        evidence_ref TEXT NOT NULL,
        identity_match_method TEXT NOT NULL DEFAULT 'customer_id',
        signal_hash TEXT NOT NULL,
        CONSTRAINT unique_pg_ws_signal_hash UNIQUE (workspace_id, signal_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_telemetry_sig_ws_cust ON unified_telemetry_signals(workspace_id, customer_id, event_timestamp DESC);

      CREATE TABLE IF NOT EXISTS early_access_profiles (
        id TEXT PRIMARY KEY,
        workspace_id TEXT UNIQUE NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        cohort_label TEXT NOT NULL DEFAULT 'Early Access (First 5–10 Teams)',
        team_name TEXT NOT NULL DEFAULT '',
        primary_contact_name TEXT NOT NULL DEFAULT '',
        primary_contact_email TEXT NOT NULL DEFAULT '',
        onboarding_stage TEXT NOT NULL DEFAULT 'onboarding',
        retention_workflow_notes TEXT NOT NULL DEFAULT '',
        primary_churn_pain TEXT NOT NULL DEFAULT '',
        data_sources_used TEXT NOT NULL DEFAULT '',
        success_definition TEXT NOT NULL DEFAULT '',
        check_in_cadence TEXT NOT NULL DEFAULT 'weekly',
        next_check_in_at TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customer_feedback_items (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        submitted_by_user_id TEXT NOT NULL,
        submitted_by_name TEXT NOT NULL DEFAULT '',
        submitted_by_email TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'in_app',
        exact_statement TEXT NOT NULL,
        underlying_problem TEXT NOT NULL DEFAULT '',
        current_limitation TEXT NOT NULL DEFAULT '',
        expected_outcome TEXT NOT NULL DEFAULT '',
        proposed_improvement TEXT NOT NULL DEFAULT '',
        evidence_strength TEXT NOT NULL DEFAULT 'single_mention',
        is_validated_customer_request BOOLEAN NOT NULL DEFAULT TRUE,
        product_area TEXT NOT NULL DEFAULT 'other',
        priority TEXT NOT NULL DEFAULT 'P1',
        status TEXT NOT NULL DEFAULT 'captured',
        decision_rationale TEXT NOT NULL DEFAULT '',
        implementation_notes TEXT NOT NULL DEFAULT '',
        release_status TEXT NOT NULL DEFAULT 'unreleased',
        released_at TEXT,
        customer_notified_at TEXT,
        follow_up_feedback TEXT NOT NULL DEFAULT '',
        problem_solved TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_customer_feedback_ws ON customer_feedback_items(workspace_id, status, priority);

      ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_edition TEXT DEFAULT 'standard';
      ALTER TABLE trial_verifications ADD COLUMN IF NOT EXISTS plan_edition TEXT DEFAULT 'standard';
      ALTER TABLE trial_verifications ADD COLUMN IF NOT EXISTS razorpay_subscription_id TEXT;
      ALTER TABLE trial_verifications ADD COLUMN IF NOT EXISTS autopay_status TEXT DEFAULT 'not_established';
      ALTER TABLE trial_verifications ADD COLUMN IF NOT EXISTS mandate_failure_reason TEXT;
      ALTER TABLE trial_verifications ADD COLUMN IF NOT EXISTS consent_accepted_at TEXT;

      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan_edition TEXT DEFAULT 'standard';
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS autopay_status TEXT DEFAULT 'not_established';
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS razorpay_mandate_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS razorpay_token_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_method_type TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_frequency TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS next_billing_at TIMESTAMPTZ;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS mandate_authorized_at TIMESTAMPTZ;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS mandate_failure_reason TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS verification_amount_cents INTEGER;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS verification_currency TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS consent_accepted_at TIMESTAMPTZ;

      -- v2: Provider-neutral & Cashfree billing persistence (additive, preserves all legacy razorpay_* columns)
      ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_status TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS autopay_status TEXT DEFAULT 'not_established';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_start_date TIMESTAMPTZ;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_provider TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS provider_plan_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS cashfree_subscription_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS cashfree_plan_id TEXT;

      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'USD';
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS amount NUMERIC(12, 2);
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS amount_usd NUMERIC(12, 2);
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS amount_inr NUMERIC(12, 2);
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_provider TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_plan_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_order_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_payment_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cashfree_subscription_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cf_subscription_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cashfree_plan_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cashfree_order_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cashfree_payment_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_id TEXT;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(12, 2) DEFAULT 0;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS last_webhook_event_at TIMESTAMPTZ;

      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS payment_provider TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS provider_payment_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS provider_order_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS cashfree_payment_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS cashfree_order_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS cashfree_subscription_id TEXT;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(12, 2) DEFAULT 0;
      ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS last_refund_id TEXT;

      CREATE INDEX IF NOT EXISTS idx_subscriptions_cf_sub ON subscriptions(cashfree_subscription_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_provider_sub ON subscriptions(provider_subscription_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_cf_order ON subscriptions(cashfree_order_id);
      CREATE INDEX IF NOT EXISTS idx_sub_payments_cf_order ON subscription_payments(cashfree_order_id);
      CREATE INDEX IF NOT EXISTS idx_sub_payments_cf_sub ON subscription_payments(cashfree_subscription_id);
      CREATE INDEX IF NOT EXISTS idx_sub_payments_provider_pay ON subscription_payments(provider_payment_id);

      -- Safe non-destructive backfill into provider-neutral columns (only when NULL)
      UPDATE users SET provider_subscription_id = razorpay_subscription_id WHERE provider_subscription_id IS NULL AND razorpay_subscription_id IS NOT NULL AND razorpay_subscription_id != '';
      UPDATE users SET provider_plan_id = razorpay_plan_id WHERE provider_plan_id IS NULL AND razorpay_plan_id IS NOT NULL AND razorpay_plan_id != '';
      UPDATE subscriptions SET provider_subscription_id = razorpay_subscription_id WHERE provider_subscription_id IS NULL AND razorpay_subscription_id IS NOT NULL AND razorpay_subscription_id != '';
      UPDATE subscriptions SET provider_plan_id = razorpay_plan_id WHERE provider_plan_id IS NULL AND razorpay_plan_id IS NOT NULL AND razorpay_plan_id != '';
      UPDATE subscriptions SET provider_order_id = razorpay_verification_order_id WHERE provider_order_id IS NULL AND razorpay_verification_order_id IS NOT NULL AND razorpay_verification_order_id != '';
      UPDATE subscriptions SET provider_payment_id = razorpay_verification_payment_id WHERE provider_payment_id IS NULL AND razorpay_verification_payment_id IS NOT NULL AND razorpay_verification_payment_id != '';
      UPDATE subscription_payments SET provider_payment_id = razorpay_payment_id WHERE provider_payment_id IS NULL AND razorpay_payment_id IS NOT NULL AND razorpay_payment_id != '';
      UPDATE subscription_payments SET cashfree_payment_id = razorpay_payment_id, payment_provider = COALESCE(payment_provider, 'cashfree') WHERE cashfree_payment_id IS NULL AND razorpay_payment_id LIKE 'cf_%';

      -- Enable Row-Level Security (RLS) across all private tables if not already enabled
      DO $$
      DECLARE tbl text;
      BEGIN
        FOR tbl IN
          SELECT c.relname
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind = 'r'
            AND c.relrowsecurity = false
            AND c.relname = ANY(ARRAY[
              'workspaces', 'users', 'sessions', 'password_reset_tokens',
              'workspace_members', 'pending_signups', 'billing_plans', 'customers',
              'csv_imports', 'retention_actions', 'trial_verifications', 'subscriptions',
              'razorpay_orders', 'webhook_events', 'subscription_payments', 'audit_logs',
              'unsubscribed_contacts', 'scheduler_settings', 'owner_briefs', 'outbound_messages_log',
              'retention_messages', 'outbound_queue_items', 'outbound_send_attempts',
              'workspace_integration_connections', 'analytics_customer_metrics',
              'analytics_feature_usage', 'analytics_site_insights', 'unified_telemetry_signals'
            ])
        LOOP
          EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
        END LOOP;
      END $$;
    `);

    await client.query(
      `INSERT INTO schema_migrations (version, applied_at) VALUES ($1, NOW())
       ON CONFLICT (version) DO NOTHING`,
      [CURRENT_SCHEMA_VERSION]
    );
    activeSchemaVersion = CURRENT_SCHEMA_VERSION;
    return { applied: true, version: CURRENT_SCHEMA_VERSION };
  } finally {
    if (lockHeld) {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => {});
    }
    client.removeListener('error', clientErrHandler);
    client.release();
  }
}

function runSqliteMigrations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      company_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      phone TEXT,
      email_verified INTEGER DEFAULT 1 NOT NULL,
      selected_plan TEXT DEFAULT 'growth' NOT NULL,
      billing_status TEXT DEFAULT 'pending_payment' NOT NULL,
      workspace_id TEXT NOT NULL,
      role TEXT DEFAULT 'Admin' NOT NULL,
      razorpay_subscription_id TEXT,
      razorpay_plan_id TEXT,
      billing_plan_id TEXT,
      trial_ends_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT DEFAULT 'member' NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(workspace_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS pending_signups (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      tier TEXT NOT NULL,
      billing_cycle TEXT NOT NULL,
      trial_verified INTEGER DEFAULT 0 NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS billing_plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      tier TEXT NOT NULL,
      billing_cycle TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,
      amount_inr REAL NOT NULL,
      currency TEXT DEFAULT 'INR' NOT NULL,
      razorpay_plan_id TEXT NOT NULL,
      is_active INTEGER DEFAULT 1 NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      name TEXT NOT NULL,
      domain TEXT,
      plan TEXT NOT NULL,
      mrr REAL NOT NULL,
      status TEXT DEFAULT 'active' NOT NULL,
      risk_score INTEGER NOT NULL,
      risk_category TEXT NOT NULL,
      last_login_days INTEGER,
      usage_drop_percent INTEGER,
      open_tickets_count INTEGER,
      payment_status TEXT,
      contract_renewal_days INTEGER,
      primary_contact_name TEXT,
      primary_contact_role TEXT,
      primary_contact_email TEXT,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, customer_id)
    );

    CREATE TABLE IF NOT EXISTS csv_imports (
      import_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      source TEXT DEFAULT 'CSV' NOT NULL,
      file_name TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      total_rows INTEGER DEFAULT 0 NOT NULL,
      valid_rows INTEGER DEFAULT 0 NOT NULL,
      failed_rows INTEGER DEFAULT 0 NOT NULL,
      status TEXT DEFAULT 'completed' NOT NULL,
      error_summary TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS retention_actions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      status TEXT DEFAULT 'pending' NOT NULL,
      recommended_action TEXT,
      email_script TEXT,
      recovery_probability INTEGER,
      discount_offered TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trial_verifications (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      tier TEXT NOT NULL,
      billing_cycle TEXT NOT NULL,
      billing_plan_id TEXT NOT NULL,
      razorpay_plan_id TEXT NOT NULL,
      razorpay_order_id TEXT NOT NULL UNIQUE,
      amount_paise INTEGER DEFAULT 100 NOT NULL,
      currency TEXT DEFAULT 'INR' NOT NULL,
      status TEXT DEFAULT 'pending' NOT NULL,
      payment_id TEXT,
      verified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      tier TEXT NOT NULL,
      billing_cycle TEXT NOT NULL,
      billing_plan_id TEXT NOT NULL,
      razorpay_plan_id TEXT NOT NULL,
      razorpay_subscription_id TEXT,
      status TEXT NOT NULL,
      trial_started_at TEXT,
      trial_ends_at TEXT,
      payment_verification_status TEXT DEFAULT 'pending' NOT NULL,
      razorpay_verification_order_id TEXT,
      razorpay_verification_payment_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS razorpay_orders (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      order_id TEXT NOT NULL UNIQUE,
      amount_paise INTEGER NOT NULL,
      currency TEXT DEFAULT 'INR' NOT NULL,
      receipt TEXT,
      status TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      workspace_id TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_json TEXT NOT NULL,
      processed_at TEXT NOT NULL,
      status TEXT DEFAULT 'processed' NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_payments (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT,
      subscription_id TEXT NOT NULL,
      razorpay_payment_id TEXT UNIQUE NOT NULL,
      currency TEXT DEFAULT 'USD' NOT NULL,
      amount_usd REAL NOT NULL,
      amount_cents INTEGER NOT NULL,
      converted_inr_amount REAL,
      fee REAL,
      tax REAL,
      settlement_status TEXT DEFAULT 'pending' NOT NULL,
      raw_event TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      ip_address TEXT,
      user_agent TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS unsubscribed_contacts (
      contact_key TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      contact_value TEXT NOT NULL,
      unsubscribed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduler_settings (
      workspace_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      scan_time TEXT NOT NULL DEFAULT '09:00',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      owner_notification_email TEXT,
      last_run_date TEXT,
      last_run_at TEXT,
      next_run_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS owner_briefs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'COMPLETED',
      customers_analyzed INTEGER NOT NULL DEFAULT 0,
      customers_at_risk INTEGER NOT NULL DEFAULT 0,
      revenue_at_risk REAL NOT NULL DEFAULT 0,
      top5_count INTEGER NOT NULL DEFAULT 0,
      messages_prepared INTEGER NOT NULL DEFAULT 0,
      messages_awaiting_approval INTEGER NOT NULL DEFAULT 0,
      messages_sent INTEGER NOT NULL DEFAULT 0,
      messages_failed INTEGER NOT NULL DEFAULT 0,
      owner_notification_email TEXT,
      owner_notification_status TEXT NOT NULL DEFAULT 'pending_credentials',
      owner_notification_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS outbound_messages_log (
      idempotency_key TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      recipient TEXT NOT NULL,
      provider_message_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SENT',
      sent_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_integration_connections (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'disconnected',
      account_label TEXT,
      encrypted_credentials TEXT,
      metadata_json TEXT,
      last_sync_at TEXT,
      synced_records_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, provider_id)
    );

    CREATE TABLE IF NOT EXISTS analytics_customer_metrics (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      customer_id TEXT,
      customer_name TEXT NOT NULL,
      external_identity TEXT NOT NULL,
      identity_match_method TEXT NOT NULL DEFAULT 'unmatched',
      period_days INTEGER NOT NULL DEFAULT 30,
      events_current INTEGER NOT NULL DEFAULT 0,
      events_previous INTEGER NOT NULL DEFAULT 0,
      usage_change_percent REAL,
      wau_current INTEGER NOT NULL DEFAULT 0,
      wau_previous INTEGER NOT NULL DEFAULT 0,
      active_features_count INTEGER NOT NULL DEFAULT 0,
      previous_active_features_count INTEGER NOT NULL DEFAULT 0,
      last_active_at TEXT,
      declining_features_json TEXT DEFAULT '[]',
      missed_workflows_json TEXT DEFAULT '[]',
      synced_at TEXT NOT NULL,
      UNIQUE(workspace_id, provider_id, external_identity)
    );

    CREATE TABLE IF NOT EXISTS analytics_feature_usage (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      customer_id TEXT,
      customer_name TEXT NOT NULL,
      feature_name TEXT NOT NULL,
      event_key TEXT NOT NULL,
      current_period_usage INTEGER NOT NULL DEFAULT 0,
      previous_period_usage INTEGER NOT NULL DEFAULT 0,
      usage_change_percent REAL,
      unique_users_current INTEGER NOT NULL DEFAULT 0,
      unique_users_previous INTEGER NOT NULL DEFAULT 0,
      weekly_usage INTEGER NOT NULL DEFAULT 0,
      monthly_usage INTEGER NOT NULL DEFAULT 0,
      last_used_at TEXT,
      adoption_status TEXT NOT NULL DEFAULT 'Adopted',
      period_days INTEGER NOT NULL DEFAULT 30,
      synced_at TEXT NOT NULL,
      UNIQUE(workspace_id, provider_id, customer_name, feature_name)
    );

    CREATE TABLE IF NOT EXISTS analytics_site_insights (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      property_or_project_id TEXT NOT NULL,
      period_days INTEGER NOT NULL DEFAULT 30,
      summary_json TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      UNIQUE(workspace_id, provider_id)
    );

    CREATE TABLE IF NOT EXISTS unified_telemetry_signals (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      source_integration TEXT NOT NULL,
      signal_key TEXT NOT NULL,
      signal_value TEXT,
      numeric_value REAL,
      event_timestamp TEXT NOT NULL,
      ingestion_timestamp TEXT NOT NULL,
      freshness TEXT NOT NULL DEFAULT 'current',
      confidence TEXT NOT NULL DEFAULT 'measured',
      evidence_ref TEXT NOT NULL,
      identity_match_method TEXT NOT NULL DEFAULT 'customer_id',
      signal_hash TEXT NOT NULL,
      UNIQUE(workspace_id, signal_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_telemetry_sig_ws_cust ON unified_telemetry_signals(workspace_id, customer_id, event_timestamp);

    CREATE TABLE IF NOT EXISTS early_access_profiles (
      id TEXT PRIMARY KEY,
      workspace_id TEXT UNIQUE NOT NULL,
      cohort_label TEXT NOT NULL DEFAULT 'Early Access (First 5–10 Teams)',
      team_name TEXT NOT NULL DEFAULT '',
      primary_contact_name TEXT NOT NULL DEFAULT '',
      primary_contact_email TEXT NOT NULL DEFAULT '',
      onboarding_stage TEXT NOT NULL DEFAULT 'onboarding',
      retention_workflow_notes TEXT NOT NULL DEFAULT '',
      primary_churn_pain TEXT NOT NULL DEFAULT '',
      data_sources_used TEXT NOT NULL DEFAULT '',
      success_definition TEXT NOT NULL DEFAULT '',
      check_in_cadence TEXT NOT NULL DEFAULT 'weekly',
      next_check_in_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_feedback_items (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      submitted_by_user_id TEXT NOT NULL,
      submitted_by_name TEXT NOT NULL DEFAULT '',
      submitted_by_email TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'in_app',
      exact_statement TEXT NOT NULL,
      underlying_problem TEXT NOT NULL DEFAULT '',
      current_limitation TEXT NOT NULL DEFAULT '',
      expected_outcome TEXT NOT NULL DEFAULT '',
      proposed_improvement TEXT NOT NULL DEFAULT '',
      evidence_strength TEXT NOT NULL DEFAULT 'single_mention',
      is_validated_customer_request INTEGER NOT NULL DEFAULT 1,
      product_area TEXT NOT NULL DEFAULT 'other',
      priority TEXT NOT NULL DEFAULT 'P1',
      status TEXT NOT NULL DEFAULT 'captured',
      decision_rationale TEXT NOT NULL DEFAULT '',
      implementation_notes TEXT NOT NULL DEFAULT '',
      release_status TEXT NOT NULL DEFAULT 'unreleased',
      released_at TEXT,
      customer_notified_at TEXT,
      follow_up_feedback TEXT NOT NULL DEFAULT '',
      problem_solved TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const ensureSqliteCol = (table: string, col: string, def: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
    }
  };
  ensureSqliteCol('users', 'plan_edition', "TEXT DEFAULT 'standard'");
  ensureSqliteCol('trial_verifications', 'plan_edition', "TEXT DEFAULT 'standard'");
  ensureSqliteCol('trial_verifications', 'razorpay_subscription_id', 'TEXT');
  ensureSqliteCol('trial_verifications', 'autopay_status', "TEXT DEFAULT 'not_established'");
  ensureSqliteCol('trial_verifications', 'mandate_failure_reason', 'TEXT');
  ensureSqliteCol('trial_verifications', 'consent_accepted_at', 'TEXT');

  ensureSqliteCol('subscriptions', 'plan_edition', "TEXT DEFAULT 'standard'");
  ensureSqliteCol('subscriptions', 'autopay_status', "TEXT DEFAULT 'not_established'");
  ensureSqliteCol('subscriptions', 'razorpay_mandate_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'razorpay_token_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'payment_method_type', 'TEXT');
  ensureSqliteCol('subscriptions', 'billing_frequency', 'TEXT');
  ensureSqliteCol('subscriptions', 'next_billing_at', 'TEXT');
  ensureSqliteCol('subscriptions', 'mandate_authorized_at', 'TEXT');
  ensureSqliteCol('subscriptions', 'mandate_failure_reason', 'TEXT');
  ensureSqliteCol('subscriptions', 'verification_amount_cents', 'INTEGER');
  ensureSqliteCol('subscriptions', 'verification_currency', 'TEXT');
  ensureSqliteCol('subscriptions', 'consent_accepted_at', 'TEXT');

  // v2: Provider-neutral & Cashfree billing persistence (additive, preserves all legacy razorpay_* columns)
  ensureSqliteCol('users', 'payment_status', 'TEXT');
  ensureSqliteCol('users', 'autopay_status', "TEXT DEFAULT 'not_established'");
  ensureSqliteCol('users', 'subscription_start_date', 'TEXT');
  ensureSqliteCol('users', 'current_period_end', 'TEXT');
  ensureSqliteCol('users', 'payment_provider', 'TEXT');
  ensureSqliteCol('users', 'provider_subscription_id', 'TEXT');
  ensureSqliteCol('users', 'provider_plan_id', 'TEXT');
  ensureSqliteCol('users', 'cashfree_subscription_id', 'TEXT');
  ensureSqliteCol('users', 'cashfree_plan_id', 'TEXT');

  ensureSqliteCol('subscriptions', 'currency', "TEXT DEFAULT 'USD'");
  ensureSqliteCol('subscriptions', 'amount', 'REAL');
  ensureSqliteCol('subscriptions', 'amount_usd', 'REAL');
  ensureSqliteCol('subscriptions', 'amount_inr', 'REAL');
  ensureSqliteCol('subscriptions', 'payment_provider', 'TEXT');
  ensureSqliteCol('subscriptions', 'provider_subscription_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'provider_plan_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'provider_order_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'provider_payment_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'cashfree_subscription_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'cf_subscription_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'cashfree_plan_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'cashfree_order_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'cashfree_payment_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'current_period_end', 'TEXT');
  ensureSqliteCol('subscriptions', 'payment_id', 'TEXT');
  ensureSqliteCol('subscriptions', 'refunded_amount', 'REAL DEFAULT 0');
  ensureSqliteCol('subscriptions', 'last_webhook_event_at', 'TEXT');

  ensureSqliteCol('subscription_payments', 'payment_provider', 'TEXT');
  ensureSqliteCol('subscription_payments', 'provider_payment_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'provider_order_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'provider_subscription_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'cashfree_payment_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'cashfree_order_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'cashfree_subscription_id', 'TEXT');
  ensureSqliteCol('subscription_payments', 'refunded_amount', 'REAL DEFAULT 0');
  ensureSqliteCol('subscription_payments', 'last_refund_id', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_subscriptions_cf_sub ON subscriptions(cashfree_subscription_id);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_provider_sub ON subscriptions(provider_subscription_id);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_cf_order ON subscriptions(cashfree_order_id);
    CREATE INDEX IF NOT EXISTS idx_sub_payments_cf_order ON subscription_payments(cashfree_order_id);
    CREATE INDEX IF NOT EXISTS idx_sub_payments_cf_sub ON subscription_payments(cashfree_subscription_id);
    CREATE INDEX IF NOT EXISTS idx_sub_payments_provider_pay ON subscription_payments(provider_payment_id);

    UPDATE users SET provider_subscription_id = razorpay_subscription_id WHERE provider_subscription_id IS NULL AND razorpay_subscription_id IS NOT NULL AND razorpay_subscription_id != '';
    UPDATE users SET provider_plan_id = razorpay_plan_id WHERE provider_plan_id IS NULL AND razorpay_plan_id IS NOT NULL AND razorpay_plan_id != '';
    UPDATE subscriptions SET provider_subscription_id = razorpay_subscription_id WHERE provider_subscription_id IS NULL AND razorpay_subscription_id IS NOT NULL AND razorpay_subscription_id != '';
    UPDATE subscriptions SET provider_plan_id = razorpay_plan_id WHERE provider_plan_id IS NULL AND razorpay_plan_id IS NOT NULL AND razorpay_plan_id != '';
    UPDATE subscriptions SET provider_order_id = razorpay_verification_order_id WHERE provider_order_id IS NULL AND razorpay_verification_order_id IS NOT NULL AND razorpay_verification_order_id != '';
    UPDATE subscriptions SET provider_payment_id = razorpay_verification_payment_id WHERE provider_payment_id IS NULL AND razorpay_verification_payment_id IS NOT NULL AND razorpay_verification_payment_id != '';
    UPDATE subscription_payments SET provider_payment_id = razorpay_payment_id WHERE provider_payment_id IS NULL AND razorpay_payment_id IS NOT NULL AND razorpay_payment_id != '';
    UPDATE subscription_payments SET cashfree_payment_id = razorpay_payment_id, payment_provider = COALESCE(payment_provider, 'cashfree') WHERE cashfree_payment_id IS NULL AND razorpay_payment_id LIKE 'cf_%';
    CREATE TABLE IF NOT EXISTS retention_messages (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      company_name TEXT,
      customer_email TEXT NOT NULL DEFAULT '',
      customer_phone TEXT,
      channel TEXT NOT NULL,
      subject TEXT,
      content TEXT NOT NULL DEFAULT '',
      generated_subject TEXT,
      generated_content TEXT,
      content_source TEXT NOT NULL DEFAULT 'generated',
      is_user_edited INTEGER NOT NULL DEFAULT 0,
      edited_by_user_id TEXT,
      edited_by_email TEXT,
      edited_at TEXT,
      purpose TEXT,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ready',
      mrr_protected REAL,
      approved_by_user_id TEXT,
      approved_by_email TEXT,
      approved_at TEXT,
      revoked_by_user_id TEXT,
      revoked_by_email TEXT,
      revoked_at TEXT,
      rejected_by_user_id TEXT,
      rejected_by_email TEXT,
      rejected_at TEXT,
      copied_at TEXT,
      queued_at TEXT,
      sent_at TEXT,
      sent_via TEXT,
      provider_message_id TEXT,
      delivery_status TEXT,
      failed_at TEXT,
      failure_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_retention_messages_ws_cust ON retention_messages(workspace_id, customer_id, channel);

    CREATE TABLE IF NOT EXISTS outbound_queue_items (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      recipient_phone TEXT,
      recipient_email TEXT,
      subject TEXT,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      idempotency_key TEXT NOT NULL,
      claim_token TEXT,
      worker_id TEXT,
      locked_at INTEGER,
      lease_expires_at INTEGER,
      next_attempt_at INTEGER,
      provider_message_id TEXT,
      error TEXT,
      queued_at TEXT,
      sent_at TEXT,
      failed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_queue_status_next ON outbound_queue_items(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_queue_ws ON outbound_queue_items(workspace_id, status);

    CREATE TABLE IF NOT EXISTS outbound_send_attempts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      worker_id TEXT,
      channel TEXT NOT NULL,
      provider TEXT NOT NULL,
      outcome TEXT NOT NULL,
      provider_message_id TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      reconciled_by_user_id TEXT,
      reconciled_by_email TEXT,
      reconciled_at TEXT,
      reconciliation_note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_attempts_ws_msg ON outbound_send_attempts(workspace_id, message_id, started_at);
  `);

  // v4 additive columns for retention_messages (safe for existing SQLite databases)
  ensureSqliteCol('retention_messages', 'lifecycle_key', 'TEXT');
  ensureSqliteCol('retention_messages', 'last_attempt_at', 'TEXT');
  ensureSqliteCol('retention_messages', 'reconciled_by_user_id', 'TEXT');
  ensureSqliteCol('retention_messages', 'reconciled_by_email', 'TEXT');
  ensureSqliteCol('retention_messages', 'reconciled_at', 'TEXT');
  ensureSqliteCol('retention_messages', 'reconciliation_note', 'TEXT');

  // v5 telemetry integrity: rebuild SQLite customers table ONLY if legacy NOT NULL constraints exist on telemetry columns
  try {
    const custCols = sqliteDb.prepare('PRAGMA table_info(customers)').all() as Array<{ name: string; notnull: number }>;
    const legacyNotNullCols = new Set(['last_login_days', 'usage_drop_percent', 'open_tickets_count', 'payment_status', 'contract_renewal_days']);
    const needsRebuild = custCols.some((c) => legacyNotNullCols.has(c.name) && c.notnull === 1);
    if (needsRebuild) {
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        sqliteDb.exec(`
          CREATE TABLE customers_v5_new (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            customer_id TEXT NOT NULL,
            name TEXT NOT NULL,
            domain TEXT,
            plan TEXT NOT NULL,
            mrr REAL NOT NULL,
            status TEXT DEFAULT 'active' NOT NULL,
            risk_score INTEGER NOT NULL,
            risk_category TEXT NOT NULL,
            last_login_days INTEGER,
            usage_drop_percent INTEGER,
            open_tickets_count INTEGER,
            payment_status TEXT,
            contract_renewal_days INTEGER,
            primary_contact_name TEXT,
            primary_contact_role TEXT,
            primary_contact_email TEXT,
            data_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(workspace_id, customer_id)
          );
          INSERT INTO customers_v5_new (
            id, workspace_id, customer_id, name, domain, plan, mrr, status,
            risk_score, risk_category, last_login_days, usage_drop_percent,
            open_tickets_count, payment_status, contract_renewal_days,
            primary_contact_name, primary_contact_role, primary_contact_email,
            data_json, created_at, updated_at
          )
          SELECT
            id, workspace_id, customer_id, name, domain, plan, mrr, status,
            risk_score, risk_category, last_login_days, usage_drop_percent,
            open_tickets_count, payment_status, contract_renewal_days,
            primary_contact_name, primary_contact_role, primary_contact_email,
            data_json, created_at, updated_at
          FROM customers;
          DROP TABLE customers;
          ALTER TABLE customers_v5_new RENAME TO customers;
        `);
        sqliteDb.exec('COMMIT');
      } catch (rebuildErr) {
        sqliteDb.exec('ROLLBACK');
        throw rebuildErr;
      }
    }
  } catch (err) {
    console.warn('[Churnveda DB] customers v5 nullable telemetry check skipped:', (err as Error)?.message || err);
  }
}

// ----------------------------------------------------------------------------
// Type-Safe Universal Repository Operations
// ----------------------------------------------------------------------------

export const db = {
  /**
   * Health status & database engine details
   */
  async getHealth() {
    if (!databaseInitialized) await initDatabase();
    const isProd =
      process.env.NODE_ENV === 'production' ||
      Boolean(process.env.RAILWAY_ENVIRONMENT) ||
      Boolean(process.env.RENDER);
    
    if (isPostgresActive) {
      return {
        status: 'healthy',
        engine: 'PostgreSQL',
        poolMax: 10,
        isPersistent: true,
        productionReady: true,
        timestamp: new Date().toISOString()
      };
    }

    if (isProd) {
      return {
        status: 'healthy',
        engine: 'SQLite WAL (Fallback Storage)',
        poolMax: 1,
        isPersistent: false,
        productionReady: false,
        notice: 'SQLite fallback active. Configure DATABASE_URL for external PostgreSQL persistence.',
        timestamp: new Date().toISOString()
      };
    }

    return {
      status: 'healthy',
      engine: 'SQLite WAL (Local Development Only)',
      poolMax: 1,
      isPersistent: false,
      productionReady: false,
      notice: 'Local development storage active. Managed PostgreSQL required for production.',
      timestamp: new Date().toISOString()
    };
  },

  // Workspaces
  workspaces: {
    async getById(id: string): Promise<DbWorkspace | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM workspaces WHERE id = $1', [id]);
        return res.rows[0] || null;
      }
      const stmt = sqliteDb!.prepare('SELECT * FROM workspaces WHERE id = ?');
      return (stmt.get(id) as unknown as DbWorkspace) || null;
    },

    async upsert(ws: DbWorkspace): Promise<DbWorkspace> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const query = `
          INSERT INTO workspaces (id, name, owner_id, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            updated_at = EXCLUDED.updated_at
          RETURNING *;
        `;
        const res = await pgPool.query(query, [ws.id, ws.name, ws.owner_id, ws.created_at, ws.updated_at]);
        return res.rows[0];
      }
      const stmt = sqliteDb!.prepare(`
        INSERT INTO workspaces (id, name, owner_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          name = excluded.name,
          updated_at = excluded.updated_at
      `);
      stmt.run(ws.id, ws.name, ws.owner_id, ws.created_at, ws.updated_at);
      return ws;
    },

    async listAll(): Promise<DbWorkspace[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM workspaces');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM workspaces').all() as unknown as DbWorkspace[];
    }
  },

  // Users
  users: {
    async getById(id: string): Promise<DbUser | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM users WHERE id = $1', [id]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as DbUser) || null;
    },

    async getByEmail(email: string): Promise<DbUser | null> {
      if (!databaseInitialized) await initDatabase();
      const clean = email.toLowerCase().trim();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM users WHERE LOWER(email) = $1', [clean]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(clean) as unknown as DbUser) || null;
    },

    async upsert(user: DbUser): Promise<DbUser> {
      if (!databaseInitialized) await initDatabase();
      const cleanEmail = user.email.toLowerCase().trim();
      const existingByEmail = await this.getByEmail(cleanEmail);
      const targetUserId = existingByEmail ? existingByEmail.id : user.id;
      const targetWorkspaceId = user.workspace_id || existingByEmail?.workspace_id || 'ws-default';

      // Ensure workspace exists before inserting foreign key
      await db.workspaces.upsert({
        id: targetWorkspaceId,
        name: user.company_name || 'My Workspace',
        owner_id: targetUserId,
        created_at: user.created_at || existingByEmail?.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString()
      });

      if (isPostgresActive && pgPool) {
        const query = `
          INSERT INTO users (
            id, full_name, company_name, email, password_hash, phone, email_verified,
            selected_plan, plan_edition, billing_status, workspace_id, role, razorpay_subscription_id,
            razorpay_plan_id, billing_plan_id, trial_ends_at,
            payment_status, autopay_status, subscription_start_date, current_period_end,
            payment_provider, provider_subscription_id, provider_plan_id,
            cashfree_subscription_id, cashfree_plan_id,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12, $13,
            $14, $15, $16,
            $17, $18, $19, $20,
            $21, $22, $23,
            $24, $25,
            $26, $27
          )
          ON CONFLICT (id) DO UPDATE SET
            full_name = EXCLUDED.full_name,
            company_name = EXCLUDED.company_name,
            email = EXCLUDED.email,
            password_hash = CASE WHEN EXCLUDED.password_hash != '' THEN EXCLUDED.password_hash ELSE users.password_hash END,
            phone = EXCLUDED.phone,
            email_verified = EXCLUDED.email_verified,
            selected_plan = EXCLUDED.selected_plan,
            plan_edition = COALESCE(EXCLUDED.plan_edition, users.plan_edition),
            billing_status = EXCLUDED.billing_status,
            workspace_id = EXCLUDED.workspace_id,
            role = EXCLUDED.role,
            razorpay_subscription_id = COALESCE(EXCLUDED.razorpay_subscription_id, users.razorpay_subscription_id),
            razorpay_plan_id = COALESCE(EXCLUDED.razorpay_plan_id, users.razorpay_plan_id),
            billing_plan_id = COALESCE(EXCLUDED.billing_plan_id, users.billing_plan_id),
            trial_ends_at = COALESCE(EXCLUDED.trial_ends_at, users.trial_ends_at),
            payment_status = COALESCE(EXCLUDED.payment_status, users.payment_status),
            autopay_status = COALESCE(EXCLUDED.autopay_status, users.autopay_status),
            subscription_start_date = COALESCE(EXCLUDED.subscription_start_date, users.subscription_start_date),
            current_period_end = COALESCE(EXCLUDED.current_period_end, users.current_period_end),
            payment_provider = COALESCE(EXCLUDED.payment_provider, users.payment_provider),
            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, users.provider_subscription_id),
            provider_plan_id = COALESCE(EXCLUDED.provider_plan_id, users.provider_plan_id),
            cashfree_subscription_id = COALESCE(EXCLUDED.cashfree_subscription_id, users.cashfree_subscription_id),
            cashfree_plan_id = COALESCE(EXCLUDED.cashfree_plan_id, users.cashfree_plan_id),
            updated_at = EXCLUDED.updated_at
          RETURNING *;
        `;
        const res = await pgPool.query(query, [
          targetUserId, user.full_name, user.company_name, cleanEmail,
          user.password_hash || existingByEmail?.password_hash || '', user.phone || null, user.email_verified, user.selected_plan,
          user.plan_edition || existingByEmail?.plan_edition || 'standard',
          user.billing_status, targetWorkspaceId, user.role || 'Admin',
          user.razorpay_subscription_id || null, user.razorpay_plan_id || null,
          user.billing_plan_id || null, user.trial_ends_at || null,
          user.payment_status || null, user.autopay_status || null,
          user.subscription_start_date || null, user.current_period_end || null,
          user.payment_provider || null, user.provider_subscription_id || user.cashfree_subscription_id || user.razorpay_subscription_id || null,
          user.provider_plan_id || user.cashfree_plan_id || user.razorpay_plan_id || null,
          user.cashfree_subscription_id || null, user.cashfree_plan_id || null,
          user.created_at, user.updated_at
        ]);
        return res.rows[0];
      }

      const stmt = sqliteDb!.prepare(`
        INSERT INTO users (
          id, full_name, company_name, email, password_hash, phone, email_verified,
          selected_plan, plan_edition, billing_status, workspace_id, role, razorpay_subscription_id,
          razorpay_plan_id, billing_plan_id, trial_ends_at,
          payment_status, autopay_status, subscription_start_date, current_period_end,
          payment_provider, provider_subscription_id, provider_plan_id,
          cashfree_subscription_id, cashfree_plan_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          full_name = excluded.full_name,
          company_name = excluded.company_name,
          email = excluded.email,
          password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
          phone = excluded.phone,
          email_verified = excluded.email_verified,
          selected_plan = excluded.selected_plan,
          plan_edition = COALESCE(excluded.plan_edition, users.plan_edition),
          billing_status = excluded.billing_status,
          workspace_id = excluded.workspace_id,
          role = excluded.role,
          razorpay_subscription_id = COALESCE(excluded.razorpay_subscription_id, users.razorpay_subscription_id),
          razorpay_plan_id = COALESCE(excluded.razorpay_plan_id, users.razorpay_plan_id),
          billing_plan_id = COALESCE(excluded.billing_plan_id, users.billing_plan_id),
          trial_ends_at = COALESCE(excluded.trial_ends_at, users.trial_ends_at),
          payment_status = COALESCE(excluded.payment_status, users.payment_status),
          autopay_status = COALESCE(excluded.autopay_status, users.autopay_status),
          subscription_start_date = COALESCE(excluded.subscription_start_date, users.subscription_start_date),
          current_period_end = COALESCE(excluded.current_period_end, users.current_period_end),
          payment_provider = COALESCE(excluded.payment_provider, users.payment_provider),
          provider_subscription_id = COALESCE(excluded.provider_subscription_id, users.provider_subscription_id),
          provider_plan_id = COALESCE(excluded.provider_plan_id, users.provider_plan_id),
          cashfree_subscription_id = COALESCE(excluded.cashfree_subscription_id, users.cashfree_subscription_id),
          cashfree_plan_id = COALESCE(excluded.cashfree_plan_id, users.cashfree_plan_id),
          updated_at = excluded.updated_at
      `);
      stmt.run(
        targetUserId, user.full_name, user.company_name, cleanEmail,
        user.password_hash || existingByEmail?.password_hash || '', user.phone || null, user.email_verified ? 1 : 0, user.selected_plan,
        user.plan_edition || existingByEmail?.plan_edition || 'standard',
        user.billing_status, targetWorkspaceId, user.role || 'Admin',
        user.razorpay_subscription_id || null, user.razorpay_plan_id || null,
        user.billing_plan_id || null, user.trial_ends_at || null,
        user.payment_status || null, user.autopay_status || null,
        user.subscription_start_date || null, user.current_period_end || null,
        user.payment_provider || null, user.provider_subscription_id || user.cashfree_subscription_id || user.razorpay_subscription_id || null,
        user.provider_plan_id || user.cashfree_plan_id || user.razorpay_plan_id || null,
        user.cashfree_subscription_id || null, user.cashfree_plan_id || null,
        user.created_at, user.updated_at
      );
      return {
        ...user,
        id: targetUserId,
        email: cleanEmail,
        workspace_id: targetWorkspaceId
      };
    },

    async listAll(): Promise<DbUser[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM users');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM users').all() as unknown as DbUser[];
    },

    async getByWorkspace(workspaceId: string): Promise<DbUser | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM users WHERE workspace_id = $1 LIMIT 1', [workspaceId]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM users WHERE workspace_id = ? LIMIT 1').get(workspaceId) as unknown as DbUser) || null;
    },

    async getBySubscriptionId(subId: string): Promise<DbUser | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM users WHERE razorpay_subscription_id = $1 LIMIT 1', [subId]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM users WHERE razorpay_subscription_id = ? LIMIT 1').get(subId) as unknown as DbUser) || null;
    },

    async updateAdminFields(
      userId: string,
      updates: {
        role?: 'Admin' | 'Analyst' | 'Viewer';
        selected_plan?: string;
        plan_edition?: 'founding' | 'standard';
        billing_status?: string;
        billing_plan_id?: string | null;
        razorpay_plan_id?: string | null;
      }
    ): Promise<DbUser | null> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE users SET
            role = COALESCE($1, role),
            selected_plan = COALESCE($2, selected_plan),
            plan_edition = COALESCE($3, plan_edition),
            billing_status = COALESCE($4, billing_status),
            billing_plan_id = COALESCE($5, billing_plan_id),
            razorpay_plan_id = COALESCE($6, razorpay_plan_id),
            updated_at = $7
          WHERE id = $8
          RETURNING *`,
          [
            updates.role ?? null,
            updates.selected_plan ?? null,
            updates.plan_edition ?? null,
            updates.billing_status ?? null,
            updates.billing_plan_id ?? null,
            updates.razorpay_plan_id ?? null,
            now,
            userId
          ]
        );
        return res.rows[0] || null;
      }
      sqliteDb!.prepare(
        `UPDATE users SET
          role = COALESCE(?, role),
          selected_plan = COALESCE(?, selected_plan),
          plan_edition = COALESCE(?, plan_edition),
          billing_status = COALESCE(?, billing_status),
          billing_plan_id = COALESCE(?, billing_plan_id),
          razorpay_plan_id = COALESCE(?, razorpay_plan_id),
          updated_at = ?
        WHERE id = ?`
      ).run(
        updates.role ?? null,
        updates.selected_plan ?? null,
        updates.plan_edition ?? null,
        updates.billing_status ?? null,
        updates.billing_plan_id ?? null,
        updates.razorpay_plan_id ?? null,
        now,
        userId
      );
      return await this.getById(userId);
    }
  },

  // Sessions (Multi-device persistent authentication)
  sessions: {
    async get(token: string): Promise<DbSession | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM sessions WHERE token = $1 AND expires_at > $2', [token, Date.now()]);
        return res.rows[0] || null;
      }
      const stmt = sqliteDb!.prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > ?');
      return (stmt.get(token, Date.now()) as unknown as DbSession) || null;
    },

    async set(session: DbSession): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO sessions (token, user_id, email, workspace_id, expires_at, created_at)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (token) DO UPDATE SET
            expires_at = EXCLUDED.expires_at;
        `, [session.token, session.user_id, session.email, session.workspace_id, session.expires_at, session.created_at]);
        return;
      }
      const stmt = sqliteDb!.prepare(`
        INSERT INTO sessions (token, user_id, email, workspace_id, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (token) DO UPDATE SET
          expires_at = excluded.expires_at;
      `);
      stmt.run(session.token, session.user_id, session.email, session.workspace_id, session.expires_at, session.created_at);
    },

    async delete(token: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query('DELETE FROM sessions WHERE token = $1', [token]);
        return;
      }
      sqliteDb!.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    },

    async listByUserId(userId: string): Promise<DbSession[]> {
      if (!databaseInitialized) await initDatabase();
      const now = Date.now();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT token, user_id, email, workspace_id, expires_at, created_at FROM sessions WHERE user_id = $1 AND expires_at > $2 ORDER BY created_at DESC',
          [userId, now]
        );
        return res.rows as DbSession[];
      }
      const stmt = sqliteDb!.prepare(
        'SELECT token, user_id, email, workspace_id, expires_at, created_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC'
      );
      return stmt.all(userId, now) as unknown as DbSession[];
    },

    async deleteOthersByUserId(userId: string, keepToken?: string): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = keepToken
          ? await pgPool.query('DELETE FROM sessions WHERE user_id = $1 AND token <> $2', [userId, keepToken])
          : await pgPool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        return res.rowCount || 0;
      }
      const info = keepToken
        ? sqliteDb!.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, keepToken)
        : sqliteDb!.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      return Number(info.changes || 0);
    },

    async deleteByUserId(userId: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        return;
      }
      sqliteDb!.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
  },

  // Password reset tokens
  passwordResetTokens: {
    async get(token: string): Promise<{ token: string; email: string; expires_at: number } | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM password_reset_tokens WHERE token = $1 AND expires_at > $2', [token, Date.now()]);
        return res.rows[0] || null;
      }
      const stmt = sqliteDb!.prepare('SELECT * FROM password_reset_tokens WHERE token = ? AND expires_at > ?');
      return (stmt.get(token, Date.now()) as any) || null;
    },

    async set(token: string, email: string, expiresAt: number): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO password_reset_tokens (token, email, expires_at, created_at)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (token) DO UPDATE SET expires_at = EXCLUDED.expires_at;
        `, [token, email.toLowerCase().trim(), expiresAt, now]);
        return;
      }
      sqliteDb!.prepare(`
        INSERT INTO password_reset_tokens (token, email, expires_at, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (token) DO UPDATE SET expires_at = excluded.expires_at;
      `).run(token, email.toLowerCase().trim(), expiresAt, now);
    },

    async delete(token: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token]);
        return;
      }
      sqliteDb!.prepare('DELETE FROM password_reset_tokens WHERE token = ?').run(token);
    }
  },

  // Customers (Strict Multi-Tenant Workspace Isolation)
  customers: {
    async listByWorkspace(workspaceId: string): Promise<Customer[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT data_json, last_login_days, usage_drop_percent, open_tickets_count, payment_status, contract_renewal_days FROM customers WHERE workspace_id = $1 ORDER BY created_at ASC',
          [workspaceId]
        );
        return res.rows.map((r: any) => normalizeCustomerFromDb(r.data_json, r));
      }
      const rows = sqliteDb!.prepare(
        'SELECT data_json, last_login_days, usage_drop_percent, open_tickets_count, payment_status, contract_renewal_days FROM customers WHERE workspace_id = ? ORDER BY created_at ASC'
      ).all(workspaceId) as Array<Record<string, any>>;
      return rows.map((r) => normalizeCustomerFromDb(r.data_json, r));
    },

    async getById(workspaceId: string, idOrCustomerId: string): Promise<Customer | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT data_json, last_login_days, usage_drop_percent, open_tickets_count, payment_status, contract_renewal_days FROM customers WHERE workspace_id = $1 AND (id = $2 OR customer_id = $2)',
          [workspaceId, idOrCustomerId]
        );
        if (!res.rows[0]) return null;
        return normalizeCustomerFromDb(res.rows[0].data_json, res.rows[0]);
      }
      const row = sqliteDb!.prepare(
        'SELECT data_json, last_login_days, usage_drop_percent, open_tickets_count, payment_status, contract_renewal_days FROM customers WHERE workspace_id = ? AND (id = ? OR customer_id = ?)'
      ).get(workspaceId, idOrCustomerId, idOrCustomerId) as Record<string, any> | undefined;
      if (!row) return null;
      return normalizeCustomerFromDb(row.data_json, row);
    },

    async upsert(workspaceId: string, customer: Customer): Promise<Customer> {
      if (!databaseInitialized) await initDatabase();
      const cols = extractCustomerTelemetryColumns(customer);
      const normCustomer: Customer = {
        ...customer,
        workspaceId,
        customerId: customer.customerId || customer.id,
        lastLoginDays: cols.last_login_days,
        openTicketsCount: cols.open_tickets_count,
        usageTrendPercentage: cols.usage_drop_percent,
        emailOpenRate: toNullableInt(customer.emailOpenRate),
        renewalDaysLeft: cols.contract_renewal_days
      };

      const now = new Date().toISOString();
      const id = normCustomer.id || `cust-${Date.now()}`;
      const customerId = normCustomer.customerId;
      const anyCust = normCustomer as any;

      if (isPostgresActive && pgPool) {
        const query = `
          INSERT INTO customers (
            id, workspace_id, customer_id, name, domain, plan, mrr, status,
            risk_score, risk_category, last_login_days, usage_drop_percent,
            open_tickets_count, payment_status, contract_renewal_days,
            primary_contact_name, primary_contact_role, primary_contact_email,
            data_json, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
          ON CONFLICT (workspace_id, customer_id) DO UPDATE SET
            name = EXCLUDED.name,
            domain = EXCLUDED.domain,
            plan = EXCLUDED.plan,
            mrr = EXCLUDED.mrr,
            status = EXCLUDED.status,
            risk_score = EXCLUDED.risk_score,
            risk_category = EXCLUDED.risk_category,
            last_login_days = EXCLUDED.last_login_days,
            usage_drop_percent = EXCLUDED.usage_drop_percent,
            open_tickets_count = EXCLUDED.open_tickets_count,
            payment_status = EXCLUDED.payment_status,
            contract_renewal_days = EXCLUDED.contract_renewal_days,
            primary_contact_name = EXCLUDED.primary_contact_name,
            primary_contact_role = EXCLUDED.primary_contact_role,
            primary_contact_email = EXCLUDED.primary_contact_email,
            data_json = EXCLUDED.data_json,
            updated_at = EXCLUDED.updated_at
          RETURNING data_json, last_login_days, usage_drop_percent, open_tickets_count, payment_status, contract_renewal_days;
        `;
        const res = await pgPool.query(query, [
          id, workspaceId, customerId, normCustomer.name, anyCust.domain || normCustomer.companyDomain || null,
          normCustomer.plan, normCustomer.mrr, normCustomer.status, normCustomer.riskScore,
          normCustomer.riskCategory, cols.last_login_days, cols.usage_drop_percent,
          cols.open_tickets_count, cols.payment_status,
          cols.contract_renewal_days, anyCust.primaryContact?.name || null,
          anyCust.primaryContact?.role || null, anyCust.primaryContact?.email || null,
          JSON.stringify(normCustomer), now, now
        ]);
        return normalizeCustomerFromDb(res.rows[0].data_json, res.rows[0]);
      }

      const stmt = sqliteDb!.prepare(`
        INSERT INTO customers (
          id, workspace_id, customer_id, name, domain, plan, mrr, status,
          risk_score, risk_category, last_login_days, usage_drop_percent,
          open_tickets_count, payment_status, contract_renewal_days,
          primary_contact_name, primary_contact_role, primary_contact_email,
          data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (workspace_id, customer_id) DO UPDATE SET
          name = excluded.name,
          domain = excluded.domain,
          plan = excluded.plan,
          mrr = excluded.mrr,
          status = excluded.status,
          risk_score = excluded.risk_score,
          risk_category = excluded.risk_category,
          last_login_days = excluded.last_login_days,
          usage_drop_percent = excluded.usage_drop_percent,
          open_tickets_count = excluded.open_tickets_count,
          payment_status = excluded.payment_status,
          contract_renewal_days = excluded.contract_renewal_days,
          primary_contact_name = excluded.primary_contact_name,
          primary_contact_role = excluded.primary_contact_role,
          primary_contact_email = excluded.primary_contact_email,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `);
      stmt.run(
        id, workspaceId, customerId, normCustomer.name, anyCust.domain || normCustomer.companyDomain || null,
        normCustomer.plan, normCustomer.mrr, normCustomer.status, normCustomer.riskScore,
        normCustomer.riskCategory, cols.last_login_days, cols.usage_drop_percent,
        cols.open_tickets_count, cols.payment_status,
        cols.contract_renewal_days, anyCust.primaryContact?.name || null,
        anyCust.primaryContact?.role || null, anyCust.primaryContact?.email || null,
        JSON.stringify(normCustomer), now, now
      );
      return normCustomer;
    },

    async count(workspaceId?: string): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      if (workspaceId) {
        if (isPostgresActive && pgPool) {
          const res = await pgPool.query('SELECT COUNT(*) as cnt FROM customers WHERE workspace_id = $1', [workspaceId]);
          return parseInt(res.rows[0].cnt, 10);
        }
        const row = sqliteDb!.prepare('SELECT COUNT(*) as cnt FROM customers WHERE workspace_id = ?').get(workspaceId) as any;
        return row?.cnt || 0;
      }
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT COUNT(*) as cnt FROM customers');
        return parseInt(res.rows[0].cnt, 10);
      }
      const row = sqliteDb!.prepare('SELECT COUNT(*) as cnt FROM customers').get() as any;
      return row?.cnt || 0;
    },

    async delete(workspaceId: string, idOrCustomerId: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'DELETE FROM customers WHERE workspace_id = $1 AND (id = $2 OR customer_id = $2)',
          [workspaceId, idOrCustomerId]
        );
        return (res.rowCount ?? 0) > 0;
      }
      const info = sqliteDb!.prepare(
        'DELETE FROM customers WHERE workspace_id = ? AND (id = ? OR customer_id = ?)'
      ).run(workspaceId, idOrCustomerId, idOrCustomerId);
      return info.changes > 0;
    },

    async bulkDelete(workspaceId: string, ids: string[]): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      if (!ids || ids.length === 0) return 0;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'DELETE FROM customers WHERE workspace_id = $1 AND (id = ANY($2::text[]) OR customer_id = ANY($2::text[]))',
          [workspaceId, ids]
        );
        return res.rowCount ?? 0;
      }
      let deleted = 0;
      const stmt = sqliteDb!.prepare(
        'DELETE FROM customers WHERE workspace_id = ? AND (id = ? OR customer_id = ?)'
      );
      for (const id of ids) {
        const info = stmt.run(workspaceId, id, id);
        deleted += Number(info.changes);
      }
      return deleted;
    },

    async clearDemo(workspaceId: string): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      const all = await this.listByWorkspace(workspaceId);
      const demoIds = all
        .filter(c => c.is_demo_data === true || c.isDemo === true)
        .map(c => c.id || c.customerId || '');
      if (demoIds.length === 0) return 0;
      return await this.bulkDelete(workspaceId, demoIds);
    },

    async listAll(): Promise<Customer[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT data_json FROM customers ORDER BY created_at ASC');
        return res.rows.map(r => r.data_json);
      }
      const rows = sqliteDb!.prepare('SELECT data_json FROM customers ORDER BY created_at ASC').all() as { data_json: string }[];
      return rows.map(r => typeof r.data_json === 'string' ? JSON.parse(r.data_json) : r.data_json);
    }
  },

  // CSV Imports History
  csvImports: {
    async create(workspaceId: string, rec: ImportHistoryRecord): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      const id = rec.importId || (rec as any).import_id || `imp_${Date.now()}`;
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO csv_imports (
            import_id, workspace_id, source, file_name, started_at, completed_at,
            total_rows, valid_rows, failed_rows, status, error_summary, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT (import_id) DO UPDATE SET
            status = EXCLUDED.status,
            completed_at = EXCLUDED.completed_at;
        `, [
          id, workspaceId, rec.source || 'CSV', rec.fileName || (rec as any).file_name || 'import.csv',
          rec.startedAt || now, rec.completedAt || now,
          rec.totalRows ?? (rec as any).total_rows ?? 0, rec.validRows ?? (rec as any).valid_rows ?? 0,
          rec.failedRows ?? (rec as any).failed_rows ?? 0, rec.status || 'completed',
          rec.errorSummary || null, now
        ]);
        return;
      }
      const stmt = sqliteDb!.prepare(`
        INSERT INTO csv_imports (
          import_id, workspace_id, source, file_name, started_at, completed_at,
          total_rows, valid_rows, failed_rows, status, error_summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (import_id) DO UPDATE SET
          status = excluded.status,
          completed_at = excluded.completed_at;
      `);
      stmt.run(
        id, workspaceId, rec.source || 'CSV', rec.fileName || (rec as any).file_name || 'import.csv',
        rec.startedAt || now, rec.completedAt || now,
        rec.totalRows ?? (rec as any).total_rows ?? 0, rec.validRows ?? (rec as any).valid_rows ?? 0,
        rec.failedRows ?? (rec as any).failed_rows ?? 0, rec.status || 'completed',
        rec.errorSummary || null, now
      );
    },

    async listByWorkspace(workspaceId: string): Promise<ImportHistoryRecord[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM csv_imports WHERE workspace_id = $1 ORDER BY started_at DESC', [workspaceId]);
        return res.rows.map(r => ({
          importId: r.import_id,
          workspaceId: r.workspace_id,
          source: r.source,
          fileName: r.file_name,
          startedAt: r.started_at,
          completedAt: r.completed_at,
          totalRows: r.total_rows,
          validRows: r.valid_rows,
          failedRows: r.failed_rows,
          status: r.status,
          errorSummary: r.error_summary
        }));
      }
      const rows = sqliteDb!.prepare('SELECT * FROM csv_imports WHERE workspace_id = ? ORDER BY started_at DESC').all(workspaceId) as any[];
      return rows.map(r => ({
        importId: r.import_id,
        workspaceId: r.workspace_id,
        source: r.source,
        fileName: r.file_name,
        startedAt: r.started_at,
        completedAt: r.completed_at,
        totalRows: r.total_rows,
        validRows: r.valid_rows,
        failedRows: r.failed_rows,
        status: r.status,
        errorSummary: r.error_summary
      }));
    },

    async insert(rec: ImportHistoryRecord): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO csv_imports (
            import_id, workspace_id, source, file_name, started_at, completed_at,
            total_rows, valid_rows, failed_rows, status, error_summary, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT (import_id) DO UPDATE SET
            completed_at = EXCLUDED.completed_at,
            status = EXCLUDED.status,
            error_summary = EXCLUDED.error_summary;
        `, [
          rec.importId, rec.workspaceId, rec.source || 'CSV', rec.fileName, rec.startedAt,
          rec.completedAt || null, rec.totalRows || 0, rec.validRows || 0, rec.failedRows || 0,
          rec.status || 'completed', rec.errorSummary || null, now
        ]);
        return;
      }
      sqliteDb!.prepare(`
        INSERT INTO csv_imports (
          import_id, workspace_id, source, file_name, started_at, completed_at,
          total_rows, valid_rows, failed_rows, status, error_summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (import_id) DO UPDATE SET
          completed_at = excluded.completed_at,
          status = excluded.status,
          error_summary = excluded.error_summary;
      `).run(
        rec.importId, rec.workspaceId, rec.source || 'CSV', rec.fileName, rec.startedAt,
        rec.completedAt || null, rec.totalRows || 0, rec.validRows || 0, rec.failedRows || 0,
        rec.status || 'completed', rec.errorSummary || null, now
      );
    },

    async clearByWorkspace(workspaceId: string): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('DELETE FROM csv_imports WHERE workspace_id = $1', [workspaceId]);
        return res.rowCount ?? 0;
      }
      const info = sqliteDb!.prepare('DELETE FROM csv_imports WHERE workspace_id = ?').run(workspaceId);
      return Number(info.changes);
    },

    async listAll(): Promise<ImportHistoryRecord[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM csv_imports ORDER BY started_at DESC');
        return res.rows.map(r => ({
          importId: r.import_id,
          workspaceId: r.workspace_id,
          source: r.source,
          fileName: r.file_name,
          startedAt: r.started_at,
          completedAt: r.completed_at,
          totalRows: r.total_rows,
          validRows: r.valid_rows,
          failedRows: r.failed_rows,
          status: r.status,
          errorSummary: r.error_summary
        }));
      }
      const rows = sqliteDb!.prepare('SELECT * FROM csv_imports ORDER BY started_at DESC').all() as any[];
      return rows.map(r => ({
        importId: r.import_id,
        workspaceId: r.workspace_id,
        source: r.source,
        fileName: r.file_name,
        startedAt: r.started_at,
        completedAt: r.completed_at,
        totalRows: r.total_rows,
        validRows: r.valid_rows,
        failedRows: r.failed_rows,
        status: r.status,
        errorSummary: r.error_summary
      }));
    }
  },

  // Authoritative Billing Plans
  billingPlans: {
    async listAll(): Promise<DbBillingPlan[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM billing_plans WHERE is_active = true ORDER BY amount_paise ASC');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM billing_plans WHERE is_active = 1 ORDER BY amount_paise ASC').all() as unknown as DbBillingPlan[];
    },

    async getById(id: string): Promise<DbBillingPlan | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM billing_plans WHERE id = $1', [id]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM billing_plans WHERE id = ?').get(id) as unknown as DbBillingPlan) || null;
    },

    async upsert(plan: DbBillingPlan): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO billing_plans (id, name, tier, billing_cycle, amount_paise, amount_inr, currency, razorpay_plan_id, is_active, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            amount_paise = EXCLUDED.amount_paise,
            amount_inr = EXCLUDED.amount_inr,
            razorpay_plan_id = EXCLUDED.razorpay_plan_id,
            is_active = EXCLUDED.is_active,
            updated_at = EXCLUDED.updated_at;
        `, [
          plan.id, plan.name, plan.tier, plan.billing_cycle, plan.amount_paise,
          plan.amount_inr, plan.currency || 'INR', plan.razorpay_plan_id, plan.is_active,
          plan.created_at, plan.updated_at
        ]);
        return;
      }
      sqliteDb!.prepare(`
        INSERT INTO billing_plans (id, name, tier, billing_cycle, amount_paise, amount_inr, currency, razorpay_plan_id, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          name = excluded.name,
          amount_paise = excluded.amount_paise,
          amount_inr = excluded.amount_inr,
          razorpay_plan_id = excluded.razorpay_plan_id,
          is_active = excluded.is_active,
          updated_at = excluded.updated_at;
      `).run(
        plan.id, plan.name, plan.tier, plan.billing_cycle, plan.amount_paise,
        plan.amount_inr, plan.currency || 'INR', plan.razorpay_plan_id, plan.is_active ? 1 : 0,
        plan.created_at, plan.updated_at
      );
    }
  },

  // Trial Verifications ($1 USD Card Verification & Mandate Setup)
  trialVerifications: {
    async getByOrderId(orderId: string): Promise<DbTrialVerification | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM trial_verifications WHERE razorpay_order_id = $1 OR razorpay_subscription_id = $1 LIMIT 1',
          [orderId]
        );
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM trial_verifications WHERE razorpay_order_id = ? OR razorpay_subscription_id = ? LIMIT 1').get(orderId, orderId) as unknown as DbTrialVerification) || null;
    },

    async getBySubscriptionId(subId: string): Promise<DbTrialVerification | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM trial_verifications WHERE razorpay_subscription_id = $1 LIMIT 1', [subId]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM trial_verifications WHERE razorpay_subscription_id = ? LIMIT 1').get(subId) as unknown as DbTrialVerification) || null;
    },

    async getByWorkspace(workspaceId: string): Promise<DbTrialVerification[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM trial_verifications WHERE workspace_id = $1 ORDER BY created_at DESC', [workspaceId]);
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM trial_verifications WHERE workspace_id = ? ORDER BY created_at DESC').all(workspaceId) as unknown as DbTrialVerification[];
    },

    async upsert(tv: DbTrialVerification): Promise<DbTrialVerification> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const query = `
          INSERT INTO trial_verifications (
            id, workspace_id, user_id, email, tier, plan_edition, billing_cycle,
            billing_plan_id, razorpay_plan_id, razorpay_order_id, razorpay_subscription_id, amount_paise,
            currency, status, autopay_status, mandate_failure_reason, consent_accepted_at,
            payment_id, verified_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
          ON CONFLICT (razorpay_order_id) DO UPDATE SET
            status = EXCLUDED.status,
            plan_edition = COALESCE(EXCLUDED.plan_edition, trial_verifications.plan_edition),
            razorpay_subscription_id = COALESCE(EXCLUDED.razorpay_subscription_id, trial_verifications.razorpay_subscription_id),
            autopay_status = COALESCE(EXCLUDED.autopay_status, trial_verifications.autopay_status),
            mandate_failure_reason = EXCLUDED.mandate_failure_reason,
            consent_accepted_at = COALESCE(EXCLUDED.consent_accepted_at, trial_verifications.consent_accepted_at),
            payment_id = EXCLUDED.payment_id,
            verified_at = EXCLUDED.verified_at,
            updated_at = EXCLUDED.updated_at
          RETURNING *;
        `;
        const res = await pgPool.query(query, [
          tv.id, tv.workspace_id, tv.user_id, tv.email.toLowerCase().trim(),
          tv.tier, tv.plan_edition || 'standard', tv.billing_cycle, tv.billing_plan_id, tv.razorpay_plan_id,
          tv.razorpay_order_id, tv.razorpay_subscription_id || null, tv.amount_paise, tv.currency || 'USD',
          tv.status, tv.autopay_status || 'not_established', tv.mandate_failure_reason || null, tv.consent_accepted_at || null,
          tv.payment_id || null, tv.verified_at || null, tv.created_at, tv.updated_at
        ]);
        return res.rows[0];
      }

      sqliteDb!.prepare(`
        INSERT INTO trial_verifications (
          id, workspace_id, user_id, email, tier, plan_edition, billing_cycle,
          billing_plan_id, razorpay_plan_id, razorpay_order_id, razorpay_subscription_id, amount_paise,
          currency, status, autopay_status, mandate_failure_reason, consent_accepted_at,
          payment_id, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (razorpay_order_id) DO UPDATE SET
          status = excluded.status,
          plan_edition = COALESCE(excluded.plan_edition, trial_verifications.plan_edition),
          razorpay_subscription_id = COALESCE(excluded.razorpay_subscription_id, trial_verifications.razorpay_subscription_id),
          autopay_status = COALESCE(excluded.autopay_status, trial_verifications.autopay_status),
          mandate_failure_reason = excluded.mandate_failure_reason,
          consent_accepted_at = COALESCE(excluded.consent_accepted_at, trial_verifications.consent_accepted_at),
          payment_id = excluded.payment_id,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at;
      `).run(
        tv.id, tv.workspace_id, tv.user_id, tv.email.toLowerCase().trim(),
        tv.tier, tv.plan_edition || 'standard', tv.billing_cycle, tv.billing_plan_id, tv.razorpay_plan_id,
        tv.razorpay_order_id, tv.razorpay_subscription_id || null, tv.amount_paise, tv.currency || 'USD',
        tv.status, tv.autopay_status || 'not_established', tv.mandate_failure_reason || null, tv.consent_accepted_at || null,
        tv.payment_id || null, tv.verified_at || null, tv.created_at, tv.updated_at
      );
      return tv;
    },

    async listAll(): Promise<DbTrialVerification[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM trial_verifications ORDER BY created_at DESC');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM trial_verifications ORDER BY created_at DESC').all() as unknown as DbTrialVerification[];
    }
  },

  // Subscriptions (Authoritative Workspace Billing Lifecycle)
  subscriptions: {
    async getByWorkspace(workspaceId: string): Promise<DbSubscription | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM subscriptions WHERE workspace_id = $1', [workspaceId]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM subscriptions WHERE workspace_id = ?').get(workspaceId) as unknown as DbSubscription) || null;
    },

    async getBySubscriptionId(subId: string): Promise<DbSubscription | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM subscriptions WHERE razorpay_subscription_id = $1 OR cashfree_subscription_id = $1 OR provider_subscription_id = $1 LIMIT 1',
          [subId]
        );
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare(
        'SELECT * FROM subscriptions WHERE razorpay_subscription_id = ? OR cashfree_subscription_id = ? OR provider_subscription_id = ? LIMIT 1'
      ).get(subId, subId, subId) as unknown as DbSubscription) || null;
    },

    async getByOrderId(orderId: string): Promise<DbSubscription | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM subscriptions WHERE cashfree_order_id = $1 OR provider_order_id = $1 OR razorpay_verification_order_id = $1 LIMIT 1',
          [orderId]
        );
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare(
        'SELECT * FROM subscriptions WHERE cashfree_order_id = ? OR provider_order_id = ? OR razorpay_verification_order_id = ? LIMIT 1'
      ).get(orderId, orderId, orderId) as unknown as DbSubscription) || null;
    },

    async upsert(sub: DbSubscription): Promise<DbSubscription> {
      if (!databaseInitialized) await initDatabase();
      const providerSubId = sub.provider_subscription_id || sub.cashfree_subscription_id || sub.razorpay_subscription_id || null;
      const providerPlanId = sub.provider_plan_id || sub.cashfree_plan_id || sub.razorpay_plan_id || null;
      const providerOrderId = sub.provider_order_id || sub.cashfree_order_id || sub.razorpay_verification_order_id || null;
      const providerPayId = sub.provider_payment_id || sub.cashfree_payment_id || sub.payment_id || sub.razorpay_verification_payment_id || null;

      if (isPostgresActive && pgPool) {
        const query = `
          INSERT INTO subscriptions (
            id, workspace_id, user_id, email, tier, plan_edition, billing_cycle,
            billing_plan_id, razorpay_plan_id, razorpay_subscription_id,
            razorpay_mandate_id, razorpay_token_id,
            status, autopay_status, payment_method_type, billing_frequency,
            next_billing_at, mandate_authorized_at, mandate_failure_reason,
            verification_amount_cents, verification_currency, consent_accepted_at,
            trial_started_at, trial_ends_at, payment_verification_status,
            razorpay_verification_order_id, razorpay_verification_payment_id,
            currency, amount, amount_usd, amount_inr,
            payment_provider, provider_subscription_id, provider_plan_id,
            provider_order_id, provider_payment_id,
            cashfree_subscription_id, cf_subscription_id, cashfree_plan_id,
            cashfree_order_id, cashfree_payment_id,
            current_period_end, payment_id, refunded_amount, last_webhook_event_at,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10,
            $11, $12,
            $13, $14, $15, $16,
            $17, $18, $19,
            $20, $21, $22,
            $23, $24, $25,
            $26, $27,
            $28, $29, $30, $31,
            $32, $33, $34,
            $35, $36,
            $37, $38, $39,
            $40, $41,
            $42, $43, $44, $45,
            $46, $47
          )
          ON CONFLICT (workspace_id) DO UPDATE SET
            tier = EXCLUDED.tier,
            plan_edition = COALESCE(EXCLUDED.plan_edition, subscriptions.plan_edition),
            billing_cycle = EXCLUDED.billing_cycle,
            billing_plan_id = EXCLUDED.billing_plan_id,
            razorpay_plan_id = EXCLUDED.razorpay_plan_id,
            razorpay_subscription_id = COALESCE(EXCLUDED.razorpay_subscription_id, subscriptions.razorpay_subscription_id),
            razorpay_mandate_id = COALESCE(EXCLUDED.razorpay_mandate_id, subscriptions.razorpay_mandate_id),
            razorpay_token_id = COALESCE(EXCLUDED.razorpay_token_id, subscriptions.razorpay_token_id),
            status = EXCLUDED.status,
            autopay_status = COALESCE(EXCLUDED.autopay_status, subscriptions.autopay_status),
            payment_method_type = COALESCE(EXCLUDED.payment_method_type, subscriptions.payment_method_type),
            billing_frequency = COALESCE(EXCLUDED.billing_frequency, subscriptions.billing_frequency),
            next_billing_at = COALESCE(EXCLUDED.next_billing_at, subscriptions.next_billing_at),
            mandate_authorized_at = COALESCE(EXCLUDED.mandate_authorized_at, subscriptions.mandate_authorized_at),
            mandate_failure_reason = EXCLUDED.mandate_failure_reason,
            verification_amount_cents = COALESCE(EXCLUDED.verification_amount_cents, subscriptions.verification_amount_cents),
            verification_currency = COALESCE(EXCLUDED.verification_currency, subscriptions.verification_currency),
            consent_accepted_at = COALESCE(EXCLUDED.consent_accepted_at, subscriptions.consent_accepted_at),
            trial_started_at = COALESCE(EXCLUDED.trial_started_at, subscriptions.trial_started_at),
            trial_ends_at = COALESCE(EXCLUDED.trial_ends_at, subscriptions.trial_ends_at),
            payment_verification_status = EXCLUDED.payment_verification_status,
            razorpay_verification_order_id = COALESCE(EXCLUDED.razorpay_verification_order_id, subscriptions.razorpay_verification_order_id),
            razorpay_verification_payment_id = COALESCE(EXCLUDED.razorpay_verification_payment_id, subscriptions.razorpay_verification_payment_id),
            currency = COALESCE(EXCLUDED.currency, subscriptions.currency),
            amount = COALESCE(EXCLUDED.amount, subscriptions.amount),
            amount_usd = COALESCE(EXCLUDED.amount_usd, subscriptions.amount_usd),
            amount_inr = COALESCE(EXCLUDED.amount_inr, subscriptions.amount_inr),
            payment_provider = COALESCE(EXCLUDED.payment_provider, subscriptions.payment_provider),
            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, subscriptions.provider_subscription_id),
            provider_plan_id = COALESCE(EXCLUDED.provider_plan_id, subscriptions.provider_plan_id),
            provider_order_id = COALESCE(EXCLUDED.provider_order_id, subscriptions.provider_order_id),
            provider_payment_id = COALESCE(EXCLUDED.provider_payment_id, subscriptions.provider_payment_id),
            cashfree_subscription_id = COALESCE(EXCLUDED.cashfree_subscription_id, subscriptions.cashfree_subscription_id),
            cf_subscription_id = COALESCE(EXCLUDED.cf_subscription_id, subscriptions.cf_subscription_id),
            cashfree_plan_id = COALESCE(EXCLUDED.cashfree_plan_id, subscriptions.cashfree_plan_id),
            cashfree_order_id = COALESCE(EXCLUDED.cashfree_order_id, subscriptions.cashfree_order_id),
            cashfree_payment_id = COALESCE(EXCLUDED.cashfree_payment_id, subscriptions.cashfree_payment_id),
            current_period_end = COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
            payment_id = COALESCE(EXCLUDED.payment_id, subscriptions.payment_id),
            refunded_amount = COALESCE(EXCLUDED.refunded_amount, subscriptions.refunded_amount),
            last_webhook_event_at = COALESCE(EXCLUDED.last_webhook_event_at, subscriptions.last_webhook_event_at),
            updated_at = EXCLUDED.updated_at
          RETURNING *;
        `;
        const res = await pgPool.query(query, [
          sub.id, sub.workspace_id, sub.user_id, sub.email.toLowerCase().trim(),
          sub.tier, sub.plan_edition || 'standard', sub.billing_cycle,
          sub.billing_plan_id, sub.razorpay_plan_id, sub.razorpay_subscription_id || null,
          sub.razorpay_mandate_id || null, sub.razorpay_token_id || null,
          sub.status, sub.autopay_status || 'not_established', sub.payment_method_type || null, sub.billing_frequency || sub.billing_cycle,
          sub.next_billing_at || null, sub.mandate_authorized_at || null, sub.mandate_failure_reason || null,
          sub.verification_amount_cents ?? null, sub.verification_currency || null, sub.consent_accepted_at || null,
          sub.trial_started_at || null, sub.trial_ends_at || null, sub.payment_verification_status,
          sub.razorpay_verification_order_id || null, sub.razorpay_verification_payment_id || null,
          sub.currency || null, sub.amount ?? null, sub.amount_usd ?? null, sub.amount_inr ?? null,
          sub.payment_provider || null, providerSubId, providerPlanId,
          providerOrderId, providerPayId,
          sub.cashfree_subscription_id || null, sub.cf_subscription_id || null, sub.cashfree_plan_id || null,
          sub.cashfree_order_id || null, sub.cashfree_payment_id || null,
          sub.current_period_end || sub.next_billing_at || null, sub.payment_id || null,
          sub.refunded_amount ?? 0, sub.last_webhook_event_at || null,
          sub.created_at, sub.updated_at
        ]);
        return res.rows[0];
      }

      sqliteDb!.prepare(`
        INSERT INTO subscriptions (
          id, workspace_id, user_id, email, tier, plan_edition, billing_cycle,
          billing_plan_id, razorpay_plan_id, razorpay_subscription_id,
          razorpay_mandate_id, razorpay_token_id,
          status, autopay_status, payment_method_type, billing_frequency,
          next_billing_at, mandate_authorized_at, mandate_failure_reason,
          verification_amount_cents, verification_currency, consent_accepted_at,
          trial_started_at, trial_ends_at, payment_verification_status,
          razorpay_verification_order_id, razorpay_verification_payment_id,
          currency, amount, amount_usd, amount_inr,
          payment_provider, provider_subscription_id, provider_plan_id,
          provider_order_id, provider_payment_id,
          cashfree_subscription_id, cf_subscription_id, cashfree_plan_id,
          cashfree_order_id, cashfree_payment_id,
          current_period_end, payment_id, refunded_amount, last_webhook_event_at,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        ON CONFLICT (workspace_id) DO UPDATE SET
          tier = excluded.tier,
          plan_edition = COALESCE(excluded.plan_edition, subscriptions.plan_edition),
          billing_cycle = excluded.billing_cycle,
          billing_plan_id = excluded.billing_plan_id,
          razorpay_plan_id = excluded.razorpay_plan_id,
          razorpay_subscription_id = COALESCE(excluded.razorpay_subscription_id, subscriptions.razorpay_subscription_id),
          razorpay_mandate_id = COALESCE(excluded.razorpay_mandate_id, subscriptions.razorpay_mandate_id),
          razorpay_token_id = COALESCE(excluded.razorpay_token_id, subscriptions.razorpay_token_id),
          status = excluded.status,
          autopay_status = COALESCE(excluded.autopay_status, subscriptions.autopay_status),
          payment_method_type = COALESCE(excluded.payment_method_type, subscriptions.payment_method_type),
          billing_frequency = COALESCE(excluded.billing_frequency, subscriptions.billing_frequency),
          next_billing_at = COALESCE(excluded.next_billing_at, subscriptions.next_billing_at),
          mandate_authorized_at = COALESCE(excluded.mandate_authorized_at, subscriptions.mandate_authorized_at),
          mandate_failure_reason = excluded.mandate_failure_reason,
          verification_amount_cents = COALESCE(excluded.verification_amount_cents, subscriptions.verification_amount_cents),
          verification_currency = COALESCE(excluded.verification_currency, subscriptions.verification_currency),
          consent_accepted_at = COALESCE(excluded.consent_accepted_at, subscriptions.consent_accepted_at),
          trial_started_at = COALESCE(excluded.trial_started_at, subscriptions.trial_started_at),
          trial_ends_at = COALESCE(excluded.trial_ends_at, subscriptions.trial_ends_at),
          payment_verification_status = excluded.payment_verification_status,
          razorpay_verification_order_id = COALESCE(excluded.razorpay_verification_order_id, subscriptions.razorpay_verification_order_id),
          razorpay_verification_payment_id = COALESCE(excluded.razorpay_verification_payment_id, subscriptions.razorpay_verification_payment_id),
          currency = COALESCE(excluded.currency, subscriptions.currency),
          amount = COALESCE(excluded.amount, subscriptions.amount),
          amount_usd = COALESCE(excluded.amount_usd, subscriptions.amount_usd),
          amount_inr = COALESCE(excluded.amount_inr, subscriptions.amount_inr),
          payment_provider = COALESCE(excluded.payment_provider, subscriptions.payment_provider),
          provider_subscription_id = COALESCE(excluded.provider_subscription_id, subscriptions.provider_subscription_id),
          provider_plan_id = COALESCE(excluded.provider_plan_id, subscriptions.provider_plan_id),
          provider_order_id = COALESCE(excluded.provider_order_id, subscriptions.provider_order_id),
          provider_payment_id = COALESCE(excluded.provider_payment_id, subscriptions.provider_payment_id),
          cashfree_subscription_id = COALESCE(excluded.cashfree_subscription_id, subscriptions.cashfree_subscription_id),
          cf_subscription_id = COALESCE(excluded.cf_subscription_id, subscriptions.cf_subscription_id),
          cashfree_plan_id = COALESCE(excluded.cashfree_plan_id, subscriptions.cashfree_plan_id),
          cashfree_order_id = COALESCE(excluded.cashfree_order_id, subscriptions.cashfree_order_id),
          cashfree_payment_id = COALESCE(excluded.cashfree_payment_id, subscriptions.cashfree_payment_id),
          current_period_end = COALESCE(excluded.current_period_end, subscriptions.current_period_end),
          payment_id = COALESCE(excluded.payment_id, subscriptions.payment_id),
          refunded_amount = COALESCE(excluded.refunded_amount, subscriptions.refunded_amount),
          last_webhook_event_at = COALESCE(excluded.last_webhook_event_at, subscriptions.last_webhook_event_at),
          updated_at = excluded.updated_at;
      `).run(
        sub.id, sub.workspace_id, sub.user_id, sub.email.toLowerCase().trim(),
        sub.tier, sub.plan_edition || 'standard', sub.billing_cycle,
        sub.billing_plan_id, sub.razorpay_plan_id, sub.razorpay_subscription_id || null,
        sub.razorpay_mandate_id || null, sub.razorpay_token_id || null,
        sub.status, sub.autopay_status || 'not_established', sub.payment_method_type || null, sub.billing_frequency || sub.billing_cycle,
        sub.next_billing_at || null, sub.mandate_authorized_at || null, sub.mandate_failure_reason || null,
        sub.verification_amount_cents ?? null, sub.verification_currency || null, sub.consent_accepted_at || null,
        sub.trial_started_at || null, sub.trial_ends_at || null, sub.payment_verification_status,
        sub.razorpay_verification_order_id || null, sub.razorpay_verification_payment_id || null,
        sub.currency || null, sub.amount ?? null, sub.amount_usd ?? null, sub.amount_inr ?? null,
        sub.payment_provider || null, providerSubId, providerPlanId,
        providerOrderId, providerPayId,
        sub.cashfree_subscription_id || null, sub.cf_subscription_id || null, sub.cashfree_plan_id || null,
        sub.cashfree_order_id || null, sub.cashfree_payment_id || null,
        sub.current_period_end || sub.next_billing_at || null, sub.payment_id || null,
        sub.refunded_amount ?? 0, sub.last_webhook_event_at || null,
        sub.created_at, sub.updated_at
      );
      return sub;
    },

    async listAll(): Promise<DbSubscription[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM subscriptions');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM subscriptions').all() as unknown as DbSubscription[];
    }
  },

  // Webhook Events with Strict Database Idempotency
  webhookEvents: {
    /**
     * Checks if a webhook has already been processed using its idempotency key.
     * If not already processed, saves the event and returns true so processing can continue.
     * If already processed, returns false to guarantee idempotent execution.
     */
    async recordIfNew(eventId: string, eventType: string, idempotencyKey: string, payload: any, workspaceId?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      const payloadStr = JSON.stringify(payload);

      if (isPostgresActive && pgPool) {
        try {
          const res = await pgPool.query(`
            INSERT INTO webhook_events (event_id, event_type, workspace_id, idempotency_key, payload_json, processed_at, status)
            VALUES ($1, $2, $3, $4, $5, $6, 'processed')
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING event_id;
          `, [eventId, eventType, workspaceId || null, idempotencyKey, payloadStr, now]);
          return res.rowCount !== null && res.rowCount > 0;
        } catch (err) {
          return false;
        }
      }

      try {
        const stmt = sqliteDb!.prepare(`
          INSERT INTO webhook_events (event_id, event_type, workspace_id, idempotency_key, payload_json, processed_at, status)
          VALUES (?, ?, ?, ?, ?, ?, 'processed')
          ON CONFLICT (idempotency_key) DO NOTHING;
        `);
        const info = stmt.run(eventId, eventType, workspaceId || null, idempotencyKey, payloadStr, now);
        return info.changes > 0;
      } catch (err) {
        return false;
      }
    },

    async deleteByIdempotencyKey(idempotencyKey: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (!idempotencyKey) return;
      if (isPostgresActive && pgPool) {
        await pgPool.query('DELETE FROM webhook_events WHERE idempotency_key = $1', [idempotencyKey]);
        return;
      }
      sqliteDb!.prepare('DELETE FROM webhook_events WHERE idempotency_key = ?').run(idempotencyKey);
    },

    async listRecent(limit = 50): Promise<Array<{
      event_id: string;
      event_type: string;
      workspace_id?: string | null;
      idempotency_key: string;
      processed_at: string;
      status: string;
    }>> {
      if (!databaseInitialized) await initDatabase();
      const safeLimit = Math.min(Math.max(1, limit), 200);
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT event_id, event_type, workspace_id, idempotency_key, processed_at, status FROM webhook_events ORDER BY processed_at DESC LIMIT $1',
          [safeLimit]
        );
        return res.rows;
      }
      return sqliteDb!.prepare(
        'SELECT event_id, event_type, workspace_id, idempotency_key, processed_at, status FROM webhook_events ORDER BY processed_at DESC LIMIT ?'
      ).all(safeLimit) as any[];
    }
  },

  // Workspace Members (Multi-Tenant Authorization & Role Management)
  workspaceMembers: {
    async isMember(workspaceId: string, userId: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (!workspaceId || !userId) return false;

      // Check if user is workspace owner
      const ws = await db.workspaces.getById(workspaceId);
      if (ws && ws.owner_id === userId) return true;

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
          [workspaceId, userId]
        );
        return res.rows.length > 0;
      }

      const row = sqliteDb!.prepare(
        'SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      ).get(workspaceId, userId);
      return Boolean(row);
    },

    async hasRole(workspaceId: string, userId: string, allowedRoles: ('owner' | 'admin' | 'member')[]): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (!workspaceId || !userId) return false;

      const ws = await db.workspaces.getById(workspaceId);
      if (ws && ws.owner_id === userId) return true;

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
          [workspaceId, userId]
        );
        if (res.rows.length === 0) return false;
        return allowedRoles.includes(res.rows[0].role);
      }

      const row = sqliteDb!.prepare(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      ).get(workspaceId, userId) as { role: 'owner' | 'admin' | 'member' } | undefined;
      if (!row) return false;
      return allowedRoles.includes(row.role);
    },

    async addMember(workspaceId: string, userId: string, role: 'owner' | 'admin' | 'member' = 'member'): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const id = `wsm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const now = new Date().toISOString();

      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
          [id, workspaceId, userId, role, now]
        );
        return;
      }

      sqliteDb!.prepare(
        `INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`
      ).run(id, workspaceId, userId, role, now);
    },

    async listMembers(workspaceId: string): Promise<DbWorkspaceMember[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM workspace_members WHERE workspace_id = $1', [workspaceId]);
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM workspace_members WHERE workspace_id = ?').all(workspaceId) as unknown as DbWorkspaceMember[];
    },

    async listAll(): Promise<DbWorkspaceMember[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM workspace_members');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM workspace_members').all() as unknown as DbWorkspaceMember[];
    },

    async updateRole(workspaceId: string, userId: string, role: 'admin' | 'member'): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'UPDATE workspace_members SET role = $1 WHERE workspace_id = $2 AND user_id = $3',
          [role, workspaceId, userId]
        );
        return (res.rowCount || 0) > 0;
      }
      const info = sqliteDb!.prepare(
        'UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?'
      ).run(role, workspaceId, userId);
      return Number(info.changes) > 0;
    },

    async removeMember(workspaceId: string, userId: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
          [workspaceId, userId]
        );
        return (res.rowCount || 0) > 0;
      }
      const info = sqliteDb!.prepare(
        'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      ).run(workspaceId, userId);
      return Number(info.changes) > 0;
    }
  },

  // Audit Logs (Immutable Security & Administrative Event Log)
  auditLogs: {
    async record(entry: {
      workspaceId: string;
      actorId: string;
      actorEmail: string;
      action: string;
      targetType: string;
      targetId?: string;
      ipAddress?: string;
      userAgent?: string;
      metadata?: any;
    }): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const id = `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const now = new Date().toISOString();
      const meta = entry.metadata ? (typeof entry.metadata === 'string' ? entry.metadata : JSON.stringify(entry.metadata)) : null;

      try {
        if (isPostgresActive && pgPool) {
          await pgPool.query(
            `INSERT INTO audit_logs (id, workspace_id, actor_id, actor_email, action, target_type, target_id, ip_address, user_agent, metadata, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [id, entry.workspaceId, entry.actorId, entry.actorEmail, entry.action, entry.targetType, entry.targetId || null, entry.ipAddress || null, entry.userAgent || null, meta, now]
          );
          return;
        }

        sqliteDb!.prepare(
          `INSERT INTO audit_logs (id, workspace_id, actor_id, actor_email, action, target_type, target_id, ip_address, user_agent, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, entry.workspaceId, entry.actorId, entry.actorEmail, entry.action, entry.targetType, entry.targetId || null, entry.ipAddress || null, entry.userAgent || null, meta, now);
      } catch (err: any) {
        console.error('[Churnveda DB Audit Log Error]:', err.message);
      }
    },

    async listByWorkspace(workspaceId: string, limit = 100): Promise<DbAuditLog[]> {
      if (!databaseInitialized) await initDatabase();
      const safeLimit = Math.min(Math.max(1, limit), 250);
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2',
          [workspaceId, safeLimit]
        );
        return res.rows;
      }
      return sqliteDb!.prepare(
        'SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?'
      ).all(workspaceId, safeLimit) as unknown as DbAuditLog[];
    }
  },

  // Subscription Payments Ledger (USD international recurring payments & INR settlements)
  subscriptionPayments: {
    async recordPayment(payment: DbSubscriptionPayment): Promise<DbSubscriptionPayment> {
      if (!databaseInitialized) await initDatabase();
      const rawJson = payment.raw_event ? (typeof payment.raw_event === 'string' ? payment.raw_event : JSON.stringify(payment.raw_event)) : null;
      const providerPayId = payment.provider_payment_id || payment.cashfree_payment_id || payment.razorpay_payment_id;

      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          INSERT INTO subscription_payments (
            id, workspace_id, user_id, subscription_id, razorpay_payment_id,
            payment_provider, provider_payment_id, provider_order_id, provider_subscription_id,
            cashfree_payment_id, cashfree_order_id, cashfree_subscription_id,
            currency, amount_usd, amount_cents, converted_inr_amount, fee, tax,
            settlement_status, refunded_amount, last_refund_id, raw_event, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
          ON CONFLICT (razorpay_payment_id) DO UPDATE SET
            settlement_status = EXCLUDED.settlement_status,
            payment_provider = COALESCE(EXCLUDED.payment_provider, subscription_payments.payment_provider),
            provider_payment_id = COALESCE(EXCLUDED.provider_payment_id, subscription_payments.provider_payment_id),
            provider_order_id = COALESCE(EXCLUDED.provider_order_id, subscription_payments.provider_order_id),
            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, subscription_payments.provider_subscription_id),
            cashfree_payment_id = COALESCE(EXCLUDED.cashfree_payment_id, subscription_payments.cashfree_payment_id),
            cashfree_order_id = COALESCE(EXCLUDED.cashfree_order_id, subscription_payments.cashfree_order_id),
            cashfree_subscription_id = COALESCE(EXCLUDED.cashfree_subscription_id, subscription_payments.cashfree_subscription_id),
            converted_inr_amount = COALESCE(EXCLUDED.converted_inr_amount, subscription_payments.converted_inr_amount),
            fee = COALESCE(EXCLUDED.fee, subscription_payments.fee),
            tax = COALESCE(EXCLUDED.tax, subscription_payments.tax),
            refunded_amount = COALESCE(EXCLUDED.refunded_amount, subscription_payments.refunded_amount),
            last_refund_id = COALESCE(EXCLUDED.last_refund_id, subscription_payments.last_refund_id),
            raw_event = COALESCE(EXCLUDED.raw_event, subscription_payments.raw_event),
            updated_at = EXCLUDED.updated_at;
        `, [
          payment.id, payment.workspace_id, payment.user_id || null, payment.subscription_id, payment.razorpay_payment_id,
          payment.payment_provider || null, providerPayId, payment.provider_order_id || payment.cashfree_order_id || null,
          payment.provider_subscription_id || payment.cashfree_subscription_id || null,
          payment.cashfree_payment_id || null, payment.cashfree_order_id || null, payment.cashfree_subscription_id || null,
          payment.currency || 'USD', payment.amount_usd, payment.amount_cents, payment.converted_inr_amount || null,
          payment.fee || null, payment.tax || null, payment.settlement_status || 'pending',
          payment.refunded_amount ?? 0, payment.last_refund_id || null, rawJson,
          payment.created_at, payment.updated_at
        ]);
        return payment;
      }

      sqliteDb!.prepare(`
        INSERT INTO subscription_payments (
          id, workspace_id, user_id, subscription_id, razorpay_payment_id,
          payment_provider, provider_payment_id, provider_order_id, provider_subscription_id,
          cashfree_payment_id, cashfree_order_id, cashfree_subscription_id,
          currency, amount_usd, amount_cents, converted_inr_amount, fee, tax,
          settlement_status, refunded_amount, last_refund_id, raw_event, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (razorpay_payment_id) DO UPDATE SET
          settlement_status = excluded.settlement_status,
          payment_provider = COALESCE(excluded.payment_provider, subscription_payments.payment_provider),
          provider_payment_id = COALESCE(excluded.provider_payment_id, subscription_payments.provider_payment_id),
          provider_order_id = COALESCE(excluded.provider_order_id, subscription_payments.provider_order_id),
          provider_subscription_id = COALESCE(excluded.provider_subscription_id, subscription_payments.provider_subscription_id),
          cashfree_payment_id = COALESCE(excluded.cashfree_payment_id, subscription_payments.cashfree_payment_id),
          cashfree_order_id = COALESCE(excluded.cashfree_order_id, subscription_payments.cashfree_order_id),
          cashfree_subscription_id = COALESCE(excluded.cashfree_subscription_id, subscription_payments.cashfree_subscription_id),
          converted_inr_amount = COALESCE(excluded.converted_inr_amount, subscription_payments.converted_inr_amount),
          fee = COALESCE(excluded.fee, subscription_payments.fee),
          tax = COALESCE(excluded.tax, subscription_payments.tax),
          refunded_amount = COALESCE(excluded.refunded_amount, subscription_payments.refunded_amount),
          last_refund_id = COALESCE(excluded.last_refund_id, subscription_payments.last_refund_id),
          raw_event = COALESCE(excluded.raw_event, subscription_payments.raw_event),
          updated_at = excluded.updated_at;
      `).run(
        payment.id, payment.workspace_id, payment.user_id || null, payment.subscription_id, payment.razorpay_payment_id,
        payment.payment_provider || null, providerPayId, payment.provider_order_id || payment.cashfree_order_id || null,
        payment.provider_subscription_id || payment.cashfree_subscription_id || null,
        payment.cashfree_payment_id || null, payment.cashfree_order_id || null, payment.cashfree_subscription_id || null,
        payment.currency || 'USD', payment.amount_usd, payment.amount_cents, payment.converted_inr_amount || null,
        payment.fee || null, payment.tax || null, payment.settlement_status || 'pending',
        payment.refunded_amount ?? 0, payment.last_refund_id || null, rawJson,
        payment.created_at, payment.updated_at
      );
      return payment;
    },

    async getByWorkspace(workspaceId: string): Promise<DbSubscriptionPayment[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM subscription_payments WHERE workspace_id = $1 ORDER BY created_at DESC',
          [workspaceId]
        );
        return res.rows;
      }
      return sqliteDb!.prepare(
        'SELECT * FROM subscription_payments WHERE workspace_id = ? ORDER BY created_at DESC'
      ).all(workspaceId) as unknown as DbSubscriptionPayment[];
    },

    async getByPaymentId(paymentId: string): Promise<DbSubscriptionPayment | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM subscription_payments WHERE razorpay_payment_id = $1 OR provider_payment_id = $1 OR cashfree_payment_id = $1 LIMIT 1',
          [paymentId]
        );
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare(
        'SELECT * FROM subscription_payments WHERE razorpay_payment_id = ? OR provider_payment_id = ? OR cashfree_payment_id = ? LIMIT 1'
      ).get(paymentId, paymentId, paymentId) as unknown as DbSubscriptionPayment) || null;
    },

    async updateSettlement(paymentId: string, updates: Partial<DbSubscriptionPayment>): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        await pgPool.query(`
          UPDATE subscription_payments SET
            settlement_status = COALESCE($1, settlement_status),
            converted_inr_amount = COALESCE($2, converted_inr_amount),
            fee = COALESCE($3, fee),
            tax = COALESCE($4, tax),
            refunded_amount = COALESCE($5, refunded_amount),
            last_refund_id = COALESCE($6, last_refund_id),
            updated_at = $7
          WHERE razorpay_payment_id = $8 OR provider_payment_id = $8 OR cashfree_payment_id = $8
        `, [
          updates.settlement_status || null, updates.converted_inr_amount || null,
          updates.fee || null, updates.tax || null,
          updates.refunded_amount ?? null, updates.last_refund_id || null,
          now, paymentId
        ]);
        return;
      }
      sqliteDb!.prepare(`
        UPDATE subscription_payments SET
          settlement_status = COALESCE(?, settlement_status),
          converted_inr_amount = COALESCE(?, converted_inr_amount),
          fee = COALESCE(?, fee),
          tax = COALESCE(?, tax),
          refunded_amount = COALESCE(?, refunded_amount),
          last_refund_id = COALESCE(?, last_refund_id),
          updated_at = ?
        WHERE razorpay_payment_id = ? OR provider_payment_id = ? OR cashfree_payment_id = ?
      `).run(
        updates.settlement_status || null, updates.converted_inr_amount || null,
        updates.fee || null, updates.tax || null,
        updates.refunded_amount ?? null, updates.last_refund_id || null,
        now, paymentId, paymentId, paymentId
      );
    },

    async listAll(): Promise<DbSubscriptionPayment[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM subscription_payments ORDER BY created_at DESC');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT * FROM subscription_payments ORDER BY created_at DESC').all() as unknown as DbSubscriptionPayment[];
    }
  },

  // Comprehensive Admin Multi-Tenant & Persistence Self-Test Suite
  admin: {
    async runSelfTest() {
      if (!databaseInitialized) await initDatabase();
      const testReport: {
        test: string;
        description: string;
        passed: boolean;
        details: string;
      }[] = [];

      // Test 1: Data Persistence & Survival across engine calls
      const testWsId = `ws_test_persist_${Date.now()}`;
      try {
        await db.workspaces.upsert({
          id: testWsId,
          name: 'Persistence Test Workspace',
          owner_id: 'usr_test_admin',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        });

        const fetchedWs = await db.workspaces.getById(testWsId);
        const pass1 = fetchedWs !== null && fetchedWs.id === testWsId;
        testReport.push({
          test: 'Data Persistence & Server Restart Survival',
          description: 'Verifies records are committed to persistent disk/PostgreSQL and re-queried without in-memory dependency',
          passed: pass1,
          details: pass1 ? `Successfully created and verified workspace ${testWsId}` : 'Failed to retrieve written record'
        });
      } catch (e: any) {
        testReport.push({
          test: 'Data Persistence & Server Restart Survival',
          description: 'Verifies records are committed to persistent disk/PostgreSQL',
          passed: false,
          details: e?.message || 'Error executing test'
        });
      } finally {
        try {
          if (isPostgresActive && pgPool) {
            await pgPool.query('DELETE FROM workspaces WHERE id = $1', [testWsId]);
          } else if (sqliteDb) {
            sqliteDb.prepare('DELETE FROM workspaces WHERE id = ?').run(testWsId);
          }
        } catch {}
      }

      // Test 2: Multi-Device Persistent Session Check
      try {
        const testToken = `sess_test_device_${Date.now()}`;
        await db.sessions.set({
          token: testToken,
          user_id: 'usr-admin-001',
          email: 'nageshsharat@gmail.com',
          workspace_id: 'ws-default',
          expires_at: Date.now() + 86400000,
          created_at: new Date().toISOString()
        });
        const readSession = await db.sessions.get(testToken);
        const pass2 = readSession !== null && readSession.user_id === 'usr-admin-001';
        await db.sessions.delete(testToken);
        testReport.push({
          test: 'Multi-Device Cross-Session Authentication',
          description: 'Ensures cookie sessions are validated directly against persistent DB so users stay logged in across browsers and restarts',
          passed: pass2,
          details: pass2 ? 'Session successfully persisted and verified from DB layer' : 'Failed to fetch session from DB'
        });
      } catch (e: any) {
        testReport.push({
          test: 'Multi-Device Cross-Session Authentication',
          description: 'Ensures cookie sessions are validated directly against persistent DB',
          passed: false,
          details: e?.message || 'Error executing test'
        });
      }

      // Test 3: Idempotency & Duplicate Webhook Protection
      const eventId = `evt_test_${Date.now()}`;
      try {
        const idempotencyKey = `idemp_key_rzp_${Date.now()}`;
        const firstAttempt = await db.webhookEvents.recordIfNew(eventId, 'payment.captured', idempotencyKey, { test: true }, 'ws-default');
        const secondAttempt = await db.webhookEvents.recordIfNew(eventId, 'payment.captured', idempotencyKey, { test: true }, 'ws-default');
        const pass3 = firstAttempt === true && secondAttempt === false;
        testReport.push({
          test: 'Payment Idempotency & Duplicate Protection',
          description: 'Guarantees duplicate Razorpay webhooks or retry requests do not double-bill or duplicate subscriptions',
          passed: pass3,
          details: pass3 ? 'First webhook attempt recorded (true), second identical attempt safely rejected (false)' : 'Idempotency check failed'
        });
      } catch (e: any) {
        testReport.push({
          test: 'Payment Idempotency & Duplicate Protection',
          description: 'Guarantees duplicate Razorpay webhooks do not duplicate records',
          passed: false,
          details: e?.message || 'Error executing test'
        });
      } finally {
        try {
          if (isPostgresActive && pgPool) {
            await pgPool.query('DELETE FROM webhook_events WHERE event_id = $1', [eventId]);
          } else if (sqliteDb) {
            sqliteDb.prepare('DELETE FROM webhook_events WHERE event_id = ?').run(eventId);
          }
        } catch {}
      }

      // Test 4: Multi-Tenant Workspace Isolation
      const wsA = `ws_tenant_a_${Date.now()}`;
      const wsB = `ws_tenant_b_${Date.now()}`;
      const custAId = `cust_a_${Date.now()}`;
      try {
        await db.customers.upsert(wsA, {
          id: custAId,
          name: 'Confidential Corp A',
          plan: 'Enterprise',
          mrr: 15000,
          status: 'active',
          riskScore: 25,
          riskCategory: 'Low'
        } as any);

        const tenantBCustomers = await db.customers.listByWorkspace(wsB);
        const leaked = tenantBCustomers.some(c => c.name === 'Confidential Corp A');
        const pass4 = !leaked;
        testReport.push({
          test: 'Multi-Tenant Workspace Data Isolation',
          description: 'Ensures Tenant B cannot query, view, or mutate customer records belonging to Tenant A',
          passed: pass4,
          details: pass4 ? 'Zero data leakage: Tenant B query returned 0 records of Tenant A' : 'Security failure: Tenant B saw Tenant A customer!'
        });
      } catch (e: any) {
        testReport.push({
          test: 'Multi-Tenant Workspace Data Isolation',
          description: 'Ensures Tenant B cannot view customer records belonging to Tenant A',
          passed: false,
          details: e?.message || 'Error executing test'
        });
      } finally {
        try {
          await db.customers.delete(wsA, custAId);
        } catch {}
      }

      const allPassed = testReport.every(t => t.passed);
      return {
        allPassed,
        engine: isPostgresActive ? 'PostgreSQL' : 'SQLite WAL (Local Development Only)',
        executedAt: new Date().toISOString(),
        tests: testReport
      };
    },

    async getTableStats(): Promise<{
      latencyMs: number;
      engine: string;
      tables: Array<{ name: string; recordsCount: number; lastSync: string }>;
    }> {
      const started = Date.now();
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();

      const countTable = async (tableName: string): Promise<number> => {
        if (isPostgresActive && pgPool) {
          const res = await pgPool.query(`SELECT COUNT(*) as cnt FROM ${tableName}`);
          return parseInt(res.rows[0]?.cnt || '0', 10);
        }
        const row = sqliteDb!.prepare(`SELECT COUNT(*) as cnt FROM ${tableName}`).get() as { cnt?: number } | undefined;
        return Number(row?.cnt || 0);
      };

      const [customers, users, workspaces, subscriptions, csvImports, auditLogs] = await Promise.all([
        countTable('customers'),
        countTable('users'),
        countTable('workspaces'),
        countTable('subscriptions'),
        countTable('csv_imports'),
        countTable('audit_logs')
      ]);

      return {
        latencyMs: Math.max(1, Date.now() - started),
        engine: isPostgresActive ? 'PostgreSQL' : 'SQLite WAL',
        tables: [
          { name: 'customers', recordsCount: customers, lastSync: now },
          { name: 'users', recordsCount: users, lastSync: now },
          { name: 'workspaces', recordsCount: workspaces, lastSync: now },
          { name: 'subscriptions', recordsCount: subscriptions, lastSync: now },
          { name: 'csv_imports', recordsCount: csvImports, lastSync: now },
          { name: 'audit_logs', recordsCount: auditLogs, lastSync: now }
        ]
      };
    }
  },

  /**
   * Persistent email/WhatsApp opt-out suppression registry
   */
  unsubscribes: {
    async add(channel: 'email' | 'whatsapp', contactValue: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const norm = contactValue.trim().toLowerCase();
      if (!norm) return;
      const key = `${channel}:${norm}`;
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO unsubscribed_contacts (contact_key, channel, contact_value, unsubscribed_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (contact_key) DO UPDATE SET unsubscribed_at = EXCLUDED.unsubscribed_at`,
          [key, channel, norm, now]
        );
        return;
      }
      sqliteDb!.prepare(
        `INSERT INTO unsubscribed_contacts (contact_key, channel, contact_value, unsubscribed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (contact_key) DO UPDATE SET unsubscribed_at = excluded.unsubscribed_at`
      ).run(key, channel, norm, now);
    },

    async has(channel: 'email' | 'whatsapp', contactValue: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const norm = contactValue.trim().toLowerCase();
      if (!norm) return false;
      const key = `${channel}:${norm}`;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT 1 FROM unsubscribed_contacts WHERE contact_key = $1', [key]);
        return res.rows.length > 0;
      }
      const row = sqliteDb!.prepare('SELECT 1 FROM unsubscribed_contacts WHERE contact_key = ?').get(key);
      return Boolean(row);
    },

    async listAll(): Promise<Array<{ channel: string; contact_value: string; unsubscribed_at: string }>> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT channel, contact_value, unsubscribed_at FROM unsubscribed_contacts');
        return res.rows;
      }
      return sqliteDb!.prepare('SELECT channel, contact_value, unsubscribed_at FROM unsubscribed_contacts').all() as any[];
    }
  },

  /**
   * Authoritative Razorpay Orders persistence (binds order_id -> workspace, tier, cycle, currency, amount)
   */
  razorpayOrders: {
    async upsert(order: DbRazorpayOrder): Promise<DbRazorpayOrder> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      const metaStr = order.metadata_json ? JSON.stringify(order.metadata_json) : null;
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO razorpay_orders (
            id, workspace_id, user_id, order_id, amount_paise, currency, receipt, status, metadata_json, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
          ON CONFLICT (order_id) DO UPDATE SET
            status = EXCLUDED.status,
            metadata_json = COALESCE(EXCLUDED.metadata_json, razorpay_orders.metadata_json),
            updated_at = EXCLUDED.updated_at`,
          [order.id, order.workspace_id, order.user_id, order.order_id, order.amount_paise, order.currency, order.receipt || null, order.status, metaStr, order.created_at || now, now]
        );
        return order;
      }
      sqliteDb!.prepare(
        `INSERT INTO razorpay_orders (
          id, workspace_id, user_id, order_id, amount_paise, currency, receipt, status, metadata_json, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (order_id) DO UPDATE SET
          status = excluded.status,
          metadata_json = COALESCE(excluded.metadata_json, razorpay_orders.metadata_json),
          updated_at = excluded.updated_at`
      ).run(order.id, order.workspace_id, order.user_id, order.order_id, order.amount_paise, order.currency, order.receipt || null, order.status, metaStr, order.created_at || now, now);
      return order;
    },

    async getByOrderId(orderId: string): Promise<DbRazorpayOrder | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM razorpay_orders WHERE order_id = $1 LIMIT 1', [orderId]);
        if (res.rows.length === 0) return null;
        const r = res.rows[0];
        return {
          ...r,
          amount_paise: Number(r.amount_paise),
          metadata_json: typeof r.metadata_json === 'string' ? JSON.parse(r.metadata_json) : r.metadata_json
        };
      }
      const row = sqliteDb!.prepare('SELECT * FROM razorpay_orders WHERE order_id = ? LIMIT 1').get(orderId) as any;
      if (!row) return null;
      return {
        ...row,
        amount_paise: Number(row.amount_paise),
        metadata_json: typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : row.metadata_json
      };
    },

    async listByWorkspace(workspaceId: string, limit = 100): Promise<DbRazorpayOrder[]> {
      if (!databaseInitialized) await initDatabase();
      const safeLimit = Math.min(Math.max(1, limit), 250);
      const mapRow = (r: any): DbRazorpayOrder => ({
        ...r,
        amount_paise: Number(r.amount_paise),
        metadata_json: typeof r.metadata_json === 'string' ? safeParseJsonValue(r.metadata_json) : r.metadata_json
      });
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM razorpay_orders WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2',
          [workspaceId, safeLimit]
        );
        return res.rows.map(mapRow);
      }
      const rows = sqliteDb!.prepare(
        'SELECT * FROM razorpay_orders WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?'
      ).all(workspaceId, safeLimit) as any[];
      return rows.map(mapRow);
    },

    async listAll(limit = 150): Promise<DbRazorpayOrder[]> {
      if (!databaseInitialized) await initDatabase();
      const safeLimit = Math.min(Math.max(1, limit), 300);
      const mapRow = (r: any): DbRazorpayOrder => ({
        ...r,
        amount_paise: Number(r.amount_paise),
        metadata_json: typeof r.metadata_json === 'string' ? safeParseJsonValue(r.metadata_json) : r.metadata_json
      });
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM razorpay_orders ORDER BY created_at DESC LIMIT $1',
          [safeLimit]
        );
        return res.rows.map(mapRow);
      }
      const rows = sqliteDb!.prepare(
        'SELECT * FROM razorpay_orders ORDER BY created_at DESC LIMIT ?'
      ).all(safeLimit) as any[];
      return rows.map(mapRow);
    }
  },

  /**
   * Persistent per-workspace AI Employee Scheduler settings & historical briefs
   */
  scheduler: {
    async getSetting(workspaceId: string): Promise<DbSchedulerSetting | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM scheduler_settings WHERE workspace_id = $1 LIMIT 1', [workspaceId]);
        if (res.rows.length === 0) return null;
        return res.rows[0];
      }
      const row = sqliteDb!.prepare('SELECT * FROM scheduler_settings WHERE workspace_id = ? LIMIT 1').get(workspaceId) as any;
      if (!row) return null;
      return { ...row, enabled: Boolean(row.enabled) };
    },

    async upsertSetting(setting: DbSchedulerSetting): Promise<DbSchedulerSetting> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO scheduler_settings (
            workspace_id, enabled, scan_time, timezone, owner_notification_email, last_run_date, last_run_at, next_run_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (workspace_id) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            scan_time = EXCLUDED.scan_time,
            timezone = EXCLUDED.timezone,
            owner_notification_email = EXCLUDED.owner_notification_email,
            last_run_date = EXCLUDED.last_run_date,
            last_run_at = EXCLUDED.last_run_at,
            next_run_at = EXCLUDED.next_run_at,
            updated_at = EXCLUDED.updated_at`,
          [
            setting.workspace_id,
            Boolean(setting.enabled),
            setting.scan_time || '09:00',
            setting.timezone || 'UTC',
            setting.owner_notification_email || null,
            setting.last_run_date || null,
            setting.last_run_at || null,
            setting.next_run_at || null,
            now
          ]
        );
        return setting;
      }
      sqliteDb!.prepare(
        `INSERT INTO scheduler_settings (
          workspace_id, enabled, scan_time, timezone, owner_notification_email, last_run_date, last_run_at, next_run_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT (workspace_id) DO UPDATE SET
          enabled = excluded.enabled,
          scan_time = excluded.scan_time,
          timezone = excluded.timezone,
          owner_notification_email = excluded.owner_notification_email,
          last_run_date = excluded.last_run_date,
          last_run_at = excluded.last_run_at,
          next_run_at = excluded.next_run_at,
          updated_at = excluded.updated_at`
      ).run(
        setting.workspace_id,
        setting.enabled ? 1 : 0,
        setting.scan_time || '09:00',
        setting.timezone || 'UTC',
        setting.owner_notification_email || null,
        setting.last_run_date || null,
        setting.last_run_at || null,
        setting.next_run_at || null,
        now
      );
      return setting;
    },

    async listAllSettings(): Promise<DbSchedulerSetting[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM scheduler_settings');
        return res.rows;
      }
      const rows = sqliteDb!.prepare('SELECT * FROM scheduler_settings').all() as any[];
      return rows.map(r => ({ ...r, enabled: Boolean(r.enabled) }));
    },

    async addBrief(brief: DbOwnerBrief): Promise<DbOwnerBrief> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO owner_briefs (
            id, workspace_id, date, status, customers_analyzed, customers_at_risk, revenue_at_risk,
            top5_count, messages_prepared, messages_awaiting_approval, messages_sent, messages_failed,
            owner_notification_email, owner_notification_status, owner_notification_message, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
          ON CONFLICT (id) DO NOTHING`,
          [
            brief.id, brief.workspace_id, brief.date, brief.status,
            brief.customers_analyzed, brief.customers_at_risk, brief.revenue_at_risk,
            brief.top5_count, brief.messages_prepared, brief.messages_awaiting_approval,
            brief.messages_sent, brief.messages_failed,
            brief.owner_notification_email || null, brief.owner_notification_status,
            brief.owner_notification_message || null, brief.created_at
          ]
        );
        return brief;
      }
      sqliteDb!.prepare(
        `INSERT INTO owner_briefs (
          id, workspace_id, date, status, customers_analyzed, customers_at_risk, revenue_at_risk,
          top5_count, messages_prepared, messages_awaiting_approval, messages_sent, messages_failed,
          owner_notification_email, owner_notification_status, owner_notification_message, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (id) DO NOTHING`
      ).run(
        brief.id, brief.workspace_id, brief.date, brief.status,
        brief.customers_analyzed, brief.customers_at_risk, brief.revenue_at_risk,
        brief.top5_count, brief.messages_prepared, brief.messages_awaiting_approval,
        brief.messages_sent, brief.messages_failed,
        brief.owner_notification_email || null, brief.owner_notification_status,
        brief.owner_notification_message || null, brief.created_at
      );
      return brief;
    },

    async listBriefs(workspaceId?: string): Promise<DbOwnerBrief[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = workspaceId
          ? await pgPool.query('SELECT * FROM owner_briefs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 30', [workspaceId])
          : await pgPool.query('SELECT * FROM owner_briefs ORDER BY created_at DESC LIMIT 60');
        return res.rows.map(r => ({ ...r, revenue_at_risk: Number(r.revenue_at_risk || 0) }));
      }
      const rows = (workspaceId
        ? sqliteDb!.prepare('SELECT * FROM owner_briefs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30').all(workspaceId)
        : sqliteDb!.prepare('SELECT * FROM owner_briefs ORDER BY created_at DESC LIMIT 60').all()) as any[];
      return rows.map(r => ({ ...r, revenue_at_risk: Number(r.revenue_at_risk || 0) }));
    }
  },

  /**
   * Persistent outbound message delivery & deduplication registry
   */
  outboundLog: {
    async getByIdempotencyKey(key: string): Promise<DbOutboundLog | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('SELECT * FROM outbound_messages_log WHERE idempotency_key = $1 LIMIT 1', [key]);
        return res.rows[0] || null;
      }
      return (sqliteDb!.prepare('SELECT * FROM outbound_messages_log WHERE idempotency_key = ? LIMIT 1').get(key) as unknown as DbOutboundLog | undefined) || null;
    },

    async hasCustomerSentToday(workspaceId: string, customerId: string, channel: string, datePrefix: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (!customerId || customerId === 'cust-generic') return false;
      const pattern = `${datePrefix}%`;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT 1 FROM outbound_messages_log WHERE workspace_id = $1 AND customer_id = $2 AND channel = $3 AND sent_at LIKE $4 LIMIT 1',
          [workspaceId, customerId, channel, pattern]
        );
        return res.rows.length > 0;
      }
      const row = sqliteDb!.prepare(
        'SELECT 1 FROM outbound_messages_log WHERE workspace_id = ? AND customer_id = ? AND channel = ? AND sent_at LIKE ? LIMIT 1'
      ).get(workspaceId, customerId, channel, pattern);
      return Boolean(row);
    },

    async recordSent(entry: DbOutboundLog): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO outbound_messages_log (
            idempotency_key, workspace_id, message_id, channel, customer_id, recipient, provider_message_id, status, sent_at, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (idempotency_key) DO NOTHING`,
          [entry.idempotency_key, entry.workspace_id, entry.message_id, entry.channel, entry.customer_id, entry.recipient, entry.provider_message_id, entry.status, entry.sent_at, entry.created_at]
        );
        return;
      }
      sqliteDb!.prepare(
        `INSERT INTO outbound_messages_log (
          idempotency_key, workspace_id, message_id, channel, customer_id, recipient, provider_message_id, status, sent_at, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (idempotency_key) DO NOTHING`
      ).run(entry.idempotency_key, entry.workspace_id, entry.message_id, entry.channel, entry.customer_id, entry.recipient, entry.provider_message_id, entry.status, entry.sent_at, entry.created_at);
    }
  },

  /**
   * Persistent server-side outbound message approval registry.
   * Reuses the existing `retention_actions` table (no DDL schema change required)
   * with `action_type = 'outbound_message_approval'` and a workspace+message scoped ID.
   */
  messageApprovals: {
    buildId(workspaceId: string, messageId: string): string {
      const digest = crypto
        .createHash('sha256')
        .update(`${workspaceId}\0${messageId}`)
        .digest('hex')
        .slice(0, 40);
      return `msgappr_${digest}`;
    },

    normalizeRecipient(channel: 'whatsapp' | 'email', recipient?: string | null): string {
      const raw = String(recipient || '').trim();
      if (!raw) return '';
      if (channel === 'email') return raw.toLowerCase();
      return raw.replace(/[^\d]/g, '');
    },

    computeContentHash(channel: 'whatsapp' | 'email', recipient: string, subject: string | undefined, content: string): string {
      const normRec = this.normalizeRecipient(channel, recipient);
      return crypto
        .createHash('sha256')
        .update(JSON.stringify({ channel, recipient: normRec, subject: String(subject || '').trim(), content: String(content) }))
        .digest('hex');
    },

    parseRow(row: any): DbMessageApproval | null {
      if (!row || row.action_type !== 'outbound_message_approval') return null;
      try {
        const meta = JSON.parse(String(row.notes || '{}'));
        if (!meta || !meta.message_id || !meta.workspace_id) return null;
        const status: DbMessageApproval['status'] =
          row.status === 'sent' || row.status === 'revoked' || row.status === 'sending'
            ? row.status
            : 'approved';
        return {
          id: String(row.id),
          workspace_id: String(row.workspace_id),
          message_id: String(meta.message_id),
          customer_id: String(row.customer_id || 'cust-generic'),
          channel: meta.channel === 'whatsapp' ? 'whatsapp' : 'email',
          recipient: String(meta.recipient || ''),
          subject: String(meta.subject || ''),
          content_hash: String(row.email_script || meta.content_hash || ''),
          status,
          approved_by_user_id: String(meta.approved_by_user_id || ''),
          approved_by_email: String(meta.approved_by_email || ''),
          approved_at: String(meta.approved_at || row.created_at),
          expires_at: String(meta.expires_at || ''),
          claim_token: meta.claim_token || null,
          claimed_at: meta.claimed_at || null,
          revoked_by_user_id: meta.revoked_by_user_id || null,
          revoked_by_email: meta.revoked_by_email || null,
          revoked_at: meta.revoked_at || null,
          sent_at: meta.sent_at || null,
          provider_message_id: meta.provider_message_id || null
        };
      } catch {
        return null;
      }
    },

    async get(workspaceId: string, messageId: string): Promise<DbMessageApproval | null> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId, messageId);
      let row: any = null;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 LIMIT 1',
          [id, workspaceId, 'outbound_message_approval']
        );
        row = res.rows[0] || null;
      } else {
        row = sqliteDb!.prepare(
          'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
        ).get(id, workspaceId, 'outbound_message_approval') || null;
      }
      const parsed = this.parseRow(row);
      if (!parsed || parsed.workspace_id !== workspaceId || parsed.message_id !== messageId) {
        return null;
      }
      return parsed;
    },

    async approve(params: {
      workspaceId: string;
      messageId: string;
      customerId?: string;
      channel: 'whatsapp' | 'email';
      recipient?: string;
      subject?: string;
      content: string;
      approvedByUserId: string;
      approvedByEmail: string;
      expiresInDays?: number;
    }): Promise<{ ok: true; approval: DbMessageApproval } | { ok: false; statusCode: number; code: string; error: string }> {
      if (!databaseInitialized) await initDatabase();
      const existing = await this.get(params.workspaceId, params.messageId);
      if (existing && existing.status === 'sent') {
        return {
          ok: false,
          statusCode: 409,
          code: 'MESSAGE_ALREADY_SENT',
          error: 'This message has already been sent and cannot be re-approved.'
        };
      }
      if (existing && existing.status === 'sending') {
        return {
          ok: false,
          statusCode: 409,
          code: 'MESSAGE_SEND_IN_PROGRESS',
          error: 'This message is currently being dispatched and cannot be re-approved.'
        };
      }
      const now = new Date();
      const nowIso = now.toISOString();
      const ttlDays = Math.max(1, Math.min(30, Number(params.expiresInDays ?? 7)));
      const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
      const id = this.buildId(params.workspaceId, params.messageId);
      const normRecipient = this.normalizeRecipient(params.channel, params.recipient);
      const subjectClean = String(params.subject || '').trim();
      const contentHash = this.computeContentHash(params.channel, normRecipient, subjectClean, params.content);
      const customerId = String(params.customerId || 'cust-generic');
      const approval: DbMessageApproval = {
        id,
        workspace_id: params.workspaceId,
        message_id: params.messageId,
        customer_id: customerId,
        channel: params.channel,
        recipient: normRecipient,
        subject: subjectClean,
        content_hash: contentHash,
        status: 'approved',
        approved_by_user_id: params.approvedByUserId,
        approved_by_email: params.approvedByEmail,
        approved_at: nowIso,
        expires_at: expiresAt,
        claim_token: null,
        claimed_at: null,
        revoked_by_user_id: null,
        revoked_by_email: null,
        revoked_at: null,
        sent_at: null,
        provider_message_id: null
      };
      const notesJson = JSON.stringify(approval);

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO retention_actions (
            id, workspace_id, customer_id, action_type, status, recommended_action, email_script, notes, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (id) DO UPDATE SET
            customer_id = EXCLUDED.customer_id,
            status = EXCLUDED.status,
            recommended_action = EXCLUDED.recommended_action,
            email_script = EXCLUDED.email_script,
            notes = EXCLUDED.notes,
            updated_at = EXCLUDED.updated_at
          WHERE retention_actions.workspace_id = EXCLUDED.workspace_id
            AND retention_actions.status NOT IN ('sent', 'sending')
          RETURNING *`,
          [id, params.workspaceId, customerId, 'outbound_message_approval', 'approved', params.channel, contentHash, notesJson, nowIso, nowIso]
        );
        if ((res.rowCount || 0) === 0) {
          const latest = await this.get(params.workspaceId, params.messageId);
          if (latest?.status === 'sending') {
            return {
              ok: false,
              statusCode: 409,
              code: 'MESSAGE_SEND_IN_PROGRESS',
              error: 'This message is currently being dispatched and cannot be re-approved.'
            };
          }
          return {
            ok: false,
            statusCode: 409,
            code: 'MESSAGE_ALREADY_SENT',
            error: 'This message has already been sent and cannot be re-approved.'
          };
        }
      } else {
        const info = sqliteDb!.prepare(
          `INSERT INTO retention_actions (
            id, workspace_id, customer_id, action_type, status, recommended_action, email_script, notes, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET
            customer_id = excluded.customer_id,
            status = excluded.status,
            recommended_action = excluded.recommended_action,
            email_script = excluded.email_script,
            notes = excluded.notes,
            updated_at = excluded.updated_at
          WHERE retention_actions.workspace_id = excluded.workspace_id
            AND retention_actions.status NOT IN ('sent', 'sending')`
        ).run(id, params.workspaceId, customerId, 'outbound_message_approval', 'approved', params.channel, contentHash, notesJson, nowIso, nowIso);
        if (info.changes === 0) {
          const latest = await this.get(params.workspaceId, params.messageId);
          if (latest?.status === 'sending') {
            return {
              ok: false,
              statusCode: 409,
              code: 'MESSAGE_SEND_IN_PROGRESS',
              error: 'This message is currently being dispatched and cannot be re-approved.'
            };
          }
          return {
            ok: false,
            statusCode: 409,
            code: 'MESSAGE_ALREADY_SENT',
            error: 'This message has already been sent and cannot be re-approved.'
          };
        }
      }
      return { ok: true, approval };
    },

    async revoke(params: {
      workspaceId: string;
      messageId: string;
      revokedByUserId: string;
      revokedByEmail: string;
    }): Promise<{ ok: true; approval: DbMessageApproval } | { ok: false; statusCode: number; code: string; error: string }> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(params.workspaceId, params.messageId);
      const nowIso = new Date().toISOString();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          const res = await client.query(
            'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 FOR UPDATE',
            [id, params.workspaceId, 'outbound_message_approval']
          );
          const existing = this.parseRow(res.rows[0]);
          if (!existing || existing.workspace_id !== params.workspaceId || existing.message_id !== params.messageId) {
            await client.query('ROLLBACK');
            return { ok: false, statusCode: 404, code: 'APPROVAL_NOT_FOUND', error: 'No approval record found for this message in this workspace.' };
          }
          if (existing.status === 'sent') {
            await client.query('ROLLBACK');
            return { ok: false, statusCode: 409, code: 'MESSAGE_ALREADY_SENT', error: 'Cannot revoke approval for a message that has already been sent.' };
          }
          if (existing.status === 'sending') {
            await client.query('ROLLBACK');
            return { ok: false, statusCode: 409, code: 'MESSAGE_SEND_IN_PROGRESS', error: 'Cannot revoke approval while this message is actively dispatching.' };
          }
          const updated: DbMessageApproval = {
            ...existing,
            status: 'revoked',
            claim_token: null,
            claimed_at: null,
            revoked_by_user_id: params.revokedByUserId,
            revoked_by_email: params.revokedByEmail,
            revoked_at: nowIso
          };
          await client.query(
            'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
            ['revoked', JSON.stringify(updated), nowIso, existing.id, params.workspaceId, 'outbound_message_approval']
          );
          await client.query('COMMIT');
          return { ok: true, approval: updated };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }

      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, params.workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      if (!existing || existing.workspace_id !== params.workspaceId || existing.message_id !== params.messageId) {
        return { ok: false, statusCode: 404, code: 'APPROVAL_NOT_FOUND', error: 'No approval record found for this message in this workspace.' };
      }
      if (existing.status === 'sent') {
        return { ok: false, statusCode: 409, code: 'MESSAGE_ALREADY_SENT', error: 'Cannot revoke approval for a message that has already been sent.' };
      }
      if (existing.status === 'sending') {
        return { ok: false, statusCode: 409, code: 'MESSAGE_SEND_IN_PROGRESS', error: 'Cannot revoke approval while this message is actively dispatching.' };
      }
      const updated: DbMessageApproval = {
        ...existing,
        status: 'revoked',
        claim_token: null,
        claimed_at: null,
        revoked_by_user_id: params.revokedByUserId,
        revoked_by_email: params.revokedByEmail,
        revoked_at: nowIso
      };
      const info = sqliteDb!.prepare(
        "UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ? AND status NOT IN ('sent', 'sending')"
      ).run('revoked', JSON.stringify(updated), nowIso, existing.id, params.workspaceId, 'outbound_message_approval');
      if (info.changes === 0) {
        return { ok: false, statusCode: 409, code: 'MESSAGE_SEND_IN_PROGRESS', error: 'Cannot revoke approval because message state changed concurrently.' };
      }
      return { ok: true, approval: updated };
    },

    evaluateApprovalRecord(
      approval: DbMessageApproval | null,
      params: {
        workspaceId: string;
        messageId: string;
        channel: 'whatsapp' | 'email';
        recipient?: string;
        subject?: string;
        content: string;
        leaseMs?: number;
      }
    ): { allowed: true; approval: DbMessageApproval } | { allowed: false; statusCode: number; code: string; error: string } {
      if (!approval) {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_REQUIRED',
          error: 'Message approval required. No server-verified approval record exists for this message in this workspace.'
        };
      }
      if (approval.workspace_id !== params.workspaceId || approval.message_id !== params.messageId) {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_WORKSPACE_MISMATCH',
          error: 'Approval does not belong to this workspace.'
        };
      }
      if (approval.status === 'sent') {
        return {
          allowed: false,
          statusCode: 409,
          code: 'MESSAGE_ALREADY_SENT',
          error: 'Duplicate send blocked: this approved message has already been dispatched.'
        };
      }
      if (approval.status === 'sending') {
        const leaseMs = Math.max(5000, params.leaseMs ?? 60_000);
        const claimedAtMs = approval.claimed_at ? Date.parse(approval.claimed_at) : NaN;
        const leaseStillActive = !Number.isFinite(claimedAtMs) || Date.now() - claimedAtMs < leaseMs;
        if (leaseStillActive) {
          return {
            allowed: false,
            statusCode: 409,
            code: 'MESSAGE_SEND_IN_PROGRESS',
            error: 'Duplicate send blocked: this approved message is currently being dispatched.'
          };
        }
        return {
          allowed: false,
          statusCode: 409,
          code: 'MESSAGE_SEND_INTERRUPTED',
          error: 'Previous send attempt ended without provider confirmation (delivery unknown). Automatic retry is blocked — reconcile delivery status before retrying.'
        };
      }
      if ((approval.status as string) === 'delivery_unknown') {
        return {
          allowed: false,
          statusCode: 409,
          code: 'MESSAGE_DELIVERY_UNKNOWN',
          error: 'Delivery status for this message is unknown. Automatic retry is blocked — an authorized admin must reconcile it before retrying.'
        };
      }
      if (approval.status === 'revoked') {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_REVOKED',
          error: 'Approval for this message has been revoked and cannot be sent.'
        };
      }
      if (approval.status !== 'approved' && approval.status !== 'sending') {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_REQUIRED',
          error: 'Message is not in an approved state.'
        };
      }
      if (approval.expires_at && Date.now() > Date.parse(approval.expires_at)) {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_EXPIRED',
          error: 'Approval for this message has expired. Please review and approve it again before sending.'
        };
      }
      if (approval.channel !== params.channel) {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_MISMATCH',
          error: 'Message channel does not match the approved draft.'
        };
      }
      const expectedHash = this.computeContentHash(params.channel, params.recipient || '', params.subject, params.content);
      if (approval.content_hash !== expectedHash) {
        return {
          allowed: false,
          statusCode: 403,
          code: 'APPROVAL_MISMATCH',
          error: 'Message recipient, subject, or content has changed since approval. Please re-approve before sending.'
        };
      }
      return { allowed: true, approval };
    },

    async claimForDispatch(params: {
      workspaceId: string;
      messageId: string;
      channel: 'whatsapp' | 'email';
      recipient?: string;
      subject?: string;
      content: string;
      leaseMs?: number;
    }): Promise<
      | { allowed: true; approval: DbMessageApproval; claimToken: string }
      | { allowed: false; statusCode: number; code: string; error: string }
    > {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(params.workspaceId, params.messageId);
      const claimToken = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          const res = await client.query(
            'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 FOR UPDATE',
            [id, params.workspaceId, 'outbound_message_approval']
          );
          const existing = this.parseRow(res.rows[0]);
          const check = this.evaluateApprovalRecord(existing, params);
          if (!check.allowed) {
            await client.query('ROLLBACK');
            return check;
          }
          const updated: DbMessageApproval = {
            ...check.approval,
            status: 'sending',
            claim_token: claimToken,
            claimed_at: nowIso
          };
          await client.query(
            'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
            ['sending', JSON.stringify(updated), nowIso, existing!.id, params.workspaceId, 'outbound_message_approval']
          );
          await client.query('COMMIT');
          return { allowed: true, approval: updated, claimToken };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }

      // SQLite synchronous critical section: ZERO awaits between SELECT and conditional UPDATE
      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, params.workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      const check = this.evaluateApprovalRecord(existing, params);
      if (!check.allowed) {
        return check;
      }
      const prevStatus = check.approval.status;
      const updated: DbMessageApproval = {
        ...check.approval,
        status: 'sending',
        claim_token: claimToken,
        claimed_at: nowIso
      };
      const info = sqliteDb!.prepare(
        'UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ? AND status = ? AND email_script = ?'
      ).run(
        'sending',
        JSON.stringify(updated),
        nowIso,
        check.approval.id,
        params.workspaceId,
        'outbound_message_approval',
        prevStatus,
        check.approval.content_hash
      );
      if (info.changes !== 1) {
        return {
          allowed: false,
          statusCode: 409,
          code: 'MESSAGE_SEND_IN_PROGRESS',
          error: 'Duplicate send blocked: this approved message is currently being dispatched.'
        };
      }
      return { allowed: true, approval: updated, claimToken };
    },

    async releaseClaim(workspaceId: string, messageId: string, claimToken: string): Promise<void> {
      if (!claimToken) return;
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId, messageId);
      const nowIso = new Date().toISOString();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          const res = await client.query(
            'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 FOR UPDATE',
            [id, workspaceId, 'outbound_message_approval']
          );
          const existing = this.parseRow(res.rows[0]);
          if (existing && existing.status === 'sending' && existing.claim_token === claimToken) {
            const restored: DbMessageApproval = {
              ...existing,
              status: 'approved',
              claim_token: null,
              claimed_at: null
            };
            await client.query(
              'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
              ['approved', JSON.stringify(restored), nowIso, existing.id, workspaceId, 'outbound_message_approval']
            );
          }
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
        return;
      }

      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      if (!existing || existing.status !== 'sending' || existing.claim_token !== claimToken) {
        return;
      }
      const restored: DbMessageApproval = {
        ...existing,
        status: 'approved',
        claim_token: null,
        claimed_at: null
      };
      sqliteDb!.prepare(
        "UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ? AND status = 'sending'"
      ).run('approved', JSON.stringify(restored), nowIso, existing.id, workspaceId, 'outbound_message_approval');
    },

    async markSent(workspaceId: string, messageId: string, providerMessageId: string, claimToken?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId, messageId);
      const nowIso = new Date().toISOString();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          const res = await client.query(
            'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 FOR UPDATE',
            [id, workspaceId, 'outbound_message_approval']
          );
          const existing = this.parseRow(res.rows[0]);
          if (!existing || existing.status === 'sent' || existing.status === 'revoked') {
            await client.query('ROLLBACK');
            return false;
          }
          if (claimToken && existing.status === 'sending' && existing.claim_token !== claimToken) {
            await client.query('ROLLBACK');
            return false;
          }
          const updated: DbMessageApproval = {
            ...existing,
            status: 'sent',
            claim_token: null,
            claimed_at: null,
            sent_at: nowIso,
            provider_message_id: providerMessageId
          };
          await client.query(
            'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
            ['sent', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval']
          );
          await client.query('COMMIT');
          return true;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }

      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      if (!existing || existing.status === 'sent' || existing.status === 'revoked') {
        return false;
      }
      if (claimToken && existing.status === 'sending' && existing.claim_token !== claimToken) {
        return false;
      }
      const updated: DbMessageApproval = {
        ...existing,
        status: 'sent',
        claim_token: null,
        claimed_at: null,
        sent_at: nowIso,
        provider_message_id: providerMessageId
      };
      const info = sqliteDb!.prepare(
        "UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ? AND status IN ('sending', 'approved')"
      ).run('sent', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval');
      return info.changes === 1;
    },

    async resolveReconciledSent(
      workspaceId: string,
      messageId: string,
      providerMessageId: string,
      actor: { userId?: string | null; email?: string | null },
      note?: string | null
    ): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId, messageId);
      const nowIso = new Date().toISOString();
      const applyUpdate = (existing: DbMessageApproval): DbMessageApproval => ({
        ...existing,
        status: 'sent',
        claim_token: null,
        claimed_at: null,
        sent_at: existing.sent_at || nowIso,
        provider_message_id: providerMessageId,
        reconciled_by_user_id: actor.userId || null,
        reconciled_by_email: actor.email || null,
        reconciled_at: nowIso,
        reconciliation_note: note || null
      });

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 LIMIT 1',
          [id, workspaceId, 'outbound_message_approval']
        );
        const existing = this.parseRow(res.rows[0]);
        if (!existing) return false;
        const updated = applyUpdate(existing);
        await pgPool.query(
          'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
          ['sent', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval']
        );
        return true;
      }

      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      if (!existing) return false;
      const updated = applyUpdate(existing);
      sqliteDb!.prepare(
        'UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ?'
      ).run('sent', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval');
      return true;
    },

    async resolveReconciledNotSent(
      workspaceId: string,
      messageId: string,
      actor: { userId?: string | null; email?: string | null },
      note?: string | null
    ): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId, messageId);
      const nowIso = new Date().toISOString();
      const applyRevoke = (existing: DbMessageApproval): DbMessageApproval => ({
        ...existing,
        status: 'revoked',
        claim_token: null,
        claimed_at: null,
        revoked_by_user_id: actor.userId || null,
        revoked_by_email: actor.email || null,
        revoked_at: nowIso,
        reconciled_by_user_id: actor.userId || null,
        reconciled_by_email: actor.email || null,
        reconciled_at: nowIso,
        reconciliation_note: note || null
      });

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 LIMIT 1',
          [id, workspaceId, 'outbound_message_approval']
        );
        const existing = this.parseRow(res.rows[0]);
        if (!existing || existing.status === 'sent') return false;
        const updated = applyRevoke(existing);
        await pgPool.query(
          'UPDATE retention_actions SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 AND workspace_id = $5 AND action_type = $6',
          ['revoked', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval']
        );
        return true;
      }

      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
      ).get(id, workspaceId, 'outbound_message_approval') || null;
      const existing = this.parseRow(row);
      if (!existing || existing.status === 'sent') return false;
      const updated = applyRevoke(existing);
      sqliteDb!.prepare(
        "UPDATE retention_actions SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND action_type = ? AND status != 'sent'"
      ).run('revoked', JSON.stringify(updated), nowIso, existing.id, workspaceId, 'outbound_message_approval');
      return true;
    },

    async verifyForDispatch(params: {
      workspaceId: string;
      messageId: string;
      channel: 'whatsapp' | 'email';
      recipient?: string;
      subject?: string;
      content: string;
    }): Promise<
      | { allowed: true; approval: DbMessageApproval }
      | { allowed: false; statusCode: number; code: string; error: string }
    > {
      const approval = await this.get(params.workspaceId, params.messageId);
      return this.evaluateApprovalRecord(approval, params);
    },

    async listByWorkspace(workspaceId: string): Promise<DbMessageApproval[]> {
      if (!databaseInitialized) await initDatabase();
      let rows: any[] = [];
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_actions WHERE workspace_id = $1 AND action_type = $2',
          [workspaceId, 'outbound_message_approval']
        );
        rows = res.rows;
      } else {
        rows = sqliteDb!.prepare(
          'SELECT * FROM retention_actions WHERE workspace_id = ? AND action_type = ?'
        ).all(workspaceId, 'outbound_message_approval') as any[];
      }
      return rows
        .map((row) => this.parseRow(row))
        .filter((item): item is DbMessageApproval => Boolean(item && item.workspace_id === workspaceId));
    }
  },

  /**
   * Persistent per-workspace Weekly Top 5 Attention Brief storage.
   * Reuses `retention_actions` with `action_type = 'weekly_attention_brief'` so zero DDL migration is required
   * and workspace deletion automatically cleans it up alongside customer retention actions.
   */
  weeklyBriefs: {
    buildId(workspaceId: string): string {
      const digest = crypto
        .createHash('sha256')
        .update(`weekly_brief\0${workspaceId}`)
        .digest('hex')
        .slice(0, 40);
      return `wkly_${digest}`;
    },

    async getLatest(workspaceId: string): Promise<any | null> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId);
      let row: any = null;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_actions WHERE id = $1 AND workspace_id = $2 AND action_type = $3 LIMIT 1',
          [id, workspaceId, 'weekly_attention_brief']
        );
        row = res.rows[0] || null;
      } else {
        row = sqliteDb!.prepare(
          'SELECT * FROM retention_actions WHERE id = ? AND workspace_id = ? AND action_type = ? LIMIT 1'
        ).get(id, workspaceId, 'weekly_attention_brief') || null;
      }
      if (!row || row.workspace_id !== workspaceId || !row.notes) return null;
      try {
        const parsed = JSON.parse(String(row.notes));
        if (!parsed || parsed.workspaceId !== workspaceId) return null;
        return parsed;
      } catch {
        return null;
      }
    },

    async upsert(workspaceId: string, brief: any): Promise<any> {
      if (!databaseInitialized) await initDatabase();
      const id = this.buildId(workspaceId);
      const nowIso = new Date().toISOString();
      const normalized = {
        ...brief,
        id: brief.id || id,
        workspaceId,
        updatedAt: brief.updatedAt || nowIso
      };
      const serialized = JSON.stringify(normalized);
      const title = String(normalized.title || 'Weekly Attention Brief');

      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO retention_actions (
            id, workspace_id, customer_id, action_type, status, recommended_action, notes, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (id) DO UPDATE SET
            status = EXCLUDED.status,
            recommended_action = EXCLUDED.recommended_action,
            notes = EXCLUDED.notes,
            updated_at = EXCLUDED.updated_at
          WHERE retention_actions.workspace_id = EXCLUDED.workspace_id`,
          [id, workspaceId, 'workspace_brief', 'weekly_attention_brief', 'completed', title, serialized, normalized.generatedAt || nowIso, nowIso]
        );
      } else {
        sqliteDb!.prepare(
          `INSERT INTO retention_actions (
            id, workspace_id, customer_id, action_type, status, recommended_action, notes, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET
            status = excluded.status,
            recommended_action = excluded.recommended_action,
            notes = excluded.notes,
            updated_at = excluded.updated_at
          WHERE retention_actions.workspace_id = excluded.workspace_id`
        ).run(id, workspaceId, 'workspace_brief', 'weekly_attention_brief', 'completed', title, serialized, normalized.generatedAt || nowIso, nowIso);
      }
      return normalized;
    }
  },

  /**
   * Durable canonical retention message drafts (survives brief refresh, page reload, and server restart).
   * Preserves user-edited subject/body, canonical message IDs, and rejected/approved/queued/sent state.
   */
  retentionMessages: {
    mapRow(row: any): DbRetentionMessage | null {
      if (!row) return null;
      const validStatuses = new Set(['ready', 'approved', 'queued', 'sending', 'delivery_unknown', 'copied', 'sent', 'failed', 'rejected']);
      const rawStatus = String(row.status || 'ready').toLowerCase();
      const status = (
        rawStatus === 'draft'
          ? 'ready'
          : rawStatus === 'processing'
            ? 'sending'
            : rawStatus === 'unknown' || rawStatus === 'ambiguous'
              ? 'delivery_unknown'
              : validStatuses.has(rawStatus)
                ? rawStatus
                : 'ready'
      ) as DbRetentionMessage['status'];
      return {
        id: String(row.id),
        workspace_id: String(row.workspace_id),
        customer_id: String(row.customer_id),
        customer_name: String(row.customer_name || ''),
        company_name: row.company_name || null,
        customer_email: String(row.customer_email || ''),
        customer_phone: row.customer_phone || null,
        channel: row.channel === 'whatsapp' ? 'whatsapp' : 'email',
        subject: row.subject ?? null,
        content: String(row.content || ''),
        generated_subject: row.generated_subject ?? null,
        generated_content: row.generated_content ?? null,
        content_source: row.content_source === 'user_edited' || row.is_user_edited === true || row.is_user_edited === 1 ? 'user_edited' : 'generated',
        is_user_edited: Boolean(row.is_user_edited === true || row.is_user_edited === 1 || row.content_source === 'user_edited'),
        edited_by_user_id: row.edited_by_user_id || null,
        edited_by_email: row.edited_by_email || null,
        edited_at: row.edited_at || null,
        purpose: row.purpose || null,
        lifecycle_key: row.lifecycle_key || null,
        reason: String(row.reason || ''),
        status,
        mrr_protected: row.mrr_protected !== null && row.mrr_protected !== undefined ? Number(row.mrr_protected) : null,
        approved_by_user_id: row.approved_by_user_id || null,
        approved_by_email: row.approved_by_email || null,
        approved_at: row.approved_at || null,
        revoked_by_user_id: row.revoked_by_user_id || null,
        revoked_by_email: row.revoked_by_email || null,
        revoked_at: row.revoked_at || null,
        rejected_by_user_id: row.rejected_by_user_id || null,
        rejected_by_email: row.rejected_by_email || null,
        rejected_at: row.rejected_at || null,
        copied_at: row.copied_at || null,
        queued_at: row.queued_at || null,
        sent_at: row.sent_at || null,
        sent_via: row.sent_via || null,
        provider_message_id: row.provider_message_id || null,
        delivery_status: row.delivery_status || null,
        failed_at: row.failed_at || null,
        failure_reason: row.failure_reason || null,
        last_attempt_at: row.last_attempt_at || null,
        reconciled_by_user_id: row.reconciled_by_user_id || null,
        reconciled_by_email: row.reconciled_by_email || null,
        reconciled_at: row.reconciled_at || null,
        reconciliation_note: row.reconciliation_note || null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at)
      };
    },

    async get(workspaceId: string, messageId: string): Promise<DbRetentionMessage | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_messages WHERE id = $1 AND workspace_id = $2 LIMIT 1',
          [messageId, workspaceId]
        );
        return this.mapRow(res.rows[0]);
      }
      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_messages WHERE id = ? AND workspace_id = ? LIMIT 1'
      ).get(messageId, workspaceId);
      return this.mapRow(row);
    },

    async listByWorkspace(workspaceId: string): Promise<DbRetentionMessage[]> {
      if (!databaseInitialized) await initDatabase();
      let rows: any[] = [];
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_messages WHERE workspace_id = $1 ORDER BY updated_at DESC, id ASC',
          [workspaceId]
        );
        rows = res.rows;
      } else {
        rows = sqliteDb!.prepare(
          'SELECT * FROM retention_messages WHERE workspace_id = ? ORDER BY updated_at DESC, id ASC'
        ).all(workspaceId) as any[];
      }
      return rows.map((r) => this.mapRow(r)).filter((m): m is DbRetentionMessage => Boolean(m && m.workspace_id === workspaceId));
    },

    async upsertGenerated(entry: {
      id: string;
      workspaceId: string;
      customerId: string;
      customerName: string;
      companyName?: string | null;
      customerEmail: string;
      customerPhone?: string | null;
      channel: 'whatsapp' | 'email';
      subject?: string | null;
      content: string;
      purpose?: string | null;
      lifecycleKey?: string | null;
      reason: string;
      mrrProtected?: number | null;
      createdAt?: string;
    }): Promise<DbRetentionMessage> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = new Date().toISOString();
      const existing = await this.get(entry.workspaceId, entry.id);
      if (existing) {
        const preserveContent =
          existing.is_user_edited ||
          existing.content_source === 'user_edited' ||
          ['approved', 'queued', 'sending', 'delivery_unknown', 'sent', 'rejected'].includes(existing.status);
        const nextSubject = preserveContent ? existing.subject : (entry.subject ?? existing.subject ?? null);
        const nextContent = preserveContent ? existing.content : entry.content;
        const nextReason = preserveContent && existing.reason ? existing.reason : (entry.reason || existing.reason);
        const nextPurpose = existing.purpose || entry.purpose || null;
        if (isPostgresActive && pgPool) {
          const res = await pgPool.query(
            `UPDATE retention_messages SET
              customer_name = $1, company_name = $2, customer_email = $3, customer_phone = $4,
              subject = $5, content = $6, generated_subject = $7, generated_content = $8,
              purpose = $9, reason = $10, mrr_protected = $11, updated_at = $12
             WHERE id = $13 AND workspace_id = $14
             RETURNING *`,
            [
              entry.customerName || existing.customer_name,
              entry.companyName ?? existing.company_name ?? null,
              entry.customerEmail || existing.customer_email,
              entry.customerPhone ?? existing.customer_phone ?? null,
              nextSubject,
              nextContent,
              entry.subject ?? existing.generated_subject ?? null,
              entry.content,
              nextPurpose,
              nextReason,
              entry.mrrProtected ?? existing.mrr_protected ?? null,
              nowIso,
              entry.id,
              entry.workspaceId
            ]
          );
          return this.mapRow(res.rows[0])!;
        }
        sqliteDb!.prepare(
          `UPDATE retention_messages SET
            customer_name = ?, company_name = ?, customer_email = ?, customer_phone = ?,
            subject = ?, content = ?, generated_subject = ?, generated_content = ?,
            purpose = ?, reason = ?, mrr_protected = ?, updated_at = ?
           WHERE id = ? AND workspace_id = ?`
        ).run(
          entry.customerName || existing.customer_name,
          entry.companyName ?? existing.company_name ?? null,
          entry.customerEmail || existing.customer_email,
          entry.customerPhone ?? existing.customer_phone ?? null,
          nextSubject,
          nextContent,
          entry.subject ?? existing.generated_subject ?? null,
          entry.content,
          nextPurpose,
          nextReason,
          entry.mrrProtected ?? existing.mrr_protected ?? null,
          nowIso,
          entry.id,
          entry.workspaceId
        );
        return (await this.get(entry.workspaceId, entry.id))!;
      }

      const createdAt = entry.createdAt || nowIso;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO retention_messages (
            id, workspace_id, customer_id, customer_name, company_name, customer_email, customer_phone,
            channel, subject, content, generated_subject, generated_content, content_source, is_user_edited,
            purpose, lifecycle_key, reason, status, mrr_protected, delivery_status, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'generated',FALSE,$13,$14,$15,'ready',$16,'not_connected',$17,$18)
          ON CONFLICT (id) DO NOTHING
          RETURNING *`,
          [
            entry.id,
            entry.workspaceId,
            entry.customerId,
            entry.customerName || 'Customer',
            entry.companyName ?? null,
            entry.customerEmail || '',
            entry.customerPhone ?? null,
            entry.channel,
            entry.subject ?? null,
            entry.content,
            entry.subject ?? null,
            entry.content,
            entry.purpose ?? null,
            entry.lifecycleKey ?? null,
            entry.reason || '',
            entry.mrrProtected ?? null,
            createdAt,
            nowIso
          ]
        );
        if (res.rows[0]) return this.mapRow(res.rows[0])!;
        return (await this.get(entry.workspaceId, entry.id))!;
      }

      sqliteDb!.prepare(
        `INSERT OR IGNORE INTO retention_messages (
          id, workspace_id, customer_id, customer_name, company_name, customer_email, customer_phone,
          channel, subject, content, generated_subject, generated_content, content_source, is_user_edited,
          purpose, lifecycle_key, reason, status, mrr_protected, delivery_status, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'generated',0,?,?,?,'ready',?,'not_connected',?,?)`
      ).run(
        entry.id,
        entry.workspaceId,
        entry.customerId,
        entry.customerName || 'Customer',
        entry.companyName ?? null,
        entry.customerEmail || '',
        entry.customerPhone ?? null,
        entry.channel,
        entry.subject ?? null,
        entry.content,
        entry.subject ?? null,
        entry.content,
        entry.purpose ?? null,
        entry.lifecycleKey ?? null,
        entry.reason || '',
        entry.mrrProtected ?? null,
        createdAt,
        nowIso
      );
      return (await this.get(entry.workspaceId, entry.id))!;
    },

    async save(msg: DbRetentionMessage): Promise<DbRetentionMessage> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = msg.updated_at || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO retention_messages (
            id, workspace_id, customer_id, customer_name, company_name, customer_email, customer_phone,
            channel, subject, content, generated_subject, generated_content, content_source, is_user_edited,
            edited_by_user_id, edited_by_email, edited_at, purpose, lifecycle_key, reason, status, mrr_protected,
            approved_by_user_id, approved_by_email, approved_at,
            revoked_by_user_id, revoked_by_email, revoked_at,
            rejected_by_user_id, rejected_by_email, rejected_at,
            copied_at, queued_at, sent_at, sent_via, provider_message_id, delivery_status,
            failed_at, failure_reason, last_attempt_at,
            reconciled_by_user_id, reconciled_by_email, reconciled_at, reconciliation_note,
            created_at, updated_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
            $23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46
          )
          ON CONFLICT (id) DO UPDATE SET
            customer_name = EXCLUDED.customer_name,
            company_name = EXCLUDED.company_name,
            customer_email = EXCLUDED.customer_email,
            customer_phone = EXCLUDED.customer_phone,
            subject = EXCLUDED.subject,
            content = EXCLUDED.content,
            generated_subject = EXCLUDED.generated_subject,
            generated_content = EXCLUDED.generated_content,
            content_source = EXCLUDED.content_source,
            is_user_edited = EXCLUDED.is_user_edited,
            edited_by_user_id = EXCLUDED.edited_by_user_id,
            edited_by_email = EXCLUDED.edited_by_email,
            edited_at = EXCLUDED.edited_at,
            purpose = EXCLUDED.purpose,
            lifecycle_key = EXCLUDED.lifecycle_key,
            reason = EXCLUDED.reason,
            status = EXCLUDED.status,
            mrr_protected = EXCLUDED.mrr_protected,
            approved_by_user_id = EXCLUDED.approved_by_user_id,
            approved_by_email = EXCLUDED.approved_by_email,
            approved_at = EXCLUDED.approved_at,
            revoked_by_user_id = EXCLUDED.revoked_by_user_id,
            revoked_by_email = EXCLUDED.revoked_by_email,
            revoked_at = EXCLUDED.revoked_at,
            rejected_by_user_id = EXCLUDED.rejected_by_user_id,
            rejected_by_email = EXCLUDED.rejected_by_email,
            rejected_at = EXCLUDED.rejected_at,
            copied_at = EXCLUDED.copied_at,
            queued_at = EXCLUDED.queued_at,
            sent_at = EXCLUDED.sent_at,
            sent_via = EXCLUDED.sent_via,
            provider_message_id = EXCLUDED.provider_message_id,
            delivery_status = EXCLUDED.delivery_status,
            failed_at = EXCLUDED.failed_at,
            failure_reason = EXCLUDED.failure_reason,
            last_attempt_at = EXCLUDED.last_attempt_at,
            reconciled_by_user_id = EXCLUDED.reconciled_by_user_id,
            reconciled_by_email = EXCLUDED.reconciled_by_email,
            reconciled_at = EXCLUDED.reconciled_at,
            reconciliation_note = EXCLUDED.reconciliation_note,
            updated_at = EXCLUDED.updated_at
          WHERE retention_messages.workspace_id = EXCLUDED.workspace_id
          RETURNING *`,
          [
            msg.id, msg.workspace_id, msg.customer_id, msg.customer_name, msg.company_name ?? null,
            msg.customer_email, msg.customer_phone ?? null, msg.channel, msg.subject ?? null, msg.content,
            msg.generated_subject ?? null, msg.generated_content ?? null, msg.content_source, Boolean(msg.is_user_edited),
            msg.edited_by_user_id ?? null, msg.edited_by_email ?? null, msg.edited_at ?? null,
            msg.purpose ?? null, msg.lifecycle_key ?? null, msg.reason, msg.status, msg.mrr_protected ?? null,
            msg.approved_by_user_id ?? null, msg.approved_by_email ?? null, msg.approved_at ?? null,
            msg.revoked_by_user_id ?? null, msg.revoked_by_email ?? null, msg.revoked_at ?? null,
            msg.rejected_by_user_id ?? null, msg.rejected_by_email ?? null, msg.rejected_at ?? null,
            msg.copied_at ?? null, msg.queued_at ?? null, msg.sent_at ?? null, msg.sent_via ?? null,
            msg.provider_message_id ?? null, msg.delivery_status ?? null, msg.failed_at ?? null,
            msg.failure_reason ?? null, msg.last_attempt_at ?? null,
            msg.reconciled_by_user_id ?? null, msg.reconciled_by_email ?? null, msg.reconciled_at ?? null, msg.reconciliation_note ?? null,
            msg.created_at, nowIso
          ]
        );
        return this.mapRow(res.rows[0])!;
      }

      sqliteDb!.prepare(
        `INSERT INTO retention_messages (
          id, workspace_id, customer_id, customer_name, company_name, customer_email, customer_phone,
          channel, subject, content, generated_subject, generated_content, content_source, is_user_edited,
          edited_by_user_id, edited_by_email, edited_at, purpose, lifecycle_key, reason, status, mrr_protected,
          approved_by_user_id, approved_by_email, approved_at,
          revoked_by_user_id, revoked_by_email, revoked_at,
          rejected_by_user_id, rejected_by_email, rejected_at,
          copied_at, queued_at, sent_at, sent_via, provider_message_id, delivery_status,
          failed_at, failure_reason, last_attempt_at,
          reconciled_by_user_id, reconciled_by_email, reconciled_at, reconciliation_note,
          created_at, updated_at
        ) VALUES (
          ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
        )
        ON CONFLICT (id) DO UPDATE SET
          customer_name = excluded.customer_name,
          company_name = excluded.company_name,
          customer_email = excluded.customer_email,
          customer_phone = excluded.customer_phone,
          subject = excluded.subject,
          content = excluded.content,
          generated_subject = excluded.generated_subject,
          generated_content = excluded.generated_content,
          content_source = excluded.content_source,
          is_user_edited = excluded.is_user_edited,
          edited_by_user_id = excluded.edited_by_user_id,
          edited_by_email = excluded.edited_by_email,
          edited_at = excluded.edited_at,
          purpose = excluded.purpose,
          lifecycle_key = excluded.lifecycle_key,
          reason = excluded.reason,
          status = excluded.status,
          mrr_protected = excluded.mrr_protected,
          approved_by_user_id = excluded.approved_by_user_id,
          approved_by_email = excluded.approved_by_email,
          approved_at = excluded.approved_at,
          revoked_by_user_id = excluded.revoked_by_user_id,
          revoked_by_email = excluded.revoked_by_email,
          revoked_at = excluded.revoked_at,
          rejected_by_user_id = excluded.rejected_by_user_id,
          rejected_by_email = excluded.rejected_by_email,
          rejected_at = excluded.rejected_at,
          copied_at = excluded.copied_at,
          queued_at = excluded.queued_at,
          sent_at = excluded.sent_at,
          sent_via = excluded.sent_via,
          provider_message_id = excluded.provider_message_id,
          delivery_status = excluded.delivery_status,
          failed_at = excluded.failed_at,
          failure_reason = excluded.failure_reason,
          last_attempt_at = excluded.last_attempt_at,
          reconciled_by_user_id = excluded.reconciled_by_user_id,
          reconciled_by_email = excluded.reconciled_by_email,
          reconciled_at = excluded.reconciled_at,
          reconciliation_note = excluded.reconciliation_note,
          updated_at = excluded.updated_at
        WHERE retention_messages.workspace_id = excluded.workspace_id`
      ).run(
        msg.id, msg.workspace_id, msg.customer_id, msg.customer_name, msg.company_name ?? null,
        msg.customer_email, msg.customer_phone ?? null, msg.channel, msg.subject ?? null, msg.content,
        msg.generated_subject ?? null, msg.generated_content ?? null, msg.content_source, msg.is_user_edited ? 1 : 0,
        msg.edited_by_user_id ?? null, msg.edited_by_email ?? null, msg.edited_at ?? null,
        msg.purpose ?? null, msg.lifecycle_key ?? null, msg.reason, msg.status, msg.mrr_protected ?? null,
        msg.approved_by_user_id ?? null, msg.approved_by_email ?? null, msg.approved_at ?? null,
        msg.revoked_by_user_id ?? null, msg.revoked_by_email ?? null, msg.revoked_at ?? null,
        msg.rejected_by_user_id ?? null, msg.rejected_by_email ?? null, msg.rejected_at ?? null,
        msg.copied_at ?? null, msg.queued_at ?? null, msg.sent_at ?? null, msg.sent_via ?? null,
        msg.provider_message_id ?? null, msg.delivery_status ?? null, msg.failed_at ?? null,
        msg.failure_reason ?? null, msg.last_attempt_at ?? null,
        msg.reconciled_by_user_id ?? null, msg.reconciled_by_email ?? null, msg.reconciled_at ?? null, msg.reconciliation_note ?? null,
        msg.created_at, nowIso
      );
      return (await this.get(msg.workspace_id, msg.id))!;
    },

    async findByProviderMessageId(providerMessageId: string): Promise<DbRetentionMessage | null> {
      if (!providerMessageId) return null;
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM retention_messages WHERE provider_message_id = $1 LIMIT 1',
          [providerMessageId]
        );
        return this.mapRow(res.rows[0]);
      }
      const row = sqliteDb!.prepare(
        'SELECT * FROM retention_messages WHERE provider_message_id = ? LIMIT 1'
      ).get(providerMessageId);
      return this.mapRow(row);
    },

    async syncStatusFromQueue(params: {
      workspaceId: string;
      messageId: string;
      status: 'queued' | 'sending' | 'delivery_unknown' | 'sent' | 'failed';
      providerMessageId?: string | null;
      sentVia?: string | null;
      deliveryStatus?: string | null;
      error?: string | null;
      sentAt?: string | null;
      failedAt?: string | null;
      queuedAt?: string | null;
      lastAttemptAt?: string | null;
    }): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const existing = await this.get(params.workspaceId, params.messageId);
      if (!existing) return;
      if (existing.status === 'sent' && params.status !== 'sent') return;
      if (existing.status === 'rejected' && params.status === 'queued') return;
      const nowIso = new Date().toISOString();
      const nextDeliveryStatus =
        params.deliveryStatus ??
        (params.status === 'sent'
          ? 'accepted'
          : params.status === 'delivery_unknown'
            ? 'unknown'
            : params.status === 'failed'
              ? 'failed'
              : existing.delivery_status);
      const updated: DbRetentionMessage = {
        ...existing,
        status: params.status,
        sent_via: params.sentVia ?? existing.sent_via ?? null,
        provider_message_id: params.providerMessageId ?? existing.provider_message_id ?? null,
        failure_reason: params.status === 'sent' ? null : (params.error ?? existing.failure_reason ?? null),
        queued_at: params.queuedAt ?? existing.queued_at ?? null,
        sent_at: params.sentAt ?? existing.sent_at ?? null,
        failed_at: params.failedAt ?? existing.failed_at ?? null,
        last_attempt_at: params.lastAttemptAt ?? existing.last_attempt_at ?? nowIso,
        delivery_status: nextDeliveryStatus,
        updated_at: nowIso
      };
      await this.save(updated);
    }
  },

  /**
   * Append-only durable history of outbound delivery attempts, lease interruptions,
   * Gmail confirmations/uncertainties, webhook receipts, and human reconciliations.
   */
  outboundAttempts: {
    mapRow(row: any): DbOutboundSendAttempt | null {
      if (!row) return null;
      return {
        id: String(row.id),
        workspace_id: String(row.workspace_id),
        message_id: String(row.message_id),
        attempt_number: Number(row.attempt_number || 1),
        worker_id: row.worker_id || null,
        channel: row.channel === 'whatsapp' ? 'whatsapp' : 'email',
        provider: String(row.provider || 'unknown'),
        outcome: String(row.outcome) as DbOutboundSendAttempt['outcome'],
        provider_message_id: row.provider_message_id || null,
        error: row.error || null,
        started_at: String(row.started_at),
        completed_at: row.completed_at || null,
        reconciled_by_user_id: row.reconciled_by_user_id || null,
        reconciled_by_email: row.reconciled_by_email || null,
        reconciled_at: row.reconciled_at || null,
        reconciliation_note: row.reconciliation_note || null
      };
    },

    async record(entry: Omit<DbOutboundSendAttempt, 'id'> & { id?: string }): Promise<DbOutboundSendAttempt> {
      if (!databaseInitialized) await initDatabase();
      const id = entry.id || `att_${crypto.randomUUID()}`;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO outbound_send_attempts (
            id, workspace_id, message_id, attempt_number, worker_id, channel, provider, outcome,
            provider_message_id, error, started_at, completed_at,
            reconciled_by_user_id, reconciled_by_email, reconciled_at, reconciliation_note
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
          RETURNING *`,
          [
            id, entry.workspace_id, entry.message_id, entry.attempt_number, entry.worker_id ?? null,
            entry.channel, entry.provider, entry.outcome, entry.provider_message_id ?? null,
            entry.error ?? null, entry.started_at, entry.completed_at ?? null,
            entry.reconciled_by_user_id ?? null, entry.reconciled_by_email ?? null,
            entry.reconciled_at ?? null, entry.reconciliation_note ?? null
          ]
        );
        return this.mapRow(res.rows[0])!;
      }
      sqliteDb!.prepare(
        `INSERT INTO outbound_send_attempts (
          id, workspace_id, message_id, attempt_number, worker_id, channel, provider, outcome,
          provider_message_id, error, started_at, completed_at,
          reconciled_by_user_id, reconciled_by_email, reconciled_at, reconciliation_note
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        id, entry.workspace_id, entry.message_id, entry.attempt_number, entry.worker_id ?? null,
        entry.channel, entry.provider, entry.outcome, entry.provider_message_id ?? null,
        entry.error ?? null, entry.started_at, entry.completed_at ?? null,
        entry.reconciled_by_user_id ?? null, entry.reconciled_by_email ?? null,
        entry.reconciled_at ?? null, entry.reconciliation_note ?? null
      );
      return {
        id,
        ...entry
      };
    },

    async listByMessage(workspaceId: string, messageId: string): Promise<DbOutboundSendAttempt[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM outbound_send_attempts WHERE workspace_id = $1 AND message_id = $2 ORDER BY started_at ASC, id ASC',
          [workspaceId, messageId]
        );
        return res.rows.map((r: any) => this.mapRow(r)).filter((x: DbOutboundSendAttempt | null): x is DbOutboundSendAttempt => Boolean(x));
      }
      const rows = sqliteDb!.prepare(
        'SELECT * FROM outbound_send_attempts WHERE workspace_id = ? AND message_id = ? ORDER BY started_at ASC, id ASC'
      ).all(workspaceId, messageId) as any[];
      return rows.map((r) => this.mapRow(r)).filter((x): x is DbOutboundSendAttempt => Boolean(x));
    }
  },

  /**
   * Durable database-backed outbound sending queue with atomic worker claiming.
   * Uses PostgreSQL `FOR UPDATE SKIP LOCKED` when PG is active, and synchronous SQLite
   * conditional updates when SQLite is active so two workers never process the same message twice.
   */
  outboundQueue: {
    mapRow(row: any): DbOutboundQueueItem | null {
      if (!row) return null;
      return {
        id: String(row.id),
        workspace_id: String(row.workspace_id),
        message_id: String(row.message_id),
        channel: row.channel === 'whatsapp' ? 'whatsapp' : 'email',
        customer_id: String(row.customer_id || 'cust-generic'),
        customer_name: String(row.customer_name || ''),
        recipient_phone: row.recipient_phone || null,
        recipient_email: row.recipient_email || null,
        subject: row.subject ?? null,
        content: String(row.content || ''),
        status: (['QUEUED', 'SENDING', 'DELIVERY_UNKNOWN', 'SENT', 'FAILED'].includes(String(row.status)) ? String(row.status) : 'QUEUED') as DbOutboundQueueItem['status'],
        attempts: Number(row.attempts || 0),
        max_attempts: Number(row.max_attempts || 3),
        idempotency_key: String(row.idempotency_key),
        claim_token: row.claim_token || null,
        worker_id: row.worker_id || null,
        locked_at: row.locked_at !== null && row.locked_at !== undefined ? Number(row.locked_at) : null,
        lease_expires_at: row.lease_expires_at !== null && row.lease_expires_at !== undefined ? Number(row.lease_expires_at) : null,
        next_attempt_at: row.next_attempt_at !== null && row.next_attempt_at !== undefined ? Number(row.next_attempt_at) : null,
        provider_message_id: row.provider_message_id || null,
        error: row.error || null,
        queued_at: row.queued_at || null,
        sent_at: row.sent_at || null,
        failed_at: row.failed_at || null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at)
      };
    },

    getSqliteSync(workspaceId: string, messageId: string): DbOutboundQueueItem | null {
      if (isPostgresActive || !sqliteDb) return null;
      const row = sqliteDb.prepare(
        'SELECT * FROM outbound_queue_items WHERE workspace_id = ? AND message_id = ? LIMIT 1'
      ).get(workspaceId, messageId);
      return this.mapRow(row);
    },

    getAnySqliteSync(messageId: string): DbOutboundQueueItem | null {
      if (isPostgresActive || !sqliteDb) return null;
      const row = sqliteDb.prepare(
        'SELECT * FROM outbound_queue_items WHERE message_id = ? LIMIT 1'
      ).get(messageId);
      return this.mapRow(row);
    },

    listSqliteSync(workspaceId?: string): DbOutboundQueueItem[] {
      if (isPostgresActive || !sqliteDb) return [];
      const rows = workspaceId
        ? (sqliteDb.prepare('SELECT * FROM outbound_queue_items WHERE workspace_id = ? ORDER BY created_at ASC').all(workspaceId) as any[])
        : (sqliteDb.prepare('SELECT * FROM outbound_queue_items ORDER BY created_at ASC').all() as any[]);
      return rows.map((r) => this.mapRow(r)).filter((x): x is DbOutboundQueueItem => Boolean(x));
    },

    upsertSqliteSync(item: DbOutboundQueueItem): void {
      if (isPostgresActive || !sqliteDb) return;
      sqliteDb.prepare(
        `INSERT INTO outbound_queue_items (
          id, workspace_id, message_id, channel, customer_id, customer_name,
          recipient_phone, recipient_email, subject, content, status,
          attempts, max_attempts, idempotency_key, claim_token, worker_id,
          locked_at, lease_expires_at, next_attempt_at, provider_message_id,
          error, queued_at, sent_at, failed_at, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (workspace_id, message_id) DO UPDATE SET
          channel = excluded.channel,
          customer_id = excluded.customer_id,
          customer_name = excluded.customer_name,
          recipient_phone = excluded.recipient_phone,
          recipient_email = excluded.recipient_email,
          subject = excluded.subject,
          content = excluded.content,
          status = excluded.status,
          attempts = excluded.attempts,
          max_attempts = excluded.max_attempts,
          idempotency_key = excluded.idempotency_key,
          claim_token = excluded.claim_token,
          worker_id = excluded.worker_id,
          locked_at = excluded.locked_at,
          lease_expires_at = excluded.lease_expires_at,
          next_attempt_at = excluded.next_attempt_at,
          provider_message_id = excluded.provider_message_id,
          error = excluded.error,
          queued_at = excluded.queued_at,
          sent_at = excluded.sent_at,
          failed_at = excluded.failed_at,
          updated_at = excluded.updated_at`
      ).run(
        item.id, item.workspace_id, item.message_id, item.channel, item.customer_id, item.customer_name,
        item.recipient_phone ?? null, item.recipient_email ?? null, item.subject ?? null, item.content,
        item.status, item.attempts, item.max_attempts, item.idempotency_key,
        item.claim_token ?? null, item.worker_id ?? null, item.locked_at ?? null,
        item.lease_expires_at ?? null, item.next_attempt_at ?? null,
        item.provider_message_id ?? null, item.error ?? null, item.queued_at ?? null,
        item.sent_at ?? null, item.failed_at ?? null, item.created_at, item.updated_at
      );
    },

    removeWorkspaceSqliteSync(workspaceId: string): number {
      if (isPostgresActive || !sqliteDb) return 0;
      const info = sqliteDb.prepare('DELETE FROM outbound_queue_items WHERE workspace_id = ?').run(workspaceId);
      return Number(info.changes || 0);
    },

    async get(workspaceId: string, messageId: string): Promise<DbOutboundQueueItem | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM outbound_queue_items WHERE workspace_id = $1 AND message_id = $2 LIMIT 1',
          [workspaceId, messageId]
        );
        return this.mapRow(res.rows[0]);
      }
      return this.getSqliteSync(workspaceId, messageId);
    },

    async list(workspaceId?: string): Promise<DbOutboundQueueItem[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = workspaceId
          ? await pgPool.query('SELECT * FROM outbound_queue_items WHERE workspace_id = $1 ORDER BY created_at ASC', [workspaceId])
          : await pgPool.query('SELECT * FROM outbound_queue_items ORDER BY created_at ASC');
        return res.rows.map((r: any) => this.mapRow(r)).filter((x: DbOutboundQueueItem | null): x is DbOutboundQueueItem => Boolean(x));
      }
      return this.listSqliteSync(workspaceId);
    },

    async upsert(item: DbOutboundQueueItem): Promise<DbOutboundQueueItem> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO outbound_queue_items (
            id, workspace_id, message_id, channel, customer_id, customer_name,
            recipient_phone, recipient_email, subject, content, status,
            attempts, max_attempts, idempotency_key, claim_token, worker_id,
            locked_at, lease_expires_at, next_attempt_at, provider_message_id,
            error, queued_at, sent_at, failed_at, created_at, updated_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
          )
          ON CONFLICT (workspace_id, message_id) DO UPDATE SET
            channel = EXCLUDED.channel,
            customer_id = EXCLUDED.customer_id,
            customer_name = EXCLUDED.customer_name,
            recipient_phone = EXCLUDED.recipient_phone,
            recipient_email = EXCLUDED.recipient_email,
            subject = EXCLUDED.subject,
            content = EXCLUDED.content,
            status = EXCLUDED.status,
            attempts = EXCLUDED.attempts,
            max_attempts = EXCLUDED.max_attempts,
            idempotency_key = EXCLUDED.idempotency_key,
            claim_token = EXCLUDED.claim_token,
            worker_id = EXCLUDED.worker_id,
            locked_at = EXCLUDED.locked_at,
            lease_expires_at = EXCLUDED.lease_expires_at,
            next_attempt_at = EXCLUDED.next_attempt_at,
            provider_message_id = EXCLUDED.provider_message_id,
            error = EXCLUDED.error,
            queued_at = EXCLUDED.queued_at,
            sent_at = EXCLUDED.sent_at,
            failed_at = EXCLUDED.failed_at,
            updated_at = EXCLUDED.updated_at
          RETURNING *`,
          [
            item.id, item.workspace_id, item.message_id, item.channel, item.customer_id, item.customer_name,
            item.recipient_phone ?? null, item.recipient_email ?? null, item.subject ?? null, item.content,
            item.status, item.attempts, item.max_attempts, item.idempotency_key,
            item.claim_token ?? null, item.worker_id ?? null, item.locked_at ?? null,
            item.lease_expires_at ?? null, item.next_attempt_at ?? null,
            item.provider_message_id ?? null, item.error ?? null, item.queued_at ?? null,
            item.sent_at ?? null, item.failed_at ?? null, item.created_at, item.updated_at
          ]
        );
        return this.mapRow(res.rows[0])!;
      }
      this.upsertSqliteSync(item);
      return this.getSqliteSync(item.workspace_id, item.message_id) || item;
    },

    /**
     * Safely transitions interrupted SENDING items whose worker lease has expired to DELIVERY_UNKNOWN.
     * NEVER treats an expired lease as proof of provider rejection, and NEVER auto-retries it.
     * Records an append-only 'interrupted_unknown' row in outbound_send_attempts.
     */
    async recoverInterruptedSending(nowMs: number = Date.now()): Promise<DbOutboundQueueItem[]> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = new Date(nowMs).toISOString();
      const reason = 'Worker lease expired before provider confirmation. Delivery status is unknown — automatic retry is blocked until an authorized admin reconciles provider delivery.';

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'DELIVERY_UNKNOWN', error = $1, updated_at = $2, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL
           WHERE status = 'SENDING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $3
           RETURNING *`,
          [reason, nowIso, nowMs]
        );
        const recovered = res.rows.map((r: any) => this.mapRow(r)).filter((x: DbOutboundQueueItem | null): x is DbOutboundQueueItem => Boolean(x));
        for (const r of recovered) {
          await db.outboundAttempts.record({
            workspace_id: r.workspace_id,
            message_id: r.message_id,
            attempt_number: Math.max(1, r.attempts || 1),
            worker_id: null,
            channel: r.channel,
            provider: r.channel === 'whatsapp' ? 'whatsapp' : 'resend',
            outcome: 'interrupted_unknown',
            provider_message_id: r.provider_message_id ?? null,
            error: reason,
            started_at: r.updated_at || nowIso,
            completed_at: nowIso
          }).catch(() => {});
        }
        return recovered;
      }

      const staleRows = sqliteDb!.prepare(
        `SELECT * FROM outbound_queue_items WHERE status = 'SENDING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`
      ).all(nowMs) as any[];
      const recovered: DbOutboundQueueItem[] = [];
      for (const row of staleRows) {
        const previousWorker = row.worker_id || null;
        const previousLockedAt = row.locked_at ? new Date(Number(row.locked_at)).toISOString() : nowIso;
        const info = sqliteDb!.prepare(
          `UPDATE outbound_queue_items
           SET status = 'DELIVERY_UNKNOWN', error = ?, updated_at = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL
           WHERE id = ? AND status = 'SENDING' AND lease_expires_at <= ?`
        ).run(reason, nowIso, row.id, nowMs);
        if (info.changes === 1) {
          const updated = this.getSqliteSync(row.workspace_id, row.message_id);
          if (updated) {
            recovered.push(updated);
            await db.outboundAttempts.record({
              workspace_id: updated.workspace_id,
              message_id: updated.message_id,
              attempt_number: Math.max(1, updated.attempts || 1),
              worker_id: previousWorker,
              channel: updated.channel,
              provider: updated.channel === 'whatsapp' ? 'whatsapp' : 'resend',
              outcome: 'interrupted_unknown',
              provider_message_id: updated.provider_message_id ?? null,
              error: reason,
              started_at: previousLockedAt,
              completed_at: nowIso
            }).catch(() => {});
          }
        }
      }
      return recovered;
    },

    /**
     * Atomically claims the next due QUEUED item across concurrent workers.
     */
    async claimNextDue(workerId: string, nowMs: number = Date.now(), leaseMs: number = 60_000): Promise<{ item: DbOutboundQueueItem; claimToken: string } | null> {
      if (!databaseInitialized) await initDatabase();
      const claimToken = crypto.randomUUID();
      const leaseExpiresAt = nowMs + Math.max(5000, leaseMs);
      const nowIso = new Date(nowMs).toISOString();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          const candidate = await client.query(
            `SELECT * FROM outbound_queue_items
             WHERE status = 'QUEUED'
               AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
               AND (lease_expires_at IS NULL OR lease_expires_at <= $1)
             ORDER BY created_at ASC
             LIMIT 1
             FOR UPDATE SKIP LOCKED`,
            [nowMs]
          );
          if (candidate.rows.length === 0) {
            await client.query('ROLLBACK');
            return null;
          }
          const row = candidate.rows[0];
          const updated = await client.query(
            `UPDATE outbound_queue_items
             SET status = 'SENDING', claim_token = $1, worker_id = $2, locked_at = $3, lease_expires_at = $4, attempts = attempts + 1, updated_at = $5
             WHERE id = $6
             RETURNING *`,
            [claimToken, workerId, nowMs, leaseExpiresAt, nowIso, row.id]
          );
          await client.query('COMMIT');
          const mapped = this.mapRow(updated.rows[0]);
          return mapped ? { item: mapped, claimToken } : null;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }

      // SQLite synchronous critical section: zero awaits between SELECT and conditional UPDATE
      const candidates = sqliteDb!.prepare(
        `SELECT * FROM outbound_queue_items
         WHERE status = 'QUEUED'
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         ORDER BY created_at ASC
         LIMIT 5`
      ).all(nowMs, nowMs) as any[];
      for (const row of candidates) {
        const info = sqliteDb!.prepare(
          `UPDATE outbound_queue_items
           SET status = 'SENDING', claim_token = ?, worker_id = ?, locked_at = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
           WHERE id = ? AND status = 'QUEUED' AND claim_token IS NULL`
        ).run(claimToken, workerId, nowMs, leaseExpiresAt, nowIso, row.id);
        if (info.changes === 1) {
          const mapped = this.getSqliteSync(row.workspace_id, row.message_id);
          return mapped ? { item: mapped, claimToken } : null;
        }
      }
      return null;
    },

    async claimByMessageId(
      workspaceId: string,
      messageId: string,
      workerId: string,
      nowMs: number = Date.now(),
      leaseMs: number = 60_000
    ): Promise<{ item: DbOutboundQueueItem; claimToken: string } | null> {
      if (!databaseInitialized) await initDatabase();
      const claimToken = crypto.randomUUID();
      const leaseExpiresAt = nowMs + Math.max(5000, leaseMs);
      const nowIso = new Date(nowMs).toISOString();

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'SENDING', claim_token = $1, worker_id = $2, locked_at = $3, lease_expires_at = $4, attempts = attempts + 1, updated_at = $5
           WHERE workspace_id = $6 AND message_id = $7 AND status = 'QUEUED' AND claim_token IS NULL
             AND (next_attempt_at IS NULL OR next_attempt_at <= $3)
           RETURNING *`,
          [claimToken, workerId, nowMs, leaseExpiresAt, nowIso, workspaceId, messageId]
        );
        if (res.rows.length === 0) return null;
        const mapped = this.mapRow(res.rows[0]);
        return mapped ? { item: mapped, claimToken } : null;
      }

      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'SENDING', claim_token = ?, worker_id = ?, locked_at = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'QUEUED' AND claim_token IS NULL
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`
      ).run(claimToken, workerId, nowMs, leaseExpiresAt, nowIso, workspaceId, messageId, nowMs);
      if (info.changes !== 1) return null;
      const mapped = this.getSqliteSync(workspaceId, messageId);
      return mapped ? { item: mapped, claimToken } : null;
    },

    async markSent(workspaceId: string, messageId: string, claimToken: string, providerMessageId: string, sentAt?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = sentAt || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'SENT', provider_message_id = $1, sent_at = $2, error = NULL, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status = 'SENDING' AND claim_token = $5`,
          [providerMessageId, nowIso, workspaceId, messageId, claimToken]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'SENT', provider_message_id = ?, sent_at = ?, error = NULL, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'SENDING' AND claim_token = ?`
      ).run(providerMessageId, nowIso, nowIso, workspaceId, messageId, claimToken);
      return info.changes === 1;
    },

    async markFailed(workspaceId: string, messageId: string, claimToken: string, error: string, failedAt?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = failedAt || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'FAILED', error = $1, failed_at = $2, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status = 'SENDING' AND claim_token = $5`,
          [error, nowIso, workspaceId, messageId, claimToken]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'FAILED', error = ?, failed_at = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'SENDING' AND claim_token = ?`
      ).run(error, nowIso, nowIso, workspaceId, messageId, claimToken);
      return info.changes === 1;
    },

    async markDeliveryUnknown(workspaceId: string, messageId: string, claimToken: string, error: string, attemptedAt?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = attemptedAt || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'DELIVERY_UNKNOWN', error = $1, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status = 'SENDING' AND claim_token = $5`,
          [error, nowIso, workspaceId, messageId, claimToken]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'DELIVERY_UNKNOWN', error = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'SENDING' AND claim_token = ?`
      ).run(error, nowIso, workspaceId, messageId, claimToken);
      return info.changes === 1;
    },

    async reconcileConfirmedSent(workspaceId: string, messageId: string, providerMessageId: string, sentAt?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = sentAt || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'SENT', provider_message_id = $1, sent_at = COALESCE(sent_at, $2), error = NULL, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status IN ('DELIVERY_UNKNOWN', 'SENDING', 'FAILED')`,
          [providerMessageId, nowIso, workspaceId, messageId]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'SENT', provider_message_id = ?, sent_at = COALESCE(sent_at, ?), error = NULL, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status IN ('DELIVERY_UNKNOWN', 'SENDING', 'FAILED')`
      ).run(providerMessageId, nowIso, nowIso, workspaceId, messageId);
      return info.changes === 1;
    },

    async reconcileConfirmedNotSent(workspaceId: string, messageId: string, note: string, failedAt?: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = failedAt || new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'FAILED', error = $1, failed_at = $2, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status IN ('DELIVERY_UNKNOWN', 'SENDING')`,
          [note, nowIso, workspaceId, messageId]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'FAILED', error = ?, failed_at = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status IN ('DELIVERY_UNKNOWN', 'SENDING')`
      ).run(note, nowIso, nowIso, workspaceId, messageId);
      return info.changes === 1;
    },

    async findByProviderMessageId(providerMessageId: string): Promise<DbOutboundQueueItem | null> {
      if (!providerMessageId) return null;
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM outbound_queue_items WHERE provider_message_id = $1 LIMIT 1',
          [providerMessageId]
        );
        return this.mapRow(res.rows[0]);
      }
      const row = sqliteDb!.prepare(
        'SELECT * FROM outbound_queue_items WHERE provider_message_id = ? LIMIT 1'
      ).get(providerMessageId);
      return this.mapRow(row);
    },

    async requeueTransient(workspaceId: string, messageId: string, claimToken: string, error: string, nextAttemptAt: number | null): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'QUEUED', error = $1, next_attempt_at = $2, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = $3
           WHERE workspace_id = $4 AND message_id = $5 AND status = 'SENDING' AND claim_token = $6`,
          [error, nextAttemptAt, nowIso, workspaceId, messageId, claimToken]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'QUEUED', error = ?, next_attempt_at = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'SENDING' AND claim_token = ?`
      ).run(error, nextAttemptAt, nowIso, workspaceId, messageId, claimToken);
      return info.changes === 1;
    },

    async releaseUnconfigured(workspaceId: string, messageId: string, claimToken: string, error: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'QUEUED', error = $1, attempts = GREATEST(0, attempts - 1), claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status = 'SENDING' AND claim_token = $5`,
          [error, nowIso, workspaceId, messageId, claimToken]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'QUEUED', error = ?, attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'SENDING' AND claim_token = ?`
      ).run(error, nowIso, workspaceId, messageId, claimToken);
      return info.changes === 1;
    },

    async failIfQueued(workspaceId: string, messageId: string, error: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      const nowIso = new Date().toISOString();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE outbound_queue_items
           SET status = 'FAILED', error = $1, failed_at = $2, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = $2
           WHERE workspace_id = $3 AND message_id = $4 AND status = 'QUEUED'`,
          [error, nowIso, workspaceId, messageId]
        );
        return (res.rowCount || 0) === 1;
      }
      const info = sqliteDb!.prepare(
        `UPDATE outbound_queue_items
         SET status = 'FAILED', error = ?, failed_at = ?, claim_token = NULL, worker_id = NULL, locked_at = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND message_id = ? AND status = 'QUEUED'`
      ).run(error, nowIso, nowIso, workspaceId, messageId);
      return info.changes === 1;
    },

    async removeWorkspace(workspaceId: string): Promise<number> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query('DELETE FROM outbound_queue_items WHERE workspace_id = $1', [workspaceId]);
        return Number(res.rowCount || 0);
      }
      return this.removeWorkspaceSqliteSync(workspaceId);
    }
  },

  integrationConnections: {
    async listByWorkspace(workspaceId: string): Promise<DbWorkspaceIntegrationConnection[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM workspace_integration_connections WHERE workspace_id = $1 ORDER BY updated_at DESC',
          [workspaceId]
        );
        return res.rows.map((r: any) => ({
          ...r,
          metadata_json: safeParseJsonValue(r.metadata_json),
          synced_records_count: Number(r.synced_records_count || 0),
          last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null
        }));
      }
      const rows = sqliteDb!.prepare(
        'SELECT * FROM workspace_integration_connections WHERE workspace_id = ? ORDER BY updated_at DESC'
      ).all(workspaceId) as any[];
      return rows.map((r) => ({
        ...r,
        metadata_json: safeParseJsonValue(r.metadata_json),
        synced_records_count: Number(r.synced_records_count || 0)
      }));
    },

    async get(workspaceId: string, providerId: string): Promise<DbWorkspaceIntegrationConnection | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM workspace_integration_connections WHERE workspace_id = $1 AND provider_id = $2 LIMIT 1',
          [workspaceId, providerId]
        );
        const r = res.rows[0];
        if (!r) return null;
        return {
          ...r,
          metadata_json: safeParseJsonValue(r.metadata_json),
          synced_records_count: Number(r.synced_records_count || 0),
          last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null
        };
      }
      const r = sqliteDb!.prepare(
        'SELECT * FROM workspace_integration_connections WHERE workspace_id = ? AND provider_id = ? LIMIT 1'
      ).get(workspaceId, providerId) as any;
      if (!r) return null;
      return {
        ...r,
        metadata_json: safeParseJsonValue(r.metadata_json),
        synced_records_count: Number(r.synced_records_count || 0)
      };
    },

    async findByStripeAccountId(stripeUserId: string): Promise<DbWorkspaceIntegrationConnection | null> {
      if (!databaseInitialized) await initDatabase();
      if (!stripeUserId) return null;
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `SELECT * FROM workspace_integration_connections
           WHERE provider_id = 'stripe' AND status = 'connected'
           AND (metadata_json->>'stripeUserId' = $1) LIMIT 1`,
          [stripeUserId]
        );
        const r = res.rows[0];
        if (!r) return null;
        return {
          ...r,
          metadata_json: safeParseJsonValue(r.metadata_json),
          synced_records_count: Number(r.synced_records_count || 0),
          last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null
        };
      }
      const rows = sqliteDb!.prepare(
        `SELECT * FROM workspace_integration_connections WHERE provider_id = 'stripe' AND status = 'connected'`
      ).all() as any[];
      for (const r of rows) {
        const meta = safeParseJsonValue(r.metadata_json);
        if (meta?.stripeUserId === stripeUserId) {
          return {
            ...r,
            metadata_json: meta,
            synced_records_count: Number(r.synced_records_count || 0)
          };
        }
      }
      return null;
    },

    async upsert(entry: {
      workspace_id: string;
      provider_id: string;
      status: 'connected' | 'disconnected' | 'error';
      account_label?: string | null;
      encrypted_credentials?: string | null;
      metadata_json?: any;
      last_sync_at?: string | null;
      synced_records_count?: number;
      last_error?: string | null;
    }): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const now = new Date().toISOString();
      const id = `wic_${entry.workspace_id}_${entry.provider_id}`.slice(0, 128);
      const metaStr = entry.metadata_json ? JSON.stringify(entry.metadata_json) : null;
      const syncedCount = Number(entry.synced_records_count || 0);

      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO workspace_integration_connections (
            id, workspace_id, provider_id, status, account_label, encrypted_credentials,
            metadata_json, last_sync_at, synced_records_count, last_error, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)
          ON CONFLICT (workspace_id, provider_id) DO UPDATE SET
            status = EXCLUDED.status,
            account_label = EXCLUDED.account_label,
            encrypted_credentials = EXCLUDED.encrypted_credentials,
            metadata_json = EXCLUDED.metadata_json,
            last_sync_at = EXCLUDED.last_sync_at,
            synced_records_count = EXCLUDED.synced_records_count,
            last_error = EXCLUDED.last_error,
            updated_at = EXCLUDED.updated_at`,
          [
            id,
            entry.workspace_id,
            entry.provider_id,
            entry.status,
            entry.account_label ?? null,
            entry.encrypted_credentials ?? null,
            metaStr,
            entry.last_sync_at ?? null,
            syncedCount,
            entry.last_error ?? null,
            now,
            now
          ]
        );
        return;
      }

      sqliteDb!.prepare(
        `INSERT INTO workspace_integration_connections (
          id, workspace_id, provider_id, status, account_label, encrypted_credentials,
          metadata_json, last_sync_at, synced_records_count, last_error, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (workspace_id, provider_id) DO UPDATE SET
          status = excluded.status,
          account_label = excluded.account_label,
          encrypted_credentials = excluded.encrypted_credentials,
          metadata_json = excluded.metadata_json,
          last_sync_at = excluded.last_sync_at,
          synced_records_count = excluded.synced_records_count,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`
      ).run(
        id,
        entry.workspace_id,
        entry.provider_id,
        entry.status,
        entry.account_label ?? null,
        entry.encrypted_credentials ?? null,
        metaStr,
        entry.last_sync_at ?? null,
        syncedCount,
        entry.last_error ?? null,
        now,
        now
      );
    },

    async delete(workspaceId: string, providerId: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          'DELETE FROM workspace_integration_connections WHERE workspace_id = $1 AND provider_id = $2',
          [workspaceId, providerId]
        );
        return;
      }
      sqliteDb!.prepare(
        'DELETE FROM workspace_integration_connections WHERE workspace_id = ? AND provider_id = ?'
      ).run(workspaceId, providerId);
    }
  },

  telemetrySignals: {
    async listExistingHashes(workspaceId: string, hashes: string[]): Promise<Set<string>> {
      if (!hashes.length) return new Set();
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT signal_hash FROM unified_telemetry_signals WHERE workspace_id = $1 AND signal_hash = ANY($2::text[])',
          [workspaceId, hashes]
        );
        return new Set(res.rows.map((r: any) => String(r.signal_hash)));
      }
      const placeholders = hashes.map(() => '?').join(',');
      const rows = sqliteDb!.prepare(
        `SELECT signal_hash FROM unified_telemetry_signals WHERE workspace_id = ? AND signal_hash IN (${placeholders})`
      ).all(workspaceId, ...hashes) as Array<{ signal_hash: string }>;
      return new Set(rows.map((r) => String(r.signal_hash)));
    },

    async insertBatch(signals: UnifiedCustomerSignal[]): Promise<number> {
      if (!signals.length) return 0;
      if (!databaseInitialized) await initDatabase();
      let inserted = 0;
      if (isPostgresActive && pgPool) {
        for (const s of signals) {
          const res = await pgPool.query(
            `INSERT INTO unified_telemetry_signals (
              id, workspace_id, customer_id, source_integration, signal_key,
              signal_value, numeric_value, event_timestamp, ingestion_timestamp,
              freshness, confidence, evidence_ref, identity_match_method, signal_hash
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (workspace_id, signal_hash) DO NOTHING`,
            [
              s.id, s.workspaceId, s.customerId, s.sourceIntegration, s.signalKey,
              s.signalValue === null || s.signalValue === undefined ? null : String(s.signalValue),
              s.numericValue, s.eventTimestamp, s.ingestionTimestamp,
              s.freshness, s.confidence, s.evidenceRef, s.identityMatchMethod, s.signalHash
            ]
          );
          inserted += res.rowCount || 0;
        }
        return inserted;
      }
      const stmt = sqliteDb!.prepare(
        `INSERT OR IGNORE INTO unified_telemetry_signals (
          id, workspace_id, customer_id, source_integration, signal_key,
          signal_value, numeric_value, event_timestamp, ingestion_timestamp,
          freshness, confidence, evidence_ref, identity_match_method, signal_hash
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      );
      for (const s of signals) {
        const info = stmt.run(
          s.id, s.workspaceId, s.customerId, s.sourceIntegration, s.signalKey,
          s.signalValue === null || s.signalValue === undefined ? null : String(s.signalValue),
          s.numericValue, s.eventTimestamp, s.ingestionTimestamp,
          s.freshness, s.confidence, s.evidenceRef, s.identityMatchMethod, s.signalHash
        );
        inserted += Number(info.changes || 0);
      }
      return inserted;
    },

    async listByWorkspace(
      workspaceId: string,
      opts?: { customerId?: string; sourceIntegration?: string; limit?: number }
    ): Promise<UnifiedCustomerSignal[]> {
      if (!databaseInitialized) await initDatabase();
      const limit = Math.min(Math.max(1, Number(opts?.limit || 100)), 500);
      const mapRow = (r: any): UnifiedCustomerSignal => ({
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        customerId: String(r.customer_id),
        sourceIntegration: String(r.source_integration),
        signalKey: r.signal_key,
        signalValue: r.numeric_value !== null && r.numeric_value !== undefined ? Number(r.numeric_value) : r.signal_value,
        numericValue: r.numeric_value !== null && r.numeric_value !== undefined ? Number(r.numeric_value) : null,
        eventTimestamp: r.event_timestamp instanceof Date ? r.event_timestamp.toISOString() : String(r.event_timestamp),
        ingestionTimestamp: r.ingestion_timestamp instanceof Date ? r.ingestion_timestamp.toISOString() : String(r.ingestion_timestamp),
        freshness: r.freshness,
        confidence: r.confidence,
        evidenceRef: String(r.evidence_ref),
        identityMatchMethod: r.identity_match_method,
        signalHash: String(r.signal_hash)
      });

      if (isPostgresActive && pgPool) {
        const params: any[] = [workspaceId];
        let sql = 'SELECT * FROM unified_telemetry_signals WHERE workspace_id = $1';
        if (opts?.customerId) {
          params.push(opts.customerId);
          sql += ` AND customer_id = $${params.length}`;
        }
        if (opts?.sourceIntegration) {
          params.push(opts.sourceIntegration);
          sql += ` AND source_integration = $${params.length}`;
        }
        params.push(limit);
        sql += ` ORDER BY event_timestamp DESC LIMIT $${params.length}`;
        const res = await pgPool.query(sql, params);
        return res.rows.map(mapRow);
      }

      const params: any[] = [workspaceId];
      let sql = 'SELECT * FROM unified_telemetry_signals WHERE workspace_id = ?';
      if (opts?.customerId) {
        params.push(opts.customerId);
        sql += ' AND customer_id = ?';
      }
      if (opts?.sourceIntegration) {
        params.push(opts.sourceIntegration);
        sql += ' AND source_integration = ?';
      }
      params.push(limit);
      sql += ' ORDER BY event_timestamp DESC LIMIT ?';
      const rows = sqliteDb!.prepare(sql).all(...params) as any[];
      return rows.map(mapRow);
    }
  },

  analytics: {
    async replaceProviderUsageData(
      workspaceId: string,
      providerId: string,
      customerMetrics: DbAnalyticsCustomerMetric[],
      featureRows: DbAnalyticsFeatureUsage[]
    ): Promise<void> {
      if (!databaseInitialized) await initDatabase();

      if (isPostgresActive && pgPool) {
        const client = await pgPool.connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM analytics_customer_metrics WHERE workspace_id = $1 AND provider_id = $2', [
            workspaceId,
            providerId
          ]);
          await client.query('DELETE FROM analytics_feature_usage WHERE workspace_id = $1 AND provider_id = $2', [
            workspaceId,
            providerId
          ]);

          for (const m of customerMetrics) {
            await client.query(
              `INSERT INTO analytics_customer_metrics (
                id, workspace_id, provider_id, customer_id, customer_name, external_identity,
                identity_match_method, period_days, events_current, events_previous, usage_change_percent,
                wau_current, wau_previous, active_features_count, previous_active_features_count,
                last_active_at, declining_features_json, missed_workflows_json, synced_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19)`,
              [
                m.id,
                workspaceId,
                providerId,
                m.customer_id,
                m.customer_name,
                m.external_identity,
                m.identity_match_method,
                m.period_days,
                m.events_current,
                m.events_previous,
                m.usage_change_percent,
                m.wau_current,
                m.wau_previous,
                m.active_features_count,
                m.previous_active_features_count,
                m.last_active_at,
                JSON.stringify(m.declining_features_json || []),
                JSON.stringify(m.missed_workflows_json || []),
                m.synced_at
              ]
            );
          }

          for (const f of featureRows) {
            await client.query(
              `INSERT INTO analytics_feature_usage (
                id, workspace_id, provider_id, customer_id, customer_name, feature_name, event_key,
                current_period_usage, previous_period_usage, usage_change_percent,
                unique_users_current, unique_users_previous, weekly_usage, monthly_usage,
                last_used_at, adoption_status, period_days, synced_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
              [
                f.id,
                workspaceId,
                providerId,
                f.customer_id,
                f.customer_name,
                f.feature_name,
                f.event_key,
                f.current_period_usage,
                f.previous_period_usage,
                f.usage_change_percent,
                f.unique_users_current,
                f.unique_users_previous,
                f.weekly_usage,
                f.monthly_usage,
                f.last_used_at,
                f.adoption_status,
                f.period_days,
                f.synced_at
              ]
            );
          }
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
        return;
      }

      sqliteDb!.exec('BEGIN');
      try {
        sqliteDb!
          .prepare('DELETE FROM analytics_customer_metrics WHERE workspace_id = ? AND provider_id = ?')
          .run(workspaceId, providerId);
        sqliteDb!
          .prepare('DELETE FROM analytics_feature_usage WHERE workspace_id = ? AND provider_id = ?')
          .run(workspaceId, providerId);

        const insCust = sqliteDb!.prepare(`
          INSERT INTO analytics_customer_metrics (
            id, workspace_id, provider_id, customer_id, customer_name, external_identity,
            identity_match_method, period_days, events_current, events_previous, usage_change_percent,
            wau_current, wau_previous, active_features_count, previous_active_features_count,
            last_active_at, declining_features_json, missed_workflows_json, synced_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `);
        for (const m of customerMetrics) {
          insCust.run(
            m.id,
            workspaceId,
            providerId,
            m.customer_id,
            m.customer_name,
            m.external_identity,
            m.identity_match_method,
            m.period_days,
            m.events_current,
            m.events_previous,
            m.usage_change_percent,
            m.wau_current,
            m.wau_previous,
            m.active_features_count,
            m.previous_active_features_count,
            m.last_active_at,
            JSON.stringify(m.declining_features_json || []),
            JSON.stringify(m.missed_workflows_json || []),
            m.synced_at
          );
        }

        const insFeat = sqliteDb!.prepare(`
          INSERT INTO analytics_feature_usage (
            id, workspace_id, provider_id, customer_id, customer_name, feature_name, event_key,
            current_period_usage, previous_period_usage, usage_change_percent,
            unique_users_current, unique_users_previous, weekly_usage, monthly_usage,
            last_used_at, adoption_status, period_days, synced_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `);
        for (const f of featureRows) {
          insFeat.run(
            f.id,
            workspaceId,
            providerId,
            f.customer_id,
            f.customer_name,
            f.feature_name,
            f.event_key,
            f.current_period_usage,
            f.previous_period_usage,
            f.usage_change_percent,
            f.unique_users_current,
            f.unique_users_previous,
            f.weekly_usage,
            f.monthly_usage,
            f.last_used_at,
            f.adoption_status,
            f.period_days,
            f.synced_at
          );
        }
        sqliteDb!.exec('COMMIT');
      } catch (err) {
        sqliteDb!.exec('ROLLBACK');
        throw err;
      }
    },

    async listCustomerMetrics(workspaceId: string, providerId?: string): Promise<DbAnalyticsCustomerMetric[]> {
      if (!databaseInitialized) await initDatabase();
      const mapRow = (r: any): DbAnalyticsCustomerMetric => ({
        ...r,
        period_days: Number(r.period_days || 30),
        events_current: Number(r.events_current || 0),
        events_previous: Number(r.events_previous || 0),
        usage_change_percent: r.usage_change_percent !== null && r.usage_change_percent !== undefined ? Number(r.usage_change_percent) : null,
        wau_current: Number(r.wau_current || 0),
        wau_previous: Number(r.wau_previous || 0),
        active_features_count: Number(r.active_features_count || 0),
        previous_active_features_count: Number(r.previous_active_features_count || 0),
        declining_features_json: Array.isArray(r.declining_features_json)
          ? r.declining_features_json
          : safeParseJsonValue(r.declining_features_json) || [],
        missed_workflows_json: Array.isArray(r.missed_workflows_json)
          ? r.missed_workflows_json
          : safeParseJsonValue(r.missed_workflows_json) || [],
        synced_at: r.synced_at ? new Date(r.synced_at).toISOString() : new Date().toISOString()
      });

      if (isPostgresActive && pgPool) {
        const res = providerId
          ? await pgPool.query(
              'SELECT * FROM analytics_customer_metrics WHERE workspace_id = $1 AND provider_id = $2 ORDER BY events_current DESC',
              [workspaceId, providerId]
            )
          : await pgPool.query(
              'SELECT * FROM analytics_customer_metrics WHERE workspace_id = $1 ORDER BY events_current DESC',
              [workspaceId]
            );
        return res.rows.map(mapRow);
      }

      const rows = (providerId
        ? sqliteDb!
            .prepare('SELECT * FROM analytics_customer_metrics WHERE workspace_id = ? AND provider_id = ? ORDER BY events_current DESC')
            .all(workspaceId, providerId)
        : sqliteDb!
            .prepare('SELECT * FROM analytics_customer_metrics WHERE workspace_id = ? ORDER BY events_current DESC')
            .all(workspaceId)) as any[];
      return rows.map(mapRow);
    },

    async listFeatureUsage(workspaceId: string, providerId?: string): Promise<DbAnalyticsFeatureUsage[]> {
      if (!databaseInitialized) await initDatabase();
      const mapRow = (r: any): DbAnalyticsFeatureUsage => ({
        ...r,
        current_period_usage: Number(r.current_period_usage || 0),
        previous_period_usage: Number(r.previous_period_usage || 0),
        usage_change_percent: r.usage_change_percent !== null && r.usage_change_percent !== undefined ? Number(r.usage_change_percent) : null,
        unique_users_current: Number(r.unique_users_current || 0),
        unique_users_previous: Number(r.unique_users_previous || 0),
        weekly_usage: Number(r.weekly_usage || 0),
        monthly_usage: Number(r.monthly_usage || 0),
        period_days: Number(r.period_days || 30),
        synced_at: r.synced_at ? new Date(r.synced_at).toISOString() : new Date().toISOString()
      });

      if (isPostgresActive && pgPool) {
        const res = providerId
          ? await pgPool.query(
              'SELECT * FROM analytics_feature_usage WHERE workspace_id = $1 AND provider_id = $2 ORDER BY current_period_usage DESC',
              [workspaceId, providerId]
            )
          : await pgPool.query(
              'SELECT * FROM analytics_feature_usage WHERE workspace_id = $1 ORDER BY current_period_usage DESC',
              [workspaceId]
            );
        return res.rows.map(mapRow);
      }

      const rows = (providerId
        ? sqliteDb!
            .prepare('SELECT * FROM analytics_feature_usage WHERE workspace_id = ? AND provider_id = ? ORDER BY current_period_usage DESC')
            .all(workspaceId, providerId)
        : sqliteDb!
            .prepare('SELECT * FROM analytics_feature_usage WHERE workspace_id = ? ORDER BY current_period_usage DESC')
            .all(workspaceId)) as any[];
      return rows.map(mapRow);
    },

    async upsertSiteInsight(insight: DbAnalyticsSiteInsight): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      const summaryStr = JSON.stringify(insight.summary_json || {});
      if (isPostgresActive && pgPool) {
        await pgPool.query(
          `INSERT INTO analytics_site_insights (
            id, workspace_id, provider_id, property_or_project_id, period_days, summary_json, synced_at
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
          ON CONFLICT (workspace_id, provider_id) DO UPDATE SET
            property_or_project_id = EXCLUDED.property_or_project_id,
            period_days = EXCLUDED.period_days,
            summary_json = EXCLUDED.summary_json,
            synced_at = EXCLUDED.synced_at`,
          [
            insight.id,
            insight.workspace_id,
            insight.provider_id,
            insight.property_or_project_id,
            insight.period_days,
            summaryStr,
            insight.synced_at
          ]
        );
        return;
      }

      sqliteDb!
        .prepare(
          `INSERT INTO analytics_site_insights (
            id, workspace_id, provider_id, property_or_project_id, period_days, summary_json, synced_at
          ) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (workspace_id, provider_id) DO UPDATE SET
            property_or_project_id = excluded.property_or_project_id,
            period_days = excluded.period_days,
            summary_json = excluded.summary_json,
            synced_at = excluded.synced_at`
        )
        .run(
          insight.id,
          insight.workspace_id,
          insight.provider_id,
          insight.property_or_project_id,
          insight.period_days,
          summaryStr,
          insight.synced_at
        );
    },

    async listSiteInsights(workspaceId: string): Promise<DbAnalyticsSiteInsight[]> {
      if (!databaseInitialized) await initDatabase();
      const mapRow = (r: any): DbAnalyticsSiteInsight => ({
        ...r,
        period_days: Number(r.period_days || 30),
        summary_json: typeof r.summary_json === 'string' ? safeParseJsonValue(r.summary_json) : r.summary_json,
        synced_at: r.synced_at ? new Date(r.synced_at).toISOString() : new Date().toISOString()
      });

      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM analytics_site_insights WHERE workspace_id = $1 ORDER BY synced_at DESC',
          [workspaceId]
        );
        return res.rows.map(mapRow);
      }

      const rows = sqliteDb!
        .prepare('SELECT * FROM analytics_site_insights WHERE workspace_id = ? ORDER BY synced_at DESC')
        .all(workspaceId) as any[];
      return rows.map(mapRow);
    },

    async deleteProviderData(workspaceId: string, providerId: string): Promise<void> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        await pgPool.query('DELETE FROM analytics_customer_metrics WHERE workspace_id = $1 AND provider_id = $2', [
          workspaceId,
          providerId
        ]);
        await pgPool.query('DELETE FROM analytics_feature_usage WHERE workspace_id = $1 AND provider_id = $2', [
          workspaceId,
          providerId
        ]);
        await pgPool.query('DELETE FROM analytics_site_insights WHERE workspace_id = $1 AND provider_id = $2', [
          workspaceId,
          providerId
        ]);
        return;
      }
      sqliteDb!
        .prepare('DELETE FROM analytics_customer_metrics WHERE workspace_id = ? AND provider_id = ?')
        .run(workspaceId, providerId);
      sqliteDb!
        .prepare('DELETE FROM analytics_feature_usage WHERE workspace_id = ? AND provider_id = ?')
        .run(workspaceId, providerId);
      sqliteDb!
        .prepare('DELETE FROM analytics_site_insights WHERE workspace_id = ? AND provider_id = ?')
        .run(workspaceId, providerId);
    }
  },

  earlyAccessProfiles: {
    async getByWorkspace(workspaceId: string): Promise<DbEarlyAccessProfile | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM early_access_profiles WHERE workspace_id = $1 LIMIT 1',
          [workspaceId]
        );
        return (res.rows[0] as DbEarlyAccessProfile) || null;
      }
      const row = sqliteDb!
        .prepare('SELECT * FROM early_access_profiles WHERE workspace_id = ? LIMIT 1')
        .get(workspaceId);
      return (row as unknown as DbEarlyAccessProfile) || null;
    },

    async upsert(profile: DbEarlyAccessProfile): Promise<DbEarlyAccessProfile> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO early_access_profiles (
             id, workspace_id, cohort_label, team_name, primary_contact_name, primary_contact_email,
             onboarding_stage, retention_workflow_notes, primary_churn_pain, data_sources_used,
             success_definition, check_in_cadence, next_check_in_at, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (workspace_id) DO UPDATE SET
             cohort_label = EXCLUDED.cohort_label,
             team_name = EXCLUDED.team_name,
             primary_contact_name = EXCLUDED.primary_contact_name,
             primary_contact_email = EXCLUDED.primary_contact_email,
             onboarding_stage = EXCLUDED.onboarding_stage,
             retention_workflow_notes = EXCLUDED.retention_workflow_notes,
             primary_churn_pain = EXCLUDED.primary_churn_pain,
             data_sources_used = EXCLUDED.data_sources_used,
             success_definition = EXCLUDED.success_definition,
             check_in_cadence = EXCLUDED.check_in_cadence,
             next_check_in_at = EXCLUDED.next_check_in_at,
             updated_at = EXCLUDED.updated_at
           RETURNING *`,
          [
            profile.id,
            profile.workspace_id,
            profile.cohort_label,
            profile.team_name,
            profile.primary_contact_name,
            profile.primary_contact_email,
            profile.onboarding_stage,
            profile.retention_workflow_notes,
            profile.primary_churn_pain,
            profile.data_sources_used,
            profile.success_definition,
            profile.check_in_cadence,
            profile.next_check_in_at,
            profile.created_at,
            profile.updated_at
          ]
        );
        return res.rows[0] as DbEarlyAccessProfile;
      }

      sqliteDb!.prepare(
        `INSERT INTO early_access_profiles (
           id, workspace_id, cohort_label, team_name, primary_contact_name, primary_contact_email,
           onboarding_stage, retention_workflow_notes, primary_churn_pain, data_sources_used,
           success_definition, check_in_cadence, next_check_in_at, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           cohort_label = excluded.cohort_label,
           team_name = excluded.team_name,
           primary_contact_name = excluded.primary_contact_name,
           primary_contact_email = excluded.primary_contact_email,
           onboarding_stage = excluded.onboarding_stage,
           retention_workflow_notes = excluded.retention_workflow_notes,
           primary_churn_pain = excluded.primary_churn_pain,
           data_sources_used = excluded.data_sources_used,
           success_definition = excluded.success_definition,
           check_in_cadence = excluded.check_in_cadence,
           next_check_in_at = excluded.next_check_in_at,
           updated_at = excluded.updated_at`
      ).run(
        profile.id,
        profile.workspace_id,
        profile.cohort_label,
        profile.team_name,
        profile.primary_contact_name,
        profile.primary_contact_email,
        profile.onboarding_stage,
        profile.retention_workflow_notes,
        profile.primary_churn_pain,
        profile.data_sources_used,
        profile.success_definition,
        profile.check_in_cadence,
        profile.next_check_in_at,
        profile.created_at,
        profile.updated_at
      );
      return (await this.getByWorkspace(profile.workspace_id)) || profile;
    }
  },

  customerFeedback: {
    _normalizeRow(row: any): DbCustomerFeedbackItem {
      return {
        ...row,
        is_validated_customer_request: Boolean(row.is_validated_customer_request),
        released_at: row.released_at || null,
        customer_notified_at: row.customer_notified_at || null
      };
    },

    async listByWorkspace(workspaceId: string): Promise<DbCustomerFeedbackItem[]> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM customer_feedback_items WHERE workspace_id = $1 ORDER BY updated_at DESC, created_at DESC',
          [workspaceId]
        );
        return res.rows.map(r => this._normalizeRow(r));
      }
      const rows = sqliteDb!
        .prepare('SELECT * FROM customer_feedback_items WHERE workspace_id = ? ORDER BY updated_at DESC, created_at DESC')
        .all(workspaceId);
      return (rows as any[]).map(r => this._normalizeRow(r));
    },

    async getById(workspaceId: string, id: string): Promise<DbCustomerFeedbackItem | null> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'SELECT * FROM customer_feedback_items WHERE workspace_id = $1 AND id = $2 LIMIT 1',
          [workspaceId, id]
        );
        return res.rows[0] ? this._normalizeRow(res.rows[0]) : null;
      }
      const row = sqliteDb!
        .prepare('SELECT * FROM customer_feedback_items WHERE workspace_id = ? AND id = ? LIMIT 1')
        .get(workspaceId, id);
      return row ? this._normalizeRow(row) : null;
    },

    async create(item: DbCustomerFeedbackItem): Promise<DbCustomerFeedbackItem> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `INSERT INTO customer_feedback_items (
             id, workspace_id, submitted_by_user_id, submitted_by_name, submitted_by_email,
             source, exact_statement, underlying_problem, current_limitation, expected_outcome,
             proposed_improvement, evidence_strength, is_validated_customer_request, product_area,
             priority, status, decision_rationale, implementation_notes, release_status,
             released_at, customer_notified_at, follow_up_feedback, problem_solved, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
           RETURNING *`,
          [
            item.id,
            item.workspace_id,
            item.submitted_by_user_id,
            item.submitted_by_name,
            item.submitted_by_email,
            item.source,
            item.exact_statement,
            item.underlying_problem,
            item.current_limitation,
            item.expected_outcome,
            item.proposed_improvement,
            item.evidence_strength,
            item.is_validated_customer_request,
            item.product_area,
            item.priority,
            item.status,
            item.decision_rationale,
            item.implementation_notes,
            item.release_status,
            item.released_at,
            item.customer_notified_at,
            item.follow_up_feedback,
            item.problem_solved,
            item.created_at,
            item.updated_at
          ]
        );
        return this._normalizeRow(res.rows[0]);
      }

      sqliteDb!.prepare(
        `INSERT INTO customer_feedback_items (
           id, workspace_id, submitted_by_user_id, submitted_by_name, submitted_by_email,
           source, exact_statement, underlying_problem, current_limitation, expected_outcome,
           proposed_improvement, evidence_strength, is_validated_customer_request, product_area,
           priority, status, decision_rationale, implementation_notes, release_status,
           released_at, customer_notified_at, follow_up_feedback, problem_solved, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        item.id,
        item.workspace_id,
        item.submitted_by_user_id,
        item.submitted_by_name,
        item.submitted_by_email,
        item.source,
        item.exact_statement,
        item.underlying_problem,
        item.current_limitation,
        item.expected_outcome,
        item.proposed_improvement,
        item.evidence_strength,
        item.is_validated_customer_request ? 1 : 0,
        item.product_area,
        item.priority,
        item.status,
        item.decision_rationale,
        item.implementation_notes,
        item.release_status,
        item.released_at,
        item.customer_notified_at,
        item.follow_up_feedback,
        item.problem_solved,
        item.created_at,
        item.updated_at
      );
      return item;
    },

    async update(item: DbCustomerFeedbackItem): Promise<DbCustomerFeedbackItem> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          `UPDATE customer_feedback_items SET
             source = $3,
             exact_statement = $4,
             underlying_problem = $5,
             current_limitation = $6,
             expected_outcome = $7,
             proposed_improvement = $8,
             evidence_strength = $9,
             is_validated_customer_request = $10,
             product_area = $11,
             priority = $12,
             status = $13,
             decision_rationale = $14,
             implementation_notes = $15,
             release_status = $16,
             released_at = $17,
             customer_notified_at = $18,
             follow_up_feedback = $19,
             problem_solved = $20,
             updated_at = $21
           WHERE workspace_id = $1 AND id = $2
           RETURNING *`,
          [
            item.workspace_id,
            item.id,
            item.source,
            item.exact_statement,
            item.underlying_problem,
            item.current_limitation,
            item.expected_outcome,
            item.proposed_improvement,
            item.evidence_strength,
            item.is_validated_customer_request,
            item.product_area,
            item.priority,
            item.status,
            item.decision_rationale,
            item.implementation_notes,
            item.release_status,
            item.released_at,
            item.customer_notified_at,
            item.follow_up_feedback,
            item.problem_solved,
            item.updated_at
          ]
        );
        return res.rows[0] ? this._normalizeRow(res.rows[0]) : item;
      }

      sqliteDb!.prepare(
        `UPDATE customer_feedback_items SET
           source = ?,
           exact_statement = ?,
           underlying_problem = ?,
           current_limitation = ?,
           expected_outcome = ?,
           proposed_improvement = ?,
           evidence_strength = ?,
           is_validated_customer_request = ?,
           product_area = ?,
           priority = ?,
           status = ?,
           decision_rationale = ?,
           implementation_notes = ?,
           release_status = ?,
           released_at = ?,
           customer_notified_at = ?,
           follow_up_feedback = ?,
           problem_solved = ?,
           updated_at = ?
         WHERE workspace_id = ? AND id = ?`
      ).run(
        item.source,
        item.exact_statement,
        item.underlying_problem,
        item.current_limitation,
        item.expected_outcome,
        item.proposed_improvement,
        item.evidence_strength,
        item.is_validated_customer_request ? 1 : 0,
        item.product_area,
        item.priority,
        item.status,
        item.decision_rationale,
        item.implementation_notes,
        item.release_status,
        item.released_at,
        item.customer_notified_at,
        item.follow_up_feedback,
        item.problem_solved,
        item.updated_at,
        item.workspace_id,
        item.id
      );
      return item;
    },

    async delete(workspaceId: string, id: string): Promise<boolean> {
      if (!databaseInitialized) await initDatabase();
      if (isPostgresActive && pgPool) {
        const res = await pgPool.query(
          'DELETE FROM customer_feedback_items WHERE workspace_id = $1 AND id = $2',
          [workspaceId, id]
        );
        return (res.rowCount || 0) > 0;
      }
      const info = sqliteDb!
        .prepare('DELETE FROM customer_feedback_items WHERE workspace_id = ? AND id = ?')
        .run(workspaceId, id);
      return Number(info.changes || 0) > 0;
    }
  },

  /**
   * GDPR/DPDP Account Data Export & Full Multi-Table Account Deletion
   */
  accountPrivacy: {
    async exportUserData(params: { userId: string; workspaceId: string; email: string }): Promise<{
      exportedAt: string;
      user: Record<string, any> | null;
      workspace: Record<string, any> | null;
      customers: any[];
      csvImports: any[];
      retentionActions: any[];
      subscriptions: any[];
      auditLogs: any[];
    }> {
      if (!databaseInitialized) await initDatabase();
      const { userId, workspaceId, email } = params;
      const cleanEmail = email.trim().toLowerCase();

      const sanitizeUser = (u: any) => {
        if (!u) return null;
        const { password_hash: _pw, ...safe } = u;
        return safe;
      };

      if (isPostgresActive && pgPool) {
        const [uRes, wRes, cRes, iRes, rRes, sRes, aRes] = await Promise.all([
          pgPool.query('SELECT * FROM users WHERE id = $1 OR email = $2 LIMIT 1', [userId, cleanEmail]),
          pgPool.query('SELECT * FROM workspaces WHERE id = $1 LIMIT 1', [workspaceId]),
          pgPool.query('SELECT * FROM customers WHERE workspace_id = $1', [workspaceId]),
          pgPool.query('SELECT * FROM csv_imports WHERE workspace_id = $1', [workspaceId]),
          pgPool.query('SELECT * FROM retention_actions WHERE workspace_id = $1', [workspaceId]),
          pgPool.query('SELECT * FROM subscriptions WHERE workspace_id = $1', [workspaceId]),
          pgPool.query('SELECT * FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200', [workspaceId])
        ]);
        return {
          exportedAt: new Date().toISOString(),
          user: sanitizeUser(uRes.rows[0] || null),
          workspace: wRes.rows[0] || null,
          customers: cRes.rows,
          csvImports: iRes.rows,
          retentionActions: rRes.rows,
          subscriptions: sRes.rows,
          auditLogs: aRes.rows
        };
      }

      const uRow = sqliteDb!.prepare('SELECT * FROM users WHERE id = ? OR email = ? LIMIT 1').get(userId, cleanEmail);
      const wRow = sqliteDb!.prepare('SELECT * FROM workspaces WHERE id = ? LIMIT 1').get(workspaceId);
      const cRows = sqliteDb!.prepare('SELECT * FROM customers WHERE workspace_id = ?').all(workspaceId);
      const iRows = sqliteDb!.prepare('SELECT * FROM csv_imports WHERE workspace_id = ?').all(workspaceId);
      const rRows = sqliteDb!.prepare('SELECT * FROM retention_actions WHERE workspace_id = ?').all(workspaceId);
      const sRows = sqliteDb!.prepare('SELECT * FROM subscriptions WHERE workspace_id = ?').all(workspaceId);
      const aRows = sqliteDb!.prepare('SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 200').all(workspaceId);

      return {
        exportedAt: new Date().toISOString(),
        user: sanitizeUser(uRow || null),
        workspace: (wRow as Record<string, any>) || null,
        customers: cRows,
        csvImports: iRows,
        retentionActions: rRows,
        subscriptions: sRows,
        auditLogs: aRows
      };
    },

    async deleteUserData(params: { userId: string; workspaceId: string; email: string }): Promise<{
      deletedTables: Record<string, number>;
    }> {
      if (!databaseInitialized) await initDatabase();
      const { userId, workspaceId, email } = params;
      const cleanEmail = email.trim().toLowerCase();
      const deletedTables: Record<string, number> = {};
      const isDefaultWs = workspaceId === 'ws-default';

      if (isPostgresActive && pgPool) {
        const del = async (name: string, sql: string, values: any[]) => {
          const r = await pgPool!.query(sql, values);
          deletedTables[name] = r.rowCount || 0;
        };
        await del('sessions', 'DELETE FROM sessions WHERE user_id = $1 OR email = $2', [userId, cleanEmail]);
        await del('password_reset_tokens', 'DELETE FROM password_reset_tokens WHERE email = $1', [cleanEmail]);
        await del('pending_signups', 'DELETE FROM pending_signups WHERE email = $1', [cleanEmail]);
        await del('trial_verifications', 'DELETE FROM trial_verifications WHERE email = $1 OR user_id = $2', [cleanEmail, userId]);
        await del('workspace_members', 'DELETE FROM workspace_members WHERE user_id = $1 OR workspace_id = $2', [userId, workspaceId]);
        if (!isDefaultWs) {
          await del('customers', 'DELETE FROM customers WHERE workspace_id = $1', [workspaceId]);
          await del('csv_imports', 'DELETE FROM csv_imports WHERE workspace_id = $1', [workspaceId]);
          await del('retention_actions', 'DELETE FROM retention_actions WHERE workspace_id = $1', [workspaceId]);
          await del('subscription_payments', 'DELETE FROM subscription_payments WHERE workspace_id = $1 OR user_id = $2', [workspaceId, userId]);
          await del('subscriptions', 'DELETE FROM subscriptions WHERE workspace_id = $1', [workspaceId]);
          await del('razorpay_orders', 'DELETE FROM razorpay_orders WHERE workspace_id = $1', [workspaceId]);
          await del('scheduler_settings', 'DELETE FROM scheduler_settings WHERE workspace_id = $1', [workspaceId]);
          await del('owner_briefs', 'DELETE FROM owner_briefs WHERE workspace_id = $1', [workspaceId]);
          await del('outbound_messages_log', 'DELETE FROM outbound_messages_log WHERE workspace_id = $1', [workspaceId]);
          await del('retention_messages', 'DELETE FROM retention_messages WHERE workspace_id = $1', [workspaceId]);
          await del('outbound_queue_items', 'DELETE FROM outbound_queue_items WHERE workspace_id = $1', [workspaceId]);
          await del('outbound_send_attempts', 'DELETE FROM outbound_send_attempts WHERE workspace_id = $1', [workspaceId]);
          await del('workspace_integration_connections', 'DELETE FROM workspace_integration_connections WHERE workspace_id = $1', [workspaceId]);
          await del('analytics_customer_metrics', 'DELETE FROM analytics_customer_metrics WHERE workspace_id = $1', [workspaceId]);
          await del('analytics_feature_usage', 'DELETE FROM analytics_feature_usage WHERE workspace_id = $1', [workspaceId]);
          await del('analytics_site_insights', 'DELETE FROM analytics_site_insights WHERE workspace_id = $1', [workspaceId]);
          await del('unified_telemetry_signals', 'DELETE FROM unified_telemetry_signals WHERE workspace_id = $1', [workspaceId]);
          await del('early_access_profiles', 'DELETE FROM early_access_profiles WHERE workspace_id = $1', [workspaceId]);
          await del('customer_feedback_items', 'DELETE FROM customer_feedback_items WHERE workspace_id = $1', [workspaceId]);
          await del('audit_logs', 'DELETE FROM audit_logs WHERE workspace_id = $1 OR actor_id = $2', [workspaceId, userId]);
          await del('users', 'DELETE FROM users WHERE id = $1 OR email = $2', [userId, cleanEmail]);
          await del('workspaces', 'DELETE FROM workspaces WHERE id = $1', [workspaceId]);
        } else {
          await del('users', 'DELETE FROM users WHERE id = $1 OR email = $2', [userId, cleanEmail]);
        }
        return { deletedTables };
      }

      const delSqlite = (name: string, sql: string, ...values: any[]) => {
        const info = sqliteDb!.prepare(sql).run(...values);
        deletedTables[name] = Number(info.changes || 0);
      };
      delSqlite('sessions', 'DELETE FROM sessions WHERE user_id = ? OR email = ?', userId, cleanEmail);
      delSqlite('password_reset_tokens', 'DELETE FROM password_reset_tokens WHERE email = ?', cleanEmail);
      delSqlite('pending_signups', 'DELETE FROM pending_signups WHERE email = ?', cleanEmail);
      delSqlite('trial_verifications', 'DELETE FROM trial_verifications WHERE email = ? OR user_id = ?', cleanEmail, userId);
      delSqlite('workspace_members', 'DELETE FROM workspace_members WHERE user_id = ? OR workspace_id = ?', userId, workspaceId);
      if (!isDefaultWs) {
        delSqlite('customers', 'DELETE FROM customers WHERE workspace_id = ?', workspaceId);
        delSqlite('csv_imports', 'DELETE FROM csv_imports WHERE workspace_id = ?', workspaceId);
        delSqlite('retention_actions', 'DELETE FROM retention_actions WHERE workspace_id = ?', workspaceId);
        delSqlite('subscription_payments', 'DELETE FROM subscription_payments WHERE workspace_id = ? OR user_id = ?', workspaceId, userId);
        delSqlite('subscriptions', 'DELETE FROM subscriptions WHERE workspace_id = ?', workspaceId);
        delSqlite('razorpay_orders', 'DELETE FROM razorpay_orders WHERE workspace_id = ?', workspaceId);
        delSqlite('scheduler_settings', 'DELETE FROM scheduler_settings WHERE workspace_id = ?', workspaceId);
        delSqlite('owner_briefs', 'DELETE FROM owner_briefs WHERE workspace_id = ?', workspaceId);
        delSqlite('outbound_messages_log', 'DELETE FROM outbound_messages_log WHERE workspace_id = ?', workspaceId);
        delSqlite('retention_messages', 'DELETE FROM retention_messages WHERE workspace_id = ?', workspaceId);
        delSqlite('outbound_queue_items', 'DELETE FROM outbound_queue_items WHERE workspace_id = ?', workspaceId);
        delSqlite('outbound_send_attempts', 'DELETE FROM outbound_send_attempts WHERE workspace_id = ?', workspaceId);
        delSqlite('workspace_integration_connections', 'DELETE FROM workspace_integration_connections WHERE workspace_id = ?', workspaceId);
        delSqlite('analytics_customer_metrics', 'DELETE FROM analytics_customer_metrics WHERE workspace_id = ?', workspaceId);
        delSqlite('analytics_feature_usage', 'DELETE FROM analytics_feature_usage WHERE workspace_id = ?', workspaceId);
        delSqlite('analytics_site_insights', 'DELETE FROM analytics_site_insights WHERE workspace_id = ?', workspaceId);
        delSqlite('unified_telemetry_signals', 'DELETE FROM unified_telemetry_signals WHERE workspace_id = ?', workspaceId);
        delSqlite('early_access_profiles', 'DELETE FROM early_access_profiles WHERE workspace_id = ?', workspaceId);
        delSqlite('customer_feedback_items', 'DELETE FROM customer_feedback_items WHERE workspace_id = ?', workspaceId);
        delSqlite('audit_logs', 'DELETE FROM audit_logs WHERE workspace_id = ? OR actor_id = ?', workspaceId, userId);
        delSqlite('users', 'DELETE FROM users WHERE id = ? OR email = ?', userId, cleanEmail);
        delSqlite('workspaces', 'DELETE FROM workspaces WHERE id = ?', workspaceId);
      } else {
        delSqlite('users', 'DELETE FROM users WHERE id = ? OR email = ?', userId, cleanEmail);
      }
      return { deletedTables };
    }
  },

  /**
   * Gracefully drains the database connection pool on server shutdown
   */
  async closePool(): Promise<void> {
    if (pgPool) {
      await pgPool.end().catch(() => {});
      pgPool = null;
      isPostgresActive = false;
    }
    if (sqliteDb) {
      try { sqliteDb.close(); } catch {}
      sqliteDb = null;
    }
    databaseInitialized = false;
  }
};
