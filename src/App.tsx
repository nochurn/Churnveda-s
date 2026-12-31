import React, { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { useCustomerStore } from './context/CustomerContext';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { Footer } from './components/Footer';
import { LandingPageView } from './components/LandingPageView';
import { ChurnReasonType, Top5CustomerPriority, RetentionMessage, WeeklyAttentionBrief } from './types';
import { aiEmployeeService } from './services/aiEmployeeService';
import { isCriticalRiskScore, isHighRiskScore, isMediumRiskScore, isLowRiskScore, isInsufficientDataCustomer } from './config/riskThresholds';

// Lazy-loaded core app views with retry recovery for transient restarts / stale module URLs
const HomeDashboardView = lazyWithRetry(() => import('./components/HomeDashboardView').then(m => ({ default: m.HomeDashboardView })));
const AiEmployeeView = lazyWithRetry(() => import('./components/AiEmployeeView').then(m => ({ default: m.AiEmployeeView })));
const MessagesView = lazyWithRetry(() => import('./components/MessagesView').then(m => ({ default: m.MessagesView })));
const ReportsView = lazyWithRetry(() => import('./components/ReportsView').then(m => ({ default: m.ReportsView })));
const SettingsView = lazyWithRetry(() => import('./components/SettingsView').then(m => ({ default: m.SettingsView })));
const DashboardView = lazyWithRetry(() => import('./components/DashboardView').then(m => ({ default: m.DashboardView })));
const CustomerTableView = lazyWithRetry(() => import('./components/CustomerTableView').then(m => ({ default: m.CustomerTableView })));
const RetentionPlaybooksView = lazyWithRetry(() => import('./components/RetentionPlaybooksView').then(m => ({ default: m.RetentionPlaybooksView })));
const DataIntegrationView = lazyWithRetry(() => import('./components/DataIntegrationView').then(m => ({ default: m.DataIntegrationView })));
const UsageIntelligenceView = lazyWithRetry(() => import('./components/UsageIntelligenceView').then(m => ({ default: m.UsageIntelligenceView })));
const AnalyticsView = lazyWithRetry(() => import('./components/AnalyticsView').then(m => ({ default: m.AnalyticsView })));
const RoiCalculatorView = lazyWithRetry(() => import('./components/RoiCalculatorView').then(m => ({ default: m.RoiCalculatorView })));
const DailyAlertsView = lazyWithRetry(() => import('./components/DailyAlertsView').then(m => ({ default: m.DailyAlertsView })));
const PricingView = lazyWithRetry(() => import('./components/PricingView').then(m => ({ default: m.PricingView })));
const SecurityView = lazyWithRetry(() => import('./components/SecurityView').then(m => ({ default: m.SecurityView })));
const AdminPanelView = lazyWithRetry(() => import('./components/AdminPanelView').then(m => ({ default: m.AdminPanelView })));
const EarlyAccessFeedbackView = lazyWithRetry(() => import('./components/EarlyAccessFeedbackView').then(m => ({ default: m.EarlyAccessFeedbackView })));
const BillingSettingsView = lazyWithRetry(() => import('./components/BillingSettingsView').then(m => ({ default: m.BillingSettingsView })));
const CustomerDetailModal = lazyWithRetry(() => import('./components/CustomerDetailModal').then(m => ({ default: m.CustomerDetailModal })));
const SuccessView = lazyWithRetry(() => import('./components/SuccessView').then(m => ({ default: m.SuccessView })));
const ActionQueueView = lazyWithRetry(() => import('./components/ActionQueueView').then(m => ({ default: m.ActionQueueView })));
const OnboardingModal = lazyWithRetry(() => import('./components/OnboardingModal').then(m => ({ default: m.OnboardingModal })));
const NotFoundView = lazyWithRetry(() => import('./components/NotFoundView').then(m => ({ default: m.NotFoundView })));

// Auth Components (lazy)
const LoginView = lazyWithRetry(() => import('./components/auth/LoginView').then(m => ({ default: m.LoginView })));
const SignupView = lazyWithRetry(() => import('./components/auth/SignupView').then(m => ({ default: m.SignupView })));
const TwoFactorPromptView = lazyWithRetry(() => import('./components/auth/TwoFactorPromptView').then(m => ({ default: m.TwoFactorPromptView })));
const ForgotPasswordView = lazyWithRetry(() => import('./components/auth/ForgotPasswordView').then(m => ({ default: m.ForgotPasswordView })));
const ResetPasswordView = lazyWithRetry(() => import('./components/auth/ResetPasswordView').then(m => ({ default: m.ResetPasswordView })));
const BillingVerifyView = lazyWithRetry(() => import('./components/BillingVerifyView').then(m => ({ default: m.BillingVerifyView })));

// Legal & Security Pages (lazy)
const SecurityTermsView = lazyWithRetry(() => import('./components/legal/SecurityTermsView').then(m => ({ default: m.SecurityTermsView })));
const PrivacyPolicyView = lazyWithRetry(() => import('./components/legal/PrivacyPolicyView').then(m => ({ default: m.PrivacyPolicyView })));
const LegalPagesView = lazyWithRetry(() => import('./components/legal/LegalPagesView').then(m => ({ default: m.LegalPagesView })));
const CookieConsentBanner = lazyWithRetry(() => import('./components/legal/CookieConsentBanner').then(m => ({ default: m.CookieConsentBanner })));

import { apiService } from './services/api';
import { authService } from './services/authService';
import { Customer, IntegrationStatus, DailyAlert, UserProfile } from './types';
import { trackPageView } from './utils/analytics';
import { Sparkles, CheckCircle2, AlertCircle, RefreshCw, UploadCloud } from 'lucide-react';

// Route metadata resolver for document.title, description, and indexing boundaries
function getRouteMetadata(view: string): { title: string; description: string; isPrivate: boolean } {
  switch (view) {
    case 'landing':
      return {
        title: 'Churnveda – Human-Approved SaaS Churn Retention',
        description: 'Detect B2B SaaS churn warning signs early, understand why each account looks at risk, and approve Email or WhatsApp retention outreach.',
        isPrivate: false
      };
    case 'home':
    case 'dashboard':
      return {
        title: 'Home Dashboard | Churnveda',
        description: 'Morning retention brief and at-risk accounts requiring intervention.',
        isPrivate: true
      };
    case 'customers':
      return {
        title: 'Customer Directory | Churnveda',
        description: 'Filter, analyze, and track customer churn risk and MRR telemetry.',
        isPrivate: true
      };
    case 'ai-employee':
      return {
        title: 'AI Retention Employee | Churnveda',
        description: 'Predictive churn intelligence, telemetry explanations, and retention drafts.',
        isPrivate: true
      };
    case 'messages':
      return {
        title: 'Retention Messages | Churnveda',
        description: 'Personalized retention outreach drafts ready for founder approval.',
        isPrivate: true
      };
    case 'reports':
      return {
        title: 'Daily Reports & Briefs | Churnveda',
        description: 'Executive summaries of saved MRR and revenue risk movements.',
        isPrivate: true
      };
    case 'action-queue':
      return {
        title: 'Retention Action Queue | Churnveda',
        description: 'Immediate prioritized intervention queue for high-risk accounts.',
        isPrivate: true
      };
    case 'alerts':
      return {
        title: 'Daily Alerts & Digest Settings | Churnveda',
        description: 'Scheduled 9:00 AM churn alerts and founder notifications.',
        isPrivate: true
      };
    case 'playbooks':
      return {
        title: 'Retention Playbooks | Churnveda',
        description: 'Targeted customer rescue playbooks and intervention templates.',
        isPrivate: true
      };
    case 'roi':
      return {
        title: 'ROI & Churn Cost Calculator | Churnveda',
        description: 'Calculate net revenue saved and retention return on investment.',
        isPrivate: true
      };
    case 'analytics':
      return {
        title: 'Retention Analytics | Churnveda',
        description: 'Cohort breakdowns, health scores, and risk distributions.',
        isPrivate: true
      };
    case 'integrations':
      return {
        title: 'Data Integrations & CSV Import | Churnveda',
        description: 'Connect telemetry from Stripe, Razorpay, PostHog, Mixpanel, Amplitude, GA4, Clarity, or import CSV.',
        isPrivate: true
      };
    case 'usage-intelligence':
      return {
        title: 'Customer Usage Intelligence | Churnveda',
        description: 'Feature adoption, customer engagement trends, declining workflows, and website UX friction signals.',
        isPrivate: true
      };
    case 'feedback':
      return {
        title: 'Early Access Feedback & Collaboration | Churnveda',
        description: 'Capture customer statements, validate problems, and track improvements through release and follow-up.',
        isPrivate: true
      };
    case 'pricing':
      return {
        title: 'Plans & Pricing | Churnveda',
        description: 'Transparent USD and fixed INR pricing for predictive customer retention. 14-day free trial — no credit card required at signup.',
        isPrivate: false
      };
    case 'billing':
    case 'settings/billing':
      return {
        title: 'Billing & Subscription | Churnveda',
        description: 'Manage your subscription plan, trial status, payment methods, and billing history.',
        isPrivate: true
      };
    case 'settings':
    case 'settings/security':
    case 'settings/sessions':
    case 'settings/governance':
    case 'security-settings':
      return {
        title: 'Settings & Security | Churnveda',
        description: 'Manage 2FA, team sessions, workspace governance, and preferences.',
        isPrivate: true
      };
    case 'admin':
      return {
        title: 'Admin Panel | Churnveda',
        description: 'Workspace administration, team access, billing ledger, storage, and audit logs.',
        isPrivate: true
      };
    case 'login':
      return {
        title: 'Log In | Churnveda',
        description: 'Sign in to your Churnveda predictive retention workspace.',
        isPrivate: false
      };
    case 'signup':
      return {
        title: 'Sign Up | Churnveda',
        description: 'Start your 14-day free trial of Churnveda AI Retention Employee.',
        isPrivate: false
      };
    case 'forgot-password':
      return {
        title: 'Forgot Password | Churnveda',
        description: 'Reset your Churnveda account credentials.',
        isPrivate: false
      };
    case 'reset-password':
      return {
        title: 'Reset Password | Churnveda',
        description: 'Set a new secure password for your Churnveda account.',
        isPrivate: false
      };
    case 'terms':
      return {
        title: 'Terms of Service | Churnveda',
        description: 'Commercial terms of service for Churnveda B2B SaaS platform.',
        isPrivate: false
      };
    case 'privacy':
      return {
        title: 'Privacy Policy | Churnveda',
        description: 'Privacy policy, data controllership, and GDPR compliance details.',
        isPrivate: false
      };
    case 'security':
      return {
        title: 'Security & Trust Center | Churnveda',
        description: 'Enterprise security architecture, encryption standards, and compliance.',
        isPrivate: false
      };
    case 'refund':
    case 'cancellation':
    case 'refund-cancellation':
      return {
        title: 'Refund & Cancellation Policy | Churnveda',
        description: 'Subscription cancellation and billing refund guidelines.',
        isPrivate: false
      };
    case 'cookies':
      return {
        title: 'Cookie Policy | Churnveda',
        description: 'Cookie usage and consent management on Churnveda.',
        isPrivate: false
      };
    case 'dpa':
      return {
        title: 'Data Processing Addendum | Churnveda',
        description: 'Data Processing Addendum (DPA) under GDPR and data privacy laws.',
        isPrivate: false
      };
    case 'deletion':
    case 'data-deletion':
      return {
        title: 'Data Deletion Request | Churnveda',
        description: 'Submit an automated request for account and telemetry deletion.',
        isPrivate: false
      };
    case 'acceptable-use':
      return {
        title: 'Acceptable Use Policy | Churnveda',
        description: 'Acceptable use rules and prohibited platform activities.',
        isPrivate: false
      };
    case 'contact':
      return {
        title: 'Contact Us | Churnveda',
        description: 'Get in touch with Churnveda engineering and leadership team.',
        isPrivate: false
      };
    case 'help':
      return {
        title: 'Help Center | Churnveda',
        description: 'Churnveda documentation, guides, and customer support.',
        isPrivate: false
      };
    case 'unsubscribe':
      return {
        title: 'Unsubscribe | Churnveda',
        description: 'Opt out of Churnveda outreach emails and manage communication preferences.',
        isPrivate: false
      };
    default:
      return {
        title: 'Page Not Found | Churnveda',
        description: 'The requested page could not be found on Churnveda.',
        isPrivate: false
      };
  }
}

// Helper to parse hash and query parameters
function parseRouteHash(hashString: string): { view: string; params: Record<string, string> } {
  const params: Record<string, string> = {};

  // Check window.location.search first (for /signup?plan=growth&price=299)
  if (typeof window !== 'undefined' && window.location.search) {
    const urlParams = new URLSearchParams(window.location.search);
    urlParams.forEach((val, key) => {
      params[key] = val;
    });
  }

  // Also check pathname (for /pricing, /signup, /settings/billing, /success)
  let pathnameView = '';
  if (typeof window !== 'undefined' && window.location.pathname) {
    const rawPath = window.location.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    if (rawPath && rawPath !== 'index.html') {
      pathnameView = rawPath;
    }
  }

  const clean = hashString.replace(/^#\/?/, '');
  const [viewPart, queryPart] = clean.split('?');
  if (queryPart) {
    const searchParams = new URLSearchParams(queryPart);
    searchParams.forEach((val, key) => {
      params[key] = val;
    });
  }
  let resolvedView = viewPart || pathnameView || 'home';
  if (resolvedView === 'dashboard') {
    resolvedView = 'home';
  }
  if (resolvedView === 'billing/verify' || resolvedView === 'billing-verify') {
    resolvedView = 'billing_verify';
  }
  if (resolvedView === 'settings/integrations' || resolvedView === 'settings/channels') {
    resolvedView = 'integrations';
  }
  if (resolvedView === 'refund-cancellation' || resolvedView === 'cancellation') {
    resolvedView = 'refund';
  }
  if (resolvedView === 'data-deletion') {
    resolvedView = 'deletion';
  }
  return { view: resolvedView, params };
}

export default function App() {
  const initialRoute = parseRouteHash(window.location.hash);
  // Navigation & View state
  const [activeView, setActiveView] = useState<string>(initialRoute.view);
  const [routeParams, setRouteParams] = useState<Record<string, string>>(initialRoute.params);

  // Auth state
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => authService.getCurrentUser());
  const [userAwaiting2FA, setUserAwaiting2FA] = useState<UserProfile | null>(null);
  const [authInitialized, setAuthInitialized] = useState<boolean>(false);

  // Canonical Customer Store (Single Source of Truth)
  const customerStore = useCustomerStore();
  const allCustomers = customerStore.customers;
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(25);

  // Search & Filter state
  const [searchValue, setSearchValue] = useState<string>('');
  const [filters, setFilters] = useState({
    riskLevel: 'all',
    mrrRange: 'all',
    plan: 'all',
    factor: 'all'
  });
  const [sortBy, setSortBy] = useState<string>('riskScore');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Filtered & Paginated customer subset (strictly derived in real-time)
  const filteredCustomers = useMemo(() => {
    let result = [...allCustomers];

    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      result = result.filter(
        c =>
          (c.name || '').toLowerCase().includes(q) ||
          (c.company_name || '').toLowerCase().includes(q) ||
          (c.email || '').toLowerCase().includes(q) ||
          ((c as any).domain || '').toLowerCase().includes(q) ||
          (c.id || '').toLowerCase().includes(q)
      );
    }

    if (filters.riskLevel !== 'all') {
      result = result.filter(c => {
        const insufficient = isInsufficientDataCustomer(c);
        if (filters.riskLevel === 'insufficient data') return insufficient;
        if (insufficient) return false;
        const score = c.risk_score ?? c.riskScore ?? 0;
        if (filters.riskLevel === 'critical') return isCriticalRiskScore(score);
        if (filters.riskLevel === 'high') return isHighRiskScore(score);
        if (filters.riskLevel === 'medium') return isMediumRiskScore(score);
        if (filters.riskLevel === 'low') return isLowRiskScore(score);
        return true;
      });
    }

    if (filters.mrrRange !== 'all') {
      result = result.filter(c => {
        const m = c.mrr || 0;
        if (filters.mrrRange === '<500') return m < 500;
        if (filters.mrrRange === '500-1500') return m >= 500 && m <= 1500;
        if (filters.mrrRange === '>1500') return m > 1500;
        return true;
      });
    }

    if (filters.plan !== 'all') {
      result = result.filter(c => (c.plan || '').toLowerCase() === filters.plan.toLowerCase());
    }

    if (filters.factor !== 'all') {
      result = result.filter(c => {
        const factorStr = (c.topFactors?.[0]?.factor || c.risk_reason || '').toLowerCase();
        if (filters.factor === 'payment') return factorStr.includes('payment') || factorStr.includes('billing') || ['Failed', 'Retried', 'Disputed'].includes(c.paymentStatus || '');
        if (filters.factor === 'usage') return factorStr.includes('usage') || factorStr.includes('login') || factorStr.includes('inactive');
        if (filters.factor === 'support') return factorStr.includes('support') || factorStr.includes('ticket');
        if (filters.factor === 'email') return factorStr.includes('email');
        return true;
      });
    }

    // Sort
    result.sort((a, b) => {
      let valA: any = 0;
      let valB: any = 0;
      if (sortBy === 'name') {
        valA = (a.company_name || a.name || '').toLowerCase();
        valB = (b.company_name || b.name || '').toLowerCase();
        return sortOrder === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
      } else if (sortBy === 'riskScore') {
        valA = a.risk_score ?? a.riskScore ?? 0;
        valB = b.risk_score ?? b.riskScore ?? 0;
      } else if (sortBy === 'mrr') {
        valA = a.mrr || 0;
        valB = b.mrr || 0;
      } else if (sortBy === 'lastLogin') {
        valA = a.lastLoginDays ?? a.last_login_days_ago ?? 0;
        valB = b.lastLoginDays ?? b.last_login_days_ago ?? 0;
      }
      return sortOrder === 'asc' ? valA - valB : valB - valA;
    });

    return result;
  }, [allCustomers, searchValue, filters, sortBy, sortOrder]);

  const total = filteredCustomers.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const customers = useMemo(() => {
    const start = (page - 1) * limit;
    return filteredCustomers.slice(start, start + limit);
  }, [filteredCustomers, page, limit]);
  const isLoading = customerStore.loading;

  // Selected customer for modal
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  // Secondary data
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);
  const [alerts, setAlerts] = useState<DailyAlert[]>([]);
  const [geminiReady, setGeminiReady] = useState<boolean>(true);

  // Retention OS State: Onboarding & Demo banner
  const [showOnboarding, setShowOnboarding] = useState<boolean>(false);
  const [dismissDemoBanner, setDismissDemoBanner] = useState<boolean>(false);

  // Operation states
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [isBatchAnalyzing, setIsBatchAnalyzing] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [stripeCallbackError, setStripeCallbackError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'info' | 'error' } | null>(null);
  const [serverStatus, setServerStatus] = useState<{ state: 'ready' | 'waking' | 'unavailable'; detail?: string }>({ state: 'ready' });

  useEffect(() => {
    const onServerStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: 'ready' | 'waking' | 'unavailable'; detail?: string }>).detail;
      if (!detail?.status) return;
      setServerStatus({ state: detail.status, detail: detail.detail });
    };
    window.addEventListener('churnveda:server-status', onServerStatus as EventListener);
    return () => window.removeEventListener('churnveda:server-status', onServerStatus as EventListener);
  }, []);

  const showToast = useCallback((text: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 4000);
  }, []);

  // AI Employee Core Retention State (server-persisted brief is authoritative)
  const [top5Priorities, setTop5Priorities] = useState<Top5CustomerPriority[]>(() => aiEmployeeService.getLatestTop5());
  const [weeklyBrief, setWeeklyBrief] = useState<WeeklyAttentionBrief | null>(() => aiEmployeeService.getLatestBrief());
  const [isBriefLoading, setIsBriefLoading] = useState<boolean>(() => aiEmployeeService.isBriefLoading());
  const [briefError, setBriefError] = useState<string | null>(() => aiEmployeeService.getBriefError());
  const [retentionMessages, setRetentionMessages] = useState<RetentionMessage[]>(() => aiEmployeeService.getMessages());
  const [isScanning, setIsScanning] = useState<boolean>(false);

  // Refresh authoritative server-persisted weekly brief (ignores stale responses / wrong workspace)
  const refreshWeeklyBrief = useCallback(async () => {
    if (!authService.getCurrentUser()) return;
    await aiEmployeeService.hydrateWeeklyBriefFromServer();
  }, []);

  // Run AI Employee Retention Scan & Persist Weekly Top 5 Brief
  const handleRunScan = useCallback(async () => {
    if (allCustomers.length === 0) {
      showToast('Please import customers before running a scan.', 'info');
      return;
    }
    setIsScanning(true);
    try {
      const planTier = currentUser?.plan || currentUser?.selectedPlan || 'growth';
      const planEdition = currentUser?.planEdition;
      const res = await aiEmployeeService.runScan(
        allCustomers,
        currentUser?.email,
        planTier,
        planEdition,
        currentUser?.name || undefined
      );
      setTop5Priorities(res.top5);
      setWeeklyBrief(aiEmployeeService.getLatestBrief());
      setRetentionMessages(res.messages);
      showToast(
        res.top5.length > 0
          ? `Scan complete. Analyzed ${allCustomers.length} customers; prioritized ${res.top5.length} account${res.top5.length === 1 ? '' : 's'} for your Weekly Brief.`
          : `Scan complete. Analyzed ${allCustomers.length} customers; no qualifying at-risk accounts flagged.`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Could not complete the retention scan. Click to retry.', 'error');
    } finally {
      setIsScanning(false);
    }
  }, [allCustomers, currentUser?.email, currentUser?.name, currentUser?.plan, currentUser?.planEdition, currentUser?.selectedPlan, showToast]);

  // Message approval action
  const handleApproveMessage = useCallback(async (msgId: string) => {
    try {
      const approved = await aiEmployeeService.approveMessage(msgId);
      setRetentionMessages(aiEmployeeService.getMessages());
      if (approved.status === 'queued') {
        showToast('Message approved and queued for delivery.', 'success');
      } else if (approved.status === 'sent') {
        showToast('Message approved and sent.', 'success');
      } else if (approved.failureReason) {
        showToast(`Message approved, but queue returned: ${approved.failureReason}`, 'error');
      } else {
        showToast('Message approved. Ready for delivery via authorized channel.', 'success');
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to approve message.', 'error');
      throw err;
    }
  }, [showToast]);

  // Keep messages and authoritative server weekly brief synced with aiEmployeeService
  useEffect(() => {
    const syncFromService = () => {
      setRetentionMessages(aiEmployeeService.getMessages());
      setTop5Priorities(aiEmployeeService.getLatestTop5());
      setWeeklyBrief(aiEmployeeService.getLatestBrief());
      setIsBriefLoading(aiEmployeeService.isBriefLoading());
      setBriefError(aiEmployeeService.getBriefError());
    };
    syncFromService();
    const unsub = aiEmployeeService.subscribe(syncFromService);
    return unsub;
  }, []);

  // Dynamic Page Title & Metadata Synchronization (Requirement 4)
  useEffect(() => {
    const meta = getRouteMetadata(activeView);
    document.title = meta.title;

    // Update meta description
    let descTag = document.querySelector('meta[name="description"]');
    if (!descTag) {
      descTag = document.createElement('meta');
      descTag.setAttribute('name', 'description');
      document.head.appendChild(descTag);
    }
    descTag.setAttribute('content', meta.description);

    // Update robots meta tag for privacy
    let robotsTag = document.querySelector('meta[name="robots"]');
    if (!robotsTag) {
      robotsTag = document.createElement('meta');
      robotsTag.setAttribute('name', 'robots');
      document.head.appendChild(robotsTag);
    }
    robotsTag.setAttribute('content', meta.isPrivate ? 'noindex, nofollow' : 'index, follow');
    trackPageView(activeView, meta.title);
  }, [activeView]);

  // Synchronize hash with activeView
  const handleNavigate = useCallback((view: string, params?: Record<string, string>) => {
    const normalizedView =
      view === 'billing/verify' || view === 'billing-verify'
        ? 'billing_verify'
        : view === 'settings/integrations' || view === 'settings/channels'
        ? 'integrations'
        : view === 'refund-cancellation' || view === 'cancellation'
        ? 'refund'
        : view === 'data-deletion'
        ? 'deletion'
        : view;
    setActiveView(normalizedView);
    setRouteParams(params || {});
    const query = params && Object.keys(params).length > 0
      ? `?${new URLSearchParams(params).toString()}`
      : '';
    window.location.hash = `#${view}${query}`;
    try {
      window.history.pushState(null, '', `/${view}${query}`);
    } catch (e) {
      // Ignored in sandboxed iframes
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, []);

  // Deterministic scroll restoration across route transitions and back/forward navigation
  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    return () => {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'auto';
      }
    };
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    const mainContainer = document.querySelector('main');
    if (mainContainer) {
      mainContainer.scrollTop = 0;
    }
  }, [activeView]);

  // Handle URL hash changes from browser back/forward
  useEffect(() => {
    const handleHashChange = () => {
      const { view, params } = parseRouteHash(window.location.hash);
      setActiveView(view);
      setRouteParams(params);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Subscribe to authService state changes & handle initial session load
  useEffect(() => {
    const unsub = authService.subscribe((user) => {
      setCurrentUser(user);
      setAuthInitialized(true);
    });
    // Initial sync
    setCurrentUser(authService.getCurrentUser());
    setAuthInitialized(true);

    return () => unsub();
  }, []);

  // Public views that do not require an active authenticated subscription
  const PUBLIC_VIEWS = new Set([
    'landing',
    'login',
    'signup',
    '2fa-prompt',
    'forgot-password',
    'reset-password',
    'pricing',
    'security',
    'privacy',
    'terms',
    'refund',
    'cancellation',
    'refund-cancellation',
    'deletion',
    'data-deletion',
    'dpa',
    'cookies',
    'acceptable-use',
    'contact',
    'help',
    'unsubscribe',
    'success',
    'payment-success'
  ]);

  // Route protection and post-auth redirect enforcement
  useEffect(() => {
    if (!authInitialized) return;

    // Logged-out visitors on / (home) see the public marketing landing page directly (no redirect to /login)
    if (!currentUser && (activeView === 'home' || activeView === 'landing')) {
      return;
    }

    const isPublic = PUBLIC_VIEWS.has(activeView);

    // 1. Unauthenticated users trying to access protected views
    if (!isPublic && !currentUser) {
      handleNavigate('login');
      return;
    }

    // 2. Billing verification route handling - redirect to dashboard if trialing/active
    if (activeView === 'billing_verify') {
      if (!currentUser) {
        handleNavigate('login');
        return;
      }
      if (currentUser.billingStatus === 'trialing' || currentUser.billingStatus === 'active') {
        handleNavigate('dashboard');
        return;
      }
      handleNavigate('pricing', { expired: 'true' });
      return;
    }

    // 3. Authenticated users accessing protected app routes (dashboard, customers, etc.)
    if (!isPublic) {
      const isTrialingOrActive = currentUser?.billingStatus === 'trialing' || currentUser?.billingStatus === 'active';

      if (!isTrialingOrActive) {
        handleNavigate('pricing', { expired: 'true' });
        return;
      }
    }
  }, [authInitialized, currentUser, activeView, handleNavigate]);

  // Fetch integrations
  const loadIntegrations = useCallback(async () => {
    if (!authService.getCurrentUser()) return;
    try {
      const res = await apiService.fetchIntegrations();
      if (res && Array.isArray(res.integrations) && res.integrations.length > 0) {
        setIntegrations(res.integrations);
      }
    } catch (err) {
      console.warn('Notice: Failed to load integrations feed, using active defaults:', err);
    }
  }, []);

  // Fetch alerts
  const loadAlerts = useCallback(async () => {
    if (!authService.getCurrentUser()) return;
    try {
      const res = await apiService.fetchAlerts();
      if (res && Array.isArray(res.alerts)) {
        setAlerts(res.alerts);
      }
    } catch (err) {
      console.warn('Notice: Failed to load alerts feed, using active defaults:', err);
    }
  }, []);

  // Health check
  const checkHealth = useCallback(async () => {
    try {
      const res = await apiService.fetchHealth();
      setGeminiReady(Boolean(res?.status === 'ok' || res?.geminiConfigured));
    } catch (err) {
      setGeminiReady(true);
    }
  }, []);

  // Initial public health check on mount
  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  // Hydrate authenticated workspace data when user session is active
  const refreshWorkspaceCustomers = customerStore.refreshCustomerData;
  useEffect(() => {
    aiEmployeeService.setWorkspaceContext(currentUser?.workspaceId || null);
    if (!currentUser) return;
    refreshWorkspaceCustomers();
    loadIntegrations();
    loadAlerts();
  }, [currentUser?.id, currentUser?.workspaceId, refreshWorkspaceCustomers, loadIntegrations, loadAlerts]);

  // Auto-open onboarding cleanly for newly signed-up or empty workspaces that haven't dismissed/completed setup yet
  useEffect(() => {
    if (!authInitialized || !currentUser || customerStore.loading) return;
    const isTrialingOrActive = currentUser.billingStatus === 'trialing' || currentUser.billingStatus === 'active';
    if (!isTrialingOrActive) return;
    if (['login', 'signup', '2fa-prompt', 'forgot-password', 'reset-password', 'billing_verify', 'billing/verify', 'success'].includes(activeView)) {
      return;
    }
    const wsKey = `churnveda_onboarding_done_${currentUser.workspaceId || currentUser.id}`;
    const alreadyCompleted = typeof localStorage !== 'undefined' && localStorage.getItem(wsKey) === 'true';
    if (!alreadyCompleted && allCustomers.length === 0 && !routeParams.stripe_connected && !routeParams.stripe_error) {
      setShowOnboarding(true);
    }
  }, [
    authInitialized,
    currentUser,
    customerStore.loading,
    allCustomers.length,
    activeView,
    routeParams.stripe_connected,
    routeParams.stripe_error
  ]);

  // Handle Stripe OAuth callback parameters when redirected back from Stripe Connect
  useEffect(() => {
    if (!currentUser) return;
    if (routeParams.stripe_connected === 'true') {
      setStripeCallbackError(null);
      setActiveView('integrations');
      loadIntegrations();
      refreshWorkspaceCustomers();
      const acctLabel = routeParams.stripe_account ? ` (${routeParams.stripe_account})` : '';
      showToast(`Stripe account${acctLabel} connected and initial sync started.`, 'success');
      try {
        window.history.replaceState(null, '', '/integrations');
      } catch {
        // ignore sandboxed iframe URL restriction
      }
      setRouteParams({});
    } else if (routeParams.stripe_error) {
      setStripeCallbackError(routeParams.stripe_error);
      setActiveView('integrations');
      showToast(routeParams.stripe_error, 'error');
      try {
        window.history.replaceState(null, '', '/integrations');
      } catch {
        // ignore sandboxed iframe URL restriction
      }
      setRouteParams({});
    }
  }, [
    currentUser,
    routeParams.stripe_connected,
    routeParams.stripe_account,
    routeParams.stripe_error,
    loadIntegrations,
    refreshWorkspaceCustomers,
    showToast
  ]);

  // Handle Search
  const handleSearchChange = (val: string) => {
    setSearchValue(val);
    setPage(1);
  };

  // Handle Filters
  const handleFilterChange = (key: string, val: string) => {
    setFilters((prev) => ({ ...prev, [key]: val }));
    setPage(1);
  };

  // Handle Sort
  const handleSortChange = (field: string) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
    setPage(1);
  };

  // Customer Deletion Handlers (Single Source of Truth + Immediate UI Update + Brief Refresh)
  const handleDeleteCustomer = async (id: string) => {
    const target = allCustomers.find(c => c.id === id);
    const targetName = target?.company_name || target?.name || 'Customer';
    const success = await customerStore.deleteCustomer(id);
    if (success) {
      await refreshWeeklyBrief();
      showToast(`Account "${targetName}" deleted. Click Undo in the top banner to restore.`, 'info');
    } else {
      showToast('Failed to delete customer', 'error');
    }
  };

  const handleDeleteCustomers = async (ids: string[]) => {
    const count = ids.length;
    const success = await customerStore.deleteCustomers(ids);
    if (success) {
      await refreshWeeklyBrief();
      showToast(`Deleted ${count} customer accounts. Click Undo in the banner to restore.`, 'info');
    } else {
      showToast('Failed to delete accounts', 'error');
    }
  };

  const handleClearDemoData = async () => {
    const count = await customerStore.clearDemoData();
    await refreshWeeklyBrief();
    showToast(`Removed ${count} sample demo accounts. Real customer data preserved.`);
  };

  const handleUndoDelete = async () => {
    const success = await customerStore.undoLastDelete();
    if (success) {
      await refreshWeeklyBrief();
      showToast('Restored deleted customer accounts successfully!', 'success');
    } else {
      showToast('Could not restore accounts', 'error');
    }
  };

  // Gemini AI Score recalculation
  const handleRunAiPredict = async (customerId: string) => {
    try {
      setIsAiLoading(true);
      const updatedCust = await customerStore.predictCustomerRisk(customerId);
      await refreshWeeklyBrief();
      showToast(`AI Recalculated Churn Risk: ${updatedCust.riskScore} (${updatedCust.riskCategory})`);
    } catch (err: any) {
      showToast(err.message || 'AI prediction failed', 'error');
    } finally {
      setIsAiLoading(false);
    }
  };

  // Gemini AI Retention Playbook recommendation
  const handleRunAiRecommend = async (customerId: string) => {
    try {
      setIsAiLoading(true);
      const updatedCust = await customerStore.recommendRetention(customerId);
      await refreshWeeklyBrief();
      showToast(`Generated retention playbook for ${updatedCust.company_name || updatedCust.name}`);
    } catch (err: any) {
      showToast(err.message || 'Failed to generate recommendation', 'error');
    } finally {
      setIsAiLoading(false);
    }
  };

  // Mark customer saved
  const handleMarkSaved = async (customerId: string) => {
    try {
      const updatedCust = await customerStore.markCustomerSaved(customerId);
      await refreshWeeklyBrief();
      showToast(`Marked ${updatedCust.company_name || updatedCust.name} as Saved! MRR preserved.`);
    } catch (err: any) {
      showToast('Failed to update customer status', 'error');
    }
  };

  // Flag Action Queue alert as false alert via authorized backend workflow (PATCH /api/customers/:id)
  const handleMarkFalseAlert = async (customerId: string) => {
    await customerStore.markCustomerSaved(customerId, 'Flagged as false alert from Action Queue');
    await refreshWeeklyBrief();
  };

  // Record outcome for Closed-Loop Learning
  const handleRecordOutcome = async (data: {
    customerId: string;
    status: 'recovered' | 'churned';
    churnReason?: ChurnReasonType;
    churnReasonDetail?: string;
    rescuePlaybookUsed?: string;
    mrrProtected?: number;
    notes?: string;
  }) => {
    try {
      await customerStore.recordOutcome(data);
      await refreshWeeklyBrief();
      const targetCust = allCustomers.find((c) => c.id === data.customerId);
      const customerName = targetCust?.company_name || targetCust?.name || 'Customer';
      const mrrValue = data.mrrProtected ?? targetCust?.mrr ?? 0;

      if (data.status === 'recovered') {
        showToast(`Protected $${mrrValue.toLocaleString('en-US')} MRR for ${customerName}. Logged to outcome analytics.`, 'success');
      } else {
        showToast(`Attribution logged: ${data.churnReason || 'Churn'} recorded for ${customerName}. Recalibrating health weights.`, 'info');
      }
    } catch (err) {
      showToast('Failed to log outcome', 'error');
    }
  };

  // Batch Analyze All At-Risk Customers
  const handleBatchAnalyze = async () => {
    try {
      setIsBatchAnalyzing(true);
      showToast('Running AI batch churn prediction on all active customers...', 'info');
      const res = await customerStore.batchScoreCustomers();
      await refreshWeeklyBrief();
      showToast(res.message);
    } catch (err: any) {
      showToast('Batch analysis encountered an issue', 'error');
    } finally {
      setIsBatchAnalyzing(false);
    }
  };

  // Sync All Data Sources
  const handleSyncAll = async () => {
    try {
      setIsSyncing(true);
      showToast('Syncing workspace integrations and customer telemetry...', 'info');
      const res = await apiService.syncAllIntegrations();
      setIntegrations(res.integrations);
      await customerStore.refreshCustomerData();
      await refreshWeeklyBrief();
      showToast('Connected integrations synced successfully! Models refreshed.');
    } catch (err: any) {
      showToast(err?.message || 'Sync failed', 'error');
    } finally {
      setIsSyncing(false);
    }
  };

  // Sync One Data Source
  const handleSyncOne = async (id: string) => {
    try {
      setIsSyncing(true);
      const res = await apiService.syncIntegration(id);
      setIntegrations((prev) => prev.map((item) => (item.id === id ? res.integration : item)));
      await customerStore.refreshCustomerData();
      await refreshWeeklyBrief();
      showToast(`Synced ${res.integration.name} (${res.integration.syncedRecordsCount} records).`);
    } catch (err: any) {
      showToast(err?.message || 'Sync failed', 'error');
    } finally {
      setIsSyncing(false);
    }
  };

  // Import custom CSV, PDF, or mapped customer records
  const handleImportCustomers = async (payload: {
    rawCsv?: string;
    rawPdfBase64?: string;
    fileType?: 'csv' | 'pdf';
    customers?: any[];
    fileName?: string;
    deduplicationMode?: 'overwrite' | 'skip';
    validateOnly?: boolean;
    importValidOnly?: boolean;
    columnMapping?: Record<string, string>;
  }) => {
    const res = await customerStore.importCustomers(payload);
    if (!payload.validateOnly) {
      await refreshWeeklyBrief();
      showToast('Customer dataset successfully refreshed!', 'success');
    }
    return res;
  };

  // Send Test Digest
  const handleSendTestDigest = async (email: string, slackWebhook?: string) => {
    const res = await apiService.sendTestAlert(email, slackWebhook);
    return res;
  };

  // Auth Handlers
  const handleLogout = async () => {
    await authService.logout();
    aiEmployeeService.clearWorkspaceState();
    setCurrentUser(null);
    setUserAwaiting2FA(null);
    showToast('You have been signed out successfully.', 'info');
    handleNavigate('login');
  };

  const handleAuthSuccess = () => {
    const user = authService.getCurrentUser();
    setCurrentUser(user);
    setUserAwaiting2FA(null);
    showToast('Welcome back! Churnveda is active.', 'success');
    const redirectUrl = authService.resolvePostLoginRedirect();
    if (redirectUrl === '/billing/verify') {
      handleNavigate('billing_verify');
    } else if (redirectUrl === '/pricing') {
      handleNavigate('pricing');
    } else {
      handleNavigate('dashboard');
    }
  };

  const handleRequireTwoFactor = (user: UserProfile) => {
    setUserAwaiting2FA(user);
    handleNavigate('2fa-prompt');
  };

  // Currently selected customer object
  const activeCustomer = selectedCustomerId
    ? allCustomers.find((c) => c.id === selectedCustomerId) ||
      customers.find((c) => c.id === selectedCustomerId) ||
      null
    : null;

  const atRiskCount = allCustomers.filter((c) => c.riskScore >= 61 && c.status !== 'saved').length;

  // Check if current view is a standalone Auth or Checkout View
  const isAuthView = [
    'login',
    'signup',
    '2fa-prompt',
    'forgot-password',
    'reset-password',
    'billing_verify',
    'billing/verify',
    'success'
  ].includes(activeView);

  // Check if current view is a standalone Legal View
  const isLegalView = [
    'security',
    'privacy',
    'terms',
    'refund',
    'cancellation',
    'refund-cancellation',
    'deletion',
    'data-deletion',
    'dpa',
    'cookies',
    'acceptable-use',
    'contact',
    'help',
    'unsubscribe'
  ].includes(activeView);

  // Public standalone pricing view (never displays private billing dashboard or sidebar to logged-out visitors)
  const isStandalonePricingView = activeView === 'pricing' && !currentUser;

  // Check if current view is a core app view
  const isCoreView = [
    'home',
    'dashboard',
    'customers',
    'ai-employee',
    'messages',
    'reports',
    'action-queue',
    'alerts',
    'playbooks',
    'roi',
    'analytics',
    'billing',
    'pricing',
    'settings/billing',
    'settings',
    'settings/security',
    'settings/sessions',
    'settings/governance',
    'security-settings',
    'integrations',
    'usage-intelligence',
    'feedback',
    'admin'
  ].includes(activeView);

  // Logged-out visitors on / or #landing render the public marketing homepage immediately
  const isPublicLandingView = !currentUser && (activeView === 'home' || activeView === 'landing');

  // Loading state guard: never block public routes or landing page behind auth spinner
  if (!authInitialized && !PUBLIC_VIEWS.has(activeView) && activeView !== 'home') {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-9 h-9 border-3 border-blue-900 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-semibold text-gray-600">Loading workspace...</p>
        </div>
      </div>
    );
  }

  const routeFallback = (
    <div className="flex items-center justify-center py-20 px-4">
      <div className="flex items-center gap-2.5 text-xs font-medium text-slate-600">
        <div className="w-4 h-4 border-2 border-blue-900 border-t-transparent rounded-full animate-spin" />
        <span>Loading view...</span>
      </div>
    </div>
  );

  if (isPublicLandingView) {
    return (
      <>
        {serverStatus.state !== 'ready' && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex items-center justify-center gap-3">
            <span className="font-medium">
              {serverStatus.detail || 'Backend service is waking up — you can browse the walkthrough while it finishes starting.'}
            </span>
          </div>
        )}
        <LandingPageView onNavigate={handleNavigate} />
        <Suspense fallback={null}>
          <CookieConsentBanner onNavigate={handleNavigate} />
        </Suspense>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 flex flex-col font-sans selection:bg-blue-900 selection:text-white w-full overflow-x-hidden">
      {/* Graceful backend waking / unavailable banner */}
      {serverStatus.state !== 'ready' && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-center gap-3">
          <span className="font-medium">
            {serverStatus.detail || 'Backend service is waking up. Please wait a moment and retry.'}
          </span>
          <button
            type="button"
            onClick={() => {
              setServerStatus({ state: 'ready' });
              checkHealth();
            }}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <div
            className={`px-4 py-3 rounded-xl shadow-lg border text-xs font-semibold flex items-center gap-2.5 ${
              toastMessage.type === 'error'
                ? 'bg-red-900 text-white border-red-800'
                : 'bg-blue-900 text-white border-blue-800'
            }`}
          >
            {toastMessage.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-300" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            )}
            <span>{toastMessage.text}</span>
          </div>
        </div>
      )}

      {/* Top Navigation Bar */}
      <Navbar
        searchValue={searchValue}
        onSearchChange={handleSearchChange}
        onNavigate={handleNavigate}
        alerts={alerts}
        onOpenCustomer={(id) => setSelectedCustomerId(id)}
        onOpenPricing={() => handleNavigate('pricing')}
        onOpenSecurity={() => handleNavigate('settings/security')}
        geminiReady={geminiReady}
        currentUser={currentUser}
        onLogout={handleLogout}
        onOpenOnboarding={currentUser ? () => setShowOnboarding(true) : undefined}
        activeView={activeView}
        totalCustomers={allCustomers.length}
        readyMessagesCount={retentionMessages.filter(m => m.status === 'ready').length}
      />

      {/* Sample Sandbox Alert Banner — shown ONLY when authenticated and sample/demo records are actually present */}
      {currentUser && allCustomers.some((c) => c.isDemo === true || c.is_demo_data === true) && !dismissDemoBanner && !isAuthView && !isStandalonePricingView && (
        <div className="bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 border-b border-amber-200/90 px-4 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-amber-200/90 font-black text-[10px] uppercase tracking-wider text-amber-950 border border-amber-300">
              Sample Sandbox Active
            </span>
            <span className="font-medium text-amber-900">
              Your workspace currently includes sample sandbox accounts. Real imported or Stripe-synced records remain separate.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleClearDemoData}
              className="px-2.5 py-1 bg-amber-900 hover:bg-amber-800 text-white rounded-lg font-bold text-[11px] transition-colors shadow-2xs cursor-pointer"
            >
              Clear Sample Data
            </button>
            <button
              onClick={() => handleNavigate('integrations')}
              className="px-2.5 py-1 bg-white hover:bg-amber-100/60 border border-amber-300 text-amber-900 rounded-lg font-semibold text-[11px] transition-colors cursor-pointer"
            >
              Connect Billing / Import CSV
            </button>
            <button
              onClick={() => setDismissDemoBanner(true)}
              className="text-amber-700 hover:text-amber-950 text-xs px-1 cursor-pointer"
              title="Dismiss banner"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* RENDER VIEW ACCORDING TO ROUTE */}
      <Suspense fallback={routeFallback}>
      {/* 1. AUTH & CHECKOUT SUCCESS VIEWS */}
      {isAuthView && (
        <div className="flex-1 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
          {activeView === 'login' && (
            <LoginView
              onNavigate={handleNavigate}
              onShowToast={showToast}
              onAuthenticated={handleAuthSuccess}
              onRequireTwoFactor={handleRequireTwoFactor}
              initialEmail={routeParams.email}
              verifiedMessage={routeParams.verified === 'true'}
            />
          )}

          {activeView === 'signup' && (
            <SignupView
              onNavigate={handleNavigate}
              onShowToast={showToast}
              onAuthenticated={handleAuthSuccess}
              initialPlan={routeParams.plan || 'growth'}
              routeParams={routeParams}
            />
          )}

          {(activeView === 'success' || activeView === 'payment-success') && (
            <SuccessView
              sessionId={routeParams.session_id || routeParams.subscription_id || routeParams.payment_id}
              plan={routeParams.plan || 'growth'}
              billing={routeParams.billing === 'annual' ? 'annual' : 'monthly'}
              amount={routeParams.amount}
              onNavigate={handleNavigate}
            />
          )}

          {activeView === '2fa-prompt' && (
            <TwoFactorPromptView
              user={userAwaiting2FA || currentUser || authService.getCurrentUser()!}
              onNavigate={handleNavigate}
              onShowToast={showToast}
              onAuthenticated={handleAuthSuccess}
            />
          )}

          {activeView === 'forgot-password' && (
            <ForgotPasswordView
              onNavigate={handleNavigate}
              onShowToast={showToast}
            />
          )}

          {activeView === 'reset-password' && (
            <ResetPasswordView
              token={routeParams.token || ''}
              onNavigate={handleNavigate}
              onShowToast={showToast}
            />
          )}

          {(activeView === 'billing_verify' || activeView === 'billing/verify') && (
            <BillingVerifyView
              onNavigate={handleNavigate}
              onShowToast={showToast}
            />
          )}
        </div>
      )}

      {/* 2. LEGAL & COMPLIANCE VIEWS */}
      {!isAuthView && isLegalView && (
        <div className="flex-1 py-8 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto w-full">
          {activeView === 'security' && (
            <SecurityTermsView onNavigate={handleNavigate} onShowToast={showToast} />
          )}

          {activeView === 'privacy' && (
            <PrivacyPolicyView onNavigate={handleNavigate} onShowToast={showToast} />
          )}

          {['terms', 'refund', 'cancellation', 'deletion', 'dpa', 'cookies', 'acceptable-use', 'contact', 'help', 'unsubscribe'].includes(activeView) && (
            <LegalPagesView
              page={
                activeView === 'cancellation'
                  ? 'refund'
                  : (activeView as 'terms' | 'refund' | 'deletion' | 'dpa' | 'cookies' | 'acceptable-use' | 'contact' | 'help' | 'unsubscribe')
              }
              initialEmail={routeParams.email}
              onNavigate={handleNavigate}
              onShowToast={showToast}
            />
          )}
        </div>
      )}

      {/* 2B. PUBLIC STANDALONE PRICING VIEW (NO SIDEBAR, NO PRIVATE BILLING DATA) */}
      {!isAuthView && !isLegalView && isStandalonePricingView && (
        <main className="flex-1 py-8 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto w-full">
          <PricingView
            onSelectPlan={(id) => showToast(`Selected ${id.toUpperCase()} tier plan`)}
            onNavigate={handleNavigate}
            onShowToast={showToast}
            initialPlan={routeParams.plan || 'growth'}
            routeParams={routeParams}
          />
        </main>
      )}

      {/* 3. CORE APP VIEWS (WITH SIDEBAR) */}
      {!isAuthView && !isLegalView && !isStandalonePricingView && (
        <div className="flex-1 flex w-full max-w-[1700px] mx-auto min-w-0">
          {/* Desktop Sidebar */}
          <div className="hidden lg:block">
            <Sidebar
              activeView={activeView}
              onNavigate={handleNavigate}
              totalCustomers={allCustomers.length || total}
              atRiskCount={atRiskCount}
              messagesReadyCount={retentionMessages.filter(m => m.status === 'ready').length}
              onOpenPricing={() => handleNavigate('billing')}
            />
          </div>

          {/* Main Content Area */}
          <main className="flex-1 p-3 sm:p-6 lg:p-8 overflow-y-auto max-w-7xl mx-auto w-full min-w-0">
            {/* Mobile Tab Bar */}
            <div className="lg:hidden flex items-center gap-2 overflow-x-auto pb-3 mb-4 scrollbar-none text-xs font-semibold">
              {[
                { id: 'home', label: 'Home' },
                { id: 'customers', label: `Customers (${allCustomers.length})` },
                { id: 'ai-employee', label: 'AI Employee' },
                { id: 'messages', label: `Messages (${retentionMessages.filter(m => m.status === 'ready').length})` },
                { id: 'integrations', label: 'Integrations' },
                { id: 'usage-intelligence', label: 'Usage Intel' },
                { id: 'feedback', label: 'Feedback' },
                { id: 'reports', label: 'Reports' },
                { id: 'billing', label: 'Billing' },
                { id: 'settings', label: 'Settings' },
                ...(currentUser && (currentUser.id === 'usr-admin-001' || String(currentUser.email || '').trim().toLowerCase() === 'nageshsharat@gmail.com') ? [{ id: 'admin', label: 'Admin' }] : [])
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => handleNavigate(tab.id)}
                  className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-colors ${
                    activeView === tab.id
                      ? 'bg-blue-900 text-white font-bold'
                      : 'bg-white border border-gray-200 text-gray-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* 1. Home Dashboard */}
            {(activeView === 'home' || activeView === 'dashboard') && (
              <HomeDashboardView
                customers={allCustomers}
                top5={top5Priorities}
                weeklyBrief={
                  weeklyBrief && (!currentUser?.workspaceId || !weeklyBrief.workspaceId || weeklyBrief.workspaceId === currentUser.workspaceId)
                    ? weeklyBrief
                    : null
                }
                activeWorkspaceId={currentUser?.workspaceId || null}
                isBriefLoading={isBriefLoading}
                briefError={briefError}
                onRetryBrief={refreshWeeklyBrief}
                messages={retentionMessages}
                onNavigate={handleNavigate}
                onRunScan={handleRunScan}
                isScanning={isScanning}
                onSelectCustomer={(c) => setSelectedCustomerId(c.id)}
                onApproveMessage={handleApproveMessage}
                onShowToast={showToast}
                onImportCustomers={handleImportCustomers}
                onLoadDemoData={customerStore.loadDemoData}
              />
            )}

            {/* Action Queue */}
            {activeView === 'action-queue' && (
              <ActionQueueView
                customers={allCustomers}
                onSelectCustomer={(c) => setSelectedCustomerId(c.id)}
                onMarkFalseAlert={handleMarkFalseAlert}
                onRecordOutcome={handleRecordOutcome}
                onShowToast={showToast}
                onNavigate={handleNavigate}
              />
            )}

            {/* Daily Alerts & Scheduled Digests */}
            {activeView === 'alerts' && (
              <DailyAlertsView
                alerts={alerts}
                customers={allCustomers}
                currentUserEmail={currentUser?.email || ''}
                onOpenCustomer={(id) => setSelectedCustomerId(id)}
                onSendTestDigest={handleSendTestDigest}
                onShowToast={showToast}
              />
            )}

            {/* Retention Playbooks */}
            {activeView === 'playbooks' && (
              <RetentionPlaybooksView
                customers={allCustomers}
                onSelectCustomer={(c) => setSelectedCustomerId(c.id)}
                onRunAiRecommend={handleRunAiRecommend}
                onMarkSaved={handleMarkSaved}
                isAiLoading={isAiLoading}
              />
            )}

            {/* ROI Calculator */}
            {activeView === 'roi' && (
              <RoiCalculatorView
                customers={allCustomers}
                currentUser={currentUser}
                onShowToast={showToast}
                onNavigate={handleNavigate}
              />
            )}

            {/* Analytics */}
            {activeView === 'analytics' && (
              <AnalyticsView
                customers={allCustomers}
                onNavigate={handleNavigate}
              />
            )}

            {/* 2. Customers Page */}
            {activeView === 'customers' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold text-gray-900">Customers ({allCustomers.length})</h2>
                    <p className="text-xs text-gray-600">Search, filter by risk and revenue, or upload customer data.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleNavigate('integrations', { tab: 'import' })}
                      className="px-3.5 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                    >
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>Import CSV</span>
                    </button>
                  </div>
                </div>

                <CustomerTableView
                  customers={customers}
                  total={total}
                  page={page}
                  limit={limit}
                  totalPages={totalPages}
                  onPageChange={setPage}
                  onLimitChange={setLimit}
                  onSearchChange={handleSearchChange}
                  searchValue={searchValue}
                  onFilterChange={handleFilterChange}
                  filters={filters}
                  onSortChange={handleSortChange}
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSelectCustomer={(cust) => setSelectedCustomerId(cust.id)}
                  onBatchAnalyze={handleBatchAnalyze}
                  isBatchAnalyzing={isBatchAnalyzing}
                  onMarkSaved={handleMarkSaved}
                  onDeleteCustomer={handleDeleteCustomer}
                  onDeleteCustomers={handleDeleteCustomers}
                  onClearDemoData={handleClearDemoData}
                  onUndoDelete={handleUndoDelete}
                  lastDeletedBatch={customerStore.lastDeletedBatch}
                />
              </div>
            )}

            {/* 3. AI Employee Page (Main Product Page) */}
            {activeView === 'ai-employee' && (
              <AiEmployeeView
                customers={allCustomers}
                top5={top5Priorities}
                messages={retentionMessages}
                onNavigate={handleNavigate}
                onRunScan={handleRunScan}
                isScanning={isScanning}
                onShowToast={showToast}
                onImportCustomers={handleImportCustomers}
                onLoadDemoData={customerStore.loadDemoData}
              />
            )}

            {/* 4. Messages Page */}
            {activeView === 'messages' && (
              <MessagesView
                customers={allCustomers}
                messages={retentionMessages}
                onShowToast={showToast}
                onNavigate={handleNavigate}
                onRefreshMessages={() => setRetentionMessages(aiEmployeeService.getMessages())}
              />
            )}

            {/* 5. Reports Page (Your Daily Retention Brief) */}
            {activeView === 'reports' && (
              <ReportsView
                customers={allCustomers}
                onNavigate={handleNavigate}
                onShowToast={showToast}
              />
            )}

            {/* 6A. Pricing View (Plans & Pricing Only — never exposes private BillingSettingsView) */}
            {activeView === 'pricing' && (
              <PricingView
                onSelectPlan={(id) => showToast(`Selected ${id.toUpperCase()} tier plan`)}
                onNavigate={handleNavigate}
                onShowToast={showToast}
                initialPlan={routeParams.plan || 'growth'}
                routeParams={routeParams}
              />
            )}

            {/* 6B. Authenticated Billing & Subscription Settings Page */}
            {(activeView === 'billing' || activeView === 'settings/billing') && currentUser && (
              <BillingSettingsView
                currentUser={currentUser}
                onNavigate={handleNavigate}
                onShowToast={showToast}
                onUpdateUser={(updated) => setCurrentUser(updated)}
                initialAction={routeParams.action}
              />
            )}

            {/* 7. Settings Page */}
            {(activeView === 'settings' || activeView === 'settings/security' || activeView === 'settings/sessions' || activeView === 'security-settings') && (
              <SettingsView
                currentUser={currentUser}
                onNavigate={handleNavigate}
                onShowToast={showToast}
                onLoggedOut={handleLogout}
                initialTab={activeView === 'settings' ? 'profile' : 'security'}
              />
            )}

            {/* Dedicated Integrations Hub */}
            {activeView === 'integrations' && (
              <DataIntegrationView
                integrations={integrations}
                workspaceId={currentUser?.workspaceId}
                onSyncAll={handleSyncAll}
                onSyncOne={handleSyncOne}
                onRefreshIntegrations={loadIntegrations}
                onRefreshCustomers={refreshWorkspaceCustomers}
                onImportCustomers={handleImportCustomers}
                isSyncing={isSyncing}
                onNavigate={handleNavigate}
                onShowToast={showToast}
                initialSection={routeParams.tab === 'import' ? 'import' : 'catalog'}
                stripeCallbackError={stripeCallbackError}
              />
            )}

            {/* Customer Usage Intelligence Dashboard */}
            {activeView === 'usage-intelligence' && (
              <UsageIntelligenceView
                customers={allCustomers}
                onNavigate={handleNavigate}
                onSelectCustomer={(cust) => setSelectedCustomerId(cust.id)}
                onCustomersUpdated={async () => {
                  await refreshWorkspaceCustomers();
                  await refreshWeeklyBrief();
                }}
                onShowToast={showToast}
              />
            )}

            {/* Early Access Customer Feedback & Collaboration Loop */}
            {activeView === 'feedback' && (
              <EarlyAccessFeedbackView onShowToast={showToast} />
            )}

            {/* Settings Views: 2FA, Active Sessions, and Governance */}
            {(activeView === 'settings/security' || activeView === 'security-settings') && (
              <SecurityView
                initialTab="2fa"
                onNavigate={handleNavigate}
                onShowToast={showToast}
                onLoggedOut={handleLogout}
              />
            )}

            {activeView === 'settings/sessions' && (
              <SecurityView
                initialTab="sessions"
                onNavigate={handleNavigate}
                onShowToast={showToast}
                onLoggedOut={handleLogout}
              />
            )}

            {activeView === 'settings/governance' && (
              <SecurityView
                initialTab="governance"
                onNavigate={handleNavigate}
                onShowToast={showToast}
                onLoggedOut={handleLogout}
              />
            )}

            {/* 8. Admin Panel */}
            {activeView === 'admin' && (
              <AdminPanelView
                currentUser={currentUser}
                onNavigate={handleNavigate}
                onShowToast={showToast}
              />
            )}

            {/* Custom 404 Page for Invalid Routes (Requirement 5) */}
            {!isCoreView && (
              <NotFoundView onNavigate={handleNavigate} currentUser={currentUser} />
            )}
          </main>
        </div>
      )}
      </Suspense>

      {/* Global Comprehensive Footer with all compliance & support links */}
      <Footer onNavigate={handleNavigate} />

      {/* Customer Detail & AI Playbook Modal */}
      <Suspense fallback={null}>
      {activeCustomer && (
        <CustomerDetailModal
          customer={activeCustomer}
          onClose={() => setSelectedCustomerId(null)}
          onRunAiPredict={handleRunAiPredict}
          onRunAiRecommend={handleRunAiRecommend}
          onMarkSaved={handleMarkSaved}
          isAiLoading={isAiLoading}
        />
      )}

      {/* Customer Onboarding Wizard */}
      <OnboardingModal
        isOpen={showOnboarding}
        currentUser={currentUser}
        onUpdateUserProfile={(partial) => {
          setCurrentUser((prev) => (prev ? { ...prev, ...partial } : prev));
        }}
        onClose={() => {
          if (currentUser && typeof localStorage !== 'undefined') {
            localStorage.setItem(`churnveda_onboarding_done_${currentUser.workspaceId || currentUser.id}`, 'true');
          }
          setShowOnboarding(false);
        }}
        onComplete={() => {
          if (currentUser && typeof localStorage !== 'undefined') {
            localStorage.setItem(`churnveda_onboarding_done_${currentUser.workspaceId || currentUser.id}`, 'true');
          }
          setShowOnboarding(false);
          handleNavigate('home');
          showToast('Workspace setup complete.', 'success');
        }}
        onOpenIntegrations={(tab) => {
          if (currentUser && typeof localStorage !== 'undefined') {
            localStorage.setItem(`churnveda_onboarding_done_${currentUser.workspaceId || currentUser.id}`, 'true');
          }
          handleNavigate('integrations', tab === 'import' ? { tab: 'import' } : undefined);
        }}
        onLoadDemoData={async () => {
          const count = await customerStore.loadDemoData();
          await refreshWeeklyBrief();
          showToast(`Loaded ${count} isolated sample sandbox account(s).`, 'success');
          return count;
        }}
        onImportCsv={async (file: File) => {
          const text = await file.text();
          await handleImportCustomers({
            rawCsv: text,
            fileType: 'csv',
            fileName: file.name,
            deduplicationMode: 'overwrite',
            importValidOnly: true
          });
          showToast(`Imported ${file.name}.`, 'success');
        }}
        onRunRealAnalysis={async () => {
          await customerStore.batchScoreCustomers();
          await handleRunScan();
        }}
        onInspectCustomer={(cust) => setSelectedCustomerId(cust.id)}
        onGoToMessages={() => handleNavigate('messages')}
        customers={allCustomers}
        top5Priorities={top5Priorities}
        retentionMessages={retentionMessages}
      />

      {/* Cookie Consent Banner (Explicit choices & blocks non-essential cookies) */}
      <CookieConsentBanner onNavigate={handleNavigate} />
      </Suspense>
    </div>
  );
}
