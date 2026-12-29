import React, { useState, useEffect, useMemo } from 'react';
import {
  MessageSquarePlus,
  Users,
  GitBranch,
  Download,
  CheckCircle2,
  ClipboardList,
  Search,
  Edit3,
  Trash2,
  X,
  Save,
  Bell,
  AlertCircle,
  Loader2,
  ShieldCheck
} from 'lucide-react';
import {
  EarlyAccessProfile,
  CustomerFeedbackItem,
  fetchEarlyAccessProfile,
  saveEarlyAccessProfile,
  fetchCustomerFeedback,
  createCustomerFeedback,
  updateCustomerFeedback,
  deleteCustomerFeedback,
  exportCustomerFeedbackCsv
} from '../services/api';

interface EarlyAccessFeedbackViewProps {
  onShowToast: (text: string, type?: 'success' | 'info' | 'error') => void;
}

const SOURCE_LABELS: Record<CustomerFeedbackItem['source'], string> = {
  in_app: 'In-App',
  linkedin_comment: 'LinkedIn Comment',
  prospect_call: 'Prospect Call',
  onboarding_call: 'Onboarding Call',
  email: 'Email',
  support: 'Support'
};

const AREA_LABELS: Record<CustomerFeedbackItem['product_area'], string> = {
  onboarding: 'Onboarding',
  data_import: 'Data Import',
  integrations: 'Integrations',
  risk_scoring: 'Risk Scoring',
  ai_employee: 'AI Employee',
  messages: 'Messages & Approvals',
  reports: 'Reports',
  billing: 'Pricing & Billing',
  settings: 'Settings',
  mobile: 'Mobile UX',
  other: 'Other'
};

const STATUS_LABELS: Record<CustomerFeedbackItem['status'], string> = {
  captured: 'Captured',
  validated: 'Validated',
  prioritized: 'Prioritized',
  planned: 'Planned',
  in_progress: 'In Progress',
  testing: 'Testing',
  released: 'Released',
  follow_up_sent: 'Follow-Up Sent',
  resolved: 'Resolved',
  declined: 'Declined'
};

const STAGE_STEPS: Array<{ id: EarlyAccessProfile['onboarding_stage']; label: string }> = [
  { id: 'invited', label: 'Invited' },
  { id: 'onboarding', label: 'Onboarding' },
  { id: 'data_connected', label: 'Data Connected' },
  { id: 'first_insight', label: 'First Insight' },
  { id: 'active_collaboration', label: 'Active Loop' },
  { id: 'graduated', label: 'Graduated' }
];

export const EarlyAccessFeedbackView: React.FC<EarlyAccessFeedbackViewProps> = ({ onShowToast }) => {
  const [activeTab, setActiveTab] = useState<'register' | 'log' | 'onboarding' | 'loop'>('register');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [items, setItems] = useState<CustomerFeedbackItem[]>([]);
  const [profile, setProfile] = useState<EarlyAccessProfile | null>(null);
  const [editingItem, setEditingItem] = useState<CustomerFeedbackItem | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [validationFilter, setValidationFilter] = useState('all');

  // New feedback form
  const [newForm, setNewForm] = useState({
    source: 'onboarding_call' as CustomerFeedbackItem['source'],
    exact_statement: '',
    underlying_problem: '',
    current_limitation: '',
    expected_outcome: '',
    proposed_improvement: '',
    evidence_strength: 'single_mention' as CustomerFeedbackItem['evidence_strength'],
    is_validated_customer_request: true,
    product_area: 'risk_scoring' as CustomerFeedbackItem['product_area'],
    priority: 'P1' as CustomerFeedbackItem['priority'],
    decision_rationale: ''
  });

  const loadData = async () => {
    setLoading(true);
    try {
      const [fbRes, profRes] = await Promise.all([
        fetchCustomerFeedback(),
        fetchEarlyAccessProfile()
      ]);
      if (fbRes.success && Array.isArray(fbRes.items)) setItems(fbRes.items);
      if (profRes.success && profRes.profile) setProfile(profRes.profile);
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to load early-access collaboration data.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const filteredItems = useMemo(() => {
    return items.filter(item => {
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (validationFilter === 'customer' && !item.is_validated_customer_request) return false;
      if (validationFilter === 'assumption' && item.is_validated_customer_request) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = [
          item.exact_statement,
          item.underlying_problem,
          item.expected_outcome,
          item.proposed_improvement,
          AREA_LABELS[item.product_area]
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, priorityFilter, statusFilter, validationFilter, searchQuery]);

  const metrics = useMemo(() => {
    const validatedCustomer = items.filter(i => i.is_validated_customer_request).length;
    const assumptions = items.length - validatedCustomer;
    const p0Count = items.filter(i => i.priority === 'P0').length;
    const releasedCount = items.filter(i => i.release_status === 'released').length;
    const solvedCount = items.filter(i => i.problem_solved === 'yes').length;
    const followUpCount = items.filter(i => i.problem_solved !== 'pending').length;
    return { total: items.length, validatedCustomer, assumptions, p0Count, releasedCount, solvedCount, followUpCount };
  }, [items]);

  const handleCreateFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newForm.exact_statement.trim()) {
      onShowToast('Please enter the exact customer statement or assumption note.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await createCustomerFeedback(newForm);
      if (!res.success || !res.item) throw new Error(res.error || 'Could not save feedback.');
      setItems(prev => [res.item!, ...prev]);
      setNewForm({
        source: 'onboarding_call',
        exact_statement: '',
        underlying_problem: '',
        current_limitation: '',
        expected_outcome: '',
        proposed_improvement: '',
        evidence_strength: 'single_mention',
        is_validated_customer_request: true,
        product_area: 'risk_scoring',
        priority: 'P1',
        decision_rationale: ''
      });
      setActiveTab('register');
      onShowToast('Feedback logged in your workspace register.', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to save feedback.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingItem) return;
    setSaving(true);
    try {
      const res = await updateCustomerFeedback(editingItem.id, editingItem);
      if (!res.success || !res.item) throw new Error(res.error || 'Could not update feedback item.');
      setItems(prev => prev.map(i => (i.id === res.item!.id ? res.item! : i)));
      setEditingItem(null);
      onShowToast('Feedback loop record updated.', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to update feedback.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleMarkNotified = async (item: CustomerFeedbackItem) => {
    setSaving(true);
    try {
      const res = await updateCustomerFeedback(item.id, {
        status: item.status === 'released' ? 'follow_up_sent' : item.status,
        mark_customer_notified: true
      });
      if (!res.success || !res.item) throw new Error(res.error || 'Could not mark notification.');
      setItems(prev => prev.map(i => (i.id === res.item!.id ? res.item! : i)));
      if (editingItem?.id === res.item.id) setEditingItem(res.item);
      onShowToast('Customer release follow-up recorded.', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Update failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await deleteCustomerFeedback(id);
      if (!res.success) throw new Error(res.error || 'Delete failed.');
      setItems(prev => prev.filter(i => i.id !== id));
      if (editingItem?.id === id) setEditingItem(null);
      onShowToast('Feedback entry removed.', 'info');
    } catch (err: any) {
      onShowToast(err?.message || 'Delete failed.', 'error');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setSaving(true);
    try {
      const res = await saveEarlyAccessProfile(profile);
      if (!res.success || !res.profile) throw new Error(res.error || 'Could not save profile.');
      setProfile(res.profile);
      onShowToast('Early-access onboarding profile saved.', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to save profile.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const csv = await exportCustomerFeedbackCsv();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `churnveda_feedback_register_${Date.now()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onShowToast('Feedback register exported as CSV.', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Export failed.', 'error');
    }
  };

  const priorityBadge = (p: CustomerFeedbackItem['priority']) => {
    if (p === 'P0') return 'bg-red-50 text-red-800 border-red-200';
    if (p === 'P1') return 'bg-amber-50 text-amber-800 border-amber-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  };

  return (
    <div className="space-y-6">
      {/* Header & Public Commitment Banner */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 border border-slate-800 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded bg-emerald-900/60 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                Early Access Collaboration (5–10 Teams)
              </span>
            </div>
            <h1 className="text-2xl font-black tracking-tight">
              Early Customer Feedback & Product Loop
            </h1>
            <p className="text-xs text-slate-300 leading-relaxed">
              &ldquo;I&apos;m keeping the first group small so I can work closely with each team.&rdquo; Capture real statements, validate the underlying problem, document product decisions without unapproved delivery promises, release improvements, and verify whether they solved the customer&apos;s problem.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={handleExportCsv}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              onClick={() => setActiveTab('log')}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              Log Feedback
            </button>
          </div>
        </div>
      </div>

      {/* Live Workspace Metrics (strictly from real saved entries) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white p-4 rounded-xl border border-gray-200">
          <div className="text-[11px] font-semibold text-gray-500 uppercase">Total Logged</div>
          <div className="text-2xl font-black text-gray-900 mt-1">{metrics.total}</div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-gray-200">
          <div className="text-[11px] font-semibold text-gray-500 uppercase">Customer Statements</div>
          <div className="text-2xl font-black text-blue-900 mt-1">{metrics.validatedCustomer}</div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-gray-200">
          <div className="text-[11px] font-semibold text-gray-500 uppercase">Internal Assumptions</div>
          <div className="text-2xl font-black text-amber-700 mt-1">{metrics.assumptions}</div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-gray-200">
          <div className="text-[11px] font-semibold text-gray-500 uppercase">Released Items</div>
          <div className="text-2xl font-black text-emerald-700 mt-1">{metrics.releasedCount}</div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-gray-200 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-semibold text-gray-500 uppercase">Confirmed Solved</div>
          <div className="text-2xl font-black text-emerald-800 mt-1">
            {metrics.solvedCount}
            <span className="text-xs font-normal text-gray-500"> / {metrics.followUpCount} reviewed</span>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-gray-200">
        {[
          { id: 'register', label: 'Feedback Register', icon: ClipboardList },
          { id: 'log', label: 'Log Feedback', icon: MessageSquarePlus },
          { id: 'onboarding', label: 'Onboarding & Workflow', icon: Users },
          { id: 'loop', label: 'Product Loop Summary', icon: GitBranch }
        ].map(t => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id as any)}
              className={`px-3.5 py-2 rounded-t-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-blue-900 text-blue-900 bg-blue-50/50'
                  : 'border-transparent text-gray-600 hover:text-gray-900 hover:bg-gray-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 p-10 flex items-center justify-center gap-2 text-xs text-gray-600">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading feedback register...
        </div>
      ) : (
        <>
          {/* TAB 1: Feedback Register */}
          {activeTab === 'register' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search exact quotes, problems, or product areas..."
                    className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900/20"
                  />
                </div>
                <select
                  value={priorityFilter}
                  onChange={e => setPriorityFilter(e.target.value)}
                  className="px-3 py-2 text-xs bg-white border border-gray-200 rounded-lg"
                >
                  <option value="all">All Priorities</option>
                  <option value="P0">P0 — Critical</option>
                  <option value="P1">P1 — Important</option>
                  <option value="P2">P2 — Validate First</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value)}
                  className="px-3 py-2 text-xs bg-white border border-gray-200 rounded-lg"
                >
                  <option value="all">All Statuses</option>
                  {Object.entries(STATUS_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <select
                  value={validationFilter}
                  onChange={e => setValidationFilter(e.target.value)}
                  className="px-3 py-2 text-xs bg-white border border-gray-200 rounded-lg"
                >
                  <option value="all">All Evidence Types</option>
                  <option value="customer">Customer Statements</option>
                  <option value="assumption">Internal Assumptions</option>
                </select>
              </div>

              {filteredItems.length === 0 ? (
                <div className="bg-white rounded-xl border border-gray-200 p-8 text-center space-y-3">
                  <AlertCircle className="w-7 h-7 text-gray-400 mx-auto" />
                  <div className="text-sm font-bold text-gray-900">
                    {items.length === 0 ? 'No customer feedback logged yet' : 'No entries match your filters'}
                  </div>
                  <p className="text-xs text-gray-600 max-w-md mx-auto">
                    {items.length === 0
                      ? 'This workspace starts empty so real customer feedback is never mixed with placeholders. Log verbatim LinkedIn comments, onboarding notes, or prospect objections to begin tracking your product loop.'
                      : 'Try clearing search or filter dropdowns.'}
                  </p>
                  {items.length === 0 && (
                    <button
                      onClick={() => setActiveTab('log')}
                      className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-bold cursor-pointer"
                    >
                      Log First Customer Statement
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredItems.map(item => (
                    <div key={item.id} className="bg-white rounded-xl border border-gray-200 p-4 space-y-3 shadow-2xs">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                          <span className={`px-2 py-0.5 rounded border ${priorityBadge(item.priority)}`}>
                            {item.priority}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200">
                            {AREA_LABELS[item.product_area]}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200">
                            {SOURCE_LABELS[item.source]}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border ${
                              item.is_validated_customer_request
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {item.is_validated_customer_request ? 'Customer Statement' : 'Internal Assumption'}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200">
                            {STATUS_LABELS[item.status]}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setEditingItem({ ...item })}
                            className="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-semibold text-gray-700 flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            Update Loop
                          </button>
                          <button
                            onClick={() => handleDelete(item.id)}
                            className="p-1.5 rounded-lg border border-gray-200 hover:bg-red-50 text-gray-500 hover:text-red-700 cursor-pointer"
                            title="Delete entry"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="text-xs text-gray-900 bg-gray-50 border border-gray-100 rounded-lg p-3 leading-relaxed">
                        <span className="text-[10px] font-bold uppercase text-gray-500 block mb-1">Exact Statement</span>
                        &ldquo;{item.exact_statement}&rdquo;
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                        <div>
                          <span className="text-[10px] font-bold uppercase text-gray-500 block">Underlying Problem</span>
                          <p className="text-gray-700 mt-0.5">{item.underlying_problem || 'Not validated yet'}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase text-gray-500 block">Expected Outcome</span>
                          <p className="text-gray-700 mt-0.5">{item.expected_outcome || 'Not specified'}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase text-gray-500 block">Decision Rationale</span>
                          <p className="text-gray-700 mt-0.5">{item.decision_rationale || 'Pending review'}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100 text-[11px] text-gray-500">
                        <div className="flex flex-wrap items-center gap-3">
                          <span>Evidence: <strong className="text-gray-700 capitalize">{item.evidence_strength.replace('_', ' ')}</strong></span>
                          <span>Release: <strong className="text-gray-700 capitalize">{item.release_status}</strong></span>
                          <span>Problem Solved: <strong className="text-gray-700 capitalize">{item.problem_solved}</strong></span>
                          {item.customer_notified_at && (
                            <span className="text-emerald-700 font-semibold">
                              Customer notified {new Date(item.customer_notified_at).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        {item.release_status === 'released' && !item.customer_notified_at && (
                          <button
                            onClick={() => handleMarkNotified(item)}
                            className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-md font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <Bell className="w-3 h-3" />
                            Mark Customer Notified
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Log Feedback Form */}
          {activeTab === 'log' && (
            <form onSubmit={handleCreateFeedback} className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-gray-900">Record Customer Feedback or Assumption</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Preserve exact customer wording separately from internal assumptions. Do not promise delivery dates without validation and approval.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Source</span>
                  <select
                    value={newForm.source}
                    onChange={e => setNewForm({ ...newForm, source: e.target.value as any })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg bg-white"
                  >
                    {Object.entries(SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Product Area</span>
                  <select
                    value={newForm.product_area}
                    onChange={e => setNewForm({ ...newForm, product_area: e.target.value as any })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg bg-white"
                  >
                    {Object.entries(AREA_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Priority</span>
                  <select
                    value={newForm.priority}
                    onChange={e => setNewForm({ ...newForm, priority: e.target.value as any })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg bg-white"
                  >
                    <option value="P0">P0 — Critical</option>
                    <option value="P1">P1 — Important</option>
                    <option value="P2">P2 — Validate First</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Evidence Strength</span>
                  <select
                    value={newForm.evidence_strength}
                    onChange={e => setNewForm({ ...newForm, evidence_strength: e.target.value as any })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg bg-white"
                  >
                    <option value="single_mention">Single Mention</option>
                    <option value="weak">Weak</option>
                    <option value="moderate">Moderate (Repeated)</option>
                    <option value="strong">Strong (Multiple Teams / Revenue Impact)</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newForm.is_validated_customer_request}
                    onChange={e => setNewForm({ ...newForm, is_validated_customer_request: e.target.checked })}
                    className="w-4 h-4 rounded border-gray-300 text-blue-900"
                  />
                  <span className="font-semibold text-gray-800">
                    Direct customer/prospect statement (uncheck for internal assumption)
                  </span>
                </label>
              </div>

              <label className="block text-xs">
                <span className="font-semibold text-gray-700">Exact Statement (verbatim quote) *</span>
                <textarea
                  required
                  rows={3}
                  value={newForm.exact_statement}
                  onChange={e => setNewForm({ ...newForm, exact_statement: e.target.value })}
                  placeholder="Paste the exact LinkedIn comment, call quote, email line, or objection..."
                  className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                />
              </label>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Underlying Problem</span>
                  <textarea
                    rows={2}
                    value={newForm.underlying_problem}
                    onChange={e => setNewForm({ ...newForm, underlying_problem: e.target.value })}
                    placeholder="What pain or workflow gap sits underneath the request?"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Current Product Limitation</span>
                  <textarea
                    rows={2}
                    value={newForm.current_limitation}
                    onChange={e => setNewForm({ ...newForm, current_limitation: e.target.value })}
                    placeholder="Where does Churnveda fall short today?"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Expected Customer Outcome</span>
                  <textarea
                    rows={2}
                    value={newForm.expected_outcome}
                    onChange={e => setNewForm({ ...newForm, expected_outcome: e.target.value })}
                    placeholder="What observable result would prove this helped?"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Proposed Improvement / Decision Note</span>
                  <textarea
                    rows={2}
                    value={newForm.proposed_improvement}
                    onChange={e => setNewForm({ ...newForm, proposed_improvement: e.target.value })}
                    placeholder="Candidate solution (do not commit publicly until validated)"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('register')}
                  className="px-4 py-2 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-bold text-white bg-blue-900 hover:bg-blue-800 rounded-lg flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Save to Register
                </button>
              </div>
            </form>
          )}

          {/* TAB 3: Individual Onboarding & Retention Workflow */}
          {activeTab === 'onboarding' && profile && (
            <form onSubmit={handleSaveProfile} className="bg-white rounded-xl border border-gray-200 p-5 space-y-5">
              <div>
                <h2 className="text-sm font-bold text-gray-900">Early-Access Team Onboarding & Workflow Profile</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Document how this SaaS team currently tracks churn, what data sources they use, and what success looks like.
                </p>
              </div>

              {/* Stage Stepper */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {STAGE_STEPS.map((st, idx) => {
                  const activeIdx = STAGE_STEPS.findIndex(s => s.id === profile.onboarding_stage);
                  const isCurrent = st.id === profile.onboarding_stage;
                  const isDone = idx < activeIdx;
                  return (
                    <button
                      type="button"
                      key={st.id}
                      onClick={() => setProfile({ ...profile, onboarding_stage: st.id })}
                      className={`p-2 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-blue-900 text-white border-blue-900'
                          : isDone
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      {idx + 1}. {st.label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Team / Company Name</span>
                  <input
                    type="text"
                    value={profile.team_name}
                    onChange={e => setProfile({ ...profile, team_name: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Primary Contact Name</span>
                  <input
                    type="text"
                    value={profile.primary_contact_name}
                    onChange={e => setProfile({ ...profile, primary_contact_name: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Check-In Cadence</span>
                  <select
                    value={profile.check_in_cadence}
                    onChange={e => setProfile({ ...profile, check_in_cadence: e.target.value as any })}
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg bg-white"
                  >
                    <option value="weekly">Weekly 20-min check-in</option>
                    <option value="biweekly">Biweekly check-in</option>
                    <option value="async">Async email / Slack notes</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Current Retention Workflow</span>
                  <textarea
                    rows={3}
                    value={profile.retention_workflow_notes}
                    onChange={e => setProfile({ ...profile, retention_workflow_notes: e.target.value })}
                    placeholder="Who reviews at-risk accounts today, how often, and what channels do they use?"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Biggest Churn Pain</span>
                  <textarea
                    rows={3}
                    value={profile.primary_churn_pain}
                    onChange={e => setProfile({ ...profile, primary_churn_pain: e.target.value })}
                    placeholder="Silent churn, payment failures, onboarding drop-off, renewal surprises..."
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">Data Sources Available</span>
                  <input
                    type="text"
                    value={profile.data_sources_used}
                    onChange={e => setProfile({ ...profile, data_sources_used: e.target.value })}
                    placeholder="e.g. Stripe, Razorpay, PostHog, Intercom, CSV export"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-gray-700">What Success Looks Like (Team&apos;s Own Words)</span>
                  <input
                    type="text"
                    value={profile.success_definition}
                    onChange={e => setProfile({ ...profile, success_definition: e.target.value })}
                    placeholder="e.g. Flag silent accounts 2 weeks earlier before renewal"
                    className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Save Onboarding Profile
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: Product Loop Summary */}
          {activeTab === 'loop' && (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-gray-200 p-5">
                <h3 className="text-sm font-bold text-gray-900 mb-3">Traceable Feedback-to-Product Workflow</h3>
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-gray-700">
                  {[
                    '1. Captured', '2. Validated', '3. Decision & Rationale',
                    '4. Prioritized (P0/P1/P2)', '5. Implemented', '6. Tested',
                    '7. Released', '8. Customer Follow-Up', '9. Outcome Verified'
                  ].map((step, i, arr) => (
                    <React.Fragment key={step}>
                      <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-900 border border-blue-200">
                        {step}
                      </span>
                      {i < arr.length - 1 && <span className="text-gray-400">→</span>}
                    </React.Fragment>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-2.5">
                  <h4 className="text-xs font-bold uppercase text-gray-600">By Priority</h4>
                  {(['P0', 'P1', 'P2'] as const).map(p => {
                    const count = items.filter(i => i.priority === p).length;
                    return (
                      <div key={p} className="flex items-center justify-between text-xs py-1 border-b border-gray-100 last:border-0">
                        <span className="font-semibold text-gray-800">{p === 'P0' ? 'P0 — Critical' : p === 'P1' ? 'P1 — Important' : 'P2 — Validate First'}</span>
                        <span className="font-mono font-bold text-gray-900">{count}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-2.5">
                  <h4 className="text-xs font-bold uppercase text-gray-600">Top Product Areas Mentioned</h4>
                  {items.length === 0 ? (
                    <p className="text-xs text-gray-500">No entries logged yet.</p>
                  ) : (
                    Object.entries(
                      items.reduce<Record<string, number>>((acc, item) => {
                        acc[item.product_area] = (acc[item.product_area] || 0) + 1;
                        return acc;
                      }, {})
                    )
                      .sort((a, b) => Number(b[1]) - Number(a[1]))
                      .map(([area, count]) => (
                        <div key={area} className="flex items-center justify-between text-xs py-1 border-b border-gray-100 last:border-0">
                          <span className="text-gray-800">{AREA_LABELS[area as CustomerFeedbackItem['product_area']] || area}</span>
                          <span className="font-mono font-bold text-gray-900">{count}</span>
                        </div>
                      ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Update Feedback Loop Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-gray-200 shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="text-sm font-bold text-gray-900">Update Feedback-to-Product Loop</h3>
              <button onClick={() => setEditingItem(null)} className="p-1 rounded hover:bg-gray-100 cursor-pointer">
                <X className="w-4 h-4 text-gray-600" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="block">
                <span className="font-semibold text-gray-700">Loop Status</span>
                <select
                  value={editingItem.status}
                  onChange={e => setEditingItem({ ...editingItem, status: e.target.value as any })}
                  className="mt-1 w-full px-2.5 py-2 border border-gray-200 rounded-lg bg-white"
                >
                  {Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="font-semibold text-gray-700">Priority</span>
                <select
                  value={editingItem.priority}
                  onChange={e => setEditingItem({ ...editingItem, priority: e.target.value as any })}
                  className="mt-1 w-full px-2.5 py-2 border border-gray-200 rounded-lg bg-white"
                >
                  <option value="P0">P0 — Critical</option>
                  <option value="P1">P1 — Important</option>
                  <option value="P2">P2 — Validate First</option>
                </select>
              </label>
              <label className="block">
                <span className="font-semibold text-gray-700">Release Status</span>
                <select
                  value={editingItem.release_status}
                  onChange={e => setEditingItem({ ...editingItem, release_status: e.target.value as any })}
                  className="mt-1 w-full px-2.5 py-2 border border-gray-200 rounded-lg bg-white"
                >
                  <option value="unreleased">Unreleased</option>
                  <option value="beta">Beta</option>
                  <option value="released">Released</option>
                </select>
              </label>
            </div>

            <label className="block text-xs">
              <span className="font-semibold text-gray-700">Product Decision & Rationale</span>
              <textarea
                rows={2}
                value={editingItem.decision_rationale}
                onChange={e => setEditingItem({ ...editingItem, decision_rationale: e.target.value })}
                placeholder="Why are we building, deferring, or declining this request?"
                className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
              />
            </label>

            <label className="block text-xs">
              <span className="font-semibold text-gray-700">Implementation & Verification Notes</span>
              <textarea
                rows={2}
                value={editingItem.implementation_notes}
                onChange={e => setEditingItem({ ...editingItem, implementation_notes: e.target.value })}
                placeholder="What changed, how was it tested?"
                className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="font-semibold text-gray-700">Did It Solve the Customer&apos;s Problem?</span>
                <select
                  value={editingItem.problem_solved}
                  onChange={e => setEditingItem({ ...editingItem, problem_solved: e.target.value as any })}
                  className="mt-1 w-full px-2.5 py-2 border border-gray-200 rounded-lg bg-white"
                >
                  <option value="pending">Pending Follow-Up</option>
                  <option value="yes">Yes — Problem Solved</option>
                  <option value="partial">Partially Solved</option>
                  <option value="no">No — Still Needs Work</option>
                </select>
              </label>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => handleMarkNotified(editingItem)}
                  className="w-full px-3 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {editingItem.customer_notified_at ? 'Update Notified Timestamp' : 'Mark Customer Notified'}
                </button>
              </div>
            </div>

            <label className="block text-xs">
              <span className="font-semibold text-gray-700">Follow-Up Customer Feedback</span>
              <textarea
                rows={2}
                value={editingItem.follow_up_feedback}
                onChange={e => setEditingItem({ ...editingItem, follow_up_feedback: e.target.value })}
                placeholder="Exact quote from the customer after trying the improvement..."
                className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg"
              />
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
              <button
                onClick={() => setEditingItem(null)}
                className="px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                Save Update
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
