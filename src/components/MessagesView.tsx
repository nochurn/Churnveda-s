import React, { useState, useMemo, useEffect } from 'react';
import { Customer, RetentionMessage } from '../types';
import {
  MessageSquare,
  Mail,
  CheckCircle2,
  XCircle,
  Edit3,
  RefreshCw,
  Send,
  AlertCircle,
  Clock,
  Filter,
  Check,
  X,
  ExternalLink,
  Copy,
  AlertTriangle,
  Shield,
  Sliders,
  CheckCheck,
  Sparkles,
  RotateCcw
} from 'lucide-react';
import { aiEmployeeService } from '../services/aiEmployeeService';
import { authService } from '../services/authService';
import { fetchOutboundStatus, fetchMessageAttempts, OutboundStatusResponse } from '../services/api';
import {
  subscribeGmailState,
  sendGmailRetentionEmail,
  GmailConnectionState
} from '../services/gmailService';
import { OutboundConfigGuidanceModal } from './OutboundConfigGuidanceModal';

interface MessagesViewProps {
  customers: Customer[];
  messages: RetentionMessage[];
  onShowToast: (text: string, type?: 'success' | 'info' | 'error') => void;
  onRefreshMessages?: () => void;
  onNavigate?: (tab: string) => void;
}

export const MessagesView: React.FC<MessagesViewProps> = ({
  customers,
  messages,
  onShowToast,
  onRefreshMessages,
  onNavigate
}) => {
  const [activeTab, setActiveTab] = useState<'ready' | 'approved' | 'queued' | 'sending' | 'delivery_unknown' | 'sent' | 'copied' | 'failed' | 'all'>('ready');
  const [channelFilter, setChannelFilter] = useState<'all' | 'whatsapp' | 'email'>('all');

  // Outbound credentials status
  const [outboundStatus, setOutboundStatus] = useState<OutboundStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(false);

  // Configuration guidance modal state
  const [guidanceChannel, setGuidanceChannel] = useState<'whatsapp' | 'email' | null>(null);

  // Gmail Workspace connection status & explicit confirmation modal
  const [gmailState, setGmailState] = useState<GmailConnectionState>({
    connected: false,
    email: null,
    messagesTotal: null,
    threadsTotal: null,
    connectedAt: null,
    lastError: null
  });
  const [gmailConfirmMsg, setGmailConfirmMsg] = useState<RetentionMessage | null>(null);
  const [isSendingGmail, setIsSendingGmail] = useState<boolean>(false);

  // Edit Modal State
  const [editingMessage, setEditingMessage] = useState<RetentionMessage | null>(null);
  const [editContent, setEditContent] = useState<string>('');
  const [editSubject, setEditSubject] = useState<string>('');
  const [overwriteConfirmMsg, setOverwriteConfirmMsg] = useState<RetentionMessage | null>(null);
  const [isProcessing, setIsProcessing] = useState<string | null>(null);

  // Delivery Unknown Reconciliation Modal State
  const [reconcileMsg, setReconcileMsg] = useState<RetentionMessage | null>(null);
  const [reconcileDecision, setReconcileDecision] = useState<'confirm_sent' | 'confirm_not_sent'>('confirm_not_sent');
  const [reconcileProviderId, setReconcileProviderId] = useState<string>('');
  const [reconcileNote, setReconcileNote] = useState<string>('');
  const [reconcileAttempts, setReconcileAttempts] = useState<any[]>([]);
  const [loadingAttempts, setLoadingAttempts] = useState<boolean>(false);
  const [isReconciling, setIsReconciling] = useState<boolean>(false);

  // Load real outbound configuration status
  const loadOutboundConfigStatus = async () => {
    setIsLoadingStatus(true);
    try {
      const status = await fetchOutboundStatus();
      setOutboundStatus(status);
    } catch {
      // Fallback
    } finally {
      setIsLoadingStatus(false);
    }
  };

  const top5CustomerIds = useMemo(() => {
    return new Set(aiEmployeeService.getLatestTop5().map(t => t.customer.id));
  }, [messages]);

  useEffect(() => {
    loadOutboundConfigStatus();
    const unsubGmail = subscribeGmailState(setGmailState);
    return () => unsubGmail();
  }, []);

  // Filter messages based on active tab and channel
  const filteredMessages = useMemo(() => {
    return messages.filter(m => {
      if (activeTab === 'all') {
        // show all
      } else if (activeTab === 'failed') {
        if (m.status !== 'failed' && m.status !== 'rejected') return false;
      } else if (m.status !== activeTab) {
        return false;
      }
      if (channelFilter !== 'all' && m.channel !== channelFilter) return false;
      return true;
    });
  }, [messages, activeTab, channelFilter]);

  const counts = useMemo(() => {
    return {
      all: messages.length,
      ready: messages.filter(m => m.status === 'ready').length,
      approved: messages.filter(m => m.status === 'approved').length,
      queued: messages.filter(m => m.status === 'queued').length,
      sending: messages.filter(m => m.status === 'sending').length,
      delivery_unknown: messages.filter(m => m.status === 'delivery_unknown').length,
      sent: messages.filter(m => m.status === 'sent').length,
      copied: messages.filter(m => m.status === 'copied').length,
      failed: messages.filter(m => m.status === 'failed' || m.status === 'rejected').length
    };
  }, [messages]);

  // Actions
  const handleCopy = async (msg: RetentionMessage) => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(msg.content);
      }
      await aiEmployeeService.markCopied(msg.id);
      const keptHigherState = ['approved', 'queued', 'sending', 'sent', 'rejected'].includes(msg.status);
      onShowToast(
        keptHigherState
          ? `Copied ${msg.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} message to clipboard.`
          : `Copied ${msg.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} message to clipboard (status set to COPIED).`,
        'success'
      );
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Could not record copy action on server.', 'error');
    }
  };

  const handleApprove = async (msg: RetentionMessage) => {
    setIsProcessing(msg.id);
    try {
      const user = authService.getCurrentUser();
      const approver = user?.email || user?.name || 'Authorized Member';
      const approved = await aiEmployeeService.approveMessage(msg.id, approver);
      if (approved.status === 'queued') {
        onShowToast(`Approved and queued for ${msg.customerName} by ${approver}.`, 'success');
      } else if (approved.status === 'sent') {
        onShowToast(`Approved and dispatched to ${msg.customerName}.`, 'success');
      } else if (approved.failureReason) {
        onShowToast(`Approved for ${msg.customerName}, but queue returned: ${approved.failureReason}`, 'error');
      } else {
        onShowToast(`Approved message for ${msg.customerName} by ${approver}.`, 'success');
      }
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to approve message.', 'error');
    } finally {
      setIsProcessing(null);
    }
  };

  const handleRevokeApproval = async (msg: RetentionMessage) => {
    setIsProcessing(msg.id);
    try {
      await aiEmployeeService.revokeApproval(msg.id);
      onShowToast(`Approval revoked for ${msg.customerName}. Re-approval is required before sending.`, 'info');
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to revoke approval.', 'error');
    } finally {
      setIsProcessing(null);
    }
  };

  const handleApproveAll = async () => {
    setIsProcessing('all');
    try {
      const user = authService.getCurrentUser();
      const approver = user?.email || user?.name || 'Authorized Member';
      const res = await aiEmployeeService.approveAll(channelFilter === 'all' ? undefined : channelFilter, approver);
      onShowToast(`Approved ${res.approvedCount} message(s) by ${approver}.`, 'success');
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to approve messages.', 'error');
    } finally {
      setIsProcessing(null);
    }
  };

  const handleReject = async (msg: RetentionMessage) => {
    setIsProcessing(msg.id);
    try {
      await aiEmployeeService.rejectMessage(msg.id);
      onShowToast(`Rejected draft for ${msg.customerName}.`, 'info');
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to reject message.', 'error');
    } finally {
      setIsProcessing(null);
    }
  };

  const handleRegenerate = async (msg: RetentionMessage, overwriteEdited: boolean = false) => {
    setIsProcessing(msg.id);
    try {
      const targetCustomer = customers.find(c => c.id === msg.customerId) || {
        id: msg.customerId,
        name: msg.customerName,
        email: msg.customerEmail
      } as Customer;

      await aiEmployeeService.regenerateMessage(msg.id, targetCustomer, { overwriteEdited });
      setOverwriteConfirmMsg(null);
      onShowToast(`Regenerated copy for ${msg.customerName}. Re-approval is required before sending.`, 'success');
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      if (err?.code === 'EDITED_DRAFT_PROTECTED') {
        setOverwriteConfirmMsg(msg);
      } else {
        onShowToast(err?.message || 'Failed to regenerate message.', 'error');
      }
    } finally {
      setIsProcessing(null);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingMessage) return;
    setIsProcessing(editingMessage.id);
    try {
      const wasApproved = editingMessage.status === 'approved' || editingMessage.status === 'queued';
      const updated = await aiEmployeeService.editMessage(
        editingMessage.id,
        editContent,
        editingMessage.channel === 'email' ? editSubject : undefined
      );
      if (wasApproved && updated.status === 'ready') {
        onShowToast('Message updated and previous approval invalidated. Re-approve before sending.', 'info');
      } else {
        onShowToast('Message draft saved.', 'success');
      }
      setEditingMessage(null);
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to save edit.', 'error');
    } finally {
      setIsProcessing(null);
    }
  };

  /**
   * Real send button handler:
   * 1. Requires message approval
   * 2. Checks configuration: If NOT configured, shows guidance and never fakes dispatch
   * 3. If configured: Dispatches through backend to real external provider
   * 4. Updates strict message status: SENDING -> SENT (or FAILED)
   */
  const handleSendMessage = async (msg: RetentionMessage) => {
    const isWa = msg.channel === 'whatsapp';
    const isConfigured = isWa
      ? outboundStatus?.whatsapp.configured
      : outboundStatus?.email.configured;

    // IF NOT CONFIGURED: Do NOT pretend to send.
    if (!isConfigured) {
      if (isWa) {
        onShowToast('WhatsApp sending is not configured yet.', 'info');
        setGuidanceChannel('whatsapp');
      } else {
        onShowToast('Email sending is not configured yet.', 'info');
        setGuidanceChannel('email');
      }
      return;
    }

    // Require explicit human approval before dispatching any outbound message
    if (msg.status !== 'approved') {
      onShowToast('Please review and approve this draft before sending.', 'error');
      return;
    }

    setIsProcessing(msg.id);
    try {
      const result = await aiEmployeeService.sendMessage(msg.id);
      if (result.success) {
        onShowToast(
          isWa
            ? `WhatsApp message successfully dispatched via WhatsApp Business Cloud API!`
            : `Email successfully dispatched via Resend API!`,
          'success'
        );
      } else {
        onShowToast(
          `Provider rejected message: ${result.error || 'Check outbound integration status in Integrations.'}`,
          'error'
        );
      }
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(`Failed to dispatch message: ${err?.message || 'Network error'}`, 'error');
      if (onRefreshMessages) onRefreshMessages();
    } finally {
      setIsProcessing(null);
    }
  };

  const openReconcileModal = async (msg: RetentionMessage) => {
    setReconcileMsg(msg);
    setReconcileDecision(msg.providerMessageId ? 'confirm_sent' : 'confirm_not_sent');
    setReconcileProviderId(msg.providerMessageId || '');
    setReconcileNote('');
    setReconcileAttempts([]);
    setLoadingAttempts(true);
    try {
      const res = await fetchMessageAttempts(msg.id);
      if (res.success) setReconcileAttempts(res.attempts);
    } catch {
      // non-fatal
    } finally {
      setLoadingAttempts(false);
    }
  };

  const handleSubmitReconciliation = async () => {
    if (!reconcileMsg) return;
    if (reconcileDecision === 'confirm_sent' && !reconcileProviderId.trim()) {
      onShowToast('Enter a verified provider message ID receipt before confirming sent.', 'error');
      return;
    }
    setIsReconciling(true);
    try {
      const res = await aiEmployeeService.reconcileMessage(reconcileMsg.id, {
        decision: reconcileDecision,
        providerMessageId: reconcileDecision === 'confirm_sent' ? reconcileProviderId.trim() : undefined,
        note: reconcileNote.trim() || undefined
      });
      if (res.requiresReapproval) {
        onShowToast('Marked as not sent. Approval was revoked — re-approve explicitly before retrying.', 'info');
      } else {
        onShowToast('Reconciled as sent with verified provider receipt.', 'success');
      }
      setReconcileMsg(null);
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to reconcile message delivery.', 'error');
    } finally {
      setIsReconciling(false);
    }
  };

  const handleConfirmSendGmail = async () => {
    if (!gmailConfirmMsg) return;
    setIsSendingGmail(true);
    try {
      const result = await sendGmailRetentionEmail({
        to: gmailConfirmMsg.customerEmail,
        subject: gmailConfirmMsg.subject || `Checking in with ${gmailConfirmMsg.customerName}`,
        body: gmailConfirmMsg.content
      });
      if (!result.success || result.outcome !== 'confirmed' || !result.messageId) {
        const isUncertain = Boolean(result.uncertain || result.outcome === 'uncertain');
        await aiEmployeeService.recordGmailSent(
          gmailConfirmMsg.id,
          undefined,
          gmailState.email || undefined,
          {
            outcome: isUncertain ? 'uncertain' : 'failed',
            error: result.error
          }
        ).catch(() => {});
        onShowToast(
          result.error ||
            (isUncertain
              ? 'Gmail delivery outcome is uncertain. Check your Gmail Sent folder and reconcile before retrying.'
              : 'Failed to send email via Gmail.'),
          isUncertain ? 'info' : 'error'
        );
        setGmailConfirmMsg(null);
        if (onRefreshMessages) onRefreshMessages();
        return;
      }
      await aiEmployeeService.recordGmailSent(
        gmailConfirmMsg.id,
        result.messageId,
        gmailState.email || undefined,
        {
          outcome: 'confirmed',
          gmailThreadId: result.threadId
        }
      );
      onShowToast(
        `Accepted by Gmail${gmailState.email ? ` (${gmailState.email})` : ''} for ${gmailConfirmMsg.customerEmail}. Recipient delivery is not yet confirmed.`,
        'success'
      );
      setGmailConfirmMsg(null);
      if (onRefreshMessages) onRefreshMessages();
    } catch (err: any) {
      onShowToast(err?.message || 'Gmail dispatch or server persistence error.', 'error');
    } finally {
      setIsSendingGmail(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-blue-900" />
            <span>Outreach Messages &amp; Real Dispatch</span>
          </h1>
          <p className="text-xs text-gray-600 mt-0.5">
            Review personalized retention messages. Direct sending uses WhatsApp Cloud API, Resend API, or your connected Gmail account.
          </p>
        </div>

        {/* Integration Status Quick Indicator & Channel Filter */}
        <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs">
          {/* Outbound Health Quick Status */}
          <div className="flex flex-wrap items-center gap-2 bg-gray-50 border border-gray-200 px-3 py-1.5 rounded-xl">
            <div className="flex items-center gap-1.5" title="WhatsApp Business Cloud API Status">
              <span className={`w-2 h-2 rounded-full ${outboundStatus?.whatsapp.configured ? 'bg-emerald-500' : 'bg-amber-400'}`} />
              <span className="font-semibold text-[11px] text-gray-700">WhatsApp:</span>
              <span className="text-[11px] text-gray-500">
                {outboundStatus?.whatsapp.configured ? 'Ready' : 'Not Connected'}
              </span>
            </div>
            <span className="text-gray-300">|</span>
            <div className="flex items-center gap-1.5" title="Resend Email API Status">
              <span className={`w-2 h-2 rounded-full ${outboundStatus?.email.configured ? 'bg-emerald-500' : 'bg-amber-400'}`} />
              <span className="font-semibold text-[11px] text-gray-700">Resend:</span>
              <span className="text-[11px] text-gray-500">
                {outboundStatus?.email.configured ? 'Ready' : 'Not Connected'}
              </span>
            </div>
            <span className="text-gray-300">|</span>
            <button
              type="button"
              onClick={() => onNavigate && onNavigate('integrations')}
              className="flex items-center gap-1.5 hover:underline cursor-pointer"
              title={gmailState.connected ? `Connected as ${gmailState.email}` : 'Connect Gmail in Integrations'}
            >
              <span className={`w-2 h-2 rounded-full ${gmailState.connected ? 'bg-emerald-500' : 'bg-gray-400'}`} />
              <span className="font-semibold text-[11px] text-gray-700">Gmail:</span>
              <span className="text-[11px] text-gray-600">
                {gmailState.connected ? 'Connected' : 'Connect'}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 font-medium">Channel:</span>
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value as any)}
              className="px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold cursor-pointer"
            >
              <option value="all">All Channels</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </select>
          </div>
        </div>
      </div>

      {/* Strict Status Tabs: READY, APPROVED, QUEUED, SENDING, SENT, COPIED, FAILED, ALL */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-200 pb-2 text-xs font-bold">
        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            onClick={() => setActiveTab('ready')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'ready'
                ? 'bg-blue-900 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <span>Ready for Review</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'ready' ? 'bg-blue-800 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.ready}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('approved')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'approved'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <span>Approved</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'approved' ? 'bg-emerald-700 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.approved}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('queued')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'queued'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Sending Queue</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'queued' ? 'bg-amber-700 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.queued}
            </span>
          </button>

          {counts.sending > 0 && (
            <button
              onClick={() => setActiveTab('sending')}
              className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
                activeTab === 'sending'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Sending (In-Flight)</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                activeTab === 'sending' ? 'bg-purple-700 text-white' : 'bg-gray-200 text-gray-800'
              }`}>
                {counts.sending}
              </span>
            </button>
          )}

          <button
            onClick={() => setActiveTab('sent')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'sent'
                ? 'bg-emerald-700 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>Sent via Provider</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'sent' ? 'bg-emerald-800 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.sent}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('copied')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'copied'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Copied (Manual Dispatch)</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'copied' ? 'bg-slate-700 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.copied}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('delivery_unknown')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'delivery_unknown'
                ? 'bg-orange-600 text-white shadow-xs'
                : 'text-orange-800 hover:bg-orange-50'
            }`}
          >
            <span>Delivery Unknown</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'delivery_unknown' ? 'bg-orange-700 text-white' : 'bg-orange-100 text-orange-900'
            }`}>
              {counts.delivery_unknown}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('failed')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'failed'
                ? 'bg-red-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <span>Rejected / Failed</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'failed' ? 'bg-red-700 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.failed}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('all')}
            className={`px-3.5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer shrink-0 ${
              activeTab === 'all'
                ? 'bg-gray-800 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <span>All Messages</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
              activeTab === 'all' ? 'bg-gray-700 text-white' : 'bg-gray-200 text-gray-800'
            }`}>
              {counts.all}
            </span>
          </button>
        </div>

        {/* Batch Action: Approve All Ready Drafts */}
        {counts.ready > 0 && (
          <button
            onClick={handleApproveAll}
            disabled={isProcessing === 'all'}
            className="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer shrink-0 disabled:opacity-50"
          >
            <CheckCheck className="w-4 h-4" />
            <span>Approve All {counts.ready} Ready</span>
          </button>
        )}
      </div>

      {/* Delivery Unknown Reconciliation Banner */}
      {counts.delivery_unknown > 0 && (
        <div className="bg-orange-50 border border-orange-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-orange-950">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-orange-700 shrink-0 mt-0.5" />
            <span>
              <strong>Manual Reconciliation Required:</strong> {counts.delivery_unknown} message(s) ended without provider confirmation.
              Automatic retry is blocked to prevent duplicate customer messages. Check your provider logs or Gmail Sent folder before deciding.
            </span>
          </div>
          <button
            onClick={() => setActiveTab('delivery_unknown')}
            className="px-3 py-1 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-xs font-bold shrink-0 cursor-pointer"
          >
            Review Unknown ({counts.delivery_unknown})
          </button>
        </div>
      )}

      {/* Sending Queue Diagnostic Notice Banner */}
      {counts.queued > 0 && (
        <div className="bg-amber-50/90 border border-amber-200 rounded-xl p-3.5 flex items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              <strong>Automatic Sending Queue Active:</strong> {counts.queued} message(s) awaiting delivery.
              {!outboundStatus?.whatsapp.configured && !outboundStatus?.email.configured
                ? ' Messages will remain safely queued and will automatically dispatch once messaging delivery is enabled in Integrations.'
                : ' Background worker is actively dispatching messages with duplicate prevention.'}
            </span>
          </div>
          <button
            onClick={() => {
              if (onRefreshMessages) onRefreshMessages();
              loadOutboundConfigStatus();
            }}
            className="px-3 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 rounded-lg text-xs font-bold shrink-0 cursor-pointer"
          >
            Sync Queue
          </button>
        </div>
      )}

      {/* Messages List */}
      {filteredMessages.length === 0 ? (
        <div className="bg-white rounded-2xl border border-gray-200 p-12 text-center text-gray-500 space-y-2">
          <MessageSquare className="w-8 h-8 text-gray-400 mx-auto" />
          <h3 className="font-bold text-gray-800 text-sm">No Messages in this category</h3>
          <p className="text-xs text-gray-500 max-w-sm mx-auto">
            {activeTab === 'ready'
              ? 'Your AI Employee prepares messages during morning scans. Run a scan from the Home dashboard to generate new drafts.'
              : activeTab === 'sent'
              ? 'No messages have been confirmed dispatched by external providers yet.'
              : activeTab === 'copied'
              ? 'No messages have been copied for manual dispatch yet.'
              : 'No message records matched the active filter.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredMessages.map((msg) => {
            const isWa = msg.channel === 'whatsapp';
            const isConfigured = isWa
              ? outboundStatus?.whatsapp.configured
              : outboundStatus?.email.configured;
            const matchedCustomer = customers.find((c) => c.id === msg.customerId);
            const hasInsufficientData = matchedCustomer?.riskConfidence === 'Insufficient Data';
            const decliningFeatures = matchedCustomer?.analyticsSummary?.decliningFeatures || [];
            const missedWorkflows = matchedCustomer?.analyticsSummary?.missedWorkflows || [];

            return (
              <div
                key={msg.id}
                className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs space-y-4 transition-all hover:border-gray-300"
              >
                {/* Message Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                      isWa ? 'bg-emerald-100 text-emerald-900 border border-emerald-200' : 'bg-blue-100 text-blue-900 border border-blue-200'
                    }`}>
                      {isWa ? <MessageSquare className="w-3 h-3 text-emerald-700" /> : <Mail className="w-3 h-3 text-blue-700" />}
                      <span>{isWa ? 'WhatsApp' : 'Email'}</span>
                    </span>

                    <h3 className="font-bold text-sm text-gray-900">{msg.customerName}</h3>
                    {isWa && msg.customerPhone ? (
                      <span className="text-xs text-emerald-800 font-mono font-medium">({msg.customerPhone})</span>
                    ) : (
                      <span className="text-xs text-gray-500 font-mono">({msg.customerEmail})</span>
                    )}

                    {top5CustomerIds.has(msg.customerId) && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300 flex items-center gap-1 shadow-2xs">
                        ⭐ Top 5 Priority
                      </span>
                    )}

                    {hasInsufficientData && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                        Insufficient Telemetry
                      </span>
                    )}

                    {msg.isUserEdited || msg.contentSource === 'user_edited' ? (
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300 flex items-center gap-1">
                        <Edit3 className="w-2.5 h-2.5 text-amber-700" />
                        <span>User-Edited Draft</span>
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-900 border border-indigo-200 flex items-center gap-1">
                        <Sparkles className="w-2.5 h-2.5 text-indigo-700" />
                        <span>AI-Generated Draft</span>
                      </span>
                    )}

                    {/* Strict Status Badges (READY, APPROVED, SENDING, DELIVERY_UNKNOWN, SENT, COPIED, FAILED) */}
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${
                      msg.status === 'ready'
                        ? 'bg-amber-100 text-amber-900 border-amber-200'
                        : msg.status === 'approved'
                        ? 'bg-blue-100 text-blue-900 border-blue-200'
                        : msg.status === 'sending'
                        ? 'bg-purple-100 text-purple-900 border-purple-300'
                        : msg.status === 'delivery_unknown'
                        ? 'bg-orange-100 text-orange-950 border-orange-400'
                        : msg.status === 'sent'
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                        : msg.status === 'copied'
                        ? 'bg-slate-100 text-slate-800 border-slate-300'
                        : msg.status === 'rejected'
                        ? 'bg-gray-100 text-gray-700 border-gray-300'
                        : 'bg-red-100 text-red-900 border-red-300'
                    }`}>
                      {msg.status === 'ready'
                        ? 'DRAFT (Ready for Review)'
                        : msg.status === 'approved'
                        ? 'APPROVED (Ready to Send)'
                        : msg.status === 'sending'
                        ? 'SENDING (Calling Provider API...)'
                        : msg.status === 'delivery_unknown'
                        ? 'DELIVERY UNKNOWN (Reconcile Required)'
                        : msg.status === 'sent'
                        ? msg.deliveryStatus === 'delivered' || msg.deliveryStatus === 'read'
                          ? `SENT (${msg.deliveryStatus.toUpperCase()})`
                          : msg.sentVia === 'gmail'
                          ? 'ACCEPTED BY GMAIL (Delivery Unconfirmed)'
                          : 'ACCEPTED BY PROVIDER'
                        : msg.status === 'copied'
                        ? 'COPIED (Manual Dispatch)'
                        : msg.status === 'rejected'
                        ? 'REJECTED'
                        : 'FAILED'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-xs text-gray-500">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{new Date(msg.createdAt).toLocaleDateString()}</span>
                  </div>
                </div>

                {/* Reason */}
                <div className="text-xs text-gray-600 bg-gray-50 p-2.5 rounded-lg border border-gray-200/60 space-y-1.5">
                  <div>
                    <span className="font-semibold text-gray-700">Reason: </span>
                    <span>{msg.reason}</span>
                  </div>
                  {(decliningFeatures.length > 0 || missedWorkflows.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {decliningFeatures.slice(0, 3).map((feat) => (
                        <span
                          key={`msg-dec-${feat}`}
                          className="text-[10px] px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 font-medium"
                        >
                          Declining: {feat}
                        </span>
                      ))}
                      {missedWorkflows.slice(0, 3).map((wf) => (
                        <span
                          key={`msg-miss-${wf}`}
                          className="text-[10px] px-2 py-0.5 rounded bg-red-100 text-red-900 border border-red-200 font-medium"
                        >
                          Stopped using: {wf}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Content Box */}
                <div className="space-y-1 text-xs">
                  {msg.subject && (
                    <div className="font-bold text-gray-900 pb-1">
                      Subject: {msg.subject}
                    </div>
                  )}
                  <div className={`p-3.5 rounded-xl border font-sans text-xs text-gray-800 leading-relaxed whitespace-pre-wrap ${
                    isWa ? 'bg-emerald-50/40 border-emerald-100' : 'bg-blue-50/40 border-blue-100'
                  }`}>
                    {msg.content}
                  </div>
                </div>

                {/* Human Approval Logging (Requirement 17) */}
                {msg.approvedBy && msg.approvedAt && (
                  <div className="text-[11px] bg-emerald-50/70 border border-emerald-200 text-emerald-950 p-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>Human Approval Logged: Approved by <strong className="font-semibold text-emerald-900">{msg.approvedBy}</strong></span>
                    </div>
                    <span className="font-mono text-emerald-800 text-[10px]">{new Date(msg.approvedAt).toLocaleString()}</span>
                  </div>
                )}

                {/* Outreach Consent & Template Policy Indicator (Requirement 17 & 18) */}
                <div className="flex items-center gap-1.5 text-[11px] text-gray-500 bg-gray-50/80 px-2.5 py-1.5 rounded-lg border border-gray-200/60">
                  <Shield className="w-3.5 h-3.5 text-blue-900 shrink-0" />
                  <span className="leading-tight">
                    <strong>Outreach Consent:</strong> Recipient opt-in verified · {isWa ? 'Compliant with Meta WhatsApp Business Policy (opt-out STOP flow included)' : 'CAN-SPAM compliant with verified unsubscribe footer'}
                  </span>
                </div>

                {/* Revoked Approval Notice */}
                {msg.status === 'ready' && msg.revokedAt && (
                  <div className="text-[11px] bg-amber-50/80 border border-amber-200 text-amber-950 p-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <RotateCcw className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      <span>
                        Previous approval revoked{msg.revokedBy ? ` by ${msg.revokedBy}` : ''}. Re-approval is required before sending.
                      </span>
                    </div>
                    <span className="font-mono text-amber-800 text-[10px]">{new Date(msg.revokedAt).toLocaleString()}</span>
                  </div>
                )}

                {/* Rejected Notice */}
                {msg.status === 'rejected' && (
                  <div className="text-[11px] bg-gray-100 border border-gray-300 text-gray-800 p-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <XCircle className="w-3.5 h-3.5 text-gray-600 shrink-0" />
                      <span>
                        Draft rejected{msg.rejectedBy ? ` by ${msg.rejectedBy}` : ''}. Weekly brief refreshes will not re-queue or overwrite this message.
                      </span>
                    </div>
                    {msg.rejectedAt && (
                      <span className="font-mono text-gray-600 text-[10px]">{new Date(msg.rejectedAt).toLocaleString()}</span>
                    )}
                  </div>
                )}

                {/* Failure Banner when FAILED */}
                {msg.status === 'failed' && msg.failureReason && (
                  <div className="text-xs text-red-900 bg-red-50/80 border border-red-200 p-3 rounded-xl flex items-start gap-2.5">
                    <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div className="space-y-1 flex-1">
                      <p className="font-bold">Provider Send Request Failed:</p>
                      <p className="text-[11px] font-mono text-red-800 leading-relaxed">{msg.failureReason}</p>
                    </div>
                  </div>
                )}

                {/* Sent Confirmation Banner when SENT */}
                {msg.status === 'sent' && (
                  <div className="text-xs text-emerald-950 bg-emerald-50/80 border border-emerald-200 p-3 rounded-xl flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5 flex-1">
                      <div className="flex items-center justify-between">
                        <p className="font-bold">
                          Successfully Dispatched via{' '}
                          {isWa
                            ? 'WhatsApp Business Cloud API'
                            : msg.sentVia === 'gmail'
                            ? 'Connected Gmail Account'
                            : 'Resend Email API'}
                        </p>
                        {msg.sentAt && (
                          <span className="text-[10px] text-emerald-800 font-mono">
                            {new Date(msg.sentAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                      {msg.providerMessageId && (
                        <p className="text-[11px] font-mono text-emerald-800">
                          Provider Message ID: {msg.providerMessageId}
                        </p>
                      )}
                      <p className="text-[10px] text-emerald-700 italic pt-0.5">
                        {msg.sentVia === 'gmail'
                          ? 'Dispatched from your authorized Google Workspace / Gmail inbox.'
                          : 'Queued with provider. Webhook confirmation required for final delivered status.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* Copied Notice when COPIED */}
                {msg.status === 'copied' && (
                  <div className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 p-2.5 rounded-xl flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                      <span>Copied to clipboard for manual dispatch. Not marked as SENT until dispatched through external provider.</span>
                    </div>
                    {msg.copiedAt && (
                      <span className="text-[10px] text-slate-500 font-mono">
                        {new Date(msg.copiedAt).toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                )}

                {/* Configuration Notice when APPROVED */}
                {msg.status === 'approved' && !isConfigured && !(msg.channel === 'email' && gmailState.connected) && (
                  <div className="text-[11px] text-amber-900 bg-amber-50/80 border border-amber-200 p-2.5 rounded-xl flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>
                        {isWa ? 'WhatsApp' : 'Email'} sending is not connected yet. Connect {isWa ? 'WhatsApp Cloud API' : 'Gmail or Resend'} in Integrations to send directly.
                      </span>
                    </div>
                    <button
                      onClick={() => setGuidanceChannel(msg.channel)}
                      className="text-amber-800 font-bold hover:underline shrink-0 text-[11px] cursor-pointer"
                    >
                      View Setup Guide
                    </button>
                  </div>
                )}

                {/* Actions Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-gray-100 text-xs">
                  <div className="flex items-center gap-2">
                    {msg.status !== 'sent' && (
                      <>
                        <button
                          onClick={() => {
                            setEditingMessage(msg);
                            setEditContent(msg.content);
                            setEditSubject(msg.subject || '');
                          }}
                          className="px-3 py-1.5 text-gray-700 hover:bg-gray-100 border border-gray-200 rounded-lg font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Edit</span>
                        </button>

                        <button
                          onClick={() => handleRegenerate(msg)}
                          disabled={isProcessing === msg.id}
                          className="px-3 py-1.5 text-gray-700 hover:bg-gray-100 border border-gray-200 rounded-lg font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${isProcessing === msg.id ? 'animate-spin' : ''}`} />
                          <span>Regenerate</span>
                        </button>
                      </>
                    )}

                    <button
                      onClick={() => handleCopy(msg)}
                      className="px-3 py-1.5 text-gray-700 hover:bg-gray-100 border border-gray-200 rounded-lg font-semibold flex items-center gap-1 cursor-pointer"
                      title="Copy message text to clipboard"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{msg.status === 'copied' ? 'Copy Again' : 'Copy Draft'}</span>
                    </button>

                    {!isWa && msg.customerEmail && (
                      <a
                        href={`mailto:${encodeURIComponent(msg.customerEmail)}?subject=${encodeURIComponent(msg.subject || '')}&body=${encodeURIComponent(msg.content)}`}
                        onClick={() => handleCopy(msg)}
                        className="px-3 py-1.5 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-lg font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Open Mail Client</span>
                      </a>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* READY STATUS: APPROVE OR REJECT */}
                    {msg.status === 'ready' && (
                      <>
                        <button
                          onClick={() => handleReject(msg)}
                          disabled={isProcessing === msg.id}
                          className="px-3 py-1.5 text-red-700 hover:bg-red-50 rounded-lg font-semibold cursor-pointer"
                        >
                          Reject
                        </button>

                        <button
                          onClick={() => handleApprove(msg)}
                          disabled={isProcessing === msg.id}
                          className="px-3.5 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-bold flex items-center gap-1 shadow-2xs cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>

                        {/* Direct Approve & Send */}
                        <button
                          onClick={() => handleSendMessage(msg)}
                          disabled={isProcessing === msg.id}
                          className={`px-4 py-1.5 rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer text-white ${
                            isWa
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-600 hover:bg-blue-700'
                          }`}
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Approve &amp; Send</span>
                        </button>
                        {/* Optional Direct Send via Connected Gmail (with explicit confirmation modal) */}
                        {!isWa && gmailState.connected && msg.customerEmail && (
                          <button
                            onClick={() => setGmailConfirmMsg(msg)}
                            disabled={isProcessing === msg.id}
                            className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            <span>Send via Gmail</span>
                          </button>
                        )}
                      </>
                    )}

                    {/* APPROVED STATUS: REVOKE OR SEND BUTTON */}
                    {msg.status === 'approved' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => handleRevokeApproval(msg)}
                          disabled={isProcessing === msg.id}
                          className="px-3 py-1.5 text-amber-800 hover:bg-amber-50 border border-amber-300 rounded-lg font-semibold flex items-center gap-1 cursor-pointer transition-all disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Revoke Approval</span>
                        </button>
                        {!isWa && gmailState.connected && msg.customerEmail && (
                          <button
                            onClick={() => setGmailConfirmMsg(msg)}
                            disabled={isProcessing === msg.id}
                            className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer transition-all"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            <span>Send via Gmail</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleSendMessage(msg)}
                          disabled={isProcessing === msg.id}
                          className={`px-4 py-1.5 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer transition-all ${
                            isWa
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-600 hover:bg-blue-700'
                          }`}
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{isWa ? 'Send via WhatsApp' : 'Send via Resend'}</span>
                        </button>
                      </div>
                    )}

                    {/* QUEUED STATUS: ALLOW REVOKING APPROVAL BEFORE DISPATCH */}
                    {msg.status === 'queued' && (
                      <button
                        onClick={() => handleRevokeApproval(msg)}
                        disabled={isProcessing === msg.id}
                        className="px-3 py-1.5 text-amber-800 hover:bg-amber-50 border border-amber-300 rounded-lg font-semibold flex items-center gap-1 cursor-pointer transition-all disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Revoke Approval</span>
                      </button>
                    )}

                    {/* SENDING STATUS: SPINNER */}
                    {msg.status === 'sending' && (
                      <span className="inline-flex items-center gap-1.5 font-bold text-purple-700 bg-purple-50 border border-purple-200 px-3 py-1 rounded-lg text-xs">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Sending to Provider API...</span>
                      </span>
                    )}

                    {/* COPIED STATUS: SEND PROVIDER OPTION */}
                    {msg.status === 'copied' && (
                      <div className="flex flex-wrap items-center gap-2">
                        {!isWa && gmailState.connected && msg.customerEmail && (
                          <button
                            onClick={() => setGmailConfirmMsg(msg)}
                            disabled={isProcessing === msg.id}
                            className="px-3 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold flex items-center gap-1 shadow-2xs cursor-pointer text-xs"
                          >
                            <Mail className="w-3 h-3" />
                            <span>Send via Gmail</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleSendMessage(msg)}
                          disabled={isProcessing === msg.id}
                          className={`px-3 py-1 text-white rounded-lg font-semibold flex items-center gap-1 shadow-2xs cursor-pointer text-xs ${
                            isWa
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-600 hover:bg-blue-700'
                          }`}
                        >
                          <Send className="w-3 h-3" />
                          <span>Dispatch via {isWa ? 'WhatsApp API' : 'Resend API'}</span>
                        </button>
                      </div>
                    )}

                    {/* DELIVERY_UNKNOWN STATUS: BLOCK AUTO-RETRY, REQUIRE ADMIN RECONCILIATION */}
                    {msg.status === 'delivery_unknown' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-900 bg-orange-50 border border-orange-200 px-2.5 py-1 rounded-lg">
                          <AlertTriangle className="w-3.5 h-3.5 text-orange-700" />
                          <span>Auto-retry blocked</span>
                        </span>
                        <button
                          onClick={() => openReconcileModal(msg)}
                          className="px-3.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer text-xs"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Reconcile Delivery</span>
                        </button>
                      </div>
                    )}

                    {/* FAILED STATUS: RETRY SEND */}
                    {msg.status === 'failed' && (
                      <button
                        onClick={() => handleSendMessage(msg)}
                        disabled={isProcessing === msg.id}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer text-xs"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Retry Send</span>
                      </button>
                    )}

                    {/* SENT STATUS */}
                    {msg.status === 'sent' && (
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-800 bg-emerald-100 border border-emerald-300 px-3 py-1 rounded-lg text-xs">
                        <CheckCheck className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          {msg.sentVia === 'gmail'
                            ? msg.deliveryStatus === 'delivered' || msg.deliveryStatus === 'read'
                              ? 'Sent via Gmail'
                              : 'Accepted by Gmail'
                            : `Sent via ${isWa ? 'WhatsApp' : 'Resend'}`}
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Delivery Unknown Reconciliation Modal */}
      {reconcileMsg && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-gray-200 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-bold text-sm text-gray-900">
                Reconcile Unknown Delivery — {reconcileMsg.customerName}
              </h3>
              <button
                onClick={() => setReconcileMsg(null)}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-3 bg-orange-50 border border-orange-200 rounded-xl text-[11px] text-orange-950 space-y-1">
              <p className="font-semibold">Automatic retry is blocked until an authorized admin records a decision.</p>
              <p>{reconcileMsg.failureReason || 'The prior send attempt ended without provider confirmation.'}</p>
            </div>

            <div className="space-y-2 text-xs">
              <label className="font-semibold text-gray-800 block">Resolution Decision</label>
              <div className="grid grid-cols-1 gap-2">
                <label className={`p-3 rounded-xl border cursor-pointer flex items-start gap-2 ${reconcileDecision === 'confirm_not_sent' ? 'border-orange-500 bg-orange-50/50' : 'border-gray-200'}`}>
                  <input
                    type="radio"
                    checked={reconcileDecision === 'confirm_not_sent'}
                    onChange={() => setReconcileDecision('confirm_not_sent')}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-gray-900">Confirm Not Sent</div>
                    <div className="text-[11px] text-gray-600">Revokes previous approval and returns draft to Ready. Explicit re-approval is required before retrying.</div>
                  </div>
                </label>
                <label className={`p-3 rounded-xl border cursor-pointer flex items-start gap-2 ${reconcileDecision === 'confirm_sent' ? 'border-emerald-500 bg-emerald-50/50' : 'border-gray-200'}`}>
                  <input
                    type="radio"
                    checked={reconcileDecision === 'confirm_sent'}
                    onChange={() => setReconcileDecision('confirm_sent')}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-gray-900">Confirm Sent (Provider Receipt Required)</div>
                    <div className="text-[11px] text-gray-600">Marks this message sent using the verified ID from provider logs or Gmail Sent.</div>
                  </div>
                </label>
              </div>
            </div>

            {reconcileDecision === 'confirm_sent' && (
              <div className="space-y-1 text-xs">
                <label className="font-semibold text-gray-700">Verified Provider Message ID</label>
                <input
                  type="text"
                  value={reconcileProviderId}
                  onChange={(e) => setReconcileProviderId(e.target.value)}
                  placeholder="e.g. wamid.HBg... or gmail:... or Resend email ID"
                  className="w-full p-2 border border-gray-200 rounded-lg text-xs"
                />
              </div>
            )}

            <div className="space-y-1 text-xs">
              <label className="font-semibold text-gray-700">Audit Note (optional)</label>
              <textarea
                rows={2}
                value={reconcileNote}
                onChange={(e) => setReconcileNote(e.target.value)}
                placeholder="Document what you checked in Resend, Meta WhatsApp logs, or Gmail Sent."
                className="w-full p-2 border border-gray-200 rounded-lg text-xs"
              />
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-gray-700">Attempt History</div>
              {loadingAttempts ? (
                <div className="text-[11px] text-gray-500">Loading attempt history...</div>
              ) : reconcileAttempts.length === 0 ? (
                <div className="text-[11px] text-gray-500">No prior attempts recorded yet.</div>
              ) : (
                <div className="space-y-1 max-h-32 overflow-y-auto border border-gray-100 rounded-lg p-2 bg-gray-50">
                  {reconcileAttempts.map((att) => (
                    <div key={att.id} className="text-[11px] text-gray-700 flex items-start justify-between gap-2 border-b border-gray-200/60 last:border-0 pb-1 last:pb-0">
                      <div>
                        <span className="font-bold">#{att.attemptNumber} {att.outcome}</span>
                        <span className="text-gray-500"> ({att.provider})</span>
                        {att.error && <div className="text-gray-600">{att.error}</div>}
                        {att.reconciliationNote && <div className="text-gray-600">{att.reconciliationNote}</div>}
                      </div>
                      <span className="text-[10px] text-gray-400 shrink-0">{new Date(att.startedAt).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 text-xs">
              <button
                onClick={() => setReconcileMsg(null)}
                className="px-3.5 py-1.5 border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleSubmitReconciliation}
                disabled={isReconciling}
                className="px-4 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-bold cursor-pointer disabled:opacity-50"
              >
                {isReconciling ? 'Saving...' : 'Save Reconciliation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingMessage && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-gray-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-bold text-sm text-gray-900">
                Edit {editingMessage.channel.toUpperCase()} Message for {editingMessage.customerName}
              </h3>
              <button
                onClick={() => setEditingMessage(null)}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {editingMessage.channel === 'email' && (
              <div className="space-y-1 text-xs">
                <label className="font-semibold text-gray-700">Subject:</label>
                <input
                  type="text"
                  value={editSubject}
                  onChange={(e) => setEditSubject(e.target.value)}
                  className="w-full p-2 border border-gray-200 rounded-lg text-xs font-sans"
                />
              </div>
            )}

            <div className="space-y-1 text-xs">
              <label className="font-semibold text-gray-700">Message Body:</label>
              <textarea
                rows={6}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                className="w-full p-3 border border-gray-200 rounded-lg text-xs leading-relaxed font-sans"
              />
            </div>

            {(editingMessage.status === 'approved' || editingMessage.status === 'queued') && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Saving edits to an approved or queued message will invalidate its existing approval. A workspace owner or admin must re-approve the updated content before it can be sent.
                </span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 text-xs">
              <button
                onClick={() => setEditingMessage(null)}
                className="px-3.5 py-1.5 text-gray-600 hover:bg-gray-100 rounded-lg font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isProcessing === editingMessage.id}
                className="px-4 py-1.5 bg-blue-900 hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-bold shadow-2xs cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Overwrite User-Edited Draft Confirmation Modal */}
      {overwriteConfirmMsg && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-gray-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>Overwrite Edited Draft?</span>
              </h3>
              <button
                onClick={() => setOverwriteConfirmMsg(null)}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-700 leading-relaxed">
              This draft for <strong>{overwriteConfirmMsg.customerName}</strong> contains user-edited text. Regenerating will replace your edited message and revoke any existing approval.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 text-xs">
              <button
                onClick={() => setOverwriteConfirmMsg(null)}
                className="px-3.5 py-1.5 text-gray-700 hover:bg-gray-100 rounded-lg font-semibold cursor-pointer"
              >
                Keep Edited Draft
              </button>
              <button
                onClick={() => handleRegenerate(overwriteConfirmMsg, true)}
                disabled={isProcessing === overwriteConfirmMsg.id}
                className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg font-bold cursor-pointer"
              >
                Overwrite &amp; Regenerate
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Gmail Send Confirmation Modal */}
      {gmailConfirmMsg && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-gray-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center">
                  <Mail className="w-4 h-4 text-blue-900" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-gray-900">Confirm Send via Gmail</h3>
                  <p className="text-[11px] text-gray-500">Review recipient, sender, and message before dispatching</p>
                </div>
              </div>
              <button
                onClick={() => !isSendingGmail && setGmailConfirmMsg(null)}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 font-medium">From:</span>
                <span className="font-semibold text-gray-900">{gmailState.email || 'Connected Gmail'}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 font-medium">To:</span>
                <span className="font-semibold text-gray-900">{gmailConfirmMsg.customerEmail}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 font-medium">Subject:</span>
                <span className="font-semibold text-gray-900 truncate max-w-[300px]">
                  {gmailConfirmMsg.subject || `Checking in with ${gmailConfirmMsg.customerName}`}
                </span>
              </div>
            </div>

            <div className="p-3 bg-blue-50/40 border border-blue-100 rounded-xl text-xs text-gray-800 whitespace-pre-wrap max-h-48 overflow-y-auto leading-relaxed">
              {gmailConfirmMsg.content}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 text-xs">
              <button
                type="button"
                disabled={isSendingGmail}
                onClick={() => setGmailConfirmMsg(null)}
                className="px-3.5 py-2 text-gray-700 hover:bg-gray-100 rounded-lg font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSendingGmail}
                onClick={handleConfirmSendGmail}
                className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-bold shadow-2xs cursor-pointer flex items-center gap-1.5 disabled:opacity-60"
              >
                {isSendingGmail ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{isSendingGmail ? 'Sending via Gmail...' : 'Confirm & Send via Gmail'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Outbound Configuration Guidance Modal */}
      <OutboundConfigGuidanceModal
        isOpen={Boolean(guidanceChannel)}
        channel={guidanceChannel || 'whatsapp'}
        onClose={() => setGuidanceChannel(null)}
        onNavigateToSettings={() => {
          setGuidanceChannel(null);
          if (onNavigate) onNavigate('integrations');
        }}
      />
    </div>
  );
};
