import React, { useState } from 'react';
import {
  BellRing,
  Send,
  Check,
  Clock,
  AlertTriangle,
  ExternalLink,
  MessageSquare,
  Sparkles,
  CheckCircle2
} from 'lucide-react';
import { Customer, DailyAlert } from '../types';
import { formatCurrency } from '../utils/formatters';
import { isAtRiskScore } from '../config/riskThresholds';

interface DailyAlertsViewProps {
  alerts: DailyAlert[];
  customers?: Customer[];
  currentUserEmail?: string;
  onOpenCustomer: (id: string) => void;
  onSendTestDigest: (email: string, slackWebhook?: string) => Promise<any>;
  onShowToast?: (text: string, type?: 'success' | 'error' | 'info') => void;
}

export const DailyAlertsView: React.FC<DailyAlertsViewProps> = ({
  alerts,
  customers = [],
  currentUserEmail = '',
  onOpenCustomer,
  onSendTestDigest,
  onShowToast
}) => {
  const [recipientEmail, setRecipientEmail] = useState(currentUserEmail);
  const [slackWebhook, setSlackWebhook] = useState('');
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [isSending, setIsSending] = useState(false);
  const [testSentResult, setTestSentResult] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const atRiskPreview = customers
    .filter((c) => c.status !== 'saved' && c.status !== 'churned' && isAtRiskScore(c.risk_score ?? c.riskScore ?? 0))
    .sort((a, b) => (b.riskScore - a.riskScore) || ((b.mrr || 0) - (a.mrr || 0)));
  const topPreview = atRiskPreview[0];
  const atRiskMrrPreview = atRiskPreview.reduce((sum, c) => sum + (c.mrr || 0), 0);

  const handleTestTrigger = async () => {
    setIsSending(true);
    setErrorMessage(null);
    try {
      const res = await onSendTestDigest(recipientEmail, slackWebhook);
      const msg = res?.message || 'Alert preview generated.';
      setTestSentResult(msg);
      if (onShowToast) onShowToast(msg, res?.delivered ? 'success' : 'info');
      setTimeout(() => setTestSentResult(null), 6000);
    } catch (err: any) {
      const errText = 'Error sending test alert: ' + (err.message || 'Please check configuration.');
      setErrorMessage(errText);
      if (onShowToast) onShowToast(errText, 'error');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold text-gray-900">Daily 9:00 AM Churn Alerts</h2>
            <span className="text-xs font-semibold bg-blue-50 text-blue-900 px-2 py-0.5 rounded-full border border-blue-200">
              Active Schedule
            </span>
          </div>
          <p className="text-xs text-gray-700 mt-1">
            Automated morning digests sent to your inbox and founder Slack channels with 1-click playbook links.
          </p>
        </div>

        <button
          onClick={handleTestTrigger}
          disabled={isSending}
          className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors self-start disabled:opacity-50"
        >
          <Send className="w-3.5 h-3.5" />
          {isSending ? 'Dispatching Test Digest...' : 'Dispatch Test Alert Now'}
        </button>
      </div>

      {testSentResult && (
        <div className="p-3 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          {testSentResult}
        </div>
      )}

      {errorMessage && (
        <div className="p-3 bg-red-50 text-red-800 border border-red-200 rounded-lg text-xs font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-red-600" />
          {errorMessage}
        </div>
      )}

      {/* Configuration Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Email Digest Settings */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-xs space-y-4">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Clock className="w-4 h-4 text-blue-900" />
            Executive Email Digest
          </h3>

          <div className="space-y-3 text-xs">
            <div>
              <label className="font-semibold text-gray-700 block mb-1">Recipient Founder/CSM Email</label>
              <input
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="founder@yourcompany.com"
                className="w-full p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-900"
              />
            </div>

            <div>
              <label className="font-semibold text-gray-700 block mb-1">Morning Dispatch Schedule</label>
              <select
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                className="w-full p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-900"
              >
                <option value="08:00">8:00 AM (Early morning brief)</option>
                <option value="09:00">9:00 AM Local Time (Standard)</option>
                <option value="10:00">10:00 AM (Post stand-up)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Slack Webhook Settings */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-xs space-y-4">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-indigo-600" />
            Slack Channel Webhook Alert
          </h3>

          <div className="space-y-3 text-xs">
            <div>
              <label className="font-semibold text-gray-700 block mb-1">Incoming Webhook URL</label>
              <input
                type="text"
                value={slackWebhook}
                onChange={(e) => setSlackWebhook(e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
                className="w-full p-2 bg-gray-50 border border-gray-200 rounded-lg font-mono text-[11px] text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-900"
              />
            </div>

            <div className="p-2.5 bg-blue-50/70 border border-blue-200/60 rounded-lg text-[11px] text-blue-950">
              Posts instant notifications to <strong>#retention-alerts</strong> whenever an account crosses risk score 61.
            </div>
          </div>
        </div>
      </div>

      {/* Live Workspace Slack Message Format Preview */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-xs space-y-3">
        <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700">
          Slack Notification Format Preview (Live Workspace Snapshot)
        </h4>

        <div className="bg-gray-900 text-white rounded-xl p-4 font-mono text-xs space-y-2 border border-gray-800">
          <div className="flex items-center gap-2 text-emerald-400 font-bold">
            <BellRing className="w-3.5 h-3.5" />
            <span>[Churnveda] Morning Churn Alert • {scheduleTime}</span>
          </div>

          <p className="text-gray-300 font-sans text-xs">
            {atRiskPreview.length > 0 ? (
              <>
                <strong>
                  {atRiskPreview.length} customer{atRiskPreview.length === 1 ? '' : 's'} flagged high-risk
                  {atRiskMrrPreview > 0 ? ` (${formatCurrency(atRiskMrrPreview)} MRR at risk)` : ''}.
                </strong>
              </>
            ) : (
              <span>No high-risk accounts flagged across {customers.length} monitored account(s) yet.</span>
            )}
          </p>

          {topPreview && (
            <div className="p-3 bg-gray-800/90 rounded-lg border-l-4 border-red-500 font-sans text-xs space-y-1">
              <div className="font-bold text-white flex items-center justify-between">
                <span>Top Risk: {topPreview.company_name || topPreview.name}</span>
                <span className="text-red-400 font-bold">
                  Score: {topPreview.riskScore} ({topPreview.riskCategory})
                </span>
              </div>
              <p className="text-gray-300 text-[11px]">
                {topPreview.mrr > 0 ? `MRR: ${formatCurrency(topPreview.mrr)}/mo • ` : ''}
                {topPreview.topFactors?.[0]?.factor || topPreview.risk_reason || 'Telemetry signals require review.'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Recent Alerts Feed */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-xs space-y-4">
        <h3 className="text-sm font-bold text-gray-900">Recent Dispatched Alerts History</h3>

        {alerts.length === 0 ? (
          <div className="p-6 text-center text-xs text-gray-500 bg-gray-50 rounded-xl border border-gray-200">
            No alert digests dispatched yet. Connect a Slack Incoming Webhook above and run a test alert when ready.
          </div>
        ) : (
          <div className="space-y-3">
            {alerts.map((al) => (
              <div
                key={al.id}
                className="p-4 bg-gray-50/70 border border-gray-200 rounded-xl space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-orange-500"></span>
                    <span className="font-bold text-xs text-gray-900">{al.title}</span>
                  </div>
                  <span className="text-[11px] text-gray-700">{al.sentAt}</span>
                </div>

                <div className="text-xs text-gray-700">
                  Identified <strong>{al.customersCount} accounts</strong> with <strong>{formatCurrency(al.mrrAtRisk)} MRR</strong> at risk.
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {al.customers.map((cust) => (
                    <div
                      key={cust.id}
                      onClick={() => onOpenCustomer(cust.id)}
                      className="p-2.5 bg-white border border-gray-200 rounded-lg hover:border-blue-300 cursor-pointer flex items-center justify-between text-xs transition-colors"
                    >
                      <div>
                        <span className="font-bold text-gray-900">{cust.name}</span>
                        <span className="text-[11px] text-gray-700 block truncate max-w-[220px]">
                          {cust.reason}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-red-600 font-bold">Score {cust.score}</span>
                        <span className="text-[10px] text-blue-900 block font-semibold">View →</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
