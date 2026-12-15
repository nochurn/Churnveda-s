import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { Customer, ImportHistoryRecord, ChurnReasonType } from '../types';
import { apiService } from '../services/api';
import { authService } from '../services/authService';
import { auth as fbAuth } from '../lib/firebaseClient';
import {
  batchDeleteCustomersFromFirestore,
  batchSyncCustomersToFirestore,
  deleteCustomerFromFirestore,
  isFirebaseFirestoreReady,
  recordImportHistoryToFirestore,
  subscribeWorkspaceCustomers,
  updateCustomerOutcomeInFirestore,
  upsertCustomerToFirestore
} from '../services/firestoreService';
import {
  getTotalCustomers,
  getTotalMRR,
  getRiskDistribution,
  getHighRiskCustomers,
  getMediumRiskCustomers,
  getLowRiskCustomers,
  getMRRAtRisk,
  getHighRiskMRR,
  getMediumRiskMRR,
  getAverageRiskScore,
  getCustomersNeedingAction,
  getTopRiskAccounts,
  getPlanDistribution,
  getPaymentStatusDistribution,
  getUpcomingRenewals,
  getROIInsights,
  RiskDistribution,
  ROIInsights,
  ROIConfig,
  deduplicateCustomers
} from '../utils/customerSelectors';

export interface CustomerContextValue {
  customers: Customer[];
  loading: boolean;
  error: string | null;
  importHistory: ImportHistoryRecord[];
  lastDeletedBatch: { id: string; customers: Customer[]; timestamp: string } | null;
  
  // Core Actions
  importCustomers: (payload: {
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
  deleteCustomer: (customerId: string) => Promise<boolean>;
  deleteCustomers: (customerIds: string[]) => Promise<boolean>;
  clearDemoData: () => Promise<number>;
  loadDemoData: () => Promise<number>;
  restoreDeletedCustomers: (records?: Customer[] | string) => Promise<boolean>;
  undoLastDelete: () => Promise<boolean>;
  clearImportHistory: () => Promise<void>;
  refreshCustomerData: () => Promise<void>;
  markCustomerSaved: (customerId: string, notes?: string) => Promise<Customer>;
  recordOutcome: (data: {
    customerId: string;
    status: 'recovered' | 'churned';
    churnReason?: ChurnReasonType;
    churnReasonDetail?: string;
    rescuePlaybookUsed?: string;
    mrrProtected?: number;
    notes?: string;
  }) => Promise<void>;
  predictCustomerRisk: (customerId: string) => Promise<Customer>;
  recommendRetention: (customerId: string) => Promise<Customer>;
  batchScoreCustomers: () => Promise<{ success: boolean; message: string }>;

  // Memoized Derived Metrics (Live Single Source of Truth)
  totalCustomers: number;
  totalMRR: number;
  riskDistribution: RiskDistribution;
  highRiskCustomers: Customer[];
  mediumRiskCustomers: Customer[];
  lowRiskCustomers: Customer[];
  mrrAtRisk: number;
  highRiskMRR: number;
  mediumRiskMRR: number;
  averageRiskScore: number;
  customersNeedingAction: Customer[];
  topRiskAccounts: Customer[];
  planDistribution: { plan: string; count: number; mrr: number; percent: number }[];
  paymentStatusDistribution: { status: string; count: number; mrr: number; percent: number }[];
  upcomingRenewals: Customer[];
  getROIWithConfig: (config?: Partial<ROIConfig>) => ROIInsights;
  roiInsights: ROIInsights;
}

const LOCAL_STORAGE_KEY_PREFIX = 'churnveda_canonical_customers_';
const LEGACY_STORAGE_KEY = 'churnveda_canonical_customers';
const LEGACY_ALT_STORAGE_KEY = 'nochurn_canonical_customers';
const LOCAL_STORAGE_HISTORY_KEY_PREFIX = 'churnveda_import_history_';
const LEGACY_STORAGE_HISTORY_KEY = 'churnveda_import_history';
const LEGACY_ALT_STORAGE_HISTORY_KEY = 'nochurn_import_history';

function getWorkspaceCacheSuffix(wsId?: string | null): string | null {
  if (!wsId) return null;
  return wsId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

const CustomerContext = createContext<CustomerContextValue | undefined>(undefined);

export const CustomerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(() => {
    return authService.getCurrentUser()?.workspaceId || null;
  });

  // Clean up any legacy unscoped keys so switching accounts can never leak cached customer records
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(LEGACY_STORAGE_KEY);
        localStorage.removeItem(LEGACY_ALT_STORAGE_KEY);
        localStorage.removeItem(LEGACY_STORAGE_HISTORY_KEY);
        localStorage.removeItem(LEGACY_ALT_STORAGE_HISTORY_KEY);
      } catch {
        // ignore storage errors
      }
    }
  }, []);

  // 1. Initial State strictly scoped to active workspaceId
  const [customers, setCustomers] = useState<Customer[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const wsSuffix = getWorkspaceCacheSuffix(authService.getCurrentUser()?.workspaceId);
        if (!wsSuffix) return [];
        const cached = localStorage.getItem(`${LOCAL_STORAGE_KEY_PREFIX}${wsSuffix}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return deduplicateCustomers(parsed);
          }
        }
      } catch (e) {
        console.warn('Failed to parse cached customers from localStorage:', e);
      }
    }
    return [];
  });

  const [importHistory, setImportHistory] = useState<ImportHistoryRecord[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const wsSuffix = getWorkspaceCacheSuffix(authService.getCurrentUser()?.workspaceId);
        if (!wsSuffix) return [];
        const cached = localStorage.getItem(`${LOCAL_STORAGE_HISTORY_KEY_PREFIX}${wsSuffix}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch {
        // ignore
      }
    }
    return [];
  });

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastDeletedBatch, setLastDeletedBatch] = useState<{ id: string; customers: Customer[]; timestamp: string } | null>(null);

  // Synchronize canonical dataset to workspace-scoped localStorage whenever it changes
  useEffect(() => {
    const wsSuffix = getWorkspaceCacheSuffix(activeWorkspaceId);
    if (typeof window === 'undefined' || !wsSuffix) return;
    const key = `${LOCAL_STORAGE_KEY_PREFIX}${wsSuffix}`;
    if (customers.length > 0) {
      try {
        localStorage.setItem(key, JSON.stringify(customers));
      } catch (e) {
        console.warn('Failed to write customers to localStorage:', e);
      }
    } else {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    }
  }, [customers, activeWorkspaceId]);

  // Synchronize import history to workspace-scoped localStorage
  useEffect(() => {
    const wsSuffix = getWorkspaceCacheSuffix(activeWorkspaceId);
    if (typeof window === 'undefined' || !wsSuffix) return;
    try {
      localStorage.setItem(`${LOCAL_STORAGE_HISTORY_KEY_PREFIX}${wsSuffix}`, JSON.stringify(importHistory));
    } catch {
      // ignore
    }
  }, [importHistory, activeWorkspaceId]);

  // Load customer data & import history from authoritative backend API
  const refreshCustomerData = useCallback(async () => {
    const hasToken =
      typeof localStorage !== 'undefined' &&
      Boolean(
        localStorage.getItem('churnveda_auth_token') ||
        localStorage.getItem('cs_auth_token') ||
        localStorage.getItem('churnshield_auth_token')
      );
    if (!authService.getCurrentUser() && !hasToken) {
      setLoading(false);
      return;
    }

    const startUserId = authService.getCurrentUser()?.id || null;
    const startFbUid = fbAuth.currentUser?.uid || null;

    try {
      setLoading(true);
      setError(null);
      // Fetch all customers for canonical store
      const [custRes, histRes] = await Promise.allSettled([
        apiService.fetchCustomers({ limit: 1000 }),
        apiService.fetchImportHistory()
      ]);

      const activeUser = authService.getCurrentUser();
      if (!activeUser || (startUserId && activeUser.id !== startUserId)) {
        return;
      }

      if (custRes.status === 'fulfilled' && custRes.value && Array.isArray(custRes.value.customers)) {
        const deduped = deduplicateCustomers(custRes.value.customers);
        setCustomers(deduped);

        const wsId = activeUser.workspaceId;
        if (
          wsId &&
          isFirebaseFirestoreReady() &&
          fbAuth.currentUser &&
          (!startFbUid || fbAuth.currentUser.uid === startFbUid) &&
          deduped.length > 0
        ) {
          batchSyncCustomersToFirestore(wsId, deduped.slice(0, 100)).catch((syncErr) => {
            console.warn('[Firestore Sync] Customer snapshot sync skipped:', syncErr);
          });
        }
      }

      if (histRes.status === 'fulfilled' && histRes.value && Array.isArray(histRes.value.history)) {
        setImportHistory(histRes.value.history);
      }
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to refresh customer dataset:', err);
      setError(err?.message || 'Failed to sync with customer database');
    } finally {
      setLoading(false);
    }
  }, []);

  // Auth lifecycle & real-time Cloud Firestore listener
  useEffect(() => {
    let unsubscribeFirestore: (() => void) | null = null;

    const detachFirestore = () => {
      if (unsubscribeFirestore) {
        unsubscribeFirestore();
        unsubscribeFirestore = null;
      }
    };

    const unsubscribeAuth = authService.subscribe((user) => {
      detachFirestore();

      if (!user) {
        setActiveWorkspaceId(null);
        setCustomers([]);
        setImportHistory([]);
        setLastDeletedBatch(null);
        setLoading(false);
        return;
      }

      const nextWsId = user.workspaceId || null;
      setActiveWorkspaceId((prevWsId) => {
        if (prevWsId !== nextWsId) {
          setCustomers([]);
          setImportHistory([]);
          setLastDeletedBatch(null);
        }
        return nextWsId;
      });

      refreshCustomerData();

      if (user.workspaceId && isFirebaseFirestoreReady() && fbAuth.currentUser) {
        unsubscribeFirestore = subscribeWorkspaceCustomers(
          user.workspaceId,
          fbAuth.currentUser.uid,
          (firestoreCustomers) => {
            if (firestoreCustomers.length === 0) return;
            setCustomers((prev) => {
              const prevMap = new Map<string, Customer>();
              prev.forEach((c) => {
                const key = c.id || c.customerId || '';
                if (key) prevMap.set(key, c);
              });

              const merged = firestoreCustomers.map((fc) => {
                const existing = prevMap.get(fc.id);
                if (!existing) return fc;
                return {
                  ...existing,
                  ...fc,
                  topFactors: existing.topFactors?.length ? existing.topFactors : fc.topFactors,
                  supportTickets: existing.supportTickets?.length ? existing.supportTickets : fc.supportTickets,
                  paymentHistory: existing.paymentHistory?.length ? existing.paymentHistory : fc.paymentHistory,
                  loginHistory: existing.loginHistory?.length ? existing.loginHistory : fc.loginHistory,
                  riskTrend: existing.riskTrend?.length ? existing.riskTrend : fc.riskTrend,
                  retentionRecommendation: existing.retentionRecommendation || fc.retentionRecommendation,
                  healthPillars: existing.healthPillars || fc.healthPillars
                };
              });

              return deduplicateCustomers(merged);
            });
          },
          (err) => {
            console.warn('[Firestore Listener] Subscription warning:', err.message);
          }
        );
      }
    });

    return () => {
      detachFirestore();
      unsubscribeAuth();
    };
  }, [refreshCustomerData]);

  // Import customers
  const importCustomers = useCallback(async (payload: {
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
    try {
      setLoading(true);
      setError(null);
      const res = await apiService.importCustomersData(payload);

      // If not validateOnly, refresh authoritative state
      if (!payload.validateOnly) {
        const wsId = authService.getCurrentUser()?.workspaceId;
        if (wsId && isFirebaseFirestoreReady() && res?.importRecord) {
          recordImportHistoryToFirestore(wsId, res.importRecord).catch((syncErr) => {
            console.warn('[Firestore Sync] Import history sync skipped:', syncErr);
          });
        }
        await refreshCustomerData();
      }
      return res;
    } catch (err: any) {
      setError(err?.message || 'Import failed');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [refreshCustomerData]);

  // Single customer deletion (optimistic with rollback)
  const deleteCustomer = useCallback(async (customerId: string): Promise<boolean> => {
    const target = customers.find(c => c.id === customerId || c.customerId === customerId || c.customer_id === customerId);
    if (!target) return false;

    // Optimistic removal
    const previous = [...customers];
    const newCustomers = customers.filter(c => c.id !== customerId && c.customerId !== customerId && c.customer_id !== customerId);
    setCustomers(newCustomers);

    const batchId = `del-${Date.now()}`;
    setLastDeletedBatch({
      id: batchId,
      customers: [target],
      timestamp: new Date().toISOString()
    });

    try {
      await apiService.deleteCustomer(customerId);
      const wsId = authService.getCurrentUser()?.workspaceId;
      if (wsId && isFirebaseFirestoreReady()) {
        deleteCustomerFromFirestore(wsId, target.id || customerId).catch((syncErr) => {
          console.warn('[Firestore Sync] Customer delete skipped:', syncErr);
        });
      }
      return true;
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to delete customer on server, rolling back:', err);
      setCustomers(previous);
      setError(err?.message || 'Failed to delete customer');
      return false;
    }
  }, [customers]);

  // Bulk customer deletion (optimistic with rollback)
  const deleteCustomers = useCallback(async (customerIds: string[]): Promise<boolean> => {
    if (!customerIds || customerIds.length === 0) return false;
    const idSet = new Set(customerIds);
    const toDelete = customers.filter(c => idSet.has(c.id) || (c.customerId && idSet.has(c.customerId)) || (c.customer_id && idSet.has(c.customer_id)));
    if (toDelete.length === 0) return false;

    const previous = [...customers];
    const newCustomers = customers.filter(c => !idSet.has(c.id) && (!c.customerId || !idSet.has(c.customerId)) && (!c.customer_id || !idSet.has(c.customer_id)));
    setCustomers(newCustomers);

    const batchId = `bulk-del-${Date.now()}`;
    setLastDeletedBatch({
      id: batchId,
      customers: toDelete,
      timestamp: new Date().toISOString()
    });

    try {
      await apiService.deleteCustomers(customerIds);
      const wsId = authService.getCurrentUser()?.workspaceId;
      if (wsId && isFirebaseFirestoreReady()) {
        batchDeleteCustomersFromFirestore(wsId, toDelete.map((c) => c.id)).catch((syncErr) => {
          console.warn('[Firestore Sync] Bulk delete skipped:', syncErr);
        });
      }
      return true;
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to bulk delete on server, rolling back:', err);
      setCustomers(previous);
      setError(err?.message || 'Failed to bulk delete customers');
      return false;
    }
  }, [customers]);

  // Clear demo data only
  const clearDemoData = useCallback(async (): Promise<number> => {
    const demoCustomers = customers.filter(c => c.is_demo_data === true || c.isDemo === true);
    if (demoCustomers.length === 0) return 0;

    const previous = [...customers];
    const realCustomers = customers.filter(c => c.is_demo_data !== true && c.isDemo !== true);
    setCustomers(realCustomers);

    const batchId = `demo-clear-${Date.now()}`;
    setLastDeletedBatch({
      id: batchId,
      customers: demoCustomers,
      timestamp: new Date().toISOString()
    });

    try {
      const res = await apiService.clearDemoData();
      const wsId = authService.getCurrentUser()?.workspaceId;
      if (wsId && isFirebaseFirestoreReady()) {
        batchDeleteCustomersFromFirestore(wsId, demoCustomers.map((c) => c.id)).catch((syncErr) => {
          console.warn('[Firestore Sync] Demo clear skipped:', syncErr);
        });
      }
      return res.removedCount ?? demoCustomers.length;
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to clear demo data on server, rolling back:', err);
      setCustomers(previous);
      setError(err?.message || 'Failed to clear demo data');
      return 0;
    }
  }, [customers]);

  // Load demo data
  const loadDemoData = useCallback(async (): Promise<number> => {
    try {
      setLoading(true);
      setError(null);
      const res = await apiService.loadDemoData();
      await refreshCustomerData();
      return res.count ?? 15;
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to load demo data on server:', err);
      try {
        const { SAMPLE_CUSTOMERS } = await import('../data/sampleCustomers');
        const currentWs = authService.getCurrentUser()?.workspaceId || '';
        const demoRecords = JSON.parse(JSON.stringify(SAMPLE_CUSTOMERS)).map((c: any) => ({
          ...c,
          workspaceId: currentWs,
          is_demo_data: true,
          isDemo: true
        }));
        setCustomers(demoRecords);
        return demoRecords.length;
      } catch (fallbackErr) {
        setError('Failed to load demo data');
        return 0;
      }
    } finally {
      setLoading(false);
    }
  }, [refreshCustomerData]);

  // Restore deleted customers (undo)
  const restoreDeletedCustomers = useCallback(async (records?: Customer[] | string): Promise<boolean> => {
    let targets: Customer[] = [];
    if (Array.isArray(records) && records.length > 0) {
      targets = records;
    } else if (lastDeletedBatch && lastDeletedBatch.customers.length > 0) {
      targets = lastDeletedBatch.customers;
    }

    if (targets.length === 0) return false;

    // Optimistically prepend/merge
    const map = new Map<string, Customer>();
    targets.forEach(c => map.set(c.id || c.customerId || c.customer_id || '', c));
    customers.forEach(c => {
      const key = c.id || c.customerId || c.customer_id || '';
      if (!map.has(key)) map.set(key, c);
    });

    const restoredList = Array.from(map.values());
    setCustomers(restoredList);
    setLastDeletedBatch(null);

    try {
      await apiService.restoreDeletedCustomers(targets);
      await refreshCustomerData();
      return true;
    } catch (err: any) {
      console.error('[Churnveda Store] Failed to restore customers on server:', err);
      setError(err?.message || 'Failed to restore customers');
      return false;
    }
  }, [customers, lastDeletedBatch, refreshCustomerData]);

  const undoLastDelete = useCallback(async (): Promise<boolean> => {
    return restoreDeletedCustomers();
  }, [restoreDeletedCustomers]);

  // Clear Import History
  const clearImportHistory = useCallback(async (): Promise<void> => {
    setImportHistory([]);
    try {
      await apiService.clearImportHistory();
    } catch (err: any) {
      console.warn('[Churnveda Store] Failed to clear import history on server:', err);
    }
  }, []);

  // Mark Customer Saved
  const markCustomerSaved = useCallback(async (customerId: string, notes?: string): Promise<Customer> => {
    const updated = await apiService.markCustomerSaved(customerId, notes);
    setCustomers(prev => prev.map(c => (c.id === customerId || c.customerId === customerId ? updated : c)));
    const wsId = authService.getCurrentUser()?.workspaceId;
    if (wsId && isFirebaseFirestoreReady()) {
      updateCustomerOutcomeInFirestore(wsId, updated.id || customerId, {
        status: 'saved',
        savedNotes: notes || updated.savedNotes,
        mrrProtected: updated.mrrProtected ?? updated.mrr
      }).catch((syncErr) => {
        console.warn('[Firestore Sync] Saved status sync skipped:', syncErr);
      });
    }
    return updated;
  }, []);

  // Record outcome for Closed-Loop Learning
  const recordOutcome = useCallback(async (data: {
    customerId: string;
    status: 'recovered' | 'churned';
    churnReason?: ChurnReasonType;
    churnReasonDetail?: string;
    rescuePlaybookUsed?: string;
    mrrProtected?: number;
    notes?: string;
  }): Promise<void> => {
    const target = customers.find(c => c.id === data.customerId || c.customerId === data.customerId);
    const mrrVal = data.mrrProtected ?? target?.mrr ?? 0;

    const updatedFields: Partial<Customer> = {
      status: data.status === 'recovered' ? 'saved' : 'churned',
      outcomeStatus: data.status,
      churnReason: data.churnReason,
      churnReasonDetail: data.churnReasonDetail,
      rescuePlaybookUsed: data.rescuePlaybookUsed,
      mrrProtected: data.status === 'recovered' ? mrrVal : 0,
      savedNotes: data.notes || (data.status === 'recovered' ? 'Recovered via retention playbook' : 'Lost to churn')
    };

    setCustomers(prev =>
      prev.map(c => (c.id === data.customerId || c.customerId === data.customerId ? { ...c, ...updatedFields } : c))
    );

    const wsId = authService.getCurrentUser()?.workspaceId;
    if (wsId && isFirebaseFirestoreReady()) {
      updateCustomerOutcomeInFirestore(wsId, target?.id || data.customerId, {
        status: data.status === 'recovered' ? 'saved' : 'churned',
        outcomeStatus: data.status,
        churnReason: data.churnReason,
        rescuePlaybookUsed: data.rescuePlaybookUsed,
        mrrProtected: data.status === 'recovered' ? mrrVal : 0,
        savedNotes: updatedFields.savedNotes
      }).catch((syncErr) => {
        console.warn('[Firestore Sync] Outcome sync skipped:', syncErr);
      });
    }

    try {
      await apiService.updateCustomerStatus(data.customerId, {
        status: data.status === 'recovered' ? 'saved' : 'churned',
        savedNotes: data.notes,
        recommendedAction: data.rescuePlaybookUsed
      });
    } catch (e) {
      console.warn('Failed to persist outcome status to backend:', e);
    }
  }, [customers]);

  // Predict churn risk with Gemini
  const predictCustomerRisk = useCallback(async (customerId: string): Promise<Customer> => {
    const updated = await apiService.predictChurn(customerId);
    setCustomers(prev => prev.map(c => (c.id === customerId || c.customerId === customerId ? updated : c)));
    const wsId = authService.getCurrentUser()?.workspaceId;
    if (wsId && isFirebaseFirestoreReady()) {
      upsertCustomerToFirestore(wsId, updated).catch((syncErr) => {
        console.warn('[Firestore Sync] Predict risk sync skipped:', syncErr);
      });
    }
    return updated;
  }, []);

  // Recommend retention playbook
  const recommendRetention = useCallback(async (customerId: string): Promise<Customer> => {
    const updated = await apiService.recommendRetention(customerId);
    setCustomers(prev => prev.map(c => (c.id === customerId || c.customerId === customerId ? updated : c)));
    const wsId = authService.getCurrentUser()?.workspaceId;
    if (wsId && isFirebaseFirestoreReady()) {
      upsertCustomerToFirestore(wsId, updated).catch((syncErr) => {
        console.warn('[Firestore Sync] Recommendation sync skipped:', syncErr);
      });
    }
    return updated;
  }, []);

  // Batch score all customers
  const batchScoreCustomers = useCallback(async () => {
    const res = await apiService.batchAnalyze();
    await refreshCustomerData();
    return res;
  }, [refreshCustomerData]);

  // Derived Selectors (Canonical Dataset Single Source of Truth)
  const totalCustomers = useMemo(() => getTotalCustomers(customers), [customers]);
  const totalMRR = useMemo(() => getTotalMRR(customers), [customers]);
  const riskDistribution = useMemo(() => getRiskDistribution(customers), [customers]);
  const highRiskCustomers = useMemo(() => getHighRiskCustomers(customers), [customers]);
  const mediumRiskCustomers = useMemo(() => getMediumRiskCustomers(customers), [customers]);
  const lowRiskCustomers = useMemo(() => getLowRiskCustomers(customers), [customers]);
  const mrrAtRisk = useMemo(() => getMRRAtRisk(customers), [customers]);
  const highRiskMRR = useMemo(() => getHighRiskMRR(customers), [customers]);
  const mediumRiskMRR = useMemo(() => getMediumRiskMRR(customers), [customers]);
  const averageRiskScore = useMemo(() => getAverageRiskScore(customers), [customers]);
  const customersNeedingAction = useMemo(() => getCustomersNeedingAction(customers), [customers]);
  const topRiskAccounts = useMemo(() => getTopRiskAccounts(customers, 10), [customers]);
  const planDistribution = useMemo(() => getPlanDistribution(customers), [customers]);
  const paymentStatusDistribution = useMemo(() => getPaymentStatusDistribution(customers), [customers]);
  const upcomingRenewals = useMemo(() => getUpcomingRenewals(customers, 30), [customers]);
  
  const getROIWithConfig = useCallback((config?: Partial<ROIConfig>) => {
    return getROIInsights(customers, config);
  }, [customers]);

  const roiInsights = useMemo(() => getROIInsights(customers), [customers]);

  const contextValue: CustomerContextValue = {
    customers,
    loading,
    error,
    importHistory,
    lastDeletedBatch,
    importCustomers,
    deleteCustomer,
    deleteCustomers,
    clearDemoData,
    loadDemoData,
    restoreDeletedCustomers,
    undoLastDelete,
    clearImportHistory,
    refreshCustomerData,
    markCustomerSaved,
    recordOutcome,
    predictCustomerRisk,
    recommendRetention,
    batchScoreCustomers,
    totalCustomers,
    totalMRR,
    riskDistribution,
    highRiskCustomers,
    mediumRiskCustomers,
    lowRiskCustomers,
    mrrAtRisk,
    highRiskMRR,
    mediumRiskMRR,
    averageRiskScore,
    customersNeedingAction,
    topRiskAccounts,
    planDistribution,
    paymentStatusDistribution,
    upcomingRenewals,
    getROIWithConfig,
    roiInsights
  };

  return (
    <CustomerContext.Provider value={contextValue}>
      {children}
    </CustomerContext.Provider>
  );
};

export function useCustomerStore(): CustomerContextValue {
  const context = useContext(CustomerContext);
  if (!context) {
    throw new Error('useCustomerStore must be used within a CustomerProvider');
  }
  return context;
}
