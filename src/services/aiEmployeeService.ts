import {
  Customer,
  AiEmployeeStatus,
  AiEmployeeSettings,
  RetentionMessage,
  Top5CustomerPriority,
  DailyRetentionBrief,
  WeeklyAttentionBrief
} from '../types';
import { WEEKLY_TOP_LIMIT } from '../utils/weeklyAttentionEngine';
import { isBriefResponseAllowed } from '../utils/weeklyBriefViewHelpers';
import {
  buildCanonicalMessageId,
  computeAggregateDraftStatus,
  getMessageStatusPrecedence,
  normalizeMessageStatus,
  shouldPreserveExistingDraftContent
} from '../utils/messageIdentity';
import {
  apiService,
  recordGmailSendOnServer,
  reconcileRetentionMessageOnServer
} from './api';
import { CHURN_RISK_THRESHOLDS } from '../config/riskThresholds';

const STORAGE_KEY_SETTINGS = 'churnveda_ai_employee_settings';
const LEGACY_STORAGE_KEY_SETTINGS = 'nochurn_ai_employee_settings';
const STORAGE_KEY_MESSAGES = 'churnveda_ai_employee_messages';
const LEGACY_STORAGE_KEY_MESSAGES = 'nochurn_ai_employee_messages';
const STORAGE_KEY_REPORTS = 'churnveda_ai_employee_reports';
const LEGACY_STORAGE_KEY_REPORTS = 'nochurn_ai_employee_reports';
const STORAGE_KEY_LAST_SCAN = 'churnveda_ai_employee_last_scan';
const LEGACY_STORAGE_KEY_LAST_SCAN = 'nochurn_ai_employee_last_scan';
const STORAGE_KEY_LATEST_TOP5 = 'churnveda_ai_employee_latest_top5';
const LEGACY_STORAGE_KEY_LATEST_TOP5 = 'nochurn_ai_employee_latest_top5';
const STORAGE_KEY_WEEKLY_BRIEF = 'churnveda_weekly_attention_brief';

class AiEmployeeService {
  private workspaceId: string | null = null;
  private status: AiEmployeeStatus = 'READY';
  private lastErrorMessage: string | null = null;
  private settings: AiEmployeeSettings;
  private messages: RetentionMessage[] = [];
  private reports: DailyRetentionBrief[] = [];
  private latestTop5: Top5CustomerPriority[] = [];
  private latestBrief: WeeklyAttentionBrief | null = null;
  private briefRequestSeq = 0;
  private briefLoading = false;
  private briefError: string | null = null;
  private lastScanAt: string | null = null;
  private listeners: (() => void)[] = [];

  constructor() {
    this.settings = this.getDefaultSettings();
  }

  private getDefaultSettings(): AiEmployeeSettings {
    return {
      dailyScanEnabled: true,
      scanTime: '09:00',
      timezone: typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : 'UTC',
      messageTone: 'Empathetic',
      minimumRisk: CHURN_RISK_THRESHOLDS.AT_RISK_MIN,
      dailyPriorityCount: 5,
      ownerNotificationEmail: ''
    };
  }

  private getScopedKey(baseKey: string): string | null {
    return this.workspaceId ? `${baseKey}_${this.workspaceId}` : null;
  }

  public setWorkspaceContext(workspaceId: string | null): void {
    const normalized = workspaceId?.trim() || null;
    if (!normalized) {
      this.clearWorkspaceState();
      return;
    }
    if (this.workspaceId === normalized) return;
    this.briefRequestSeq += 1;
    this.workspaceId = normalized;
    this.lastErrorMessage = null;
    this.briefError = null;
    this.briefLoading = false;
    this.settings = this.loadSettings();
    this.messages = this.loadMessages();
    this.reports = this.loadReports();
    this.latestTop5 = this.loadLatestTop5();
    const cachedBrief = this.loadLatestBrief();
    this.latestBrief = cachedBrief && (!cachedBrief.workspaceId || cachedBrief.workspaceId === normalized) ? cachedBrief : null;
    if (!this.latestBrief) {
      this.latestTop5 = [];
    }
    const scanKey = this.getScopedKey(STORAGE_KEY_LAST_SCAN);
    this.lastScanAt = typeof window !== 'undefined' && scanKey ? localStorage.getItem(scanKey) : null;
    this.status = this.lastScanAt && this.latestTop5.length > 0 ? 'COMPLETED' : 'READY';
    this.notify();
    if (typeof window !== 'undefined') {
      this.hydrateMessagesFromServer()
        .then(() => this.syncOutboundQueue())
        .catch(() => {});
      this.hydrateWeeklyBriefFromServer().catch(() => {});
    }
  }

  public clearWorkspaceState(): void {
    this.briefRequestSeq += 1;
    this.workspaceId = null;
    this.status = 'READY';
    this.lastErrorMessage = null;
    this.briefLoading = false;
    this.briefError = null;
    this.settings = this.getDefaultSettings();
    this.messages = [];
    this.reports = [];
    this.latestTop5 = [];
    this.latestBrief = null;
    this.lastScanAt = null;
    this.notify();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify(): void {
    this.listeners.forEach(l => l());
  }

  private loadSettings(): AiEmployeeSettings {
    const defaultSettings = this.getDefaultSettings();
    const key = this.getScopedKey(STORAGE_KEY_SETTINGS);
    if (typeof window !== 'undefined' && key) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return { ...defaultSettings, ...JSON.parse(saved) };
      } catch (e) {
        // fallback
      }
    }
    return defaultSettings;
  }

  private saveSettings(): void {
    const key = this.getScopedKey(STORAGE_KEY_SETTINGS);
    if (typeof window !== 'undefined' && key) {
      localStorage.setItem(key, JSON.stringify(this.settings));
    }
  }

  private loadMessages(): RetentionMessage[] {
    const key = this.getScopedKey(STORAGE_KEY_MESSAGES);
    if (typeof window !== 'undefined' && key) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return JSON.parse(saved);
      } catch (e) {
        // fallback
      }
    }
    return [];
  }

  private saveMessages(): void {
    const key = this.getScopedKey(STORAGE_KEY_MESSAGES);
    if (typeof window !== 'undefined' && key) {
      localStorage.setItem(key, JSON.stringify(this.messages));
    }
  }

  private loadReports(): DailyRetentionBrief[] {
    const key = this.getScopedKey(STORAGE_KEY_REPORTS);
    if (typeof window !== 'undefined' && key) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return JSON.parse(saved);
      } catch (e) {
        // fallback
      }
    }
    return [];
  }

  private saveReports(): void {
    const key = this.getScopedKey(STORAGE_KEY_REPORTS);
    if (typeof window !== 'undefined' && key) {
      localStorage.setItem(key, JSON.stringify(this.reports));
    }
  }

  private loadLatestTop5(): Top5CustomerPriority[] {
    const key = this.getScopedKey(STORAGE_KEY_LATEST_TOP5);
    if (typeof window !== 'undefined' && key) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return JSON.parse(saved);
      } catch (e) {
        // fallback
      }
    }
    return [];
  }

  private saveLatestTop5(): void {
    const key = this.getScopedKey(STORAGE_KEY_LATEST_TOP5);
    if (typeof window !== 'undefined' && key) {
      localStorage.setItem(key, JSON.stringify(this.latestTop5));
    }
  }

  private loadLatestBrief(): WeeklyAttentionBrief | null {
    const key = this.getScopedKey(STORAGE_KEY_WEEKLY_BRIEF);
    if (typeof window !== 'undefined' && key) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    return null;
  }

  private saveLatestBrief(): void {
    const key = this.getScopedKey(STORAGE_KEY_WEEKLY_BRIEF);
    if (typeof window !== 'undefined' && key) {
      if (this.latestBrief) {
        localStorage.setItem(key, JSON.stringify(this.latestBrief));
      } else {
        localStorage.removeItem(key);
      }
    }
  }

  public getStatus(): AiEmployeeStatus {
    return this.status;
  }

  public getLastError(): string | null {
    return this.lastErrorMessage;
  }

  public getLastScanAt(): string | null {
    return this.lastScanAt;
  }

  public getLatestTop5(): Top5CustomerPriority[] {
    return [...this.latestTop5];
  }

  public getLatestBrief(): WeeklyAttentionBrief | null {
    if (!this.latestBrief) return null;
    if (this.workspaceId && this.latestBrief.workspaceId && this.latestBrief.workspaceId !== this.workspaceId) {
      return null;
    }
    return { ...this.latestBrief };
  }

  public isBriefLoading(): boolean {
    return this.briefLoading;
  }

  public getBriefError(): string | null {
    return this.briefError;
  }

  private upsertServerMessage(incoming: RetentionMessage): RetentionMessage {
    const normalized: RetentionMessage = {
      ...incoming,
      workspaceId: incoming.workspaceId || this.workspaceId || undefined,
      status: normalizeMessageStatus(incoming.status)
    };
    const existingIdx = this.messages.findIndex((m) => m.id === normalized.id);
    if (existingIdx >= 0) {
      this.messages[existingIdx] = {
        ...this.messages[existingIdx],
        ...normalized
      };
      return this.messages[existingIdx];
    }
    this.messages.unshift(normalized);
    return normalized;
  }

  private mergeBriefMessage(
    existing: RetentionMessage | undefined,
    incoming: {
      id: string;
      customerId: string;
      customerName: string;
      companyName?: string;
      customerEmail: string;
      customerPhone?: string;
      channel: 'whatsapp' | 'email';
      subject?: string;
      content: string;
      contentSource?: 'generated' | 'user_edited';
      reason: string;
      status: RetentionMessage['status'];
      createdAt: string;
      mrrProtected: number;
    }
  ): RetentionMessage {
    if (!existing) {
      const created: RetentionMessage = {
        id: incoming.id,
        workspaceId: this.workspaceId || undefined,
        customerId: incoming.customerId,
        customerName: incoming.customerName,
        companyName: incoming.companyName,
        customerEmail: incoming.customerEmail,
        customerPhone: incoming.customerPhone,
        channel: incoming.channel,
        subject: incoming.subject,
        content: incoming.content,
        contentSource: incoming.contentSource || 'generated',
        isUserEdited: incoming.contentSource === 'user_edited',
        reason: incoming.reason,
        status: normalizeMessageStatus(incoming.status),
        createdAt: incoming.createdAt,
        mrrProtected: incoming.mrrProtected,
        deliveryStatus: 'not_connected'
      };
      this.messages.unshift(created);
      return created;
    }

    const preserveExistingText = shouldPreserveExistingDraftContent(existing);
    const serverEdited = incoming.contentSource === 'user_edited';
    const existingPrec = getMessageStatusPrecedence(existing.status);
    const incomingPrec = getMessageStatusPrecedence(incoming.status);
    const nextStatus =
      serverEdited || incomingPrec > existingPrec
        ? normalizeMessageStatus(incoming.status)
        : existing.status;

    const merged: RetentionMessage = {
      ...existing,
      id: existing.id || incoming.id,
      workspaceId: existing.workspaceId || this.workspaceId || undefined,
      customerName: incoming.customerName || existing.customerName,
      companyName: incoming.companyName || existing.companyName,
      customerEmail: incoming.customerEmail || existing.customerEmail,
      customerPhone: incoming.customerPhone || existing.customerPhone,
      subject: serverEdited
        ? (incoming.subject ?? existing.subject)
        : preserveExistingText
        ? existing.subject
        : (incoming.subject ?? existing.subject),
      content: serverEdited
        ? incoming.content
        : preserveExistingText
        ? existing.content
        : incoming.content,
      contentSource: serverEdited
        ? 'user_edited'
        : preserveExistingText
        ? (existing.contentSource || 'user_edited')
        : (incoming.contentSource || existing.contentSource || 'generated'),
      isUserEdited: serverEdited || Boolean(existing.isUserEdited),
      reason: existing.reason || incoming.reason,
      status: nextStatus,
      mrrProtected: incoming.mrrProtected ?? existing.mrrProtected
    };

    const idx = this.messages.findIndex((m) => m.id === existing.id);
    if (idx >= 0) {
      this.messages[idx] = merged;
    }
    return merged;
  }

  public async hydrateMessagesFromServer(): Promise<RetentionMessage[]> {
    const expectedWorkspace = this.workspaceId;
    if (!expectedWorkspace) return [];
    try {
      const res = await apiService.fetchRetentionMessages();
      if (this.workspaceId !== expectedWorkspace) return this.getMessages();
      if (res?.success && Array.isArray(res.messages)) {
        res.messages.forEach((serverMsg) => {
          if (serverMsg.workspaceId && serverMsg.workspaceId !== expectedWorkspace) return;
          this.upsertServerMessage(serverMsg);
        });
        this.saveMessages();
        this.messages.forEach((m) => this.syncTop5DraftStatus(m.customerId));
        this.notify();
      }
    } catch {
      // Keep last known server-confirmed state without fabricating changes
    }
    return this.getMessages();
  }

  private applyServerBrief(brief: WeeklyAttentionBrief): void {
    if (this.workspaceId && brief.workspaceId && brief.workspaceId !== this.workspaceId) {
      this.briefError = 'Ignored weekly brief belonging to another workspace.';
      this.briefLoading = false;
      this.notify();
      return;
    }
    const ws = this.workspaceId || brief.workspaceId || 'ws-default';
    const normalizedTop5 = Array.isArray(brief.top5) ? brief.top5.slice(0, WEEKLY_TOP_LIMIT) : [];
    const mergedTop5 = normalizedTop5.map((item) => {
      const cust = item.customer;
      const waId = item.whatsappMessageId || buildCanonicalMessageId(ws, cust.id, 'whatsapp');
      const emId = item.emailMessageId || buildCanonicalMessageId(ws, cust.id, 'email');

      const existingWa =
        this.messages.find((m) => m.id === waId) ||
        this.messages.find((m) => m.customerId === cust.id && m.channel === 'whatsapp');
      const existingEm =
        this.messages.find((m) => m.id === emId) ||
        this.messages.find((m) => m.customerId === cust.id && m.channel === 'email');

      const waMsg = this.mergeBriefMessage(existingWa, {
        id: waId,
        customerId: cust.id,
        customerName: cust.name || cust.company_name || 'Customer',
        companyName: cust.company_name,
        customerEmail: cust.email,
        customerPhone: (cust as any).phone || (cust as any).customerPhone || '',
        channel: 'whatsapp',
        content: item.whatsappDraft,
        contentSource: item.whatsappContentSource,
        reason: item.whyAtRisk,
        status: normalizeMessageStatus(item.whatsappDraftStatus),
        createdAt: brief.generatedAt || new Date().toISOString(),
        mrrProtected: item.revenueAtRisk
      });

      const emMsg = this.mergeBriefMessage(existingEm, {
        id: emId,
        customerId: cust.id,
        customerName: cust.name || cust.company_name || 'Customer',
        companyName: cust.company_name,
        customerEmail: cust.email,
        channel: 'email',
        subject: item.emailSubject,
        content: item.emailDraft,
        contentSource: item.emailContentSource,
        reason: item.whyAtRisk,
        status: normalizeMessageStatus(item.emailDraftStatus),
        createdAt: brief.generatedAt || new Date().toISOString(),
        mrrProtected: item.revenueAtRisk
      });

      const waStatus = normalizeMessageStatus(waMsg.status);
      const emStatus = normalizeMessageStatus(emMsg.status);
      return {
        ...item,
        whatsappMessageId: waMsg.id,
        whatsappDraft: waMsg.content,
        whatsappContentSource: waMsg.isUserEdited ? 'user_edited' : (waMsg.contentSource || 'generated'),
        whatsappDraftStatus: waStatus,
        emailMessageId: emMsg.id,
        emailSubject: emMsg.subject ?? item.emailSubject,
        emailDraft: emMsg.content,
        emailContentSource: emMsg.isUserEdited ? 'user_edited' : (emMsg.contentSource || 'generated'),
        emailDraftStatus: emStatus,
        messageStatus: computeAggregateDraftStatus(waStatus, emStatus)
      };
    });

    this.latestBrief = { ...brief, top5: mergedTop5 };
    this.latestTop5 = mergedTop5;
    if (brief.generatedAt) {
      this.lastScanAt = brief.generatedAt;
      const scanKey = this.getScopedKey(STORAGE_KEY_LAST_SCAN);
      if (typeof window !== 'undefined' && scanKey) {
        localStorage.setItem(scanKey, brief.generatedAt);
      }
    }
    this.saveMessages();
    this.saveLatestTop5();
    this.saveLatestBrief();
    this.messages.forEach((m) => this.syncTop5DraftStatus(m.customerId));
    this.notify();
  }

  public async hydrateWeeklyBriefFromServer(): Promise<WeeklyAttentionBrief | null> {
    const expectedWorkspace = this.workspaceId;
    if (!expectedWorkspace) return null;
    const requestSeq = ++this.briefRequestSeq;
    this.briefLoading = true;
    this.briefError = null;
    this.notify();
    try {
      const res = await apiService.fetchWeeklyBrief(this.settings.messageTone);
      if (
        !isBriefResponseAllowed({
          requestSeq,
          latestSeq: this.briefRequestSeq,
          expectedWorkspaceId: expectedWorkspace,
          activeWorkspaceId: this.workspaceId,
          responseWorkspaceId: res?.brief?.workspaceId || null
        })
      ) {
        if (requestSeq === this.briefRequestSeq && expectedWorkspace === this.workspaceId && res?.brief?.workspaceId && res.brief.workspaceId !== this.workspaceId) {
          this.briefLoading = false;
          this.briefError = 'Received a weekly brief for a different workspace; response ignored.';
          this.notify();
        }
        return this.getLatestBrief();
      }
      if (res?.success && res.brief) {
        this.briefLoading = false;
        this.briefError = null;
        this.applyServerBrief(res.brief);
        await this.hydrateMessagesFromServer();
        return this.getLatestBrief();
      }
      this.briefLoading = false;
      this.briefError = (res as any)?.error || 'Could not load weekly attention brief from server.';
      this.notify();
      return this.getLatestBrief();
    } catch (err: any) {
      if (requestSeq !== this.briefRequestSeq || this.workspaceId !== expectedWorkspace) {
        return this.getLatestBrief();
      }
      this.briefLoading = false;
      this.briefError = err?.message || 'Failed to load weekly attention brief from server.';
      this.notify();
      return this.getLatestBrief();
    }
  }

  public getNextScanAt(): string {
    const now = new Date();
    const [hours, minutes] = this.settings.scanTime.split(':').map(Number);
    const next = new Date();
    next.setHours(hours || 9, minutes || 0, 0, 0);
    if (next.getTime() <= now.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    return next.toISOString();
  }

  public getSettings(): AiEmployeeSettings {
    return { ...this.settings };
  }

  public async updateSettings(newSettings: Partial<AiEmployeeSettings>): Promise<AiEmployeeSettings> {
    this.settings = { ...this.settings, ...newSettings };
    this.saveSettings();
    this.notify();
    return this.settings;
  }

  public getMessages(filterStatus?: string, filterChannel?: string): RetentionMessage[] {
    let result = [...this.messages];
    if (filterStatus && filterStatus !== 'all') {
      result = result.filter(m => m.status === filterStatus);
    }
    if (filterChannel && filterChannel !== 'all') {
      result = result.filter(m => m.channel === filterChannel);
    }
    return result;
  }

  public getReports(): DailyRetentionBrief[] {
    return [...this.reports];
  }

  /**
   * Run the AI Employee Scan workflow:
   * 1. Check for duplicate scan in progress
   * 2. Validate customer data
   * 3. Calculates priority scores (Risk 50%, Revenue 25%, Engagement 15%, Support 10%)
   * 4. Selects Top 5
   * 5. Prepares WhatsApp + Email messages in "ready" (Ready for Review) status
   * 6. Builds the Morning Retention Brief
   */
  public async runScan(
    customers: Customer[],
    ownerEmail?: string,
    planTier?: string,
    planEdition?: string,
    senderName?: string
  ): Promise<{
    top5: Top5CustomerPriority[];
    messages: RetentionMessage[];
    report: DailyRetentionBrief;
  }> {
    // Prevent duplicate concurrent scans (Section 3)
    if (this.status === 'WORKING') {
      throw new Error('Scan in progress... Please wait for the current analysis to finish.');
    }

    if (!Array.isArray(customers) || customers.length === 0) {
      this.status = 'READY';
      this.notify();
      throw new Error('Import customers to run your first retention scan.');
    }

    this.status = 'WORKING';
    this.lastErrorMessage = null;
    this.notify();

    // Responsive delay to execute the pipeline
    await new Promise(r => setTimeout(r, 600));

    const scanWorkspace = this.workspaceId;
    const scanRequestSeq = ++this.briefRequestSeq;
    this.briefLoading = true;
    this.briefError = null;
    this.notify();

    try {
      // 1. Weekly Attention Engine strictly caps Top 5 at WEEKLY_TOP_LIMIT (5)
      let serverBrief: WeeklyAttentionBrief | null = null;
      let serverBriefError: string | null = null;
      try {
        const briefRes = await apiService.generateWeeklyBrief({
          tone: this.settings.messageTone,
          senderName
        });
        if (briefRes?.success && briefRes.brief) {
          if (
            isBriefResponseAllowed({
              requestSeq: scanRequestSeq,
              latestSeq: this.briefRequestSeq,
              expectedWorkspaceId: scanWorkspace,
              activeWorkspaceId: this.workspaceId,
              responseWorkspaceId: briefRes.brief.workspaceId || null
            })
          ) {
            serverBrief = briefRes.brief;
          } else {
            // A newer request or workspace switch occurred while this scan ran; do not overwrite newer state
            throw new Error('Weekly brief refresh superseded by a newer update.');
          }
        } else {
          serverBriefError = (briefRes as any)?.error || 'Failed to generate server weekly brief.';
        }
      } catch (briefErr: any) {
        if (briefErr?.message === 'Weekly brief refresh superseded by a newer update.') {
          throw briefErr;
        }
        serverBriefError = briefErr?.message || 'Could not reach server to persist weekly brief.';
      }

      if (scanRequestSeq !== this.briefRequestSeq || this.workspaceId !== scanWorkspace) {
        throw new Error('Weekly brief refresh superseded by a newer update.');
      }

      if (!serverBrief) {
        this.briefLoading = false;
        this.briefError = serverBriefError || 'Failed to generate weekly attention brief on server.';
        this.status = 'ERROR';
        this.lastErrorMessage = this.briefError;
        this.notify();
        throw new Error(this.briefError);
      }

      this.briefLoading = false;
      this.briefError = null;

      // 2. Apply server brief using canonical IDs and preserving edited/rejected/approved drafts
      const now = serverBrief.generatedAt || new Date().toISOString();
      this.applyServerBrief(serverBrief);
      await this.hydrateMessagesFromServer();
      const top5 = this.latestTop5.slice(0, WEEKLY_TOP_LIMIT);

      // 4. Calculate brief metrics strictly from actual data (Requirement 8)
      const atRiskList = customers.filter(c => (c.risk_score ?? c.riskScore ?? 0) >= (this.settings.minimumRisk || CHURN_RISK_THRESHOLDS.AT_RISK_MIN));
      const revenueAtRisk = atRiskList.reduce((acc, c) => acc + (c.mrr || 0), 0);
      const readyCount = this.messages.filter(m => m.status === 'ready').length;
      const queuedCount = this.messages.filter(m => m.status === 'queued').length;
      const sentCount = this.messages.filter(m => m.status === 'sent').length;
      const failedCount = this.messages.filter(m => m.status === 'failed').length;
      const recoveredCount = customers.filter(c => c.status === 'saved' || c.outcomeStatus === 'recovered').length;

      const report: DailyRetentionBrief = {
        id: `brief-${Date.now()}`,
        date: now,
        status: 'COMPLETED',
        customersAnalyzed: customers.length,
        customersAtRisk: atRiskList.length,
        revenueAtRisk,
        top5,
        messagesReady: readyCount,
        messagesAwaitingApproval: readyCount,
        messagesQueued: queuedCount,
        messagesSent: sentCount,
        messagesFailed: failedCount,
        customersRecovered: recoveredCount,
        ownerNotified: false,
        ownerNotificationEmail: ownerEmail || this.settings.ownerNotificationEmail || '',
        ownerNotificationStatus: 'pending_credentials',
        createdAt: now
      };

      // Add report to history (max 15)
      this.reports = [report, ...this.reports.slice(0, 14)];
      this.saveReports();

      this.lastScanAt = now;
      if (typeof window !== 'undefined') {
        localStorage.setItem(this.getScopedKey(STORAGE_KEY_LAST_SCAN), now);
      }

      this.status = 'COMPLETED';
      this.lastErrorMessage = null;
      this.notify();

      // Automatically attempt owner brief notification without blocking UI
      if (report.ownerNotificationEmail) {
        this.sendOwnerBrief(report.ownerNotificationEmail).catch(() => {});
      }

      return { top5, messages: this.messages, report };
    } catch (err: any) {
      console.error('[AI Employee Error] Scan failed:', err);
      this.status = 'ERROR';
      this.lastErrorMessage = err?.message || 'AI retention scan could not be completed.';
      this.notify();
      throw err;
    }
  }

  /**
   * Approves a retention message draft:
   * 1. Marks status APPROVED (with approvedAt timestamp).
   * 2. Automatically enqueues into backend sending queue (Requirement 3 & 7).
   * 3. Backend queue automatically calls WhatsApp/Resend provider.
   *    If configured: transitions to SENT (or FAILED).
   *    If NOT configured: stays in QUEUED state with note (never faking sent).
   */
  public async approveMessage(messageId: string, approverEmail: string = 'Authorized Team Member'): Promise<RetentionMessage> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');

    const msg = this.messages[idx];

    // Persist explicit human approval server-side BEFORE marking approved or enqueueing
    const approvalRes = await apiService.approveRetentionMessageOnServer(msg.id, {
      channel: msg.channel,
      customerId: msg.customerId,
      recipientPhone: msg.customerPhone,
      recipientEmail: msg.customerEmail,
      subject: msg.subject,
      content: msg.content
    });
    if (!approvalRes?.success) {
      throw new Error(approvalRes?.error || 'Server rejected message approval. Only workspace owners or admins can approve messages.');
    }

    const now = approvalRes.approval?.approvedAt || new Date().toISOString();
    this.messages[idx].status = 'approved';
    this.messages[idx].approvedAt = now;
    this.messages[idx].approvedBy = approvalRes.approval?.approvedByEmail || approverEmail;
    this.messages[idx].revokedAt = undefined;
    this.messages[idx].revokedBy = undefined;
    this.messages[idx].rejectedAt = undefined;
    this.messages[idx].rejectedBy = undefined;
    this.messages[idx].failureReason = undefined;
    this.messages[idx].recipientConsentVerified = true;
    this.saveMessages();
    this.syncTop5DraftStatus(this.messages[idx].customerId);
    this.notify();

    // Enqueue message into reliable backend sending queue
    try {
      const enqueueRes = await apiService.enqueueRetentionMessages([{
        messageId: this.messages[idx].id,
        channel: this.messages[idx].channel,
        customerId: this.messages[idx].customerId,
        customerName: this.messages[idx].customerName,
        recipientPhone: this.messages[idx].customerPhone,
        recipientEmail: this.messages[idx].customerEmail,
        subject: this.messages[idx].subject,
        content: this.messages[idx].content
      }]);

      if (!enqueueRes?.success) {
        this.messages[idx].failureReason = enqueueRes?.error || 'Approved on server, but failed to enqueue into sending queue.';
        this.saveMessages();
        this.syncTop5DraftStatus(this.messages[idx].customerId);
        this.notify();
        return this.messages[idx];
      }

      if (enqueueRes.items && enqueueRes.items.length > 0) {
        const item = enqueueRes.items[0];
        if (item.status === 'SENT') {
          this.messages[idx].status = 'sent';
          this.messages[idx].sentAt = item.sentAt || now;
          this.messages[idx].providerMessageId = item.providerMessageId;
          this.messages[idx].failureReason = undefined;
        } else if (item.status === 'FAILED') {
          this.messages[idx].status = 'failed';
          this.messages[idx].failedAt = item.failedAt || now;
          this.messages[idx].failureReason = item.error;
        } else if (item.status === 'SENDING') {
          this.messages[idx].status = 'sending';
          this.messages[idx].failureReason = undefined;
        } else if (item.status === 'QUEUED') {
          this.messages[idx].status = 'queued';
          this.messages[idx].queuedAt = item.queuedAt || now;
          this.messages[idx].failureReason = item.error;
        }
        this.saveMessages();
        this.syncTop5DraftStatus(this.messages[idx].customerId);
        this.notify();
      }
    } catch (err: any) {
      this.messages[idx].failureReason = err?.message || 'Approved on server, but enqueue request failed.';
      this.saveMessages();
      this.syncTop5DraftStatus(this.messages[idx].customerId);
      this.notify();
    }

    return this.messages[idx];
  }

  public async revokeApproval(messageId: string): Promise<RetentionMessage> {
    const idx = this.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');

    const res = await apiService.revokeRetentionMessageApprovalOnServer(messageId);
    if (!res?.success) {
      const err: any = new Error(res?.error || 'Server rejected approval revocation.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    const msg = this.messages[idx];
    msg.status = 'ready';
    msg.approvedAt = undefined;
    msg.approvedBy = undefined;
    msg.queuedAt = undefined;
    msg.revokedAt = res.approval?.revokedAt || new Date().toISOString();
    msg.revokedBy = res.approval?.revokedByEmail || undefined;
    msg.failureReason = 'Approval revoked. Re-approval required before sending.';
    this.saveMessages();
    this.syncTop5DraftStatus(msg.customerId);
    this.notify();
    return msg;
  }

  public async createDraftAndApprove(
    customer: Customer,
    channel: 'whatsapp' | 'email',
    content: string,
    approverEmail: string = 'Authorized Team Member',
    subject?: string
  ): Promise<RetentionMessage> {
    const ws = this.workspaceId || 'ws-default';
    const canonicalId = buildCanonicalMessageId(ws, customer.id, channel);
    const existing = this.messages.find(
      (m) => m.id === canonicalId || (m.customerId === customer.id && m.channel === channel)
    );
    const resolvedSubject =
      channel === 'email'
        ? (subject || existing?.subject || `Quick check-in from ${customer.plan && customer.plan !== 'Unassigned' ? customer.plan : 'Customer'} Success`)
        : undefined;

    if (existing) {
      if (existing.content !== content || (resolvedSubject !== undefined && existing.subject !== resolvedSubject)) {
        await this.editMessage(existing.id, content, resolvedSubject);
      }
      return this.approveMessage(existing.id, approverEmail);
    }

    // Persist draft content server-side first via canonical ID before approval
    const editRes = await apiService.editRetentionMessageOnServer(canonicalId, {
      content,
      subject: resolvedSubject,
      channel,
      customerId: customer.id,
      customerName: customer.name || customer.company_name || 'Customer',
      customerEmail: customer.email,
      customerPhone: customer.phone,
      reason: customer.recommendedAction || `Churn risk score ${customer.riskScore}/100`
    });
    if (!editRes?.success || !editRes.message) {
      throw new Error(editRes?.error || 'Failed to persist draft on server.');
    }
    this.upsertServerMessage(editRes.message);
    this.saveMessages();
    this.notify();
    return this.approveMessage(editRes.message.id, approverEmail);
  }

  /**
   * Approves all ready message drafts in batch and enqueues them into sending queue.
   */
  public async approveAll(channel?: 'whatsapp' | 'email', approverEmail: string = 'Authorized Team Member'): Promise<{ approvedCount: number }> {
    const readyMessages = this.messages.filter(m => m.status === 'ready' && (!channel || m.channel === channel));
    if (readyMessages.length === 0) return { approvedCount: 0 };

    const approvedMessages: RetentionMessage[] = [];
    const now = new Date().toISOString();
    let lastError = '';

    // Persist approval server-side for each ready message before changing local state or enqueueing
    for (const m of readyMessages) {
      try {
        const approvalRes = await apiService.approveRetentionMessageOnServer(m.id, {
          channel: m.channel,
          customerId: m.customerId,
          recipientPhone: m.customerPhone,
          recipientEmail: m.customerEmail,
          subject: m.subject,
          content: m.content
        });
        if (approvalRes?.success) {
          m.status = 'approved';
          m.approvedAt = approvalRes.approval?.approvedAt || now;
          m.approvedBy = approvalRes.approval?.approvedByEmail || approverEmail;
          m.recipientConsentVerified = true;
          approvedMessages.push(m);
        } else {
          lastError = approvalRes?.error || 'Server rejected message approval.';
        }
      } catch (err: any) {
        lastError = err?.message || 'Failed to record server-side approval.';
      }
    }

    if (approvedMessages.length === 0) {
      throw new Error(lastError || 'No messages could be approved on the server.');
    }

    this.saveMessages();
    this.notify();

    // Enqueue only messages whose approval was persisted server-side
    try {
      const enqueueRes = await apiService.enqueueRetentionMessages(approvedMessages.map(m => ({
        messageId: m.id,
        channel: m.channel,
        customerId: m.customerId,
        customerName: m.customerName,
        recipientPhone: m.customerPhone,
        recipientEmail: m.customerEmail,
        subject: m.subject,
        content: m.content
      })));

      if (enqueueRes.items) {
        enqueueRes.items.forEach(item => {
          const m = this.messages.find(msg => msg.id === item.messageId);
          if (m) {
            if (item.status === 'SENT') {
              m.status = 'sent';
              m.sentAt = item.sentAt || now;
              m.providerMessageId = item.providerMessageId;
              m.failureReason = undefined;
            } else if (item.status === 'FAILED') {
              m.status = 'failed';
              m.failedAt = item.failedAt || now;
              m.failureReason = item.error;
            } else if (item.status === 'QUEUED') {
              m.status = 'queued';
              m.queuedAt = item.queuedAt || now;
              m.failureReason = item.error;
            }
          }
        });
        this.saveMessages();
        this.notify();
      }
    } catch (err) {
      console.warn('[Batch enqueue error]:', err);
    }

    return { approvedCount: approvedMessages.length };
  }

  public async rejectMessage(messageId: string): Promise<RetentionMessage> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');
    const existing = this.messages[idx];

    const res = await apiService.rejectRetentionMessageOnServer(messageId, {
      channel: existing.channel,
      customerId: existing.customerId,
      customerName: existing.customerName,
      customerEmail: existing.customerEmail,
      customerPhone: existing.customerPhone,
      subject: existing.subject,
      content: existing.content,
      reason: existing.reason
    });
    if (!res?.success || !res.message) {
      const err: any = new Error(res?.error || 'Server rejected request to reject message.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    const updated = this.upsertServerMessage(res.message);
    this.saveMessages();
    this.syncTop5DraftStatus(updated.customerId);
    this.notify();
    return updated;
  }

  public async editMessage(messageId: string, newContent: string, newSubject?: string): Promise<RetentionMessage> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');
    const existing = this.messages[idx];

    const res = await apiService.editRetentionMessageOnServer(messageId, {
      content: newContent,
      subject: newSubject !== undefined ? newSubject : existing.subject,
      channel: existing.channel,
      customerId: existing.customerId,
      customerName: existing.customerName,
      customerEmail: existing.customerEmail,
      customerPhone: existing.customerPhone,
      reason: existing.reason,
      purpose: existing.purpose
    });
    if (!res?.success || !res.message) {
      const err: any = new Error(res?.error || 'Failed to save message edit on server.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    const updated = this.upsertServerMessage(res.message);
    this.saveMessages();

    // Update in latestTop5 to match server-confirmed content and status
    const topIdx = this.latestTop5.findIndex(t => t.customer.id === updated.customerId);
    if (topIdx >= 0) {
      if (updated.channel === 'whatsapp') {
        this.latestTop5[topIdx].whatsappDraft = updated.content;
        this.latestTop5[topIdx].whatsappContentSource = 'user_edited';
        this.latestTop5[topIdx].whatsappDraftStatus = updated.status;
      } else {
        this.latestTop5[topIdx].emailDraft = updated.content;
        this.latestTop5[topIdx].emailContentSource = 'user_edited';
        this.latestTop5[topIdx].emailDraftStatus = updated.status;
        if (updated.subject !== undefined) this.latestTop5[topIdx].emailSubject = updated.subject;
      }
      this.saveLatestTop5();
    }

    this.syncTop5DraftStatus(updated.customerId);
    this.notify();
    return updated;
  }

  public async regenerateMessage(
    messageId: string,
    _customer: Customer,
    options?: { overwriteEdited?: boolean }
  ): Promise<RetentionMessage> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');

    const res = await apiService.regenerateRetentionMessageOnServer(messageId, {
      overwriteEdited: Boolean(options?.overwriteEdited),
      tone: this.settings.messageTone === 'Direct' ? 'Empathetic' : 'Direct'
    });
    if (!res?.success || !res.message) {
      const err: any = new Error(res?.error || 'Failed to regenerate message on server.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    const updated = this.upsertServerMessage(res.message);
    this.saveMessages();

    // Update in latestTop5 from server-confirmed message
    const topIdx = this.latestTop5.findIndex(t => t.customer.id === updated.customerId);
    if (topIdx >= 0) {
      if (updated.channel === 'whatsapp') {
        this.latestTop5[topIdx].whatsappDraft = updated.content;
        this.latestTop5[topIdx].whatsappContentSource = updated.contentSource || 'generated';
        this.latestTop5[topIdx].whatsappDraftStatus = updated.status;
      } else {
        this.latestTop5[topIdx].emailSubject = updated.subject || '';
        this.latestTop5[topIdx].emailDraft = updated.content;
        this.latestTop5[topIdx].emailContentSource = updated.contentSource || 'generated';
        this.latestTop5[topIdx].emailDraftStatus = updated.status;
      }
      this.saveLatestTop5();
    }

    this.syncTop5DraftStatus(updated.customerId);
    this.notify();
    return updated;
  }

  /**
   * Records that message was copied for manual dispatch (Sections 6 & 7)
   */
  public async markCopied(messageId: string): Promise<RetentionMessage> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');
    const msg = this.messages[idx];

    const res = await apiService.markRetentionMessageCopiedOnServer(messageId);
    if (!res?.success || !res.message) {
      const err: any = new Error(res?.error || 'Failed to record copy status on server.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    const updated = this.upsertServerMessage(res.message);
    this.saveMessages();
    this.syncTop5DraftStatus(updated.customerId);
    this.notify();
    return updated;
  }

  /**
   * Dispatches an approved retention message through real WhatsApp Business Cloud API or Resend Email API.
   * Strict status progression: READY -> APPROVED -> SENDING -> SENT (or FAILED).
   * Never fakes delivery.
   */
  public async sendMessage(messageId: string): Promise<{ success: boolean; message: RetentionMessage; deliveryStatus: string; error?: string }> {
    const idx = this.messages.findIndex(m => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');

    const msg = this.messages[idx];

    // 1. Require message approval before sending (Requirement 1 & 2)
    if (msg.status !== 'approved') {
      throw new Error('Message must be approved before sending. Please click Approve first.');
    }

    // 2. Set to SENDING state while provider call is in flight (Requirement 5)
    msg.status = 'sending';
    this.saveMessages();
    this.syncTop5DraftStatus(msg.customerId);
    this.notify();

    try {
      const sendRes = await apiService.sendRetentionMessage({
        messageId: msg.id,
        channel: msg.channel,
        recipientEmail: msg.customerEmail,
        recipientPhone: msg.customerPhone,
        subject: msg.subject,
        content: msg.content,
        customerId: msg.customerId,
        customerName: msg.customerName
      });

      if (sendRes.success && sendRes.status === 'SENT') {
        msg.status = 'sent';
        msg.sentAt = sendRes.sentAt || new Date().toISOString();
        msg.providerMessageId = sendRes.providerMessageId;
        msg.deliveryStatus = 'accepted'; // Accepted by provider; only marked 'delivered' when confirmed by webhook
        msg.failureReason = undefined;

        this.saveMessages();
        this.syncTop5DraftStatus(msg.customerId);
        this.notify();

        return {
          success: true,
          message: msg,
          deliveryStatus: 'accepted'
        };
      } else {
        // Restore prior status instead of fabricating FAILED when send was blocked by approval/config/revocation
        const code = (sendRes as any)?.code;
        const respStatus = (sendRes as any)?.status;
        if (
          respStatus === 'DELIVERY_UNKNOWN' ||
          code === 'DELIVERY_UNKNOWN' ||
          code === 'MESSAGE_DELIVERY_UNKNOWN' ||
          code === 'MESSAGE_SEND_INTERRUPTED'
        ) {
          msg.status = 'delivery_unknown';
          msg.deliveryStatus = 'unknown';
          msg.lastAttemptAt = new Date().toISOString();
        } else if (code === 'APPROVAL_REVOKED' || code === 'APPROVAL_REQUIRED' || code === 'APPROVAL_CONTENT_MISMATCH' || code === 'APPROVAL_EXPIRED') {
          msg.status = 'ready';
          msg.deliveryStatus = 'not_connected';
        } else if (respStatus === 'DUPLICATE_SUPPRESSED') {
          msg.status = (sendRes as any)?.providerMessageId ? 'sent' : 'approved';
          msg.deliveryStatus = msg.status === 'sent' ? 'accepted' : 'not_connected';
        } else if (code === 'NOT_CONFIGURED' || code === 'FORBIDDEN' || code === 'TRIAL_EXPIRED' || code === 'SUBSCRIPTION_INACTIVE') {
          msg.status = 'approved';
          msg.deliveryStatus = 'not_connected';
        } else {
          msg.status = 'failed';
          msg.failedAt = new Date().toISOString();
          msg.deliveryStatus = 'failed';
        }
        msg.failureReason = sendRes.error || 'Provider rejected message send';

        this.saveMessages();
        this.syncTop5DraftStatus(msg.customerId);
        this.notify();

        return {
          success: false,
          message: msg,
          deliveryStatus: msg.deliveryStatus || 'failed',
          error: msg.failureReason
        };
      }
    } catch (err: any) {
      // Transport dropped AFTER send request left the browser — delivery outcome is unknown!
      // Never silently revert to 'approved' where a second click could double-send.
      msg.status = 'delivery_unknown';
      msg.lastAttemptAt = new Date().toISOString();
      msg.failureReason =
        err?.message ||
        'Network error before server confirmation. Delivery status is unknown — reconcile before retrying.';
      msg.deliveryStatus = 'unknown';

      this.saveMessages();
      this.syncTop5DraftStatus(msg.customerId);
      this.notify();

      return {
        success: false,
        message: msg,
        deliveryStatus: 'unknown',
        error: msg.failureReason
      };
    }
  }

  public async recordGmailSent(
    messageId: string,
    gmailMessageId?: string,
    approverEmail?: string,
    options?: {
      outcome?: 'confirmed' | 'uncertain' | 'failed';
      gmailThreadId?: string;
      error?: string;
      lifecycleKey?: string;
    }
  ): Promise<RetentionMessage> {
    const idx = this.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('Message not found');
    const msg = this.messages[idx];
    const cleanGmailId = String(gmailMessageId || '').trim();
    const outcome: 'confirmed' | 'uncertain' | 'failed' =
      options?.outcome || (cleanGmailId ? 'confirmed' : 'uncertain');

    const res = await recordGmailSendOnServer(messageId, {
      outcome,
      gmailMessageId: cleanGmailId || undefined,
      gmailThreadId: options?.gmailThreadId,
      customerId: msg.customerId,
      customerName: msg.customerName,
      companyName: msg.companyName,
      customerEmail: msg.customerEmail,
      subject: msg.subject,
      content: msg.content,
      error: options?.error,
      purpose: msg.purpose,
      lifecycleKey: options?.lifecycleKey || msg.lifecycleKey,
      reason: msg.reason,
      mrrProtected: msg.mrrProtected
    });

    if (!res?.success) {
      const err: any = new Error(res?.error || 'Failed to persist Gmail send outcome on server.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }

    if (res.message) {
      const updated = this.upsertServerMessage(res.message);
      this.saveMessages();
      this.syncTop5DraftStatus(updated.customerId);
      this.notify();
      return updated;
    }

    // Fallback when server recorded an attempt without mutating a missing draft row
    const now = new Date().toISOString();
    if (outcome === 'confirmed' && cleanGmailId) {
      if (!msg.approvedAt) {
        msg.approvedAt = now;
        msg.approvedBy = approverEmail || 'Gmail Connected User';
      }
      msg.status = 'sent';
      msg.sentAt = now;
      msg.sentVia = 'gmail';
      msg.providerMessageId = `gmail:${cleanGmailId}`;
      msg.deliveryStatus = 'accepted';
      msg.failureReason = undefined;
    } else if (outcome === 'uncertain') {
      msg.status = 'delivery_unknown';
      msg.sentVia = 'gmail';
      msg.deliveryStatus = 'unknown';
      msg.lastAttemptAt = now;
      msg.failureReason = options?.error || 'Gmail send outcome is uncertain. Check your Sent folder before retrying.';
    } else {
      msg.failureReason = options?.error || 'Gmail rejected the send request.';
      msg.lastAttemptAt = now;
    }
    this.saveMessages();
    this.syncTop5DraftStatus(msg.customerId);
    this.notify();
    return msg;
  }

  public async reconcileMessage(
    messageId: string,
    payload: {
      decision: 'confirm_sent' | 'confirm_not_sent';
      providerMessageId?: string;
      note?: string;
    }
  ): Promise<{ message: RetentionMessage; requiresReapproval?: boolean }> {
    const res = await reconcileRetentionMessageOnServer(messageId, payload);
    if (!res?.success) {
      const err: any = new Error(res?.error || 'Failed to reconcile message delivery status.');
      err.code = res?.code;
      err.status = res?.status;
      throw err;
    }
    if (!res.message) {
      throw new Error('Server did not return the reconciled message.');
    }
    const updated = this.upsertServerMessage(res.message);
    this.saveMessages();
    this.syncTop5DraftStatus(updated.customerId);
    this.notify();
    return { message: updated, requiresReapproval: res.requiresReapproval };
  }

  public async sendOwnerBrief(email?: string): Promise<{ success: boolean; message: string; status: 'sent' | 'pending_credentials' | 'failed' }> {
    const targetEmail = email || this.settings.ownerNotificationEmail || 'owner@company.com';
    let briefStatus: 'sent' | 'pending_credentials' | 'failed' = 'pending_credentials';
    let briefMsg = `Daily Retention Brief prepared for ${targetEmail}. Email integration is not configured yet.`;

    try {
      const serverRes = await apiService.triggerDailyCronScan(targetEmail);
      if (serverRes && serverRes.brief) {
        briefStatus = serverRes.brief.ownerNotificationStatus || 'pending_credentials';
        briefMsg = serverRes.brief.ownerNotificationMessage || serverRes.message || briefMsg;
      }
    } catch {
      // Offline fallback
    }

    if (this.reports.length > 0) {
      this.reports[0].ownerNotificationEmail = targetEmail;
      this.reports[0].ownerNotified = briefStatus === 'sent';
      this.reports[0].ownerNotificationStatus = briefStatus;
      this.saveReports();
      this.notify();
    }

    return {
      success: briefStatus === 'sent',
      status: briefStatus,
      message: briefMsg
    };
  }

  private syncTop5DraftStatus(customerId: string): void {
    const topIdx = this.latestTop5.findIndex(t => t.customer.id === customerId);
    if (topIdx >= 0) {
      const wa = this.messages.find(m => m.customerId === customerId && m.channel === 'whatsapp');
      const em = this.messages.find(m => m.customerId === customerId && m.channel === 'email');

      const waStatus = normalizeMessageStatus(wa?.status);
      const emStatus = normalizeMessageStatus(em?.status);

      this.latestTop5[topIdx].whatsappDraftStatus = waStatus;
      this.latestTop5[topIdx].emailDraftStatus = emStatus;
      this.latestTop5[topIdx].messageStatus = computeAggregateDraftStatus(waStatus, emStatus);

      this.saveLatestTop5();
    }
  }

  /**
   * Synchronizes local message statuses with the backend outbound sending queue.
   */
  public async syncOutboundQueue(): Promise<void> {
    try {
      const res = await apiService.fetchQueueItems();
      if (res && res.items && Array.isArray(res.items)) {
        let changed = false;
        res.items.forEach((item: any) => {
          const m = this.messages.find(msg => msg.id === item.messageId);
          if (m) {
            const targetStatus = item.status.toLowerCase();
            if (m.status !== targetStatus && (targetStatus === 'sent' || targetStatus === 'failed' || targetStatus === 'queued' || targetStatus === 'sending')) {
              m.status = targetStatus as any;
              if (item.sentAt) m.sentAt = item.sentAt;
              if (item.failedAt) m.failedAt = item.failedAt;
              if (item.providerMessageId) m.providerMessageId = item.providerMessageId;
              if (item.error) m.failureReason = item.error;
              changed = true;
            }
          }
        });
        if (changed) {
          this.saveMessages();
          this.messages.forEach(m => this.syncTop5DraftStatus(m.customerId));
          this.notify();
        }
      }
    } catch {
      // offline fallback
    }
  }
}

export const aiEmployeeService = new AiEmployeeService();
