import { db, DbWorkspaceIntegrationConnection } from './db.ts';
import { decryptIntegrationCredentials, encryptIntegrationCredentials, maskCredentialHint } from './integrationCrypto.ts';
import {
  Customer,
  IntegrationCategoryKey,
  IntegrationConnectionState,
  IntegrationStatus,
  WhatsAppTemplateItem
} from '../src/types.ts';
import { computeAnalyticsAwareRiskScore } from './analyticsScoring.ts';
import { buildEvidenceSummary, selectSpecificNextAction, assessUrgency } from '../src/utils/weeklyAttentionEngine.ts';
import type { TelemetryProvenanceMap } from '../src/utils/telemetryProvenance.ts';
import { getCashfreeConfig } from './cashfree.ts';

export interface IntegrationCatalogEntry {
  id: string;
  name: string;
  category: IntegrationCategoryKey;
  categoryLabel: string;
  icon: string;
  description: string;
  dataImported: string;
  benefit: string;
  connectionType: 'oauth' | 'api_key' | 'workspace_google' | 'platform_channel' | 'infrastructure' | 'coming_soon';
  recommended: boolean;
  syncFrequency: 'Every 24 Hours' | 'Real-time' | 'Manual';
  permissionsRequired?: string[];
  availableDataTypes?: string[];
}

export const INTEGRATION_CATALOG: IntegrationCatalogEntry[] = [
  {
    id: 'cashfree',
    name: 'Cashfree Payments',
    category: 'billing',
    categoryLabel: 'Billing & Subscription Data',
    icon: 'CreditCard',
    description: 'Platform subscription checkout, verified webhooks, and billing status synchronization for Churnveda plans.',
    dataImported: 'Subscription orders, payment verification receipts, webhook lifecycle events, and refund status',
    benefit: 'Handles Churnveda SaaS subscription billing securely with server-verified HMAC webhooks.',
    connectionType: 'infrastructure',
    recommended: true,
    syncFrequency: 'Real-time',
    permissionsRequired: ['Server-side API Key', 'Webhook Secret'],
    availableDataTypes: ['Orders', 'Payments', 'Webhooks', 'Subscriptions']
  },
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'billing',
    categoryLabel: 'Billing & Subscription Data',
    icon: 'CreditCard',
    description: 'Planned future integration for Stripe subscription billing sync. Not currently active or connected.',
    dataImported: 'Customers, subscriptions, invoices, cancellations, renewal dates, and payment failures',
    benefit: 'Will automatically surface revenue at risk and failed invoice signals once launched.',
    connectionType: 'coming_soon',
    recommended: false,
    syncFrequency: 'Real-time',
    permissionsRequired: ['Read-only Connect OAuth (Planned)'],
    availableDataTypes: ['Subscriptions', 'Invoices', 'Renewals']
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Mail',
    description: 'Authorize your Gmail inbox to read customer email threads and send founder retention outreach.',
    dataImported: 'Recent customer reply threads and email conversation context (read & send with permission)',
    benefit: 'Send personalized retention check-ins directly from your own email address and spot silent accounts.',
    connectionType: 'workspace_google',
    recommended: true,
    syncFrequency: 'Manual'
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp Cloud API',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Smartphone',
    description: 'Deliver approved retention messages to consented customer phone numbers via Meta WhatsApp Cloud API.',
    dataImported: 'Delivery receipts, opt-out (STOP) webhook events, and verified sender status',
    benefit: 'Reach high-value founders faster on WhatsApp for urgent billing recovery and onboarding check-ins.',
    connectionType: 'platform_channel',
    recommended: true,
    syncFrequency: 'Real-time'
  },
  {
    id: 'resend',
    name: 'Resend',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Mail',
    description: 'Send transactional retention outreach and daily morning risk digests through your verified domain.',
    dataImported: 'Verified sender domain status, outbound email message IDs, and unsubscribe suppression',
    benefit: 'Reliable inbox delivery for automated retention campaigns and founder brief notifications.',
    connectionType: 'platform_channel',
    recommended: false,
    syncFrequency: 'Real-time'
  },
  {
    id: 'posthog',
    name: 'PostHog',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Sync customer product events, feature adoption, active users, and declining workflows from PostHog.',
    dataImported: 'Product events, unique users, person properties, feature frequency, and retention baselines',
    benefit: 'Automatically score feature adoption, spot missed workflows, and detect usage drops before renewal.',
    connectionType: 'api_key',
    recommended: true,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'mixpanel',
    name: 'Mixpanel',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Sync user profiles, feature adoption cohorts, and engagement drops from your Mixpanel project.',
    dataImported: 'User profiles, last seen dates, feature event activity, and weekly active cohorts',
    benefit: 'Distinguish activation gaps from disengagement and catch silent usage drops early.',
    connectionType: 'api_key',
    recommended: true,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'amplitude',
    name: 'Amplitude',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Connect Amplitude project metrics to track feature adoption velocity, active cohorts, and event trends.',
    dataImported: 'Event segmentation totals, unique users per feature, and matched user activity streams',
    benefit: 'Identify shrinking power-user workflows and low-adoption features across your customer base.',
    connectionType: 'api_key',
    recommended: true,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'ga4',
    name: 'Google Analytics 4',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'BarChart3',
    description: 'Connect a GA4 property via Service Account JSON or Google OAuth for traffic, engagement, and conversion trends.',
    dataImported: 'Aggregate sessions, engaged sessions, engagement rate, conversions, top pages, and devices',
    benefit: 'Pair macro web engagement and conversion shifts with customer-level retention intelligence.',
    connectionType: 'api_key',
    recommended: false,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'clarity',
    name: 'Microsoft Clarity',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Eye',
    description: 'Pull Clarity Data Export live insights on rage clicks, dead clicks, scroll depth, and script errors.',
    dataImported: 'Aggregate sessions, scroll depth, rage clicks, dead clicks, quickbacks, and top URLs (1–3 day window)',
    benefit: 'Surface UX friction hotspots like rage clicks and script errors that silently hurt retention.',
    connectionType: 'api_key',
    recommended: false,
    syncFrequency: 'Manual'
  },
  {
    id: 'intercom',
    name: 'Intercom',
    category: 'behavior',
    categoryLabel: 'Customer & Product Behavior',
    icon: 'MessageSquare',
    description: 'Ingest open support conversations, unresolved customer issues, and support friction signals.',
    dataImported: 'Customer contacts, open conversation counts, and unresolved support threads',
    benefit: 'Spot frustrated customers with unresolved tickets so customer success can intervene early.',
    connectionType: 'api_key',
    recommended: false,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    category: 'crm',
    categoryLabel: 'CRM & Customer Management',
    icon: 'Building2',
    description: 'Sync CRM account owners, lifecycle stages, and renewal pipeline notes.',
    dataImported: 'Company records, lifecycle stages, deal renewals, and CSM account ownership',
    benefit: 'Align customer success and account managers around unified retention priorities.',
    connectionType: 'coming_soon',
    recommended: false,
    syncFrequency: 'Every 24 Hours'
  },
  {
    id: 'freshdesk',
    name: 'Freshdesk',
    category: 'support',
    categoryLabel: 'Support & Feedback',
    icon: 'LifeBuoy',
    description: 'Connect Freshdesk via domain and API key to track open, pending, and unresolved customer tickets.',
    dataImported: 'Ticket counts, unresolved issues, priority levels, and requester email mapping',
    benefit: 'Detect repeated unresolved support friction early before customers escalate or cancel.',
    connectionType: 'api_key',
    recommended: false,
    syncFrequency: 'Every 24 Hours',
    permissionsRequired: ['Freshdesk API Key (Read Tickets & Contacts)'],
    availableDataTypes: ['Open Tickets', 'Pending Issues', 'Ticket Priority', 'Last Updated']
  },
  {
    id: 'zendesk',
    name: 'Zendesk',
    category: 'support',
    categoryLabel: 'Support & Feedback',
    icon: 'LifeBuoy',
    description: 'Connect Zendesk via subdomain, agent email, and API token to ingest open and escalated support tickets.',
    dataImported: 'Support tickets, status counts (open/pending/hold), and requester identity mapping',
    benefit: 'Automatically elevate churn risk when key accounts experience repeated support friction.',
    connectionType: 'api_key',
    recommended: false,
    syncFrequency: 'Every 24 Hours',
    permissionsRequired: ['Agent Email', 'Zendesk API Token (Read Tickets)'],
    availableDataTypes: ['Open Tickets', 'Escalations', 'Unresolved Threads']
  },
  {
    id: 'crisp',
    name: 'Crisp',
    category: 'support',
    categoryLabel: 'Support & Feedback',
    icon: 'MessageCircle',
    description: 'Monitor live chat support conversations and early onboarding questions.',
    dataImported: 'Live chat transcripts, unresolved conversations, and onboarding blockers',
    benefit: 'Identify customers struggling during onboarding before they abandon your product.',
    connectionType: 'coming_soon',
    recommended: false,
    syncFrequency: 'Every 24 Hours',
    permissionsRequired: ['Crisp API Token (Planned)'],
    availableDataTypes: ['Live Chat Conversations']
  },
  {
    id: 'neon_postgres',
    name: 'Neon PostgreSQL',
    category: 'database',
    categoryLabel: 'Platform Infrastructure',
    icon: 'Database',
    description: 'Managed relational database backing workspace isolation, telemetry signals, message approvals, and billing state.',
    dataImported: 'Authoritative workspace records, sessions, customer telemetry, and audit logs',
    benefit: 'ACID-compliant persistence with multi-tenant workspace isolation.',
    connectionType: 'infrastructure',
    recommended: false,
    syncFrequency: 'Real-time',
    permissionsRequired: ['Server-side DATABASE_URL'],
    availableDataTypes: ['Workspaces', 'Customers', 'Signals', 'Approvals', 'Billing']
  },
  {
    id: 'firebase_firestore',
    name: 'Firebase / Firestore',
    category: 'database',
    categoryLabel: 'Platform Infrastructure',
    icon: 'Database',
    description: 'Cloud document mirror and Google Authentication identity provider.',
    dataImported: 'Synced workspace mirror documents and Google OAuth authentication state',
    benefit: 'Enables Google Sign-In popup auth and workspace cloud backup.',
    connectionType: 'infrastructure',
    recommended: false,
    syncFrequency: 'Real-time',
    permissionsRequired: ['Firebase Web Config / Server Credentials'],
    availableDataTypes: ['Auth Identity', 'Mirrored Documents']
  }
];

function applySharedAttentionScoring(customer: Customer): Customer {
  const scored = computeAnalyticsAwareRiskScore(customer, null);
  const enriched: Customer = {
    ...customer,
    riskScore: scored.riskScore,
    riskCategory: scored.riskCategory,
    riskConfidence: scored.riskConfidence,
    riskDataSource: scored.riskDataSource,
    scoringSource: scored.scoringSource,
    analysisOrigin: scored.analysisOrigin,
    urgencyLevel: scored.urgencyLevel,
    urgencyLabel: scored.urgencyLabel,
    actionWindow: scored.actionWindow,
    urgencyReason: scored.urgencyReason,
    topFactors: scored.topFactors,
    churnProbability: scored.churnProbability,
    recommendedAction: scored.recommendedAction,
    riskDimensions: scored.riskDimensions,
    trendDirection: scored.trendDirection,
    scoringModelVersion: scored.scoringModelVersion,
    isAiAnalyzed: false,
    lastAnalyzedAt: new Date().toISOString()
  };
  const urgency = assessUrgency(enriched);
  const evidence = buildEvidenceSummary(enriched, urgency);
  const nextAct = selectSpecificNextAction(enriched, urgency);
  return {
    ...enriched,
    evidencePoints: evidence.evidencePoints,
    missingSignals: evidence.missingSignals,
    behavioralBaselineContext: evidence.behavioralBaselineContext,
    recommendedAction: scored.riskCategory === 'Insufficient Data' ? scored.recommendedAction : nextAct.concreteNextAction,
    riskTrend: scored.riskCategory === 'Insufficient Data' ? [] : [{ month: 'Current', score: scored.riskScore }]
  };
}

/**
 * Pure, testable mapper converting a single Stripe customer + subscriptions + invoices
 * into a Churnveda Customer record without fabricating login, usage, support, email,
 * or renewal telemetry.
 */
export function mapStripeCustomerToChurnveda(params: {
  workspaceId: string;
  stripeCustomer: any;
  subscriptions: any[];
  invoices: any[];
  nowMs?: number;
}): Customer | null {
  const { workspaceId, stripeCustomer: sc, subscriptions: custSubs, invoices: custInvs } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!sc?.id || sc.deleted) return null;

  let mrrUsd = 0;
  let hasMrrFromSub = false;
  let planName: Customer['plan'] = 'Unassigned';
  let subStatusRaw: string | undefined = undefined;
  let renewalDays: number | null = null;
  let renewalDateIso: string | undefined = undefined;

  const matchExplicitPlan = (label?: unknown): Customer['plan'] | null => {
    const s = String(label || '').trim().toLowerCase();
    if (!s) return null;
    if (/\b(starter|basic|tier\s*1)\b/.test(s)) return 'Starter';
    if (/\benterprise\b/.test(s)) return 'Enterprise';
    if (/\b(pro|professional|premium|tier\s*3)\b/.test(s)) return 'Pro';
    if (/\b(growth|standard|tier\s*2)\b/.test(s)) return 'Growth';
    return null;
  };

  // Prefer active/trialing/past_due/unpaid subscriptions over historical canceled ones
  const activeOrPendingSub = custSubs.find((s) =>
    ['active', 'trialing', 'past_due', 'unpaid'].includes(String(s?.status || ''))
  );
  const primarySub = activeOrPendingSub || custSubs[0];

  if (primarySub) {
    subStatusRaw = primarySub.status ? String(primarySub.status) : undefined;
    const periodEndSec = Number(primarySub.current_period_end);
    if (Number.isFinite(periodEndSec) && periodEndSec > 0) {
      const periodEndMs = periodEndSec * 1000;
      renewalDateIso = new Date(periodEndMs).toISOString().split('T')[0];
      // Preserve genuine 0-day renewal; never invent 30 when missing
      renewalDays = Math.max(0, Math.round((periodEndMs - nowMs) / 86400000));
    }

    const items = Array.isArray(primarySub.items?.data) ? primarySub.items.data : [];
    for (const item of items) {
      const price = item?.price || item?.plan;
      if (!price) continue;
      if (planName === 'Unassigned') {
        const explicitPlan =
          matchExplicitPlan(price.nickname) ||
          matchExplicitPlan(price.metadata?.plan) ||
          matchExplicitPlan(typeof price.product === 'object' ? price.product?.name : undefined) ||
          matchExplicitPlan(item.plan?.nickname);
        if (explicitPlan) planName = explicitPlan;
      }
      const rawUnit = price.unit_amount ?? price.amount;
      if (rawUnit === undefined || rawUnit === null) continue;
      const unitAmount = Number(rawUnit) / 100;
      if (!Number.isFinite(unitAmount)) continue;
      hasMrrFromSub = true;
      const qty = Number(item.quantity ?? 1);
      const interval = price.recurring?.interval || price.interval || 'month';
      const intervalCount = Math.max(1, Number(price.recurring?.interval_count || price.interval_count || 1));
      if (interval === 'year') {
        mrrUsd += (unitAmount * qty) / (12 * intervalCount);
      } else if (interval === 'week') {
        mrrUsd += (unitAmount * qty * 4.33) / intervalCount;
      } else if (interval === 'day') {
        mrrUsd += (unitAmount * qty * 30) / intervalCount;
      } else {
        mrrUsd += (unitAmount * qty) / intervalCount;
      }
    }
  }

  const failedInv =
    custInvs.find((i) => i?.status === 'open' && Number(i?.attempt_count || 0) > 0) ||
    custInvs.find((i) => i?.status === 'uncollectible');
  const retriedInv = custInvs.some((i) => Number(i?.attempt_count || 0) > 1 && i?.paid);
  const paymentStatus: Customer['paymentStatus'] =
    subStatusRaw === 'past_due' || subStatusRaw === 'unpaid' || Boolean(failedInv)
      ? 'Failed'
      : retriedInv
      ? 'Retried'
      : 'Current';

  // Distinguish payment failure / past_due / cancel_at_period_end from actual churn:
  // Only classify as churned when no active/trialing/past_due/unpaid sub exists AND the subscription status is 'canceled'.
  const hasLiveOrPastDueSub = Boolean(activeOrPendingSub);
  const isActuallyCanceled =
    !hasLiveOrPastDueSub &&
    subStatusRaw === 'canceled' &&
    !primarySub?.cancel_at_period_end;
  const mappedStatus: Customer['status'] = isActuallyCanceled ? 'churned' : 'active';

  const email = String(sc.email || `stripe_${sc.id}@customer.local`).trim().toLowerCase();
  const name = String(sc.name || sc.description || email.split('@')[0] || sc.id).trim();
  const domain = email.includes('@') ? email.split('@')[1] : 'stripe-customer.local';
  const createdSec = Number(sc.created);
  const createdDate =
    Number.isFinite(createdSec) && createdSec > 0
      ? new Date(createdSec * 1000).toISOString().split('T')[0]
      : nowIso.split('T')[0];

  const roundedMrr = hasMrrFromSub ? Math.round(mrrUsd * 100) / 100 : 0;

  // Record provenance ONLY for fields Stripe actually supplies.
  const provenance: TelemetryProvenanceMap = {
    paymentStatus: { source: 'stripe', basis: 'measured', updatedAt: nowIso, provider: 'stripe' }
  };
  if (hasMrrFromSub) {
    provenance.mrr = { source: 'stripe', basis: 'calculated', updatedAt: nowIso, provider: 'stripe' };
  }
  if (renewalDays !== null) {
    provenance.renewalDaysLeft = { source: 'stripe', basis: 'calculated', updatedAt: nowIso, provider: 'stripe' };
  }

  const baseCustomer: Customer = {
    id: `stripe_${sc.id}`,
    customerId: `stripe_${sc.id}`,
    workspaceId,
    name,
    email,
    companyDomain: domain,
    plan: planName,
    mrr: roundedMrr,
    ltv: hasMrrFromSub ? Math.round(roundedMrr * 12 * 100) / 100 : 0,
    customerSince: createdDate,
    // Stripe does NOT provide product login, usage trend, support tickets, or email engagement.
    lastLoginDays: null,
    openTicketsCount: null,
    paymentStatus,
    usageTrendPercentage: null,
    emailOpenRate: null,
    subscriptionStatus: subStatusRaw,
    riskScore: 0,
    riskCategory: 'Insufficient Data',
    topFactors: [],
    churnProbability: { day30: 0, day60: 0, day90: 0 },
    recommendedAction: '',
    renewalDaysLeft: renewalDays,
    renewal_date: renewalDateIso,
    lastAnalyzedAt: nowIso,
    lastSyncedAt: nowIso,
    isAiAnalyzed: false,
    scoringSource: 'insufficient-data',
    supportTickets: [],
    paymentHistory: custInvs.slice(0, 6).map((inv) => ({
      id: String(inv.id),
      date:
        Number.isFinite(Number(inv.created)) && Number(inv.created) > 0
          ? new Date(Number(inv.created) * 1000).toISOString().split('T')[0]
          : createdDate,
      amount: Math.round((Number(inv.amount_due || inv.amount_paid || 0) / 100) * 100) / 100,
      status: inv.paid ? 'Succeeded' : inv.status === 'open' ? 'Retried' : 'Failed',
      invoiceId: String(inv.number || inv.id)
    })),
    loginHistory: [],
    riskTrend: [],
    status: mappedStatus,
    isDemo: false,
    telemetryProvenance: provenance
  };

  return applySharedAttentionScoring(baseCustomer);
}

export async function buildWorkspaceIntegrationsList(workspaceId: string): Promise<IntegrationStatus[]> {
  const storedRows = await db.integrationConnections.listByWorkspace(workspaceId).catch(() => [] as DbWorkspaceIntegrationConnection[]);
  const storedByProvider = new Map<string, DbWorkspaceIntegrationConnection>(
    storedRows.map((row) => [row.provider_id, row])
  );

  const envWaConfigured = Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN?.trim() &&
      process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() &&
      process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim()
  );
  const envResendConfigured = Boolean(process.env.RESEND_API_KEY?.trim());
  const envResendFrom = (process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev').trim();
  const dbHealth = await db.getHealth().catch(() => null);

  return INTEGRATION_CATALOG.map((item) => {
    const baseMeta = {
      permissionsRequired: item.permissionsRequired || [],
      availableDataTypes: item.availableDataTypes || [item.dataImported]
    };

    if (item.connectionType === 'coming_soon') {
      return {
        ...item,
        ...baseMeta,
        status: 'coming_soon' as IntegrationConnectionState,
        authStatus: 'unavailable' as const,
        isConnected: false,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: 'Coming Soon',
        accountLabel: null,
        lastError: null,
        webhookStatus: null
      };
    }

    if (item.id === 'cashfree') {
      const cf = getCashfreeConfig();
      const status: IntegrationConnectionState =
        cf.configured ? 'connected' : cf.configError === 'MISSING_CREDENTIALS' ? 'not_connected' : 'error';
      return {
        ...item,
        ...baseMeta,
        status,
        authStatus: cf.configured ? ('platform_managed' as const) : ('unauthenticated' as const),
        isConnected: cf.configured,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: cf.configured
          ? `Configured (${cf.mode === 'production' ? 'Live' : 'Sandbox'})`
          : cf.configError === 'MISSING_CREDENTIALS'
          ? 'Not Configured'
          : `Configuration Error (${cf.configError})`,
        accountLabel: cf.configured ? `Cashfree ${cf.mode === 'production' ? 'Production' : 'Sandbox'}` : null,
        lastError: cf.configured || cf.configError === 'MISSING_CREDENTIALS' ? null : cf.configError || 'Invalid credentials',
        webhookStatus: cf.webhookSecret ? 'HMAC Secret Set' : 'Pending Secret'
      };
    }

    if (item.id === 'neon_postgres') {
      const isPg = dbHealth?.engine === 'postgresql';
      const isHealthy = dbHealth?.status === 'ok' || dbHealth?.status === 'healthy';
      return {
        ...item,
        ...baseMeta,
        status: isPg && isHealthy ? ('live' as IntegrationConnectionState) : ('not_connected' as IntegrationConnectionState),
        authStatus: isPg ? ('platform_managed' as const) : ('unauthenticated' as const),
        isConnected: isPg && isHealthy,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: isPg
          ? `Live (PostgreSQL${dbHealth?.isPersistent ? ' · persistent' : ''})`
          : `Local Fallback (${dbHealth?.engine || 'unavailable'})`,
        accountLabel: isPg ? 'Neon PostgreSQL' : 'SQLite Local DB',
        lastError: null,
        webhookStatus: null
      };
    }

    if (item.id === 'firebase_firestore') {
      const fbProject = (process.env.FIREBASE_PROJECT_ID || '').trim();
      const hasConfig = Boolean(fbProject);
      return {
        ...item,
        ...baseMeta,
        status: hasConfig ? ('connected' as IntegrationConnectionState) : ('not_connected' as IntegrationConnectionState),
        authStatus: hasConfig ? ('platform_managed' as const) : ('unauthenticated' as const),
        isConnected: hasConfig,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: hasConfig ? `Configured (${fbProject})` : 'Not Configured on Server',
        accountLabel: hasConfig ? fbProject : null,
        lastError: null,
        webhookStatus: null
      };
    }

    const row = storedByProvider.get(item.id);
    if (row) {
      const state: IntegrationConnectionState =
        row.status === 'connected' ? 'connected' : row.status === 'error' ? 'error' : 'not_connected';
      return {
        ...item,
        ...baseMeta,
        status: state,
        authStatus: state === 'connected' ? ('authenticated' as const) : state === 'error' ? ('error' as const) : ('unauthenticated' as const),
        isConnected: state === 'connected',
        lastSyncAt: row.last_sync_at || null,
        syncedRecordsCount: Number(row.synced_records_count || 0),
        statusText:
          state === 'connected'
            ? row.metadata_json?.statusText || 'Connected'
            : state === 'error'
            ? row.last_error || 'Connection Error'
            : 'Not Connected',
        accountLabel: row.account_label || null,
        lastError: row.last_error || null,
        webhookStatus: row.metadata_json?.webhookStatus || null
      };
    }

    // Platform-level env fallback ONLY for WhatsApp Cloud API & Resend when no workspace override exists
    if (item.id === 'whatsapp' && envWaConfigured) {
      return {
        ...item,
        ...baseMeta,
        status: 'connected',
        authStatus: 'platform_managed',
        isConnected: true,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: 'Connected (Workspace Outbound Ready)',
        accountLabel: `Phone ID ${maskCredentialHint(process.env.WHATSAPP_PHONE_NUMBER_ID, 4, 4)}`,
        lastError: null,
        webhookStatus: process.env.WHATSAPP_APP_SECRET ? 'Webhook Active' : 'Pending Webhook Secret'
      };
    }

    if (item.id === 'resend' && envResendConfigured) {
      return {
        ...item,
        ...baseMeta,
        status: 'connected',
        authStatus: 'platform_managed',
        isConnected: true,
        lastSyncAt: null,
        syncedRecordsCount: 0,
        statusText: 'Connected (Email Delivery Active)',
        accountLabel: envResendFrom,
        lastError: null,
        webhookStatus: null
      };
    }

    return {
      ...item,
      ...baseMeta,
      status: 'not_connected',
      authStatus: 'unauthenticated',
      isConnected: false,
      lastSyncAt: null,
      syncedRecordsCount: 0,
      statusText: 'Not Connected',
      accountLabel: null,
      lastError: null,
      webhookStatus: null
    };
  });
}

export async function getEffectiveWhatsAppConfig(workspaceId: string): Promise<{
  configured: boolean;
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  source: 'workspace' | 'environment' | 'none';
}> {
  const row = await db.integrationConnections.get(workspaceId, 'whatsapp').catch(() => null);
  if (row && row.status === 'connected' && row.encrypted_credentials) {
    const creds = decryptIntegrationCredentials(row.encrypted_credentials);
    if (creds?.accessToken && creds?.phoneNumberId && creds?.businessAccountId) {
      return {
        configured: true,
        accessToken: String(creds.accessToken),
        phoneNumberId: String(creds.phoneNumberId),
        businessAccountId: String(creds.businessAccountId),
        source: 'workspace'
      };
    }
  }

  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const businessAccountId = (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
  if (accessToken && phoneNumberId && businessAccountId) {
    return { configured: true, accessToken, phoneNumberId, businessAccountId, source: 'environment' };
  }
  return { configured: false, accessToken: '', phoneNumberId: '', businessAccountId: '', source: 'none' };
}

export async function getEffectiveResendConfig(workspaceId: string): Promise<{
  configured: boolean;
  apiKey: string;
  fromEmail: string;
  source: 'workspace' | 'environment' | 'none';
}> {
  const row = await db.integrationConnections.get(workspaceId, 'resend').catch(() => null);
  if (row && row.status === 'connected' && row.encrypted_credentials) {
    const creds = decryptIntegrationCredentials(row.encrypted_credentials);
    if (creds?.apiKey) {
      return {
        configured: true,
        apiKey: String(creds.apiKey),
        fromEmail: String(creds.fromEmail || process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev'),
        source: 'workspace'
      };
    }
  }
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev').trim();
  if (apiKey) {
    return { configured: true, apiKey, fromEmail, source: 'environment' };
  }
  return { configured: false, apiKey: '', fromEmail, source: 'none' };
}

// ---------------------------------------------------------------------------
// REAL STRIPE CONNECT OAUTH & DATA SYNC
// ---------------------------------------------------------------------------
export async function exchangeStripeConnectCode(code: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  stripeUserId: string;
  livemode: boolean;
  scope?: string;
}> {
  const stripeSecret = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!stripeSecret) {
    throw new Error('Stripe platform secret key (STRIPE_SECRET_KEY) is not configured.');
  }
  const params = new URLSearchParams({
    client_secret: stripeSecret,
    code,
    grant_type: 'authorization_code'
  });
  const res = await fetch('https://connect.stripe.com/oauth/token', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || !data?.access_token || !data?.stripe_user_id) {
    throw new Error(data?.error_description || data?.error || `Stripe OAuth token exchange failed (${res.status}).`);
  }
  return {
    accessToken: String(data.access_token),
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
    stripeUserId: String(data.stripe_user_id),
    livemode: Boolean(data.livemode),
    scope: data.scope ? String(data.scope) : undefined
  };
}

export async function fetchStripeAccountDetails(accessToken: string, stripeUserId?: string): Promise<{
  accountName: string;
  email?: string;
}> {
  try {
    const res = await fetch('https://api.stripe.com/v1/account', {
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });
    const data = await res.json().catch(() => ({} as any));
    if (res.ok && data?.id) {
      const displayName =
        data.settings?.dashboard?.display_name ||
        data.business_profile?.name ||
        data.email ||
        data.id;
      return { accountName: String(displayName), email: data.email };
    }
  } catch {
    // fallback below
  }
  return { accountName: stripeUserId || 'Stripe Connected Account' };
}

export async function deauthorizeStripeConnectAccount(stripeUserId: string): Promise<void> {
  const clientId = (process.env.STRIPE_CLIENT_ID || '').trim();
  const stripeSecret = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!clientId || !stripeSecret || !stripeUserId) return;
  try {
    const params = new URLSearchParams({
      client_id: clientId,
      stripe_user_id: stripeUserId
    });
    await fetch('https://connect.stripe.com/oauth/deauthorize', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${stripeSecret}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });
  } catch {
    // Non-fatal: always remove local credentials regardless of remote revoke status
  }
}

export async function syncStripeWorkspaceCustomers(
  workspaceId: string,
  accessToken: string
): Promise<{ syncedCount: number; customers: Customer[] }> {
  const headers = { Authorization: `Bearer ${accessToken}` };

  const [custRes, subRes, invRes] = await Promise.all([
    fetch('https://api.stripe.com/v1/customers?limit=50', { headers, signal: AbortSignal.timeout(15000) }),
    fetch('https://api.stripe.com/v1/subscriptions?limit=50&status=all', { headers, signal: AbortSignal.timeout(15000) }),
    fetch('https://api.stripe.com/v1/invoices?limit=50', { headers, signal: AbortSignal.timeout(15000) })
  ]);

  const custData = await custRes.json().catch(() => ({} as any));
  if (!custRes.ok) {
    throw new Error(custData?.error?.message || `Stripe customers API failed (${custRes.status}).`);
  }
  const subData = subRes.ok ? await subRes.json().catch(() => ({ data: [] })) : { data: [] };
  const invData = invRes.ok ? await invRes.json().catch(() => ({ data: [] })) : { data: [] };

  const stripeCustomers: any[] = Array.isArray(custData?.data) ? custData.data : [];
  const stripeSubs: any[] = Array.isArray(subData?.data) ? subData.data : [];
  const stripeInvoices: any[] = Array.isArray(invData?.data) ? invData.data : [];

  const subsByCustomer = new Map<string, any[]>();
  for (const s of stripeSubs) {
    const cid = typeof s.customer === 'string' ? s.customer : s.customer?.id;
    if (!cid) continue;
    const arr = subsByCustomer.get(cid) || [];
    arr.push(s);
    subsByCustomer.set(cid, arr);
  }

  const invoicesByCustomer = new Map<string, any[]>();
  for (const inv of stripeInvoices) {
    const cid = typeof inv.customer === 'string' ? inv.customer : inv.customer?.id;
    if (!cid) continue;
    const arr = invoicesByCustomer.get(cid) || [];
    arr.push(inv);
    invoicesByCustomer.set(cid, arr);
  }

  const mappedCustomers: Customer[] = [];

  for (const sc of stripeCustomers) {
    const mapped = mapStripeCustomerToChurnveda({
      workspaceId,
      stripeCustomer: sc,
      subscriptions: subsByCustomer.get(sc?.id) || [],
      invoices: invoicesByCustomer.get(sc?.id) || []
    });
    if (mapped) mappedCustomers.push(mapped);
  }

  return { syncedCount: mappedCustomers.length, customers: mappedCustomers };
}

// ---------------------------------------------------------------------------
// REAL INTERCOM VERIFICATION & SYNC
// ---------------------------------------------------------------------------
export async function verifyIntercomCredentials(accessToken: string): Promise<{ accountLabel: string }> {
  const token = accessToken.trim();
  if (token.length < 12) {
    throw new Error('Invalid Intercom access token.');
  }
  const res = await fetch('https://api.intercom.io/me', {
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Intercom-Version': '2.10'
    }
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new Error(data?.errors?.[0]?.message || `Intercom authentication failed (${res.status}).`);
  }
  return { accountLabel: String(data?.app?.name || data?.email || data?.name || 'Intercom Workspace') };
}

export async function syncIntercomWorkspaceSignals(
  workspaceId: string,
  accessToken: string,
  existingCustomers: Customer[]
): Promise<{ syncedCount: number; updatedCustomers: Customer[] }> {
  const headers = {
    Authorization: `Bearer ${accessToken.trim()}`,
    Accept: 'application/json',
    'Intercom-Version': '2.10'
  };
  const convRes = await fetch('https://api.intercom.io/conversations?per_page=30', {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  const convData = await convRes.json().catch(() => ({} as any));
  if (!convRes.ok) {
    throw new Error(convData?.errors?.[0]?.message || `Intercom conversations sync failed (${convRes.status}).`);
  }
  const conversations: any[] = Array.isArray(convData?.conversations) ? convData.conversations : [];
  const openCountByEmail = new Map<string, number>();

  for (const conv of conversations) {
    if (conv.state !== 'open') continue;
    const email = String(conv.source?.author?.email || '').trim().toLowerCase();
    if (email) {
      openCountByEmail.set(email, (openCountByEmail.get(email) || 0) + 1);
    }
  }

  const updatedCustomers: Customer[] = [];
  for (const c of existingCustomers) {
    if ((c.workspaceId || 'ws-default') !== workspaceId) continue;
    const email = (c.email || '').trim().toLowerCase();
    if (email && openCountByEmail.has(email)) {
      const openTickets = openCountByEmail.get(email)!;
      const nowIso = new Date().toISOString();
      const updated = applySharedAttentionScoring({
        ...c,
        openTicketsCount: openTickets,
        open_support_tickets: openTickets,
        lastSyncedAt: nowIso,
        telemetryProvenance: {
          ...(c.telemetryProvenance || {}),
          openTicketsCount: { source: 'support_integration', basis: 'measured', updatedAt: nowIso, provider: 'intercom' }
        }
      });
      updatedCustomers.push(updated);
    }
  }

  return { syncedCount: conversations.length, updatedCustomers };
}

// ---------------------------------------------------------------------------
// REAL MIXPANEL VERIFICATION & ENGAGE SYNC
// ---------------------------------------------------------------------------
export async function verifyMixpanelCredentials(
  projectId: string,
  serviceAccountUser: string,
  serviceAccountSecret: string
): Promise<{ accountLabel: string }> {
  const pid = projectId.trim();
  const user = serviceAccountUser.trim();
  const sec = serviceAccountSecret.trim();
  if (!pid || !user || !sec) {
    throw new Error('Project ID, Service Account Username, and Service Account Secret are required.');
  }
  const basic = Buffer.from(`${user}:${sec}`).toString('base64');
  const res = await fetch(`https://mixpanel.com/api/query/engage?project_id=${encodeURIComponent(pid)}`, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ limit: '1' }).toString()
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `Mixpanel API authentication failed (${res.status}).`);
  }
  return { accountLabel: `Project ${pid}` };
}

export async function syncMixpanelWorkspaceSignals(
  workspaceId: string,
  projectId: string,
  serviceAccountUser: string,
  serviceAccountSecret: string,
  existingCustomers: Customer[]
): Promise<{ syncedCount: number; updatedCustomers: Customer[] }> {
  const basic = Buffer.from(`${serviceAccountUser.trim()}:${serviceAccountSecret.trim()}`).toString('base64');
  const res = await fetch(`https://mixpanel.com/api/query/engage?project_id=${encodeURIComponent(projectId.trim())}`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ limit: '50' }).toString()
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `Mixpanel engage query failed (${res.status}).`);
  }
  const results: any[] = Array.isArray(data?.results) ? data.results : [];
  const lastSeenByEmail = new Map<string, number>();

  for (const r of results) {
    const props = r?.$properties || {};
    const email = String(props.$email || props.email || '').trim().toLowerCase();
    const lastSeen = props.$last_seen ? new Date(props.$last_seen).getTime() : NaN;
    if (email && Number.isFinite(lastSeen)) {
      const daysAgo = Math.max(0, Math.floor((Date.now() - lastSeen) / 86400000));
      lastSeenByEmail.set(email, daysAgo);
    }
  }

  const updatedCustomers: Customer[] = [];
  for (const c of existingCustomers) {
    if ((c.workspaceId || 'ws-default') !== workspaceId) continue;
    const email = (c.email || '').trim().toLowerCase();
    if (email && lastSeenByEmail.has(email)) {
      const daysAgo = lastSeenByEmail.get(email)!;
      const nowIso = new Date().toISOString();
      const updated = applySharedAttentionScoring({
        ...c,
        lastLoginDays: daysAgo,
        last_login_days_ago: daysAgo,
        lastSyncedAt: nowIso,
        telemetryProvenance: {
          ...(c.telemetryProvenance || {}),
          lastLoginDays: { source: 'product_analytics', basis: 'measured', updatedAt: nowIso, provider: 'mixpanel' }
        }
      });
      updatedCustomers.push(updated);
    }
  }

  return { syncedCount: results.length, updatedCustomers };
}

export async function saveEncryptedWorkspaceConnection(params: {
  workspaceId: string;
  providerId: string;
  accountLabel: string;
  credentials: Record<string, unknown>;
  syncedRecordsCount?: number;
  metadata?: Record<string, unknown>;
  statusText?: string;
}): Promise<void> {
  const encrypted = encryptIntegrationCredentials(params.credentials);
  const now = new Date().toISOString();
  await db.integrationConnections.upsert({
    workspace_id: params.workspaceId,
    provider_id: params.providerId,
    status: 'connected',
    account_label: params.accountLabel,
    encrypted_credentials: encrypted,
    metadata_json: {
      ...(params.metadata || {}),
      statusText: params.statusText || 'Connected'
    },
    last_sync_at: params.syncedRecordsCount !== undefined ? now : null,
    synced_records_count: params.syncedRecordsCount ?? 0,
    last_error: null
  });
}

// ---------------------------------------------------------------------------
// META WHATSAPP CLOUD API — TEMPLATE RETRIEVAL & PAYLOAD BUILDER
// ---------------------------------------------------------------------------
export async function fetchWhatsAppMessageTemplates(params: {
  accessToken: string;
  businessAccountId: string;
  fetchFn?: typeof fetch;
}): Promise<{ templates: WhatsAppTemplateItem[] }> {
  const fetcher = params.fetchFn || fetch;
  const wabaId = String(params.businessAccountId || '').trim();
  const token = String(params.accessToken || '').trim();
  if (!wabaId || !token) {
    throw new Error('WhatsApp Business Account ID and Access Token are required to retrieve message templates.');
  }
  const url = `https://graph.facebook.com/v18.0/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,status,category,language,components&limit=50`;
  const res = await fetcher(url, {
    signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Meta WhatsApp templates API returned HTTP ${res.status}.`);
  }
  const rawList: any[] = Array.isArray(data?.data) ? data.data : [];
  const templates: WhatsAppTemplateItem[] = rawList.map((t) => {
    const bodyComp = Array.isArray(t?.components) ? t.components.find((c: any) => c?.type === 'BODY') : null;
    return {
      id: String(t?.id || t?.name || ''),
      name: String(t?.name || ''),
      status: String(t?.status || 'UNKNOWN'),
      category: String(t?.category || 'UTILITY'),
      language: String(t?.language || 'en_US'),
      bodyText: typeof bodyComp?.text === 'string' ? bodyComp.text : undefined
    };
  });
  return { templates };
}

export function buildWhatsAppOutboundPayload(params: {
  toNormalized: string;
  textBody: string;
  templateName?: string;
  templateLanguage?: string;
  templateParams?: string[];
}): Record<string, unknown> {
  const tplName = String(params.templateName || '').trim();
  if (tplName) {
    const components =
      Array.isArray(params.templateParams) && params.templateParams.length > 0
        ? [
            {
              type: 'body',
              parameters: params.templateParams.slice(0, 10).map((val) => ({
                type: 'text',
                text: String(val).slice(0, 500)
              }))
            }
          ]
        : undefined;
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.toNormalized,
      type: 'template',
      template: {
        name: tplName,
        language: { code: String(params.templateLanguage || 'en_US').trim() || 'en_US' },
        ...(components ? { components } : {})
      }
    };
  }
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: params.toNormalized,
    type: 'text',
    text: {
      preview_url: false,
      body: params.textBody
    }
  };
}

// ---------------------------------------------------------------------------
// REAL FRESHDESK SUPPORT CONNECTOR (SSRF-SAFE DOMAIN + API KEY BASIC AUTH)
// ---------------------------------------------------------------------------
export function validateSafeSubdomainHost(rawInput: string, suffix: string): string {
  let clean = String(rawInput || '').trim().toLowerCase();
  clean = clean.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(new RegExp(`${suffix.replace(/\./g, '\\.')}$`), '');
  if (!clean || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(clean)) {
    throw new Error(`Invalid subdomain "${rawInput}". Provide only the workspace subdomain (letters, numbers, hyphens).`);
  }
  if (clean === 'localhost' || clean === 'internal') {
    throw new Error('Disallowed subdomain hostname.');
  }
  return `${clean}${suffix}`;
}

export async function verifyFreshdeskCredentials(
  domain: string,
  apiKey: string,
  fetchFn: typeof fetch = fetch
): Promise<{ accountLabel: string; host: string }> {
  const host = validateSafeSubdomainHost(domain, '.freshdesk.com');
  const key = String(apiKey || '').trim();
  if (key.length < 8) {
    throw new Error('A valid Freshdesk API key is required.');
  }
  const basic = Buffer.from(`${key}:X`).toString('base64');
  const res = await fetchFn(`https://${host}/api/v2/tickets?per_page=1`, {
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json'
    }
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({} as any));
    throw new Error(errData?.description || errData?.message || `Freshdesk authentication failed (${res.status}).`);
  }
  return { accountLabel: host, host };
}

export async function syncFreshdeskWorkspaceSignals(
  workspaceId: string,
  domain: string,
  apiKey: string,
  existingCustomers: Customer[],
  fetchFn: typeof fetch = fetch
): Promise<{ syncedCount: number; updatedCustomers: Customer[] }> {
  const host = validateSafeSubdomainHost(domain, '.freshdesk.com');
  const basic = Buffer.from(`${String(apiKey || '').trim()}:X`).toString('base64');
  const headers = { Authorization: `Basic ${basic}`, Accept: 'application/json' };

  const res = await fetchFn(`https://${host}/api/v2/tickets?per_page=50&include=requester`, {
    signal: AbortSignal.timeout(15000),
    headers
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({} as any));
    throw new Error(errData?.description || errData?.message || `Freshdesk tickets sync failed (${res.status}).`);
  }
  const tickets: any[] = await res.json().catch(() => []);
  const openByEmail = new Map<string, number>();

  for (const t of Array.isArray(tickets) ? tickets : []) {
    // Freshdesk status codes: 2 = Open, 3 = Pending, 4 = Resolved, 5 = Closed
    const statusCode = Number(t?.status);
    if (statusCode === 4 || statusCode === 5) continue;
    const email = String(t?.requester?.email || t?.email || '').trim().toLowerCase();
    if (email) {
      openByEmail.set(email, (openByEmail.get(email) || 0) + 1);
    }
  }

  const nowIso = new Date().toISOString();
  const updatedCustomers: Customer[] = [];
  for (const c of existingCustomers) {
    if ((c.workspaceId || 'ws-default') !== workspaceId) continue;
    const email = String(c.email || '').trim().toLowerCase();
    if (email && openByEmail.has(email)) {
      const openTickets = openByEmail.get(email)!;
      updatedCustomers.push(
        applySharedAttentionScoring({
          ...c,
          openTicketsCount: openTickets,
          open_support_tickets: openTickets,
          lastSyncedAt: nowIso,
          telemetryProvenance: {
            ...(c.telemetryProvenance || {}),
            openTicketsCount: { source: 'support_integration', basis: 'measured', updatedAt: nowIso, provider: 'freshdesk' }
          }
        })
      );
    }
  }
  return { syncedCount: Array.isArray(tickets) ? tickets.length : 0, updatedCustomers };
}

// ---------------------------------------------------------------------------
// REAL ZENDESK SUPPORT CONNECTOR (SSRF-SAFE SUBDOMAIN + EMAIL/TOKEN AUTH)
// ---------------------------------------------------------------------------
export async function verifyZendeskCredentials(
  subdomain: string,
  agentEmail: string,
  apiToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ accountLabel: string; host: string }> {
  const host = validateSafeSubdomainHost(subdomain, '.zendesk.com');
  const email = String(agentEmail || '').trim();
  const token = String(apiToken || '').trim();
  if (!email || !email.includes('@') || token.length < 8) {
    throw new Error('Valid Zendesk agent email and API token are required.');
  }
  const basic = Buffer.from(`${email}/token:${token}`).toString('base64');
  const res = await fetchFn(`https://${host}/api/v2/users/me.json`, {
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json'
    }
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new Error(data?.error || data?.description || `Zendesk authentication failed (${res.status}).`);
  }
  return { accountLabel: `${data?.user?.name || email} (${host})`, host };
}

export async function syncZendeskWorkspaceSignals(
  workspaceId: string,
  subdomain: string,
  agentEmail: string,
  apiToken: string,
  existingCustomers: Customer[],
  fetchFn: typeof fetch = fetch
): Promise<{ syncedCount: number; updatedCustomers: Customer[] }> {
  const host = validateSafeSubdomainHost(subdomain, '.zendesk.com');
  const basic = Buffer.from(`${String(agentEmail).trim()}/token:${String(apiToken).trim()}`).toString('base64');
  const headers = { Authorization: `Basic ${basic}`, Accept: 'application/json' };

  const res = await fetchFn(`https://${host}/api/v2/tickets.json?per_page=50&include=users`, {
    signal: AbortSignal.timeout(15000),
    headers
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new Error(data?.error || data?.description || `Zendesk tickets sync failed (${res.status}).`);
  }
  const tickets: any[] = Array.isArray(data?.tickets) ? data.tickets : [];
  const usersById = new Map<string, string>();
  for (const u of Array.isArray(data?.users) ? data.users : []) {
    if (u?.id !== undefined && u?.email) {
      usersById.set(String(u.id), String(u.email).trim().toLowerCase());
    }
  }
  const openByRequesterId = new Map<string, number>();

  for (const t of tickets) {
    const st = String(t?.status || '').toLowerCase();
    if (st === 'solved' || st === 'closed') continue;
    const reqEmail = String(
      t?.requester_email || (t?.requester_id !== undefined ? usersById.get(String(t.requester_id)) : '') || ''
    )
      .trim()
      .toLowerCase();
    if (reqEmail) {
      openByRequesterId.set(reqEmail, (openByRequesterId.get(reqEmail) || 0) + 1);
    }
  }

  const nowIso = new Date().toISOString();
  const updatedCustomers: Customer[] = [];
  for (const c of existingCustomers) {
    if ((c.workspaceId || 'ws-default') !== workspaceId) continue;
    const email = String(c.email || '').trim().toLowerCase();
    if (email && openByRequesterId.has(email)) {
      const openTickets = openByRequesterId.get(email)!;
      updatedCustomers.push(
        applySharedAttentionScoring({
          ...c,
          openTicketsCount: openTickets,
          open_support_tickets: openTickets,
          lastSyncedAt: nowIso,
          telemetryProvenance: {
            ...(c.telemetryProvenance || {}),
            openTicketsCount: { source: 'support_integration', basis: 'measured', updatedAt: nowIso, provider: 'zendesk' }
          }
        })
      );
    }
  }
  return { syncedCount: tickets.length, updatedCustomers };
}
