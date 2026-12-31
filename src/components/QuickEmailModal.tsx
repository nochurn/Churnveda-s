import React, { useState, useEffect } from 'react';
import { Customer, CustomerRetentionAction } from '../types';
import {
  X,
  Mail,
  Copy,
  Check,
  Clock,
  Sparkles,
  Send,
  AlertCircle,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  CheckCircle2
} from 'lucide-react';
import {
  subscribeGmailState,
  sendGmailRetentionEmail,
  fetchCustomerEmailThreads,
  GmailConnectionState,
  GmailThreadMessage
} from '../services/gmailService';
import { recordGmailSendOnServer } from '../services/api';
import { buildCanonicalMessageId } from '../utils/messageIdentity';
import { authService } from '../services/authService';

interface QuickEmailModalProps {
  customer: Customer;
  actionItem?: CustomerRetentionAction;
  onClose: () => void;
  onMarkContacted: (customerId: string) => void;
  onShowToast?: (text: string, type?: 'success' | 'info' | 'error') => void;
}

export const QuickEmailModal: React.FC<QuickEmailModalProps> = ({
  customer,
  actionItem,
  onClose,
  onMarkContacted,
  onShowToast
}) => {
  const initialSubject =
    actionItem?.actionEmailDraft?.subject ||
    customer.retentionRecommendation?.emailScript.split('\n')[0].replace(/^Subject:\s*/i, '') ||
    `Personal check-in regarding ${customer.name}'s workspace`;

  const initialBody =
    actionItem?.actionEmailDraft?.body ||
    customer.retentionRecommendation?.emailScript ||
    `Hi ${customer.adminName || 'Team'},\n\nI noticed some recent friction in your telemetry and wanted to reach out personally.\n\nCould we connect for 10 minutes this week to ensure everything is operating smoothly?\n\nBest,\nCustomer Success Team`;

  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState(initialBody);
  const [copied, setCopied] = useState(false);

  // Gmail Workspace integration state
  const [gmailState, setGmailState] = useState<GmailConnectionState>({
    connected: false,
    email: null,
    messagesTotal: null,
    threadsTotal: null,
    connectedAt: null,
    lastError: null
  });
  const [showThreads, setShowThreads] = useState(false);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [threads, setThreads] = useState<GmailThreadMessage[]>([]);

  // Explicit Send Confirmation State
  const [showGmailConfirm, setShowGmailConfirm] = useState(false);
  const [sendingGmail, setSendingGmail] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);
  const [gmailSentSuccess, setGmailSentSuccess] = useState(false);

  useEffect(() => {
    const unsub = subscribeGmailState(setGmailState);
    return () => unsub();
  }, []);

  const handleLoadThreads = async () => {
    if (showThreads && threads.length > 0) {
      setShowThreads(false);
      return;
    }
    setShowThreads(true);
    setThreadsLoading(true);
    setThreadsError(null);
    try {
      const res = await fetchCustomerEmailThreads(customer.email || customer.name, 5);
      if (!res.success) {
        setThreadsError(res.error || 'Could not retrieve Gmail threads.');
        setThreads([]);
      } else {
        setThreads(res.messages);
      }
    } catch (err: any) {
      setThreadsError(err?.message || 'Failed to query Gmail threads.');
    } finally {
      setThreadsLoading(false);
    }
  };

  const handleConfirmSendGmail = async () => {
    setSendingGmail(true);
    setGmailError(null);
    const workspaceId = authService.getCurrentUser()?.workspaceId || 'ws-default';
    const rawKey = actionItem?.id
      ? `quick_email:${actionItem.id}`
      : `quick_email:${subject.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'outreach'}`;
    const messageId = buildCanonicalMessageId(workspaceId, customer.id, 'email', rawKey);

    try {
      const res = await sendGmailRetentionEmail({
        to: customer.email,
        subject,
        body
      });

      if (!res.success || res.outcome !== 'confirmed' || !res.messageId) {
        const isUncertain = Boolean(res.uncertain || res.outcome === 'uncertain');
        // Record uncertain or failed attempt server-side without fabricating 'sent'
        await recordGmailSendOnServer(messageId, {
          outcome: isUncertain ? 'uncertain' : 'failed',
          customerId: customer.id,
          customerName: customer.name,
          companyName: customer.company_name,
          customerEmail: customer.email,
          subject,
          content: body,
          error: res.error || (isUncertain ? 'Gmail delivery outcome is uncertain.' : 'Gmail rejected send request.'),
          purpose: 'Quick email outreach',
          lifecycleKey: rawKey,
          reason: actionItem?.whyAtRisk || 'Manual retention email from Quick Email modal',
          mrrProtected: customer.mrr
        }).catch(() => {});

        const warningText =
          res.error ||
          (isUncertain
            ? 'Delivery outcome is uncertain. Check your Gmail Sent folder before retrying.'
            : 'Gmail could not send this email.');
        setGmailError(warningText);
        if (onShowToast) {
          onShowToast(warningText, isUncertain ? 'info' : 'error');
        }
        return;
      }

      const persistRes = await recordGmailSendOnServer(messageId, {
        outcome: 'confirmed',
        gmailMessageId: res.messageId,
        gmailThreadId: res.threadId,
        customerId: customer.id,
        customerName: customer.name,
        companyName: customer.company_name,
        customerEmail: customer.email,
        subject,
        content: body,
        purpose: 'Quick email outreach',
        lifecycleKey: rawKey,
        reason: actionItem?.whyAtRisk || 'Manual retention email from Quick Email modal',
        mrrProtected: customer.mrr
      });

      if (!persistRes.success) {
        const persistWarn = `Email was accepted by Gmail (ID: ${res.messageId}), but Churnveda could not record it server-side: ${persistRes.error || 'please refresh history'}. Do not resend without checking Gmail Sent.`;
        setGmailError(persistWarn);
        if (onShowToast) {
          onShowToast(persistWarn, 'error');
        }
        return;
      }

      setGmailSentSuccess(true);
      if (onShowToast) {
        onShowToast(`Accepted by Gmail (${gmailState.email}) for ${customer.email}. Recipient delivery is not yet confirmed.`, 'success');
      }
      onMarkContacted(customer.id);
      setTimeout(() => {
        onClose();
      }, 900);
    } catch (err: any) {
      const uncertainMsg = `Unexpected error during Gmail send (${err?.message || 'network interrupted'}). Check your Gmail Sent folder before retrying.`;
      await recordGmailSendOnServer(messageId, {
        outcome: 'uncertain',
        customerId: customer.id,
        customerName: customer.name,
        companyName: customer.company_name,
        customerEmail: customer.email,
        subject,
        content: body,
        error: uncertainMsg,
        purpose: 'Quick email outreach',
        lifecycleKey: rawKey,
        reason: actionItem?.whyAtRisk || 'Manual retention email from Quick Email modal',
        mrrProtected: customer.mrr
      }).catch(() => {});
      setGmailError(uncertainMsg);
      if (onShowToast) {
        onShowToast(uncertainMsg, 'error');
      }
    } finally {
      setSendingGmail(false);
    }
  };

  const handleCopy = () => {
    const fullText = `Subject: ${subject}\n\n${body}`;
    navigator.clipboard.writeText(fullText);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  const handleCopyAndMark = () => {
    handleCopy();
    onMarkContacted(customer.id);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="p-5 bg-gradient-to-r from-blue-900 to-indigo-950 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-700/60 flex items-center justify-center border border-blue-400/30">
              <Mail className="w-5 h-5 text-blue-200" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-base">Retention Email Draft: {customer.name}</h3>
                <span className="text-[10px] bg-blue-800 text-blue-200 px-2 py-0.5 rounded-full font-bold">
                  {customer.email}
                </span>
              </div>
              <p className="text-xs text-blue-200 mt-0.5">
                Target Admin: <strong>{customer.adminName || 'Account Sponsor'}</strong> • {customer.companyCity || 'HQ'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-blue-200 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Metadata strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-50 text-amber-900 border border-amber-200 font-semibold">
                <Clock className="w-3.5 h-3.5 text-amber-700" />
                Est. Effort: {customer.retentionRecommendation?.effortMinutes || 20} mins
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 font-semibold">
                <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                Recovery Probability: {customer.retentionRecommendation?.recoveryProbability || 45}%
              </span>
            </div>

            {gmailState.connected && (
              <button
                type="button"
                onClick={handleLoadThreads}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 font-semibold cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5 text-blue-900" />
                <span>{showThreads ? 'Hide Gmail History' : 'Check Recent Gmail Threads'}</span>
                {showThreads ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>

          {/* Optional Recent Gmail Threads Panel */}
          {showThreads && gmailState.connected && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900">Recent Gmail Correspondence ({customer.email})</span>
                {threadsLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-900" />}
              </div>
              {threadsError ? (
                <p className="text-red-700 text-[11px]">{threadsError}</p>
              ) : !threadsLoading && threads.length === 0 ? (
                <p className="text-slate-600 text-[11px]">No recent Gmail messages found for {customer.email}.</p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {threads.map((t) => (
                    <div key={t.id} className="bg-white border border-slate-200 rounded-lg p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">{t.subject}</span>
                        <span className="text-[10px] text-slate-500 shrink-0">{t.date ? new Date(t.date).toLocaleDateString() : ''}</span>
                      </div>
                      <p className="text-[11px] text-slate-600 line-clamp-2 mt-0.5">{t.snippet}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Subject Line */}
          <div>
            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
              Email Subject Line
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              disabled={showGmailConfirm}
              className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-semibold text-gray-900 focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-gray-50"
            />
          </div>

          {/* Body */}
          <div>
            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
              Personalized Email Body
            </label>
            <textarea
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              disabled={showGmailConfirm}
              className="w-full p-3 border border-gray-300 rounded-xl text-xs font-mono text-gray-800 leading-relaxed focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-gray-50"
            />
          </div>

          {/* Explicit Gmail Send Confirmation Box */}
          {showGmailConfirm && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5 space-y-2 text-xs text-blue-950">
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-blue-900" />
                  Confirm Gmail Dispatch
                </span>
                {gmailSentSuccess && (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                    <CheckCircle2 className="w-4 h-4" />
                    Sent
                  </span>
                )}
              </div>
              <p className="text-[11px] text-blue-900">
                This will immediately send from <strong>{gmailState.email}</strong> to <strong>{customer.email}</strong> with subject &ldquo;{subject}&rdquo;.
              </p>
              {gmailError && (
                <p className="text-[11px] text-red-700 font-semibold">{gmailError}</p>
              )}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={sendingGmail || gmailSentSuccess}
                  onClick={() => setShowGmailConfirm(false)}
                  className="px-3 py-1.5 bg-white border border-blue-200 text-blue-900 rounded-lg font-semibold cursor-pointer"
                >
                  Back to Edit
                </button>
                <button
                  type="button"
                  disabled={sendingGmail || gmailSentSuccess}
                  onClick={handleConfirmSendGmail}
                  className="px-4 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-lg font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {sendingGmail ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{sendingGmail ? 'Sending...' : 'Confirm & Send via Gmail'}</span>
                </button>
              </div>
            </div>
          )}

          {/* AI Disclaimer */}
          {!showGmailConfirm && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <strong>Human-in-the-Loop Required:</strong> Review and customize talking points before sending.
                {!gmailState.connected && ' Connect Gmail in Integrations to send directly from this modal.'}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="p-4 bg-gray-50 border-t border-gray-200 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleCopy}
            className="px-3.5 py-2 text-xs font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer flex items-center gap-1.5"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-gray-500" />}
            <span>{copied ? 'Copied to Clipboard!' : 'Copy to Clipboard'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-200 rounded-xl transition-colors cursor-pointer"
            >
              Cancel
            </button>
            {gmailState.connected && customer.email && !showGmailConfirm && (
              <button
                type="button"
                onClick={() => setShowGmailConfirm(true)}
                className="px-4 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Send via Gmail</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyAndMark}
              className="px-4 py-2 text-xs font-bold text-white bg-blue-900 hover:bg-blue-800 rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Copy Email & Mark &ldquo;Contacted&rdquo;</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
