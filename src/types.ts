import { CENTRAL_PRICING } from './config/pricing';

export type RiskCategory = 'Low' | 'Medium' | 'High' | 'Critical' | 'Healthy' | 'Watch' | 'High Risk' | 'Insufficient Data';

export type UrgencyLevel = 'immediate' | 'this_week' | 'soon' | 'watch';

export type AnalysisOrigin = 'gemini_ai' | 'deterministic_rules' | 'insufficient_data';

export interface UrgencyAssessment {
  level: UrgencyLevel;
  label: 'Immediate' | 'This Week' | 'Soon' | 'Watch';
  actionWindow: 'Act today' | 'Within 7 days' | 'Within 14 days' | 'Monitor';
  rank: number; // 4 = Immediate, 3 = This Week, 2 = Soon, 1 = Watch
  primaryReason: string;
  reasons: string[];
  acuteTriggers: string[];
}

export interface RiskFactor {
  factor: string;
  points: number;
  description: string;
  category: 'payment' | 'usage' | 'support' | 'engagement' | 'behavioral';
  source?: string;
  evidenceRef?: string;
  freshness?: 'current' | 'stale' | 'unknown';
  eventTimestamp?: string | null;
}

export interface RiskDimensions {
  behavioral: number | null;
  support: number | null;
  billing: number | null;
  productUsage: number | null;
  engagement: number | null;
  urgency: number; // 0-100 separate urgency index (renewal + acute triggers)
}

export type HealthTrendDirection = 'improving' | 'stable' | 'declining' | 'insufficient_data';

export interface ChurnProbability {
  day30: number; // percentage e.g. 72%
  day60: number;
  day90: number;
}

export interface RetentionRecommendation {
  action: string;
  emailScript: string;
  recoveryProbability: number; // percentage 15-50%
  effortMinutes: number; // 15-60 min
  offerDiscount?: string;
  keyTalkingPoints?: string[];
  suggestedChannel?: 'Email' | 'Executive Call' | 'In-App Message' | 'Dedicated Slack';
}

export interface SupportTicket {
  id: string;
  subject: string;
  status: 'Open' | 'Pending' | 'Resolved';
  priority: 'Low' | 'Medium' | 'High' | 'Urgent';
  createdAt: string;
  category: 'Billing' | 'Bug' | 'Feature Request' | 'Performance' | 'Onboarding';
}

export interface PaymentRecord {
  id: string;
  date: string;
  amount: number;
  status: 'Succeeded' | 'Failed' | 'Refunded' | 'Disputed' | 'Retried';
  invoiceId: string;
}

export interface LoginHistoryPoint {
  week: string;
  activeUsers: number;
  sessionsCount: number;
  durationMinutes: number;
}

export interface RiskTrendPoint {
  month: string;
  score: number;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  companyDomain: string;
  avatarUrl?: string;
  plan: 'Starter' | 'Growth' | 'Enterprise' | 'Pro' | 'Unassigned';
  mrr: number;
  ltv: number;
  customerSince: string;
  lastLoginDays: number | null;
  openTicketsCount: number | null;
  paymentStatus: 'Current' | 'Retried' | 'Failed' | 'Disputed';
  usageTrendPercentage: number | null; // e.g. -65 means down 65%, +20 means up 20%, null if unavailable
  emailOpenRate: number | null; // e.g. 12%, null if unavailable
  
  // Gemini AI Analysis
  riskScore: number; // 0-100
  riskCategory: RiskCategory;
  topFactors: RiskFactor[];
  churnProbability: ChurnProbability;
  recommendedAction: string;
  retentionRecommendation?: RetentionRecommendation;
  lastAnalyzedAt: string;
  isAiAnalyzed: boolean;
  
  // Historical telemetry
  supportTickets: SupportTicket[];
  paymentHistory: PaymentRecord[];
  loginHistory: LoginHistoryPoint[];
  riskTrend: RiskTrendPoint[];
  
  // Status
  status: 'active' | 'saved' | 'churned';
  outcomeStatus?: 'recovered' | 'churned';
  churnReason?: ChurnReasonType;
  churnReasonDetail?: string;
  rescuePlaybookUsed?: string;
  mrrProtected?: number;
  savedDate?: string;
  savedNotes?: string;
  workspaceId?: string;
  customerId?: string; // alias/unique key in workspace
  startDate?: string;
  lastPaymentDate?: string;
  failedPaymentsCount?: number;
  loginFrequency14Days?: number;
  sessionDurationAvg?: number;
  featureUsageCount?: number;
  lastLoginDate?: string;
  tickets30Days?: number;
  avgResolutionTime?: number;
  lastTicketDate?: string;
  satisfactionScore?: number;
  clickRate30Days?: number;
  npsScore?: number;
  scoringSource?: 'gemini-3.1-flash-lite' | 'gemini-3.8-flash' | 'rule-based-fallback' | 'analytics-enhanced' | 'insufficient-data';
  analysisOrigin?: AnalysisOrigin;
  previousRiskScore?: number;
  riskScoreDelta?: number;
  riskConfidence?: 'High' | 'Medium' | 'Low' | 'Insufficient Data';
  riskDataSource?: string;
  urgencyLevel?: UrgencyLevel;
  urgencyLabel?: UrgencyAssessment['label'];
  actionWindow?: UrgencyAssessment['actionWindow'];
  urgencyReason?: string;
  evidencePoints?: string[];
  missingSignals?: string[];
  behavioralBaselineContext?: string;
  telemetryCompletenessPercent?: number;
  riskDimensions?: RiskDimensions;
  trendDirection?: HealthTrendDirection;
  scoringModelVersion?: string;
  analyticsSummary?: {
    providerId: string;
    totalEventsCurrent: number;
    totalEventsPrevious: number;
    usageChangePercent: number | null;
    wauCurrent: number;
    wauPrevious: number;
    activeFeaturesCount: number;
    previousActiveFeaturesCount: number;
    lastActiveAt: string | null;
    decliningFeatures: string[];
    missedWorkflows: string[];
    identityMatchMethod?: 'email' | 'customer_id' | 'domain' | 'unmatched';
    syncedAt: string;
  };
  
  // Canonical & CSV interoperability fields
  customer_id?: string;
  company_name?: string;
  phone?: string;
  last_purchase_date?: string;
  total_spent?: number;
  total_orders?: number;
  last_login_date?: string;
  support_tickets?: number;
  city?: string;
  country?: string;
  signup_date?: string;
  risk_score?: number;
  risk_level?: RiskCategory | string;
  last_login_days_ago?: number;
  last_activity_date?: string;
  active_users_7d?: number;
  usage_score_percent?: number;
  open_support_tickets?: number;
  payment_status?: string;
  renewal_date?: string;
  risk_reason?: string;
  recommended_action?: string;
  account_owner?: string;
  is_demo_data?: boolean;
  created_at?: string;
  updated_at?: string;

  // 5 Health Pillars & Action System
  healthPillars?: HealthPillars;
  owner?: string;
  adminName?: string;
  companyCity?: string;
  renewalDaysLeft?: number | null;
  activeSeats?: number;
  totalSeats?: number;
  isDemo?: boolean;
  subscriptionStatus?: 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled' | 'incomplete' | 'incomplete_expired' | 'paused' | string;
  lastSyncedAt?: string;
  telemetryProvenance?: Partial<Record<
    'mrr' | 'paymentStatus' | 'renewalDaysLeft' | 'lastLoginDays' | 'usageTrendPercentage' | 'openTicketsCount' | 'emailOpenRate' | 'npsScore',
    {
      source: 'stripe' | 'firestore' | 'product_analytics' | 'support_integration' | 'manual' | 'csv' | 'unknown';
      basis: 'measured' | 'calculated' | 'manual' | 'unavailable';
      updatedAt: string | null;
      provider?: string;
    }
  >>;
}

export interface HealthPillars {
  productScore: number | null;      // 0-100 (35% weight) or null if telemetry missing
  billingScore: number | null;      // 0-100 (25% weight) or null if telemetry missing
  supportScore: number | null;      // 0-100 (15% weight) or null if telemetry missing
  relationshipScore: number | null; // 0-100 (15% weight) or null if telemetry missing
  engagementScore: number | null;   // 0-100 (10% weight) or null if telemetry missing
  rootCauseDiagnosis: string;
  seatUtilizationRate?: number | null;
  activeSeats?: number | null;
  totalSeats?: number | null;
  renewalDaysLeft?: number | null;
  unresolvedBugDays?: number;
  championLastActiveDays?: number | null;
}

export type ActionStatus = 'pending' | 'contacted' | 'followed_up' | 'recovered' | 'churned' | 'false_alert';

export type ChurnReasonType =
  | 'pricing'
  | 'missing_feature'
  | 'poor_onboarding'
  | 'support_issue'
  | 'competitor'
  | 'company_closed'
  | 'payment_failure'
  | 'unknown';

export interface ActionEmailDraft {
  subject: string;
  body: string;
  channel: string;
  effortMinutes?: number;
}

export interface CustomerRetentionAction {
  id: string;
  customerId: string;
  customerName: string;
  companyCity?: string;
  adminName?: string;
  ownerEmail: string;
  priorityRank: number;
  priorityScore: number;
  mrr: number;
  riskScore: number;
  whyAtRisk: string;
  recommendedAction: string;
  actionEmailDraft?: ActionEmailDraft;
  status: ActionStatus;
  assignedTo: string;
  dueDate?: string;
  followUpDate?: string;
  outcomeRecordedAt?: string;
  mrrProtected?: number;
  churnReason?: ChurnReasonType;
  churnNotes?: string;
  interventionUsed?: string;
  competitorName?: string;
  contactAttempts?: number;
}

export interface CohortMonthRecord {
  month: string;
  highRiskCount: number;
  actionedCount: number;
  rescuedCount: number;
  churnedCount: number;
  savedMrr: number;
  winRate: number;
}

export interface ChurnReasonStats {
  reason: ChurnReasonType;
  label: string;
  percentage: number;
  count: number;
  mrrLost: number;
  preventiveFix: string;
}

export interface OnboardingState {
  currentStep: 1 | 2 | 3 | 4;
  completedAt?: string;
  hasImportedData: boolean;
  importedSource: 'csv' | 'demo' | 'razorpay';
  importedRecordsCount: number;
  firstActionTaken: boolean;
  firstActionCustomerId?: string;
  productTourCompleted: boolean;
  isOpen: boolean;
}

export interface ImportHistoryRecord {
  importId: string;
  workspaceId: string;
  source: 'CSV' | 'PDF' | 'Razorpay' | 'Mixpanel' | 'Intercom' | 'Manual';
  fileName: string;
  startedAt: string;
  completedAt: string;
  totalRows: number;
  validRows: number;
  failedRows: number;
  newCustomersAdded?: number;
  customersUpdated?: number;
  duplicatesSkipped?: number;
  totalMrrAddedOrUpdated?: number;
  status: 'completed' | 'failed' | 'processing' | 'partial success' | 'success';
  errorSummary?: string;
  invalidRows?: Array<{ row: number; field?: string; reason?: string; data?: Record<string, string>; errorReason?: string }>;
  documentSummary?: string;
  fileType?: 'csv' | 'pdf';

  // Snake_case aliases
  import_id?: string;
  file_name?: string;
  imported_at?: string;
  total_rows?: number;
  valid_rows?: number;
  invalid_rows?: number;
  new_customers_added?: number;
  customers_updated?: number;
  duplicates_skipped?: number;
  total_mrr_added_or_updated?: number;
}

export interface ManualCustomerInput {
  name: string;
  customerId: string;
  email?: string;
  plan?: 'Starter' | 'Growth' | 'Enterprise';
  mrr: number;
  lastLoginDate?: string;
  paymentStatus: 'Current' | 'Failed' | 'Retried';
  failedPaymentsCount?: number;
  ticketsLast30Days?: number;
  satisfactionScore?: number;
  emailOpenRate?: number;
}

export type IntegrationCategoryKey = 'billing' | 'communication' | 'analytics' | 'behavior' | 'crm' | 'support' | 'usage' | 'engagement' | 'database';

export type IntegrationConnectionState =
  | 'live'
  | 'connected'
  | 'not_connected'
  | 'beta'
  | 'coming_soon'
  | 'error'
  | 'syncing';

export interface IntegrationStatus {
  id:
    | 'stripe'
    | 'razorpay'
    | 'cashfree'
    | 'neon_postgres'
    | 'firebase_firestore'
    | 'gmail'
    | 'whatsapp'
    | 'resend'
    | 'posthog'
    | 'mixpanel'
    | 'amplitude'
    | 'ga4'
    | 'clarity'
    | 'intercom'
    | 'freshdesk'
    | 'hubspot'
    | 'zendesk'
    | 'crisp'
    | string;
  name: string;
  category: IntegrationCategoryKey;
  categoryLabel?: string;
  icon: string;
  description: string;
  dataImported?: string;
  benefit?: string;
  connectionType?: 'oauth' | 'api_key' | 'workspace_google' | 'platform_channel' | 'infrastructure' | 'coming_soon';
  status?: IntegrationConnectionState;
  isConnected: boolean;
  recommended?: boolean;
  accountLabel?: string | null;
  authStatus?: 'authenticated' | 'unauthenticated' | 'platform_managed' | 'error' | 'unavailable';
  permissionsRequired?: string[];
  availableDataTypes?: string[];
  lastError?: string | null;
  webhookStatus?: string | null;
  lastSyncAt: string | null;
  syncedRecordsCount: number;
  syncFrequency: 'Every 24 Hours' | 'Real-time' | 'Manual';
  statusText: string;
  isFallbackCatalog?: boolean;
}

export type UnifiedSignalKey =
  | 'last_active_date'
  | 'login_frequency'
  | 'feature_usage_frequency'
  | 'usage_decline_percentage'
  | 'important_feature_adoption'
  | 'session_activity'
  | 'support_ticket_frequency'
  | 'repeated_unresolved_issues'
  | 'billing_failures'
  | 'payment_status'
  | 'renewal_date'
  | 'engagement_trend';

export interface UnifiedCustomerSignal {
  id: string;
  workspaceId: string;
  customerId: string;
  sourceIntegration: string;
  signalKey: UnifiedSignalKey;
  signalValue: string | number | boolean | null;
  numericValue: number | null;
  eventTimestamp: string;
  ingestionTimestamp: string;
  freshness: 'current' | 'stale' | 'unknown';
  confidence: 'measured' | 'calculated' | 'manual' | 'unavailable';
  evidenceRef: string;
  identityMatchMethod: 'email' | 'customer_id' | 'verified_domain' | 'manual' | 'unmatched';
  signalHash: string;
}

export interface WhatsAppTemplateItem {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  bodyText?: string;
}

export interface DailyAlert {
  id: string;
  timestamp: string;
  title: string;
  customersCount: number;
  mrrAtRisk: number;
  customers: {
    id: string;
    name: string;
    score: number;
    mrr: number;
    action: string;
  }[];
  sentViaEmail: boolean;
  sentViaSlack: boolean;
}

export interface ActivityLog {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  target: string;
  type: 'ai_analysis' | 'retention_action' | 'data_sync' | 'security' | 'billing';
}

export interface UserSession {
  id: string;
  device: string;
  location: string;
  ip: string;
  lastActive: string;
  isCurrent: boolean;
  createdAt?: string;
  browser?: string;
  os?: string;
}

export interface PaymentMethod {
  id: string;
  brand: string; // 'visa' | 'mastercard' | 'rupay' | 'upi'
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
  cardholderName?: string;
  createdAt: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  company: string;
  phone?: string;
  role: 'Admin' | 'Analyst' | 'Viewer';
  plan: 'Starter' | 'Growth' | 'Pro';
  selectedPlan?: string;
  planEdition?: 'founding' | 'standard';
  planEditionLabel?: string;
  billingCycle?: 'monthly' | 'annual';
  planPrice?: number;
  billingStatus?: 'trialing' | 'pending_payment' | 'active' | 'cancelled' | 'trial_expired' | 'halted';
  autopayStatus?: 'not_established' | 'pending' | 'authenticated' | 'active' | 'failed' | 'cancelled' | 'expired';
  trialStartDate?: string;
  trialEndDate?: string;
  paymentStatus?: 'pending' | 'paid' | 'not_added' | 'failed' | 'active';
  cardLast4?: string;
  cardBrand?: string;
  cardExp?: string;
  cardholderName?: string;
  paymentMethods?: PaymentMethod[];
  razorpayCustomerId?: string;
  razorpaySubscriptionId?: string;
  razorpayPlanId?: string;
  billingPlanId?: string;
  subscriptionStartDate?: string;
  currentPeriodEnd?: string;
  workspaceId?: string;
  isEmailVerified: boolean;
  twoFactorEnabled: boolean;
  twoFactorMethod?: 'authenticator' | 'sms';
  twoFactorSecret?: string;
  backupCodes: string[];
  failedLoginAttempts: number;
  lockoutUntil?: string | null;
  lastLoginAt: string;
  createdAt: string;
  rememberMe?: boolean;
  referralCode?: string;
  earnedRewardDays?: number;
  isPlatformAdmin?: boolean;
  isOwner?: boolean;
}

export type ReferralStatus = 'CLICKED' | 'SIGNED_UP' | 'TRIALING' | 'QUALIFIED' | 'REWARDED' | 'REJECTED';

export interface ReferralRecord {
  id: string;
  referrerUserId: string;
  referrerWorkspaceId: string;
  referralCode: string;
  referredUserId?: string;
  referredWorkspaceId?: string;
  referredEmailMasked?: string;
  status: ReferralStatus;
  rewardDays: number;
  rewardApplied: boolean;
  rewardAppliedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReferralDashboardData {
  referralCode: string;
  referralLink: string;
  totalReferrals: number;
  signedUpCount: number;
  trialingCount: number;
  qualifiedCount: number;
  rewardsEarnedDays: number;
  referrals: ReferralRecord[];
}

export interface BillingPlan {
  id: string;
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  name: string;
  amount_usd: number;
  amount_cents: number;
  currency: 'USD';
  period: 'monthly' | 'yearly';
  interval: number;
  discount_percentage: number;
  razorpay_plan_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionRecord {
  id: string;
  user_id?: string;
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  billing_plan_id: string;
  razorpay_plan_id: string;
  razorpay_subscription_id: string;
  status: 'pending' | 'incomplete' | 'active' | 'halted' | 'cancelled' | 'past_due';
  created_at: string;
  updated_at: string;
}

export interface AuthState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  token?: string;
  requiresTwoFactor?: boolean;
  pendingTwoFactorUser?: UserProfile | null;
}

export interface PricingTier {
  id: string;
  name: string;
  monthlyPrice: number;
  customersIncluded: string;
  isPopular?: boolean;
  features: string[];
}

export const PRICING_TIERS: PricingTier[] = [
  {
    id: 'starter',
    name: CENTRAL_PRICING.starter.displayName,
    monthlyPrice: CENTRAL_PRICING.starter.monthly.amountUsd,
    customersIncluded: CENTRAL_PRICING.starter.customersIncluded,
    features: CENTRAL_PRICING.starter.features
  },
  {
    id: 'growth',
    name: CENTRAL_PRICING.growth.displayName,
    monthlyPrice: CENTRAL_PRICING.growth.monthly.amountUsd,
    customersIncluded: CENTRAL_PRICING.growth.customersIncluded,
    isPopular: true,
    features: CENTRAL_PRICING.growth.features
  },
  {
    id: 'enterprise',
    name: CENTRAL_PRICING.pro.displayName,
    monthlyPrice: CENTRAL_PRICING.pro.monthly.amountUsd,
    customersIncluded: CENTRAL_PRICING.pro.customersIncluded,
    features: CENTRAL_PRICING.pro.features
  }
];

// ==========================================
// AI RETENTION EMPLOYEE MVP TYPES
// ==========================================

export type AiRetentionActionType =
  | 'Personal Check-in'
  | 'Support Recovery'
  | 'Re-engagement'
  | 'Product Education'
  | 'VIP Outreach'
  | 'Feedback Request'
  | 'Renewal Reminder';

export type AiEmployeeStatus = 'READY' | 'WORKING' | 'COMPLETED' | 'ERROR';

export interface AiEmployeeSettings {
  dailyScanEnabled: boolean;
  scanTime: string; // e.g. "09:00"
  timezone: string;
  messageTone: 'Empathetic' | 'Professional' | 'Direct';
  minimumRisk: number; // default 70
  dailyPriorityCount: number; // default 5
  ownerNotificationEmail?: string;
}

export type MessageStatus =
  | 'ready'
  | 'approved'
  | 'queued'
  | 'sending'
  | 'delivery_unknown'
  | 'copied'
  | 'sent'
  | 'failed'
  | 'rejected';

export type OutboundAttemptOutcome =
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

export interface OutboundSendAttempt {
  id: string;
  workspaceId: string;
  messageId: string;
  attemptNumber: number;
  workerId?: string;
  channel: 'whatsapp' | 'email';
  provider: string;
  outcome: OutboundAttemptOutcome;
  providerMessageId?: string;
  error?: string;
  startedAt: string;
  completedAt?: string;
  reconciledByUserId?: string;
  reconciledByEmail?: string;
  reconciledAt?: string;
  reconciliationNote?: string;
}

export interface RetentionMessage {
  id: string;
  workspaceId?: string;
  customerId: string;
  customerName: string;
  companyName?: string;
  customerEmail: string;
  customerPhone?: string;
  channel: 'whatsapp' | 'email';
  subject?: string; // For Email
  content: string;
  generatedSubject?: string;
  generatedContent?: string;
  contentSource?: 'generated' | 'user_edited';
  isUserEdited?: boolean;
  editedAt?: string;
  editedBy?: string;
  purpose?: string;
  lifecycleKey?: string;
  reason: string;
  status: MessageStatus;
  createdAt: string;
  updatedAt?: string;
  approvedAt?: string;
  approvedBy?: string; // Logs authorized approver (Requirement 17)
  revokedAt?: string;
  revokedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  recipientConsentVerified?: boolean; // Verifies opt-in before send
  queuedAt?: string;
  copiedAt?: string;
  sentAt?: string;
  failedAt?: string;
  lastAttemptAt?: string;
  reconciledAt?: string;
  reconciledBy?: string;
  reconciliationNote?: string;
  providerMessageId?: string;
  sentVia?: 'resend' | 'whatsapp' | 'gmail';
  deliveryStatus?: 'queued' | 'accepted' | 'delivered' | 'read' | 'failed' | 'unknown' | 'not_connected';
  failureReason?: string;
  mrrProtected?: number;
  attempts?: number;
  attemptHistory?: OutboundSendAttempt[];
  idempotencyKey?: string;
}

export interface Top5CustomerPriority {
  customer: Customer;
  rank?: number;
  priorityScore: number; // 0-100
  riskScore: number;
  riskLevel?: string;
  riskCategory?: RiskCategory;
  urgencyLevel?: UrgencyLevel;
  urgencyLabel?: UrgencyAssessment['label'];
  actionWindow?: UrgencyAssessment['actionWindow'];
  urgencyReason?: string;
  revenueAtRisk: number;
  supportingMrrLabel?: string;
  whyAtRisk: string;
  evidencePoints?: string[];
  missingSignals?: string[];
  behavioralBaselineContext?: string;
  recommendedAction: AiRetentionActionType;
  recommendedNextAction?: string;
  confidence?: 'High' | 'Medium' | 'Low' | 'Insufficient Data';
  completenessPercent?: number;
  analysisOrigin?: AnalysisOrigin;
  analysisOriginLabel?: string;
  acuteOverride?: boolean;
  whatsappMessageId?: string;
  whatsappDraft: string;
  whatsappDraftStatus?: MessageStatus;
  whatsappContentSource?: 'generated' | 'user_edited';
  emailMessageId?: string;
  emailSubject: string;
  emailDraft: string;
  emailDraftStatus?: MessageStatus;
  emailContentSource?: 'generated' | 'user_edited';
  messageStatus: MessageStatus;
  riskDimensions?: RiskDimensions;
  trendDirection?: HealthTrendDirection;
  signalsChanged?: string[];
  renewalSituation?: string;
  humanApprovalStatus?: 'awaiting_approval' | 'approved' | 'revoked' | 'rejected' | 'sent';
}

export interface WeeklyAttentionBrief {
  id: string;
  workspaceId: string;
  periodType: 'weekly';
  title: string;
  subtitle: string;
  generatedAt: string;
  updatedAt: string;
  evaluatedCount: number;
  qualifyingCount: number;
  excludedCounts: {
    saved: number;
    churned: number;
    insufficientData: number;
    healthyLowRisk: number;
  };
  revenueAtRiskTotal: number;
  insufficientDataNotice?: string;
  top5: Top5CustomerPriority[];
}

export interface OutboundChannelStatus {
  configured: boolean;
  status: 'connected' | 'not_configured' | 'error';
  provider: string;
  maskedIdentifier?: string | null;
  fromEmail?: string | null;
  error?: string | null;
  lastCheckedAt?: string;
}

export interface OutboundIntegrationsStatus {
  whatsapp: OutboundChannelStatus;
  email: OutboundChannelStatus;
}

export interface OutboundQueueStatus {
  totalItems: number;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  duplicateProtectionActive: boolean;
  duplicateSuppressedCount: number;
  lastProcessedAt?: string;
}

export interface SchedulerStatus {
  active: boolean;
  scheduledTime: string;
  timezone: string;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  cronEndpoint: string;
  statusMessage: string;
}

export interface TestOutboundConfigResult {
  channel: 'whatsapp' | 'email';
  verified: boolean;
  status: 'connected' | 'not_configured' | 'error';
  message: string;
  distinction: 'CONFIGURATION_VERIFIED_ONLY_NO_MESSAGE_SENT';
  requiredEnvVars?: string[];
  safeDetails?: string;
}

export interface DailyRetentionBrief {
  id: string;
  date: string;
  status: AiEmployeeStatus;
  customersAnalyzed: number;
  customersAtRisk: number;
  revenueAtRisk: number;
  top5: Top5CustomerPriority[];
  messagesReady: number;
  messagesAwaitingApproval?: number;
  messagesQueued?: number;
  messagesSent: number;
  messagesFailed?: number;
  customersRecovered: number;
  ownerNotified: boolean;
  ownerNotificationEmail?: string;
  ownerNotificationStatus?: string;
  createdAt: string;
}

// ==========================================
// PRODUCT & WEB ANALYTICS INTELLIGENCE TYPES
// ==========================================

export type FeatureAdoptionStatus = 'Expanding' | 'Adopted' | 'Declining' | 'Abandoned' | 'Unused';

export interface FeatureUsageRow {
  id: string;
  providerId: string;
  customerId: string | null;
  customerName: string;
  featureName: string;
  eventKey: string;
  currentPeriodUsage: number;
  previousPeriodUsage: number;
  usageChangePercent: number | null;
  uniqueUsersCurrent: number;
  uniqueUsersPrevious: number;
  weeklyUsage: number;
  monthlyUsage: number;
  lastUsedAt: string | null;
  adoptionStatus: FeatureAdoptionStatus;
  periodDays: number;
  syncedAt: string;
}

export interface FeatureAdoptionSummaryItem {
  featureName: string;
  eventKey: string;
  providerId: string;
  totalCurrentUsage: number;
  totalPreviousUsage: number;
  usageChangePercent: number | null;
  uniqueUsersCurrent: number;
  weeklyUsage: number;
  monthlyUsage: number;
  customersUsingCount: number;
  totalCustomersCount: number;
  adoptionRatePercent: number;
  lastUsedAt: string | null;
  adoptionStatus: FeatureAdoptionStatus;
}

export interface CustomerEngagementMetric {
  id: string;
  providerId: string;
  customerId: string | null;
  customerName: string;
  externalIdentity: string;
  identityMatchMethod: 'email' | 'customer_id' | 'domain' | 'unmatched';
  periodDays: number;
  eventsCurrent: number;
  eventsPrevious: number;
  usageChangePercent: number | null;
  wauCurrent: number;
  wauPrevious: number;
  activeFeaturesCount: number;
  previousActiveFeaturesCount: number;
  lastActiveAt: string | null;
  decliningFeatures: string[];
  missedWorkflows: string[];
  riskScore?: number | null;
  previousRiskScore?: number | null;
  riskConfidence?: 'High' | 'Medium' | 'Low' | 'Insufficient Data';
  syncedAt: string;
}

export interface AnalyticsSiteInsight {
  id: string;
  providerId: 'ga4' | 'clarity';
  propertyOrProjectId: string;
  periodDays: number;
  syncedAt: string;
  summary: {
    sessions: number;
    pageViews?: number;
    activeUsers?: number;
    engagedSessions?: number;
    engagementRatePercent?: number;
    avgSessionDurationSec?: number;
    bounceRatePercent?: number;
    conversions?: number;
    scrollDepthPercent?: number;
    rageClicksCount?: number;
    deadClicksCount?: number;
    quickbacksCount?: number;
    excessiveScrollsCount?: number;
    scriptErrorsCount?: number;
    topPages?: Array<{ path: string; views: number; sessions?: number; engagementRatePercent?: number }>;
    topEvents?: Array<{ name: string; count: number }>;
    devices?: Array<{ device: string; sessions: number; sharePercent?: number }>;
    caveat: string;
  };
}

export interface CustomerUsageIntelligenceResponse {
  success: boolean;
  periodDays: number;
  connectedAnalyticsProviders: Array<{
    id: string;
    name: string;
    status: IntegrationConnectionState;
    accountLabel?: string | null;
    lastSyncAt: string | null;
    lastError?: string | null;
    syncedRecordsCount: number;
  }>;
  summary: {
    totalEventsCurrent: number;
    totalEventsPrevious: number;
    overallUsageChangePercent: number | null;
    totalWau: number;
    activeFeaturesCount: number;
    trackedCustomersCount: number;
    matchedCustomersCount: number;
    decliningCustomersCount: number;
    abandonedFeaturesCount: number;
  };
  mostUsedFeatures: FeatureAdoptionSummaryItem[];
  leastUsedFeatures: FeatureAdoptionSummaryItem[];
  allFeaturesSummary: FeatureAdoptionSummaryItem[];
  customerEngagement: CustomerEngagementMetric[];
  featureUsageRows: FeatureUsageRow[];
  siteInsights: AnalyticsSiteInsight[];
}

export interface PostHogProjectOption {
  id: string;
  name: string;
  organizationName?: string;
}

export interface Ga4PropertyOption {
  propertyId: string;
  displayName: string;
  accountName: string;
}


