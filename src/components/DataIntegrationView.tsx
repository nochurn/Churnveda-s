import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Database,
  CreditCard,
  Activity,
  MessageSquare,
  Mail,
  Smartphone,
  UploadCloud,
  Check,
  RefreshCw,
  Clock,
  Download,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Sparkles,
  X,
  ArrowRight,
  ShieldCheck,
  HelpCircle,
  Search,
  Plug,
  Building2,
  LifeBuoy,
  MessageCircle,
  ExternalLink,
  Copy,
  Settings2,
  Trash2,
  Columns
} from 'lucide-react';
import { CANONICAL_CSV_FIELDS, inspectCsvText } from '../utils/csvMapper';
import {
  IntegrationStatus,
  IntegrationCategoryKey,
  PostHogProjectOption,
  Ga4PropertyOption
} from '../types';
import {
  startStripeConnect,
  disconnectStripeIntegration,
  connectWhatsAppIntegration,
  connectResendIntegration,
  connectIntercomIntegration,
  connectFreshdeskIntegration,
  connectZendeskIntegration,
  fetchWhatsAppTemplates,
  connectMixpanelIntegration,
  fetchPostHogProjects,
  connectPostHogIntegration,
  connectAmplitudeIntegration,
  fetchGa4Properties,
  connectGa4Integration,
  connectClarityIntegration,
  disconnectWorkspaceIntegration
} from '../services/api';
import { AnalyticsBrandLogo } from './AnalyticsBrandLogos';
import {
  connectGmailAccount,
  disconnectGmailAccount,
  subscribeGmailState,
  fetchCustomerEmailThreads,
  GmailConnectionState,
  GmailThreadMessage
} from '../services/gmailService';

interface ValidationErrorItem {
  row: number;
  field: string;
  reason: string;
  data?: Record<string, string>;
}

interface ImportResultSummary {
  totalRows: number;
  validRowsCount: number;
  failedRowsCount: number;
  importedCount: number;
  skippedCount: number;
  overwrittenCount: number;
  newlyAddedCount: number;
  errors: ValidationErrorItem[];
  dashboardSummary?: {
    totalCustomers: number;
    totalMrr: number;
    avgChurnScore: number;
    atRiskMrr: number;
    atRiskCount: number;
  };
  message?: string;
  documentSummary?: string;
  fileType?: 'csv' | 'pdf';
}

interface DataIntegrationViewProps {
  integrations: IntegrationStatus[];
  workspaceId?: string;
  onSyncAll: () => Promise<void>;
  onSyncOne: (id: string) => Promise<void>;
  onRefreshIntegrations?: () => Promise<void>;
  onRefreshCustomers?: () => Promise<void>;
  onImportCustomers: (payload: {
    rawCsv?: string;
    rawPdfBase64?: string;
    fileType?: 'csv' | 'pdf';
    customers?: any[];
    fileName?: string;
    deduplicationMode?: 'overwrite' | 'skip';
    validateOnly?: boolean;
    importValidOnly?: boolean;
    columnMapping?: Record<string, string>;
  }) => Promise<any>;
  isSyncing: boolean;
  onNavigate?: (view: string) => void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
  initialSection?: 'catalog' | 'import';
  stripeCallbackError?: string | null;
}

const REQUIRED_COLUMNS = [
  { key: 'email', label: 'email', desc: 'Valid contact or billing email (Required)' },
  { key: 'mrr', label: 'mrr', desc: 'Monthly recurring revenue >= 0 (Required)' },
  { key: 'signup_date', label: 'signup_date', desc: 'ISO 8601 or YYYY-MM-DD (Required)' }
];

const PREFERRED_COLUMNS = [
  { key: 'customer_id', label: 'customer_id', desc: 'Unique account identifier' },
  { key: 'company_name', label: 'company_name', desc: 'Customer account / company name' },
  { key: 'plan', label: 'plan', desc: 'Starter, Growth, Pro, or Enterprise' },
  { key: 'risk_score', label: 'risk_score', desc: 'Churn risk score (0-100)' },
  { key: 'risk_level', label: 'risk_level', desc: 'Critical, High, Medium, or Low' },
  { key: 'last_login_days_ago', label: 'last_login_days_ago', desc: 'Days elapsed since last session' },
  { key: 'last_activity_date', label: 'last_activity_date', desc: 'Date of last active user telemetry' },
  { key: 'active_users_7d', label: 'active_users_7d', desc: 'Active team seats in past 7 days' },
  { key: 'usage_score_percent', label: 'usage_score_percent', desc: 'Product feature utilization percentage' },
  { key: 'open_support_tickets', label: 'open_support_tickets', desc: 'Unresolved support cases' },
  { key: 'payment_status', label: 'payment_status', desc: 'Current, Retried, Failed, or Disputed' },
  { key: 'renewal_date', label: 'renewal_date', desc: 'Next contract renewal date' },
  { key: 'risk_reason', label: 'risk_reason', desc: 'Primary qualitative driver of risk' },
  { key: 'recommended_action', label: 'recommended_action', desc: 'Recommended retention playbook' },
  { key: 'account_owner', label: 'account_owner', desc: 'CSM or executive account owner' }
];

const CATEGORY_ORDER: Array<{ key: IntegrationCategoryKey; title: string; subtitle: string }> = [
  {
    key: 'billing',
    title: 'Billing & Subscription Data',
    subtitle: 'Track MRR, failed charges, renewals, and cancellations automatically.'
  },
  {
    key: 'communication',
    title: 'Customer Communication',
    subtitle: 'Send retention outreach and follow customer conversations with explicit consent.'
  },
  {
    key: 'analytics',
    title: 'Product & Web Analytics',
    subtitle: 'Connect PostHog, Mixpanel, Amplitude, GA4, or Clarity to analyze feature adoption, engagement drops, and UX friction.'
  },
  {
    key: 'behavior',
    title: 'Customer & Product Behavior',
    subtitle: 'Spot declining logins, onboarding drop-offs, and unresolved support friction.'
  },
  {
    key: 'crm',
    title: 'CRM & Customer Management',
    subtitle: 'Align customer success account ownership and renewal context.'
  },
  {
    key: 'support',
    title: 'Support & Feedback',
    subtitle: 'Escalate churn signals from helpdesk tickets and live chat.'
  },
  {
    key: 'database',
    title: 'Database & Persistence Infrastructure',
    subtitle: 'Live health of primary relational and document persistence layers.'
  }
];

export const DataIntegrationView: React.FC<DataIntegrationViewProps> = ({
  integrations,
  workspaceId = 'ws-default',
  onSyncAll,
  onSyncOne,
  onRefreshIntegrations,
  onRefreshCustomers,
  onImportCustomers,
  isSyncing,
  onNavigate,
  onShowToast,
  initialSection = 'catalog',
  stripeCallbackError = null
}) => {
  const [hubTab, setHubTab] = useState<'catalog' | 'import'>(initialSection);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'recommended' | IntegrationCategoryKey>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'connected' | 'not_connected' | 'beta' | 'syncing' | 'error' | 'coming_soon'>('all');

  // Gmail live Google Workspace auth state (memory-only token)
  const [gmailState, setGmailState] = useState<GmailConnectionState>({
    connected: false,
    email: null,
    messagesTotal: null,
    threadsTotal: null,
    connectedAt: null,
    lastError: null
  });
  const [gmailConnecting, setGmailConnecting] = useState(false);

  // Active connector modal state
  const [activeModalProvider, setActiveModalProvider] = useState<string | null>(null);
  const [disconnectConfirmTarget, setDisconnectConfirmTarget] = useState<IntegrationStatus | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Stripe OAuth initiation state
  const [stripeConnecting, setStripeConnecting] = useState(false);
  const [stripeOAuthError, setStripeOAuthError] = useState<string | null>(stripeCallbackError);

  // Provider credential form states (cleared immediately on close; never pre-filled with stored secrets)

  const [waAccessToken, setWaAccessToken] = useState('');
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('');
  const [waBusinessAccountId, setWaBusinessAccountId] = useState('');

  const [resendApiKey, setResendApiKey] = useState('');
  const [resendFromEmail, setResendFromEmail] = useState('Churnveda <onboarding@resend.dev>');

  const [intercomToken, setIntercomToken] = useState('');

  const [freshdeskDomain, setFreshdeskDomain] = useState('');
  const [freshdeskApiKey, setFreshdeskApiKey] = useState('');

  const [zendeskSubdomain, setZendeskSubdomain] = useState('');
  const [zendeskEmail, setZendeskEmail] = useState('');
  const [zendeskApiToken, setZendeskApiToken] = useState('');

  const [waTemplates, setWaTemplates] = useState<Array<{ id: string; name: string; language: string; category: string; status: string; bodyPreview?: string }>>([]);
  const [waTemplatesLoading, setWaTemplatesLoading] = useState(false);

  const [mixpanelProjectId, setMixpanelProjectId] = useState('');
  const [mixpanelRegion, setMixpanelRegion] = useState<'us' | 'eu'>('us');
  const [mixpanelUser, setMixpanelUser] = useState('');
  const [mixpanelSecret, setMixpanelSecret] = useState('');

  // PostHog modal state
  const [posthogRegionPreset, setPosthogRegionPreset] = useState<'us' | 'eu' | 'custom'>('us');
  const [posthogCustomHost, setPosthogCustomHost] = useState('');
  const [posthogApiKey, setPosthogApiKey] = useState('');
  const [posthogProjectId, setPosthogProjectId] = useState('');
  const [posthogProjects, setPosthogProjects] = useState<PostHogProjectOption[]>([]);
  const [posthogLoadingProjects, setPosthogLoadingProjects] = useState(false);

  // Amplitude modal state
  const [amplitudeApiKey, setAmplitudeApiKey] = useState('');
  const [amplitudeSecretKey, setAmplitudeSecretKey] = useState('');
  const [amplitudeRegion, setAmplitudeRegion] = useState<'us' | 'eu'>('us');

  // GA4 modal state
  const [ga4AuthMode, setGa4AuthMode] = useState<'service_account' | 'oauth_token'>('service_account');
  const [ga4ServiceAccountJson, setGa4ServiceAccountJson] = useState('');
  const [ga4OAuthToken, setGa4OAuthToken] = useState('');
  const [ga4PropertyId, setGa4PropertyId] = useState('');
  const [ga4Properties, setGa4Properties] = useState<Ga4PropertyOption[]>([]);
  const [ga4LoadingProps, setGa4LoadingProps] = useState(false);

  // Microsoft Clarity modal state
  const [clarityToken, setClarityToken] = useState('');
  const [clarityDays, setClarityDays] = useState<1 | 2 | 3>(3);

  // Gmail thread tester inside Manage Gmail modal
  const [gmailSearchFilter, setGmailSearchFilter] = useState('');
  const [gmailThreads, setGmailThreads] = useState<GmailThreadMessage[]>([]);
  const [gmailLoadingThreads, setGmailLoadingThreads] = useState(false);

  // CSV & PDF File Ingestion states (30MB Limit)
  const [rawCsvText, setRawCsvText] = useState<string>('');
  const [rawPdfBase64, setRawPdfBase64] = useState<string>('');
  const [fileType, setFileType] = useState<'csv' | 'pdf' | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const [rawCsvHeaders, setRawCsvHeaders] = useState<string[]>([]);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [missingHeaders, setMissingHeaders] = useState<string[]>([]);
  const [parsedPreview, setParsedPreview] = useState<Record<string, string>[]>([]);
  const [totalParsedRows, setTotalParsedRows] = useState<number>(0);
  const [deduplicationMode, setDeduplicationMode] = useState<'overwrite' | 'skip'>('overwrite');
  const [dryValidation, setDryValidation] = useState<ImportResultSummary | null>(null);
  const [isValidatingPreview, setIsValidatingPreview] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportResultSummary | null>(null);
  const [showErrorList, setShowErrorList] = useState(false);
  const [importSuccessAlert, setImportSuccessAlert] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setHubTab(initialSection);
  }, [initialSection]);

  useEffect(() => {
    const unsub = subscribeGmailState(setGmailState);
    return unsub;
  }, []);

  useEffect(() => {
    if (stripeCallbackError) {
      setStripeOAuthError(stripeCallbackError);
    }
  }, [stripeCallbackError]);

  useEffect(() => {
    const missing = REQUIRED_COLUMNS.filter((col) => !columnMapping[col.key]).map((col) => col.key);
    setMissingHeaders(missing);

    if (fileType !== 'csv' || !rawCsvText || missing.length > 0) {
      setDryValidation(null);
      return;
    }

    let cancelled = false;
    setIsValidatingPreview(true);
    onImportCustomers({
      rawCsv: rawCsvText,
      fileType: 'csv',
      fileName: fileName || 'customers_import.csv',
      deduplicationMode,
      validateOnly: true,
      columnMapping
    })
      .then((res) => {
        if (cancelled || !res) return;
        setDryValidation({
          totalRows: res.totalRows || 0,
          validRowsCount: res.validRowsCount || 0,
          failedRowsCount: res.failedRowsCount || 0,
          importedCount: res.validRowsCount || 0,
          skippedCount: res.skippedCount || 0,
          overwrittenCount: res.overwrittenCount || 0,
          newlyAddedCount: res.newlyAddedCount || 0,
          errors: Array.isArray(res.errors) ? res.errors : []
        });
      })
      .catch((err: any) => {
        if (cancelled) return;
        setDryValidation(null);
        setFileError(err?.message || 'Could not validate CSV rows.');
      })
      .finally(() => {
        if (!cancelled) setIsValidatingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [columnMapping, deduplicationMode, fileType, rawCsvText]);

  // Merge live client-side Gmail connection state into catalog list honestly
  const enrichedIntegrations = useMemo(() => {
    const map = new Map<string, IntegrationStatus>();
    for (const item of integrations) {
      if (item.id === 'gmail') {
        const status = gmailState.connected
          ? 'connected'
          : gmailState.lastError
          ? 'error'
          : 'not_connected';
        map.set(item.id, {
          ...item,
          status,
          isConnected: gmailState.connected,
          accountLabel: gmailState.email,
          lastSyncAt: gmailState.connectedAt,
          syncedRecordsCount: gmailState.threadsTotal ?? 0,
          statusText: gmailState.connected
            ? `Connected (${gmailState.email})`
            : gmailState.lastError
            ? gmailState.lastError
            : 'Not Connected',
          lastError: gmailState.lastError
        });
      } else {
        map.set(item.id, item);
      }
    }
    return Array.from(map.values());
  }, [integrations, gmailState]);

  const metrics = useMemo(() => {
    const available = enrichedIntegrations.filter((i) => i.status !== 'coming_soon' && i.connectionType !== 'coming_soon');
    const connected = available.filter((i) => i.status === 'connected' || i.isConnected);
    const errors = available.filter((i) => i.status === 'error');
    const totalSynced = available.reduce((sum, i) => sum + Number(i.syncedRecordsCount || 0), 0);
    return {
      totalAvailable: available.length,
      connectedCount: connected.length,
      errorCount: errors.length,
      needsSetupCount: available.length - connected.length,
      totalSynced
    };
  }, [enrichedIntegrations]);

  const filteredIntegrations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedIntegrations.filter((item) => {
      if (categoryFilter === 'recommended' && !item.recommended) return false;
      if (categoryFilter !== 'all' && categoryFilter !== 'recommended' && item.category !== categoryFilter) {
        return false;
      }
      const effectiveStatus =
        item.status || (item.connectionType === 'coming_soon' ? 'coming_soon' : item.isConnected ? 'connected' : 'not_connected');
      if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;

      if (q) {
        const hay = `${item.name} ${item.description} ${item.dataImported || ''} ${item.benefit || ''} ${item.categoryLabel || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [enrichedIntegrations, categoryFilter, statusFilter, searchQuery]);

  const groupedSections = useMemo(() => {
    return CATEGORY_ORDER.map((cat) => ({
      ...cat,
      items: filteredIntegrations.filter((i) => i.category === cat.key)
    })).filter((g) => g.items.length > 0);
  }, [filteredIntegrations]);

  const getProviderIcon = (id: string) => {
    if (['posthog', 'mixpanel', 'amplitude', 'ga4', 'clarity'].includes(id)) {
      return <AnalyticsBrandLogo providerId={id} className="w-7 h-7" />;
    }
    switch (id) {
      case 'cashfree':
        return <CreditCard className="w-5 h-5 text-emerald-700" />;
      case 'stripe':
        return <CreditCard className="w-5 h-5 text-indigo-700" />;
      case 'gmail':
        return <Mail className="w-5 h-5 text-rose-600" />;
      case 'whatsapp':
        return <Smartphone className="w-5 h-5 text-emerald-700" />;
      case 'resend':
        return <Mail className="w-5 h-5 text-slate-800" />;
      case 'intercom':
        return <MessageSquare className="w-5 h-5 text-sky-700" />;
      case 'hubspot':
        return <Building2 className="w-5 h-5 text-orange-600" />;
      case 'freshdesk':
        return <LifeBuoy className="w-5 h-5 text-teal-700" />;
      case 'zendesk':
        return <LifeBuoy className="w-5 h-5 text-emerald-700" />;
      case 'crisp':
        return <MessageCircle className="w-5 h-5 text-blue-600" />;
      case 'neon_postgres':
        return <Database className="w-5 h-5 text-emerald-700" />;
      case 'firebase_firestore':
        return <Database className="w-5 h-5 text-amber-600" />;
      default:
        return <Database className="w-5 h-5 text-slate-600" />;
    }
  };

  const resetCredentialInputs = () => {
    setModalError(null);
    setWaAccessToken('');
    setWaPhoneNumberId('');
    setWaBusinessAccountId('');
    setResendApiKey('');
    setIntercomToken('');
    setFreshdeskDomain('');
    setFreshdeskApiKey('');
    setZendeskSubdomain('');
    setZendeskEmail('');
    setZendeskApiToken('');
    setWaTemplates([]);
    setMixpanelProjectId('');
    setMixpanelRegion('us');
    setMixpanelUser('');
    setMixpanelSecret('');
    setPosthogRegionPreset('us');
    setPosthogCustomHost('');
    setPosthogApiKey('');
    setPosthogProjectId('');
    setPosthogProjects([]);
    setAmplitudeApiKey('');
    setAmplitudeSecretKey('');
    setAmplitudeRegion('us');
    setGa4AuthMode('service_account');
    setGa4ServiceAccountJson('');
    setGa4OAuthToken('');
    setGa4PropertyId('');
    setGa4Properties([]);
    setClarityToken('');
    setClarityDays(3);
  };

  const openModal = (providerId: string) => {
    resetCredentialInputs();
    setActiveModalProvider(providerId);
  };

  const closeModal = () => {
    resetCredentialInputs();
    setActiveModalProvider(null);
  };

  const handleConnectStripe = async () => {
    setStripeConnecting(true);
    setStripeOAuthError(null);
    try {
      const res = await startStripeConnect();
      if (res.success && res.authUrl) {
        window.location.href = res.authUrl;
        return;
      }
      const msg = res.error || 'Could not initiate Stripe Connect authorization.';
      setStripeOAuthError(msg);
      if (onShowToast) onShowToast(msg, 'error');
    } catch (err: any) {
      const msg = err?.message || 'Stripe Connect authorization is not ready yet.';
      setStripeOAuthError(msg);
      if (onShowToast) onShowToast(msg, 'error');
    } finally {
      setStripeConnecting(false);
    }
  };

  const handleConnectGmail = async () => {
    setGmailConnecting(true);
    setModalError(null);
    try {
      const res = await connectGmailAccount();
      if (res.success) {
        if (onShowToast) onShowToast(`Gmail authorized (${res.email})`, 'success');
      } else {
        setModalError(res.error || 'Gmail connection failed');
        if (onShowToast) onShowToast(res.error || 'Gmail authorization failed', 'error');
      }
    } finally {
      setGmailConnecting(false);
    }
  };

  const handleLoadGmailThreads = async () => {
    setGmailLoadingThreads(true);
    setModalError(null);
    try {
      const res = await fetchCustomerEmailThreads(gmailSearchFilter, 6);
      if (res.success) {
        setGmailThreads(res.messages);
      } else {
        setModalError(res.error || 'Failed to read Gmail threads');
      }
    } catch (err: any) {
      setModalError(err?.message || 'Failed to load Gmail threads');
    } finally {
      setGmailLoadingThreads(false);
    }
  };

  const handleWhatsAppSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectWhatsAppIntegration({
        accessToken: waAccessToken,
        phoneNumberId: waPhoneNumberId,
        businessAccountId: waBusinessAccountId
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onShowToast) onShowToast(res.message || 'WhatsApp Cloud API connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect WhatsApp Cloud API.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleResendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectResendIntegration({
        apiKey: resendApiKey,
        fromEmail: resendFromEmail
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onShowToast) onShowToast(res.message || 'Resend email connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to verify Resend API key.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleIntercomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectIntercomIntegration({ accessToken: intercomToken });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'Intercom connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Intercom.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleFreshdeskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectFreshdeskIntegration({
        domain: freshdeskDomain,
        apiKey: freshdeskApiKey
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'Freshdesk connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Freshdesk.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleZendeskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectZendeskIntegration({
        subdomain: zendeskSubdomain,
        email: zendeskEmail,
        apiToken: zendeskApiToken
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'Zendesk connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Zendesk.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleLoadWhatsAppTemplates = async () => {
    setWaTemplatesLoading(true);
    setModalError(null);
    try {
      const res = await fetchWhatsAppTemplates();
      setWaTemplates(res.templates || []);
      if (onShowToast) onShowToast(`Loaded ${res.approvedCount} approved template(s).`, 'success');
    } catch (err: any) {
      setModalError(err?.message || 'Failed to load WhatsApp templates.');
    } finally {
      setWaTemplatesLoading(false);
    }
  };

  const handleMixpanelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectMixpanelIntegration({
        projectId: mixpanelProjectId,
        region: mixpanelRegion,
        serviceAccountUser: mixpanelUser,
        serviceAccountSecret: mixpanelSecret
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'Mixpanel connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Mixpanel.');
    } finally {
      setModalBusy(false);
    }
  };

  const resolvePostHogHostValue = () =>
    posthogRegionPreset === 'custom' ? posthogCustomHost.trim() : posthogRegionPreset;

  const handleLoadPostHogProjects = async () => {
    setPosthogLoadingProjects(true);
    setModalError(null);
    try {
      const res = await fetchPostHogProjects({
        host: resolvePostHogHostValue(),
        apiKey: posthogApiKey
      });
      setPosthogProjects(res.projects || []);
      if (res.projects?.length > 0 && !posthogProjectId) {
        setPosthogProjectId(res.projects[0].id);
      }
      if (!res.projects || res.projects.length === 0) {
        setModalError('No PostHog projects found for this Personal API key.');
      }
    } catch (err: any) {
      setModalError(err?.message || 'Failed to fetch PostHog projects.');
    } finally {
      setPosthogLoadingProjects(false);
    }
  };

  const handlePostHogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectPostHogIntegration({
        host: resolvePostHogHostValue(),
        apiKey: posthogApiKey,
        projectId: posthogProjectId || undefined
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'PostHog connected and synced.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect PostHog.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleAmplitudeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectAmplitudeIntegration({
        apiKey: amplitudeApiKey,
        secretKey: amplitudeSecretKey,
        region: amplitudeRegion
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onRefreshCustomers) await onRefreshCustomers();
      if (onShowToast) onShowToast(res.message || 'Amplitude connected and synced.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Amplitude.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleLoadGa4Properties = async () => {
    setGa4LoadingProps(true);
    setModalError(null);
    try {
      const res = await fetchGa4Properties(
        ga4AuthMode === 'service_account'
          ? { serviceAccountJson: ga4ServiceAccountJson }
          : { accessToken: ga4OAuthToken }
      );
      setGa4Properties(res.properties || []);
      if (res.properties?.length > 0 && !ga4PropertyId) {
        setGa4PropertyId(res.properties[0].propertyId);
      }
      if (!res.properties || res.properties.length === 0) {
        setModalError('No GA4 properties found. You can also enter a numeric GA4 Property ID manually.');
      }
    } catch (err: any) {
      setModalError(err?.message || 'Failed to load GA4 properties.');
    } finally {
      setGa4LoadingProps(false);
    }
  };

  const handleGa4Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectGa4Integration({
        ...(ga4AuthMode === 'service_account'
          ? { serviceAccountJson: ga4ServiceAccountJson }
          : { accessToken: ga4OAuthToken }),
        propertyId: ga4PropertyId || undefined
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onShowToast) onShowToast(res.message || 'Google Analytics 4 connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Google Analytics 4.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleClaritySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      const res = await connectClarityIntegration({
        projectApiToken: clarityToken,
        numOfDays: clarityDays
      });
      if (onRefreshIntegrations) await onRefreshIntegrations();
      if (onShowToast) onShowToast(res.message || 'Microsoft Clarity connected.', 'success');
      closeModal();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to connect Microsoft Clarity.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectConfirmTarget) return;
    const target = disconnectConfirmTarget;
    setModalBusy(true);
    try {
      if (target.id === 'gmail') {
        await disconnectGmailAccount();
      } else if (target.id === 'stripe') {
        await disconnectStripeIntegration();
        if (onRefreshIntegrations) await onRefreshIntegrations();
      } else {
        await disconnectWorkspaceIntegration(target.id);
        if (onRefreshIntegrations) await onRefreshIntegrations();
      }
      if (onShowToast) onShowToast(`${target.name} disconnected.`, 'info');
      setDisconnectConfirmTarget(null);
      closeModal();
    } catch (err: any) {
      if (onShowToast) onShowToast(err?.message || 'Failed to disconnect integration.', 'error');
    } finally {
      setModalBusy(false);
    }
  };

  // CSV & PDF Import Handlers (preserved cleanly from prior version)
  const handleDownloadTemplate = () => {
    const csvCols = [
      'email',
      'mrr',
      'signup_date',
      'customer_id',
      'company_name',
      'plan',
      'risk_score',
      'risk_level',
      'last_login_days_ago',
      'last_activity_date',
      'active_users_7d',
      'usage_score_percent',
      'open_support_tickets',
      'payment_status',
      'renewal_date',
      'risk_reason',
      'recommended_action',
      'account_owner'
    ].join(',');
    const sampleRows = [
      'billing@acmeworks.io,2400,2025-01-15,cust_101,Acme Corporation,Enterprise,88,High,22,2026-03-10,12,35,3,Current,2026-05-15,Severe login drop and unresolved ticket,Schedule VIP executive sync,Customer Success',
      'finance@apexcloud.co,1200,2024-11-20,cust_102,Apex Cloud Ltd,Growth,55,Medium,14,2026-03-20,8,68,1,Current,2026-06-01,Feature adoption slowdown,Offer annual contract concession,Account Manager',
      'ops@streamline.dev,299,2025-06-01,cust_103,StreamLine App,Starter,22,Low,2,2026-03-26,5,92,0,Current,2026-08-01,Healthy baseline engagement,Proactive tips sequence,Customer Success'
    ].join('\n');
    const blob = new Blob([`${csvCols}\n${sampleRows}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'churnveda_customer_import_template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (onShowToast) onShowToast('Downloaded official Churnveda CSV template.', 'success');
  };

  const handleDownloadSamplePdf = async () => {
    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable')
      ]);
      const doc = new jsPDF();
      doc.setFillColor(15, 23, 42);
      doc.rect(0, 0, 210, 28, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.setTextColor(255, 255, 255);
      doc.text('Churnveda — SaaS Customer Telemetry & QBR Audit', 14, 18);
      autoTable(doc, {
        startY: 36,
        head: [['Customer ID', 'Account Name', 'Billing Email', 'Plan', 'MRR', 'Signup Date', 'Health', 'Tickets']],
        body: [
          ['pdf-101', 'Acme Corporation', 'billing@acmeworks.io', 'Growth', '$1,200', '2025-01-15', '72', '1'],
          ['pdf-102', 'Apex Cloudworks', 'finance@apexcloud.co', 'Pro', '$2,400', '2024-11-20', '35', '4'],
          ['pdf-103', 'Nexus Stream Dev', 'ops@nexusstream.dev', 'Starter', '$299', '2025-06-01', '88', '0']
        ],
        theme: 'striped',
        headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8 },
        bodyStyles: { fontSize: 8 }
      });
      doc.save('churnveda_sample_customer_report.pdf');
      if (onShowToast) onShowToast('Downloaded sample PDF customer report.', 'success');
    } catch {
      if (onShowToast) onShowToast('Failed to generate sample PDF report', 'error');
    }
  };

  const handleFileProcess = (file: File) => {
    setFileError(null);
    setMissingHeaders([]);
    setImportSuccessAlert(null);

    const nameLower = file.name.toLowerCase();
    const isCsv = nameLower.endsWith('.csv');
    const isPdf = nameLower.endsWith('.pdf');
    if (!isCsv && !isPdf) {
      setFileError('Invalid file type. Please upload a .csv spreadsheet or .pdf report document.');
      return;
    }

    const MAX_SIZE = 30 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
      setFileError(`File size exceeds 30MB limit (${(file.size / (1024 * 1024)).toFixed(2)}MB).`);
      return;
    }

    setFileName(file.name);
    setFileSizeBytes(file.size);

    if (isPdf) {
      setFileType('pdf');
      setRawCsvText('');
      setMissingHeaders([]);
      setParsedPreview([]);
      setTotalParsedRows(0);
      const reader = new FileReader();
      reader.onload = (e) => {
        const base64Data = e.target?.result as string;
        if (!base64Data) {
          setFileError('The selected PDF file is empty or could not be read.');
          return;
        }
        setRawPdfBase64(base64Data);
      };
      reader.onerror = () => setFileError('Failed to read PDF file.');
      reader.readAsDataURL(file);
    } else {
      setFileType('csv');
      setRawPdfBase64('');
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result as string;
        if (!text || !text.trim()) {
          setFileError('The selected CSV file is empty.');
          return;
        }
        setRawCsvText(text);
        validateHeaderAndPreview(text);
      };
      reader.onerror = () => setFileError('Failed to read CSV file.');
      reader.readAsText(file);
    }
  };

  const validateHeaderAndPreview = (csvText: string) => {
    const inspection = inspectCsvText(csvText);
    if (inspection.rawHeaders.length === 0) {
      setFileError('CSV file must contain a header row and at least one data row.');
      return;
    }

    setRawCsvHeaders(inspection.rawHeaders);
    setColumnMapping(inspection.initialMapping);
    const missing = REQUIRED_COLUMNS.filter((col) => !inspection.initialMapping[col.key]).map((col) => col.key);
    setMissingHeaders(missing);
    setTotalParsedRows(inspection.totalRows);
    setParsedPreview(inspection.previewRows);
  };

  const handleExecuteImport = async (importValidOnly: boolean = true) => {
    if (!rawCsvText && !rawPdfBase64) return;
    setIsProcessing(true);
    try {
      const res = await onImportCustomers({
        rawCsv: fileType === 'csv' ? rawCsvText : undefined,
        rawPdfBase64: fileType === 'pdf' ? rawPdfBase64 : undefined,
        fileType: fileType || 'csv',
        fileName: fileName || (fileType === 'pdf' ? 'customers_import.pdf' : 'customers_import.csv'),
        deduplicationMode,
        importValidOnly,
        columnMapping: fileType === 'csv' ? columnMapping : undefined
      });
      const summary: ImportResultSummary = {
        totalRows: res.totalRows || totalParsedRows || res.validRowsCount || 0,
        validRowsCount: res.validRowsCount || 0,
        failedRowsCount: res.failedRowsCount || 0,
        importedCount: res.importedCount || res.validRowsCount || 0,
        skippedCount: res.skippedCount || 0,
        overwrittenCount: res.overwrittenCount || 0,
        newlyAddedCount: res.newlyAddedCount || 0,
        errors: res.errors || [],
        dashboardSummary: res.dashboardSummary,
        message: res.message,
        documentSummary: res.documentSummary,
        fileType: res.fileType || fileType || 'csv'
      };
      setImportSummary(summary);
      setSummaryModalOpen(true);
      if (summary.failedRowsCount === 0) {
        setImportSuccessAlert(`Successfully imported ${summary.importedCount} customer account(s).`);
      }
    } catch (err: any) {
      setFileError(err.message || 'Import failed. Please check your mapped columns and data format.');
      if (err.missingColumns && Array.isArray(err.missingColumns)) {
        setMissingHeaders(err.missingColumns);
      }
      if (onShowToast) onShowToast(err.message || 'Import failed', 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleResetImport = () => {
    setRawCsvText('');
    setRawPdfBase64('');
    setFileType(null);
    setFileName('');
    setFileSizeBytes(0);
    setFileError(null);
    setRawCsvHeaders([]);
    setColumnMapping({});
    setMissingHeaders([]);
    setParsedPreview([]);
    setTotalParsedRows(0);
    setDryValidation(null);
    setSummaryModalOpen(false);
    setImportSummary(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDownloadErrorCsv = () => {
    if (!importSummary?.errors?.length) return;
    const headers = ['row_number', 'field_name', 'error_reason', 'raw_data'];
    const rows = importSummary.errors.map((err) => {
      const rawDataStr = err.data ? Object.entries(err.data).map(([k, v]) => `${k}=${v}`).join('; ') : '';
      return [err.row, `"${err.field}"`, `"${err.reason.replace(/"/g, '""')}"`, `"${rawDataStr.replace(/"/g, '""')}"`].join(',');
    });
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `import_errors_${fileName || 'churnveda'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderStatusIndicator = (item: IntegrationStatus) => {
    if (item.connectionType === 'coming_soon' || item.status === 'coming_soon') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span>Coming Soon</span>
        </span>
      );
    }
    if (item.status === 'live') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          <span>LIVE</span>
        </span>
      );
    }
    if (item.status === 'syncing') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
          <RefreshCw className="w-3.5 h-3.5 text-blue-600 animate-spin" />
          <span>Syncing</span>
        </span>
      );
    }
    if (item.status === 'beta') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
          <span>Beta</span>
        </span>
      );
    }
    if (item.status === 'connected' || item.isConnected) {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          <span>Connected</span>
        </span>
      );
    }
    if (item.status === 'error') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
          <AlertCircle className="w-3.5 h-3.5 text-red-600" />
          <span>Error</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
        <span className="w-2 h-2 rounded-full bg-slate-300" />
        <span>Not Connected</span>
      </span>
    );
  };

  const renderCardActions = (item: IntegrationStatus) => {
    if (item.connectionType === 'coming_soon' || item.status === 'coming_soon' || item.id === 'stripe') {
      return (
        <span className="text-xs font-medium text-slate-400">
          Planned integration · Coming Soon
        </span>
      );
    }

    if (item.connectionType === 'infrastructure') {
      return (
        <span className="text-xs font-medium text-slate-600">
          {item.isConnected ? 'Managed server-side infrastructure' : 'Requires server environment configuration'}
        </span>
      );
    }

    if (item.id === 'gmail') {
      if (item.isConnected) {
        return (
          <div className="flex items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <button
                onClick={() => openModal('gmail')}
                className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>Manage Connection</span>
              </button>
              <button
                onClick={() => setDisconnectConfirmTarget(item)}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
              >
                Disconnect
              </button>
            </div>
            <button
              onClick={() => {
                openModal('gmail');
                handleLoadGmailThreads();
              }}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Check Inbox</span>
            </button>
          </div>
        );
      }

      return (
        <div className="flex items-center justify-between gap-2 w-full">
          {/* Standard Google Workspace Sign-In CTA */}
          <button
            type="button"
            onClick={handleConnectGmail}
            disabled={gmailConnecting}
            className="inline-flex items-center gap-2.5 px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg text-xs font-semibold shadow-2xs transition-colors disabled:opacity-60 cursor-pointer"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.22 1.18-3.25 0-6-2.19-6.98-5.14H1.01v3.14C3.02 21.17 7.19 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.02 14.03c-.25-.74-.39-1.53-.39-2.34s.14-1.6.39-2.34V6.21H1.01C.37 7.49 0 8.95 0 11.69s.37 4.2 1.01 5.48l4.01-3.14z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.79 0 3.4.62 4.67 1.83l3.5-3.5C18.08 1.19 15.3 0 12 0 7.19 0 3.02 2.83 1.01 6.21l4.01 3.14C6 6.94 8.75 4.75 12 4.75z"
              />
            </svg>
            <span>{gmailConnecting ? 'Authorizing Google...' : 'Sign in with Google'}</span>
          </button>
          <span className="text-[11px] text-slate-500">Read &amp; send email</span>
        </div>
      );
    }

    // Razorpay, WhatsApp Cloud API, Resend, Mixpanel, Intercom
    if (item.isConnected) {
      return (
        <div className="flex items-center justify-between gap-2 w-full">
          <div className="flex items-center gap-2">
            <button
              onClick={() => openModal(item.id)}
              className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Manage Connection</span>
            </button>
            <button
              onClick={() => setDisconnectConfirmTarget(item)}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
            >
              Disconnect
            </button>
          </div>
          <button
            onClick={() => onSyncOne(item.id)}
            disabled={isSyncing}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{['whatsapp', 'resend'].includes(item.id) ? 'Verify' : 'Sync Now'}</span>
          </button>
        </div>
      );
    }

    return (
      <div className="flex items-center justify-between gap-2 w-full">
        <button
          onClick={() => openModal(item.id)}
          className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
        >
          <Plug className="w-3.5 h-3.5" />
          <span>Connect Account</span>
        </button>
        <span className="text-[11px] text-slate-500">Guided setup</span>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-blue-900/10 text-blue-900 flex items-center justify-center">
                <Plug className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">Integrations</h1>
                <p className="text-xs text-slate-600 mt-0.5">
                  Connect your billing, customer communication, and product behavior tools to power churn prediction and outreach.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
              <button
                onClick={() => setHubTab('catalog')}
                className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                  hubTab === 'catalog' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                App Integrations ({metrics.totalAvailable})
              </button>
              <button
                onClick={() => setHubTab('import')}
                className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer flex items-center gap-1.5 ${
                  hubTab === 'import' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>CSV &amp; PDF Import</span>
              </button>
            </div>

            {hubTab === 'catalog' && (
              <div className="flex items-center gap-2">
                {onNavigate && (
                  <button
                    onClick={() => onNavigate('usage-intelligence')}
                    className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Activity className="w-3.5 h-3.5 text-blue-900" />
                    <span>Usage Intelligence</span>
                  </button>
                )}
                <button
                  onClick={onSyncAll}
                  disabled={isSyncing}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Syncing...' : 'Sync Connected'}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-5 pt-5 border-t border-slate-100">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">Connected</span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5 block">
              {metrics.connectedCount} <span className="text-xs font-medium text-slate-500">/ {metrics.totalAvailable}</span>
            </span>
          </div>
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">Available to Connect</span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5 block">{metrics.needsSetupCount}</span>
          </div>
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">Synced Signals</span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5 block">
              {metrics.totalSynced.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">Sync Errors</span>
            <span className={`text-2xl font-bold tabular-nums mt-0.5 block ${metrics.errorCount > 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {metrics.errorCount}
            </span>
          </div>
        </div>
      </div>

      {/* Honest Stripe Connect Error Banner (when OAuth callback fails or platform key unconfigured) */}
      {stripeOAuthError && hubTab === 'catalog' && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-red-900">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Stripe Connection Could Not Complete</p>
              <p className="text-red-800 mt-0.5">{stripeOAuthError}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleConnectStripe}
              disabled={stripeConnecting}
              className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white rounded-lg text-xs font-semibold cursor-pointer"
            >
              Retry Connection
            </button>
            <button
              onClick={() => setStripeOAuthError(null)}
              className="p-1.5 text-red-600 hover:text-red-900 cursor-pointer"
              aria-label="Dismiss alert"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: INTEGRATIONS DIRECTORY */}
      {hubTab === 'catalog' && (
        <div className="space-y-6">
          {/* Recommended Stack Banner */}
          <div className="bg-slate-900 text-white rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-blue-300">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Recommended for Retention Analysis</span>
              </div>
              <h2 className="text-base font-bold">Start with Billing + Communication + Usage Signals</h2>
              <p className="text-xs text-slate-300 max-w-2xl">
                Connect <strong>Stripe</strong> for failed payment alerts, add <strong>Gmail</strong> or{' '}
                <strong>WhatsApp Cloud API</strong> to reach founders quickly, and pair <strong>Mixpanel</strong> to catch silent inactivity before renewal.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                onClick={() => setCategoryFilter(categoryFilter === 'recommended' ? 'all' : 'recommended')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  categoryFilter === 'recommended'
                    ? 'bg-white text-slate-900'
                    : 'bg-white/10 hover:bg-white/20 text-white border border-white/15'
                }`}
              >
                {categoryFilter === 'recommended' ? 'Showing Recommended' : 'Filter Recommended Only'}
              </button>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search integrations by name, synced data, or retention use case..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900/20 focus:border-blue-900"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center gap-1 overflow-x-auto bg-slate-50 border border-slate-200 rounded-lg p-1">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'analytics', label: 'Analytics' },
                  { id: 'billing', label: 'Billing' },
                  { id: 'communication', label: 'Communication' },
                  { id: 'behavior', label: 'Product Behavior' },
                  { id: 'crm', label: 'CRM' },
                  { id: 'support', label: 'Support' }
                ].map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => setCategoryFilter(cat.id as any)}
                    className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      categoryFilter === cat.id
                        ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 cursor-pointer"
              >
                <option value="all">All Statuses</option>
                <option value="live">LIVE</option>
                <option value="connected">Connected</option>
                <option value="not_connected">Not Connected</option>
                <option value="beta">Beta</option>
                <option value="syncing">Syncing</option>
                <option value="error">Error</option>
                <option value="coming_soon">Coming Soon</option>
              </select>
            </div>
          </div>

          {/* Categorized Cards Grid */}
          {groupedSections.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-2">
              <Plug className="w-8 h-8 text-slate-300 mx-auto" />
              <h3 className="text-sm font-semibold text-slate-900">No integrations match your filter</h3>
              <p className="text-xs text-slate-500">Clear your search or filter selections to see all supported tools.</p>
              <button
                onClick={() => {
                  setSearchQuery('');
                  setCategoryFilter('all');
                  setStatusFilter('all');
                }}
                className="mt-2 px-3.5 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="space-y-8">
              {groupedSections.map((group) => (
                <section key={group.key} className="space-y-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{group.title}</h3>
                    <p className="text-xs text-slate-500">{group.subtitle}</p>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {group.items.map((item) => {
                      const isComingSoon = item.connectionType === 'coming_soon' || item.status === 'coming_soon';
                      return (
                        <div
                          key={item.id}
                          className={`bg-white rounded-xl border border-slate-200 p-5 flex flex-col justify-between transition-colors ${
                            isComingSoon ? 'opacity-80 bg-slate-50/40' : 'hover:border-slate-300'
                          }`}
                        >
                          <div>
                            {/* Header Row */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg bg-slate-50 border border-slate-200/80 flex items-center justify-center shrink-0">
                                  {getProviderIcon(item.id)}
                                </div>
                                <div>
                                  <h4 className="font-bold text-sm text-slate-900">{item.name}</h4>
                                  <p className="text-[11px] text-slate-500 mt-0.5">
                                    {group.title} · Sync: {item.syncFrequency}
                                    {item.recommended ? ' · Recommended' : ''}
                                  </p>
                                </div>
                              </div>
                              <div className="shrink-0">{renderStatusIndicator(item)}</div>
                            </div>

                            {/* Description */}
                            <p className="text-xs text-slate-700 mt-3 leading-relaxed">{item.description}</p>

                            {/* Structured SaaS Data & Benefit Block */}
                            <div className="mt-3.5 p-3 bg-slate-50 border border-slate-200/70 rounded-lg text-xs space-y-1.5">
                              <div>
                                <span className="font-semibold text-slate-800">Data imported: </span>
                                <span className="text-slate-600">{item.dataImported || item.description}</span>
                              </div>
                              <div>
                                <span className="font-semibold text-slate-800">Why connect: </span>
                                <span className="text-slate-600">{item.benefit || 'Powers churn detection and retention outreach.'}</span>
                              </div>
                              {item.authStatus && (
                                <div>
                                  <span className="font-semibold text-slate-800">Auth status: </span>
                                  <span className="text-slate-600">{item.authStatus}</span>
                                </div>
                              )}
                              {item.availableDataTypes && item.availableDataTypes.length > 0 && (
                                <div>
                                  <span className="font-semibold text-slate-800">Data types: </span>
                                  <span className="text-slate-600">{item.availableDataTypes.join(', ')}</span>
                                </div>
                              )}
                              {item.permissionsRequired && item.permissionsRequired.length > 0 && (
                                <div>
                                  <span className="font-semibold text-slate-800">Permissions: </span>
                                  <span className="text-slate-600">{item.permissionsRequired.join(', ')}</span>
                                </div>
                              )}
                            </div>

                            {/* Active Connection Metadata */}
                            {(item.isConnected || item.status === 'error') && (
                              <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums">
                                <span>
                                  {item.accountLabel ? `Account: ${item.accountLabel}` : item.statusText}
                                  {item.webhookStatus ? ` · ${item.webhookStatus}` : ''}
                                </span>
                                <span>
                                  {item.lastSyncAt
                                    ? `Last sync ${new Date(item.lastSyncAt).toLocaleString()}`
                                    : `${item.syncedRecordsCount.toLocaleString()} synced`}
                                </span>
                              </div>
                            )}

                            {item.status === 'error' && item.lastError && (
                              <div className="mt-2.5 p-2.5 bg-red-50 border border-red-200 rounded-lg text-[11px] text-red-800 flex items-start gap-2">
                                <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                                <span>{item.lastError}</span>
                              </div>
                            )}
                          </div>

                          {/* Card Footer CTA */}
                          <div className="mt-4 pt-3.5 border-t border-slate-100 flex items-center justify-between">
                            {renderCardActions(item)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: BULK CSV & PDF INGESTION */}
      {hubTab === 'import' && (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-blue-900" />
                <span>SaaS Customer Telemetry &amp; Document Ingestion (CSV &amp; PDF up to 30MB)</span>
              </h3>
              <p className="text-xs text-slate-600 mt-1">
                Upload bulk CSV telemetry or PDF billing reports when you prefer file imports over direct API connections.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                onClick={handleDownloadTemplate}
                className="px-3.5 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 text-blue-900" />
                <span>Download Sample CSV</span>
              </button>

              <button
                onClick={handleDownloadSamplePdf}
                className="px-3.5 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
              >
                <FileText className="w-4 h-4 text-violet-700" />
                <span>Download Sample PDF</span>
              </button>
            </div>
          </div>

          {importSuccessAlert && (
            <div className="p-4 bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-xl text-xs font-medium flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>{importSuccessAlert}</span>
              </div>
              {onNavigate && (
                <button
                  onClick={() => onNavigate('dashboard')}
                  className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-bold text-xs flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                >
                  <span>View Dashboard</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <span className="font-semibold text-slate-800 block mb-1.5">CSV Required Columns:</span>
              <ul className="space-y-1 text-slate-700 font-mono text-[11px]">
                {REQUIRED_COLUMNS.map((col) => (
                  <li key={col.key} className="flex items-baseline gap-2">
                    <span className="font-bold text-blue-950">{col.label}</span>
                    <span className="font-sans text-slate-600">— {col.desc}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <span className="font-semibold text-slate-800 block mb-1.5">Preferred Optional Columns:</span>
              <ul className="space-y-1 text-slate-700 font-mono text-[11px] max-h-32 overflow-y-auto pr-1">
                {PREFERRED_COLUMNS.map((col) => (
                  <li key={col.key} className="flex items-baseline gap-2">
                    <span className="font-semibold text-slate-800">{col.label}</span>
                    <span className="font-sans text-slate-500">— {col.desc}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {fileError && (
            <div className="p-3 bg-red-50 text-red-800 border border-red-200 rounded-lg text-xs font-semibold flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
              <div>
                <div>{fileError}</div>
                {missingHeaders.length > 0 && (
                  <div className="mt-1 font-mono text-[11px] text-red-700">Missing: {missingHeaders.join(', ')}</div>
                )}
              </div>
            </div>
          )}

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) handleFileProcess(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors cursor-pointer ${
              fileName ? 'border-blue-600 bg-blue-50/20' : 'border-slate-300 hover:border-blue-900 bg-slate-50/50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.pdf,application/pdf"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileProcess(f);
              }}
              className="hidden"
            />
            {fileType === 'pdf' ? (
              <FileText className="w-10 h-10 text-violet-700 mx-auto mb-2" />
            ) : (
              <UploadCloud className="w-10 h-10 text-blue-900/70 mx-auto mb-2" />
            )}
            <h4 className="text-sm font-bold text-slate-900">
              {fileName ? fileName : 'Drag & drop your .csv or .pdf file here, or click to browse'}
            </h4>
            <p className="text-xs text-slate-600 mt-1 tabular-nums">
              {fileSizeBytes > 0
                ? `${(fileSizeBytes / (1024 * 1024)).toFixed(2)} MB — ${
                    fileType === 'pdf' ? 'PDF document ready for extraction' : `${totalParsedRows} data row(s) detected`
                  }`
                : 'Accepted formats: .csv, .pdf | Maximum file size: 30MB'}
            </p>
          </div>

          {fileType === 'csv' && rawCsvHeaders.length > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Columns className="w-4 h-4 text-blue-900" />
                  <span>Interactive Column Mapping</span>
                </div>
                {missingHeaders.length > 0 ? (
                  <span className="text-xs font-semibold text-red-700">
                    Map required fields to proceed: {missingHeaders.join(', ')}
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Required fields mapped
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto pr-1">
                {CANONICAL_CSV_FIELDS.map((field) => (
                  <div key={field.key} className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-slate-900">
                        {field.label}
                        {field.required && <span className="text-red-600 ml-0.5">*</span>}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">{field.key}</span>
                    </div>
                    <select
                      value={columnMapping[field.key] || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setColumnMapping((prev) => {
                          const next = { ...prev };
                          if (val) next[field.key] = val;
                          else delete next[field.key];
                          return next;
                        });
                      }}
                      className={`w-full px-2 py-1.5 border rounded text-xs ${
                        field.required && !columnMapping[field.key]
                          ? 'border-red-300 bg-red-50/50 text-red-900'
                          : 'border-slate-300 bg-white text-slate-800'
                      }`}
                    >
                      <option value="">— Do not map —</option>
                      {rawCsvHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {fileType === 'csv' && (isValidatingPreview || dryValidation) && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                <span>Pre-Import Validation &amp; Duplicate Preview</span>
                {isValidatingPreview && (
                  <span className="text-blue-700 font-medium flex items-center gap-1">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Checking rows...
                  </span>
                )}
              </div>

              {dryValidation && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center text-xs tabular-nums">
                    <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg">
                      <span className="text-[11px] text-emerald-700 block">Valid Rows</span>
                      <span className="text-lg font-bold text-emerald-950">{dryValidation.validRowsCount}</span>
                    </div>
                    <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg">
                      <span className="text-[11px] text-blue-700 block">New Accounts</span>
                      <span className="text-lg font-bold text-blue-950">{dryValidation.newlyAddedCount}</span>
                    </div>
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-600 block">
                        {deduplicationMode === 'overwrite' ? 'Duplicates to Update' : 'Duplicates to Skip'}
                      </span>
                      <span className="text-lg font-bold text-slate-900">
                        {deduplicationMode === 'overwrite' ? dryValidation.overwrittenCount : dryValidation.skippedCount}
                      </span>
                    </div>
                    <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg">
                      <span className="text-[11px] text-amber-800 block">Row Errors</span>
                      <span className="text-lg font-bold text-amber-950">{dryValidation.failedRowsCount}</span>
                    </div>
                  </div>

                  {dryValidation.errors.length > 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950 space-y-1 max-h-36 overflow-y-auto">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                        <span>Validation issues detected (invalid rows are skipped unless corrected):</span>
                      </div>
                      {dryValidation.errors.slice(0, 15).map((e, i) => (
                        <div key={i} className="text-[11px]">
                          Row {e.row} · <span className="font-mono font-semibold">{e.field}</span>: {e.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {(rawCsvText || rawPdfBase64) && (
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <label className="text-xs font-bold text-slate-900 block">Deduplication Strategy:</label>
                <div className="flex items-center gap-6 mt-2 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="deduplication"
                      checked={deduplicationMode === 'overwrite'}
                      onChange={() => setDeduplicationMode('overwrite')}
                    />
                    <span className="font-semibold text-slate-800">Overwrite existing</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="deduplication"
                      checked={deduplicationMode === 'skip'}
                      onChange={() => setDeduplicationMode('skip')}
                    />
                    <span className="font-semibold text-slate-800">Skip duplicates</span>
                  </label>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleResetImport}
                  disabled={isProcessing}
                  className="px-3.5 py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Clear File
                </button>
                <button
                  onClick={() => handleExecuteImport(true)}
                  disabled={
                    isProcessing ||
                    isValidatingPreview ||
                    (fileType === 'csv' && (missingHeaders.length > 0 || (dryValidation !== null && dryValidation.validRowsCount === 0)))
                  }
                  className="px-5 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {isProcessing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  <span>
                    {isProcessing
                      ? 'Importing...'
                      : fileType === 'csv' && dryValidation
                      ? `Confirm & Import ${dryValidation.validRowsCount} Valid Row(s)`
                      : 'Process & Import'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {fileType === 'csv' && parsedPreview.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-100 text-slate-800 font-semibold text-[10px] uppercase tracking-wider">
                  <tr>
                    {Object.keys(parsedPreview[0]).map((key) => (
                      <th key={key} className="py-2.5 px-3 whitespace-nowrap">
                        {key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                  {parsedPreview.map((row, idx) => (
                    <tr key={idx}>
                      {Object.values(row).map((val, vIdx) => (
                        <td key={vIdx} className="py-2 px-3 truncate max-w-[160px]">
                          {val || <span className="text-slate-400">null</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          GUIDED PROVIDER CONNECTION & MANAGEMENT MODALS
      ====================================================================== */}

      {/* 1. STRIPE MANAGE MODAL */}
      {activeModalProvider === 'stripe' && (() => {
        const stripe = enrichedIntegrations.find((i) => i.id === 'stripe');
        return (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  <CreditCard className="w-5 h-5 text-indigo-700" />
                  <div>
                    <h3 className="text-base font-bold text-slate-900">Manage Stripe Connection</h3>
                    <p className="text-xs text-slate-500">One-click Stripe Connect account synchronization</p>
                  </div>
                </div>
                <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500">Connection Status</span>
                  <span className="font-semibold text-emerald-700">{stripe?.isConnected ? 'Connected' : 'Not Connected'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Stripe Account</span>
                  <span className="font-semibold text-slate-900">{stripe?.accountLabel || 'Authorized Account'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Webhook Status</span>
                  <span className="font-medium text-slate-800">{stripe?.webhookStatus || 'Active'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Synced Accounts</span>
                  <span className="font-semibold text-slate-900">{stripe?.syncedRecordsCount ?? 0}</span>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <button
                  onClick={() => stripe && setDisconnectConfirmTarget(stripe)}
                  className="px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Disconnect Stripe</span>
                </button>
                <button
                  onClick={async () => {
                    await onSyncOne('stripe');
                    closeModal();
                  }}
                  disabled={isSyncing}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>Sync Now</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}


      {/* 3. GMAIL MANAGE / INBOX PREVIEW MODAL */}
      {activeModalProvider === 'gmail' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 space-y-4 shadow-xl max-h-[90vh] flex flex-col">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <Mail className="w-5 h-5 text-rose-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Gmail Workspace Connection</h3>
                  <p className="text-xs text-slate-500">
                    Authorized mailbox: <strong>{gmailState.email || 'Not connected'}</strong>
                  </p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            <div className="space-y-3 overflow-y-auto flex-1 pr-1">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={gmailSearchFilter}
                  onChange={(e) => setGmailSearchFilter(e.target.value)}
                  placeholder="Optional customer email or keyword (leave blank for recent threads)"
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
                <button
                  type="button"
                  onClick={handleLoadGmailThreads}
                  disabled={gmailLoadingThreads}
                  className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${gmailLoadingThreads ? 'animate-spin' : ''}`} />
                  <span>Load Threads</span>
                </button>
              </div>

              {gmailThreads.length > 0 ? (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {gmailThreads.map((t) => (
                    <div key={t.id} className="p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">{t.subject}</span>
                        <span className="text-[11px] text-slate-400 shrink-0">{t.date}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">From: {t.from}</p>
                      <p className="text-slate-700 line-clamp-2">{t.snippet}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg text-center text-xs text-slate-600">
                  Click <strong>Load Threads</strong> to fetch recent customer conversations directly from your authorized Gmail inbox. Outbound emails always ask for explicit confirmation before sending.
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100">
              <button
                onClick={() => {
                  const gmailItem = enrichedIntegrations.find((i) => i.id === 'gmail');
                  if (gmailItem) setDisconnectConfirmTarget(gmailItem);
                }}
                className="px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 rounded-lg cursor-pointer flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Disconnect Gmail</span>
              </button>
              <button
                onClick={closeModal}
                className="px-4 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. WHATSAPP CLOUD API CONNECT MODAL */}
      {activeModalProvider === 'whatsapp' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <Smartphone className="w-5 h-5 text-emerald-700" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect WhatsApp Cloud API</h3>
                  <p className="text-xs text-slate-500">From Meta Developer App → WhatsApp → API Setup</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}

            <form onSubmit={handleWhatsAppSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">System User Access Token</label>
                <input
                  type="password"
                  required
                  value={waAccessToken}
                  onChange={(e) => setWaAccessToken(e.target.value)}
                  placeholder="EAAG..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Phone Number ID</label>
                <input
                  type="text"
                  required
                  value={waPhoneNumberId}
                  onChange={(e) => setWaPhoneNumberId(e.target.value)}
                  placeholder="e.g. 104928475102938"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">WhatsApp Business Account ID</label>
                <input
                  type="text"
                  required
                  value={waBusinessAccountId}
                  onChange={(e) => setWaBusinessAccountId(e.target.value)}
                  placeholder="e.g. 209384751029384"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleLoadWhatsAppTemplates}
                  disabled={waTemplatesLoading}
                  className="mr-auto px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {waTemplatesLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Load Approved Templates</span>
                </button>
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Connect</span>
                </button>
              </div>
              {waTemplates.length > 0 && (
                <div className="pt-2 space-y-1.5 max-h-40 overflow-y-auto border-t border-slate-100">
                  <p className="font-semibold text-slate-700">Message Templates ({waTemplates.length})</p>
                  {waTemplates.map((tpl) => (
                    <div key={`${tpl.id}-${tpl.name}`} className="p-2 bg-slate-50 border border-slate-200 rounded-lg text-[11px]">
                      <div className="flex items-center justify-between font-semibold text-slate-800">
                        <span>{tpl.name} ({tpl.language})</span>
                        <span className={tpl.status === 'APPROVED' ? 'text-emerald-700' : 'text-amber-700'}>{tpl.status}</span>
                      </div>
                      {tpl.bodyPreview && <p className="text-slate-600 mt-0.5 line-clamp-2">{tpl.bodyPreview}</p>}
                    </div>
                  ))}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* 5. RESEND CONNECT MODAL */}
      {activeModalProvider === 'resend' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <Mail className="w-5 h-5 text-slate-800" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Configure Resend Email Delivery</h3>
                  <p className="text-xs text-slate-500">Encrypted workspace email sending via Resend</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleResendSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Resend API Key</label>
                <input
                  type="password"
                  required
                  value={resendApiKey}
                  onChange={(e) => setResendApiKey(e.target.value)}
                  placeholder="re_..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Verified Sender From Email</label>
                <input
                  type="text"
                  required
                  value={resendFromEmail}
                  onChange={(e) => setResendFromEmail(e.target.value)}
                  placeholder="Churnveda <retention@yourdomain.com>"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Save</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. INTERCOM CONNECT MODAL */}
      {activeModalProvider === 'intercom' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <MessageSquare className="w-5 h-5 text-sky-700" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Intercom Support</h3>
                  <p className="text-xs text-slate-500">Sync open customer conversations into churn risk scores</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleIntercomSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Intercom Access Token</label>
                <input
                  type="password"
                  required
                  value={intercomToken}
                  onChange={(e) => setIntercomToken(e.target.value)}
                  placeholder="dG9rO..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Threads</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6B. FRESHDESK CONNECT MODAL */}
      {activeModalProvider === 'freshdesk' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <LifeBuoy className="w-5 h-5 text-teal-700" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Freshdesk Support</h3>
                  <p className="text-xs text-slate-500">Sync open &amp; pending helpdesk tickets by requester email</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleFreshdeskSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Freshdesk Subdomain</label>
                <input
                  type="text"
                  required
                  value={freshdeskDomain}
                  onChange={(e) => setFreshdeskDomain(e.target.value)}
                  placeholder="yourcompany (or yourcompany.freshdesk.com)"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Freshdesk API Key</label>
                <input
                  type="password"
                  required
                  value={freshdeskApiKey}
                  onChange={(e) => setFreshdeskApiKey(e.target.value)}
                  placeholder="API key from Freshdesk Profile Settings"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Tickets</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6C. ZENDESK CONNECT MODAL */}
      {activeModalProvider === 'zendesk' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <LifeBuoy className="w-5 h-5 text-emerald-700" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Zendesk Support</h3>
                  <p className="text-xs text-slate-500">Sync open, pending &amp; escalated Zendesk tickets by requester email</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleZendeskSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Zendesk Subdomain</label>
                <input
                  type="text"
                  required
                  value={zendeskSubdomain}
                  onChange={(e) => setZendeskSubdomain(e.target.value)}
                  placeholder="yourcompany (or yourcompany.zendesk.com)"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Agent Email</label>
                <input
                  type="email"
                  required
                  value={zendeskEmail}
                  onChange={(e) => setZendeskEmail(e.target.value)}
                  placeholder="support@yourcompany.com"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Zendesk API Token</label>
                <input
                  type="password"
                  required
                  value={zendeskApiToken}
                  onChange={(e) => setZendeskApiToken(e.target.value)}
                  placeholder="Token from Admin Center → Apps and integrations → Zendesk API"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Tickets</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7. MIXPANEL CONNECT MODAL */}
      {activeModalProvider === 'mixpanel' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <AnalyticsBrandLogo providerId="mixpanel" className="w-7 h-7" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Mixpanel Analytics</h3>
                  <p className="text-xs text-slate-500">Read feature events &amp; user activity with a Mixpanel Service Account</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleMixpanelSubmit} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Mixpanel Project ID</label>
                  <input
                    type="text"
                    required
                    value={mixpanelProjectId}
                    onChange={(e) => setMixpanelProjectId(e.target.value)}
                    placeholder="e.g. 2849102"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Data Residency Region</label>
                  <select
                    value={mixpanelRegion}
                    onChange={(e) => setMixpanelRegion(e.target.value === 'eu' ? 'eu' : 'us')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    <option value="us">US Standard (mixpanel.com)</option>
                    <option value="eu">EU Residency (eu.mixpanel.com)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Service Account Username</label>
                <input
                  type="text"
                  required
                  value={mixpanelUser}
                  onChange={(e) => setMixpanelUser(e.target.value)}
                  placeholder="churnveda-sync.123abc.mp-service-account"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Service Account Secret</label>
                <input
                  type="password"
                  required
                  value={mixpanelSecret}
                  onChange={(e) => setMixpanelSecret(e.target.value)}
                  placeholder="Service account secret"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Analytics</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7B. POSTHOG CONNECT MODAL (First Priority) */}
      {activeModalProvider === 'posthog' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <AnalyticsBrandLogo providerId="posthog" className="w-7 h-7" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect PostHog Product Analytics</h3>
                  <p className="text-xs text-slate-500">Sync product events, person identities &amp; feature adoption</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handlePostHogSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">PostHog Cloud Region / Instance</label>
                <select
                  value={posthogRegionPreset}
                  onChange={(e) => setPosthogRegionPreset(e.target.value as 'us' | 'eu' | 'custom')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  <option value="us">PostHog US Cloud (us.posthog.com)</option>
                  <option value="eu">PostHog EU Cloud (eu.posthog.com)</option>
                  <option value="custom">Self-Hosted HTTPS PostHog URL</option>
                </select>
              </div>
              {posthogRegionPreset === 'custom' && (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Self-Hosted HTTPS Origin</label>
                  <input
                    type="url"
                    required
                    value={posthogCustomHost}
                    onChange={(e) => setPosthogCustomHost(e.target.value)}
                    placeholder="https://analytics.yourcompany.com"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                </div>
              )}
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Personal API Key</label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    required
                    value={posthogApiKey}
                    onChange={(e) => setPosthogApiKey(e.target.value)}
                    placeholder="phx_..."
                    className="flex-1 px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleLoadPostHogProjects}
                    disabled={posthogLoadingProjects || !posthogApiKey.trim()}
                    className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {posthogLoadingProjects ? 'Loading...' : 'Load Projects'}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Requires read scopes for Project, Query/Events, and Persons in PostHog Settings &rarr; Personal API Keys.
                </p>
              </div>

              {posthogProjects.length > 0 ? (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Select PostHog Project</label>
                  <select
                    value={posthogProjectId}
                    onChange={(e) => setPosthogProjectId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {posthogProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (ID: {p.id})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Project ID (Optional — auto-selects first accessible)</label>
                  <input
                    type="text"
                    value={posthogProjectId}
                    onChange={(e) => setPosthogProjectId(e.target.value)}
                    placeholder="e.g. 41892"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync PostHog</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7C. AMPLITUDE CONNECT MODAL */}
      {activeModalProvider === 'amplitude' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <AnalyticsBrandLogo providerId="amplitude" className="w-7 h-7" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Amplitude</h3>
                  <p className="text-xs text-slate-500">Authenticate using your Amplitude Project API Key &amp; Secret Key</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleAmplitudeSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Data Residency Region</label>
                <select
                  value={amplitudeRegion}
                  onChange={(e) => setAmplitudeRegion(e.target.value === 'eu' ? 'eu' : 'us')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  <option value="us">US Standard (amplitude.com)</option>
                  <option value="eu">EU Data Center (analytics.eu.amplitude.com)</option>
                </select>
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Amplitude API Key</label>
                <input
                  type="text"
                  required
                  value={amplitudeApiKey}
                  onChange={(e) => setAmplitudeApiKey(e.target.value)}
                  placeholder="Amplitude Project API Key"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Amplitude Secret Key</label>
                <input
                  type="password"
                  required
                  value={amplitudeSecretKey}
                  onChange={(e) => setAmplitudeSecretKey(e.target.value)}
                  placeholder="Amplitude Project Secret Key"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Amplitude</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7D. GOOGLE ANALYTICS 4 (GA4) CONNECT MODAL */}
      {activeModalProvider === 'ga4' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <AnalyticsBrandLogo providerId="ga4" className="w-7 h-7" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Google Analytics 4</h3>
                  <p className="text-xs text-slate-500">Connect GA4 Property via Service Account JSON or OAuth Access Token</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <form onSubmit={handleGa4Submit} className="space-y-3 text-xs">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setGa4AuthMode('service_account')}
                  className={`px-3 py-1 rounded-md cursor-pointer ${
                    ga4AuthMode === 'service_account' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  Service Account JSON
                </button>
                <button
                  type="button"
                  onClick={() => setGa4AuthMode('oauth_token')}
                  className={`px-3 py-1 rounded-md cursor-pointer ${
                    ga4AuthMode === 'oauth_token' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  OAuth Access Token
                </button>
              </div>

              {ga4AuthMode === 'service_account' ? (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Google Service Account JSON</label>
                  <textarea
                    required
                    rows={4}
                    value={ga4ServiceAccountJson}
                    onChange={(e) => setGa4ServiceAccountJson(e.target.value)}
                    placeholder='{"type":"service_account","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-[11px]"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Add this Service Account email as a Viewer in GA4 Admin &rarr; Property Access Management.
                  </p>
                </div>
              ) : (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Google OAuth Access Token (analytics.readonly)</label>
                  <input
                    type="password"
                    required
                    value={ga4OAuthToken}
                    onChange={(e) => setGa4OAuthToken(e.target.value)}
                    placeholder="ya29...."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleLoadGa4Properties}
                  disabled={ga4LoadingProps}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold cursor-pointer"
                >
                  {ga4LoadingProps ? 'Discovering Properties...' : 'Load Accessible Properties'}
                </button>
              </div>

              {ga4Properties.length > 0 ? (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Select GA4 Property</label>
                  <select
                    value={ga4PropertyId}
                    onChange={(e) => setGa4PropertyId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {ga4Properties.map((p) => (
                      <option key={p.propertyId} value={p.propertyId}>
                        {p.displayName} ({p.propertyId}) — {p.accountName}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">GA4 Numeric Property ID</label>
                  <input
                    type="text"
                    required
                    value={ga4PropertyId}
                    onChange={(e) => setGa4PropertyId(e.target.value)}
                    placeholder="e.g. 381920415"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync GA4</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7E. MICROSOFT CLARITY CONNECT MODAL */}
      {activeModalProvider === 'clarity' && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <AnalyticsBrandLogo providerId="clarity" className="w-7 h-7" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Microsoft Clarity</h3>
                  <p className="text-xs text-slate-500">Pull UX friction hotspots via Clarity Data Export API v1</p>
                </div>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">{modalError}</div>
            )}
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
              Clarity&apos;s Data Export API supports 1–3 day lookback windows with up to 10 requests per project per day and returns aggregate UX metrics (rage clicks, dead clicks, scroll depth, script errors).
            </div>
            <form onSubmit={handleClaritySubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Clarity Project API Token</label>
                <input
                  type="password"
                  required
                  value={clarityToken}
                  onChange={(e) => setClarityToken(e.target.value)}
                  placeholder="eyJhbGciOi..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Generate in Clarity &rarr; Settings &rarr; Data Export &rarr; Generate new API token.
                </p>
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Export Window (API Max 3 Days)</label>
                <select
                  value={clarityDays}
                  onChange={(e) => setClarityDays(Number(e.target.value) as 1 | 2 | 3)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  <option value={1}>Last 24 Hours (1 day)</option>
                  <option value={2}>Last 48 Hours (2 days)</option>
                  <option value={3}>Last 72 Hours (3 days)</option>
                </select>
              </div>
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={closeModal} className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={modalBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Verify &amp; Sync Clarity</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 8. DISCONNECT CONFIRMATION DIALOG */}
      {disconnectConfirmTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-50 border border-red-200 text-red-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Disconnect {disconnectConfirmTarget.name}?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Churnveda will revoke stored authorization credentials and stop syncing new data from{' '}
                  <strong>{disconnectConfirmTarget.name}</strong>. Existing imported customer records will remain in your workspace.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 text-xs">
              <button
                onClick={() => setDisconnectConfirmTarget(null)}
                disabled={modalBusy}
                className="px-3.5 py-2 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg font-semibold cursor-pointer"
              >
                Keep Connected
              </button>
              <button
                onClick={handleConfirmDisconnect}
                disabled={modalBusy}
                className="px-4 py-2 bg-red-700 hover:bg-red-800 text-white rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {modalBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Yes, Disconnect</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSV/PDF IMPORT SUMMARY MODAL */}
      {summaryModalOpen && importSummary && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {importSummary.failedRowsCount === 0 ? 'Import Completed Successfully' : 'Import Summary Report'}
                </h3>
                <p className="text-xs text-slate-500">File: {fileName}</p>
              </div>
              <button onClick={() => setSummaryModalOpen(false)} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center tabular-nums">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <span className="text-[11px] text-slate-500 block">Total Records</span>
                <span className="text-xl font-bold text-slate-900">{importSummary.totalRows}</span>
              </div>
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
                <span className="text-[11px] text-emerald-700 block">Imported</span>
                <span className="text-xl font-bold text-emerald-900">{importSummary.importedCount}</span>
              </div>
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                <span className="text-[11px] text-blue-700 block">Updated</span>
                <span className="text-xl font-bold text-blue-900">{importSummary.overwrittenCount}</span>
              </div>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <span className="text-[11px] text-amber-700 block">Failed Rows</span>
                <span className="text-xl font-bold text-amber-900">{importSummary.failedRowsCount}</span>
              </div>
            </div>

            {importSummary.errors && importSummary.errors.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <button
                    onClick={() => setShowErrorList(!showErrorList)}
                    className="text-blue-900 font-semibold hover:underline cursor-pointer"
                  >
                    {showErrorList ? 'Hide' : 'Show'} {importSummary.errors.length} row error(s)
                  </button>
                  <button
                    onClick={handleDownloadErrorCsv}
                    className="text-slate-700 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Error CSV</span>
                  </button>
                </div>
                {showErrorList && (
                  <div className="max-h-40 overflow-y-auto border border-red-200 rounded-lg bg-red-50/50 p-2 text-xs space-y-1">
                    {importSummary.errors.map((e, i) => (
                      <div key={i} className="text-red-800">
                        Row {e.row} ({e.field}): {e.reason}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => setSummaryModalOpen(false)}
                className="px-4 py-2 bg-blue-900 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
