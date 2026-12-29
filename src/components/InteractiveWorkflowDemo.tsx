import React, { useState, useEffect } from 'react';
import {
  Database,
  Activity,
  AlertTriangle,
  ListOrdered,
  Sparkles,
  UserCheck,
  TrendingUp,
  ArrowRight,
  ArrowLeft,
  Play,
  Pause,
  Mail,
  MessageSquare,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Edit3
} from 'lucide-react';

interface DemoAccount {
  id: string;
  name: string;
  plan: string;
  mrr: number;
  lifecycleStage: 'Established' | 'Onboarding' | 'Renewal Window';
  heuristicScore: number;
  confidence: 'High' | 'Medium' | 'Low';
  renewalDays: number;
  baselineEventsPrev: number;
  baselineEventsCurr: number;
  wauPrev: number;
  wauCurr: number;
  topReasons: Array<{ label: string; points: number; detail: string }>;
  recommendedAction: string;
  emailSubject: string;
  emailDraft: string;
  whatsappDraft: string;
}

const ILLUSTRATIVE_ACCOUNTS: DemoAccount[] = [
  {
    id: 'demo-northstar',
    name: 'Northstar Ops (Illustrative)',
    plan: 'Growth',
    mrr: 1200,
    lifecycleStage: 'Renewal Window',
    heuristicScore: 76,
    confidence: 'High',
    renewalDays: 18,
    baselineEventsPrev: 142,
    baselineEventsCurr: 39,
    wauPrev: 6,
    wauCurr: 2,
    topReasons: [
      { label: 'Product activity dropped 73% vs prior baseline', points: 26, detail: '142 → 39 tracked events over 30 days' },
      { label: 'Recurring workflow missed (Automated Reports)', points: 12, detail: 'Zero runs in the current period after 3 consecutive months' },
      { label: 'Renewal due in 18 days', points: 10, detail: 'Elevated urgency due to usage drop during renewal window' },
      { label: '2 open support tickets', points: 10, detail: 'Export timeout inquiry awaiting engineering reply' }
    ],
    recommendedAction: 'Resolve the open export tickets first, then offer a 15-minute workflow check-in ahead of renewal.',
    emailSubject: 'Quick check-in on your automated exports before renewal',
    emailDraft:
      'Hi Priya,\n\nI noticed your team ran into two export timeout tickets recently and automated report runs dipped this month. I asked our team to prioritize those tickets and wanted to share a quick 15-minute walkthrough if helpful before your renewal in 18 days.\n\nNo pressure — happy to help asynchronously over email too.\n\nBest,\nFounder / CS Lead',
    whatsappDraft:
      'Hi Priya — saw your team hit export timeouts and weekly reports paused this month. We are prioritizing those 2 tickets now. Open to a quick 10-min check-in this week before renewal?'
  },
  {
    id: 'demo-kestrel',
    name: 'Kestrel Analytics (Illustrative)',
    plan: 'Starter',
    mrr: 490,
    lifecycleStage: 'Onboarding',
    heuristicScore: 54,
    confidence: 'Medium',
    renewalDays: 20,
    baselineEventsPrev: 18,
    baselineEventsCurr: 7,
    wauPrev: 3,
    wauCurr: 1,
    topReasons: [
      { label: 'Onboarding activation gap (12d quiet)', points: 16, detail: 'Account is ≤30 days old — flagged as activation friction, not churn' },
      { label: 'Declining adoption in CSV Mapping', points: 9, detail: 'Team has not completed first live data import yet' }
    ],
    recommendedAction: 'Offer a guided onboarding session to help the team reach first value rather than sending a renewal pitch.',
    emailSubject: 'Want a hand finishing your first Churnveda setup?',
    emailDraft:
      'Hi Arjun,\n\nSince you are in your first month, I noticed your team paused during CSV column mapping. Rather than leaving you to troubleshoot alone, I can hop on a 15-minute setup call or map a sample file for you.\n\nWould either help?\n\nBest,\nCustomer Success',
    whatsappDraft:
      'Hi Arjun — noticed your team paused at CSV mapping during onboarding. Happy to map it with you on a quick 15-min call or send a walkthrough video.'
  },
  {
    id: 'demo-harbor',
    name: 'Harbor Billing (Illustrative)',
    plan: 'Growth',
    mrr: 850,
    lifecycleStage: 'Established',
    heuristicScore: 21,
    confidence: 'High',
    renewalDays: 64,
    baselineEventsPrev: 6,
    baselineEventsCurr: 6,
    wauPrev: 2,
    wauCurr: 2,
    topReasons: [
      { label: 'Steady baseline engagement', points: 0, detail: 'Low monthly cadence (6 → 6 events) is NOT falsely penalized' }
    ],
    recommendedAction: 'No intervention needed — keep monitoring against their own steady monthly baseline.',
    emailSubject: 'No outreach drafted — healthy steady cadence',
    emailDraft: 'This account matches its own historical baseline (6 → 6 monthly events). No outreach is queued so your team avoids spamming healthy customers.',
    whatsappDraft: 'No WhatsApp draft queued — steady baseline cadence.'
  }
];

const STAGES = [
  { id: 1, short: 'Connect Data', title: '1. Connect Data', icon: Database, durationLabel: '~10s' },
  { id: 2, short: 'Analyze Behaviour', title: '2. Analyze Behaviour', icon: Activity, durationLabel: '~12s' },
  { id: 3, short: 'Detect Risk', title: '3. Detect Churn Risk', icon: AlertTriangle, durationLabel: '~12s' },
  { id: 4, short: 'Prioritize', title: '4. Prioritize Customers', icon: ListOrdered, durationLabel: '~10s' },
  { id: 5, short: 'Actions', title: '5. Generate Retention Actions', icon: Sparkles, durationLabel: '~10s' },
  { id: 6, short: 'Human Approval', title: '6. Human Approval', icon: UserCheck, durationLabel: '~18s' },
  { id: 7, short: 'Track Outcomes', title: '7. Track Outcomes', icon: TrendingUp, durationLabel: '~12s' }
] as const;

const REAL_DATA_SOURCES = [
  { name: 'CSV / PDF Upload', category: 'Manual import', status: 'Available' },
  { name: 'Stripe', category: 'Billing & MRR', status: 'Available' },
  { name: 'PostHog', category: 'Product analytics', status: 'Available' },
  { name: 'Mixpanel', category: 'Product analytics', status: 'Available' },
  { name: 'Amplitude', category: 'Product analytics', status: 'Available' },
  { name: 'Google Analytics 4', category: 'Aggregate traffic', status: 'Available' },
  { name: 'Microsoft Clarity', category: 'Aggregate UX friction', status: 'Available' },
  { name: 'Intercom', category: 'Support tickets', status: 'Available' },
  { name: 'Resend / WhatsApp Cloud', category: 'Outbound channels', status: 'Available' }
];

export const InteractiveWorkflowDemo: React.FC<{
  onStartTrial: () => void;
}> = ({ onStartTrial }) => {
  const [stage, setStage] = useState<number>(1);
  const [isAutoPlaying, setIsAutoPlaying] = useState<boolean>(false);
  const [selectedAccountId, setSelectedAccountId] = useState<string>(ILLUSTRATIVE_ACCOUNTS[0].id);
  const [channel, setChannel] = useState<'email' | 'whatsapp'>('email');
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [isEditingDraft, setIsEditingDraft] = useState<boolean>(false);
  const [demoApproval, setDemoApproval] = useState<Record<string, 'pending' | 'approved' | 'dismissed'>>({});
  const [demoOutcome, setDemoOutcome] = useState<Record<string, 'pending' | 'recovered' | 'churned'>>({});

  const account = ILLUSTRATIVE_ACCOUNTS.find((a) => a.id === selectedAccountId) || ILLUSTRATIVE_ACCOUNTS[0];
  const draftKey = `${account.id}:${channel}`;
  const currentDraft = draftOverrides[draftKey] ?? (channel === 'email' ? account.emailDraft : account.whatsappDraft);
  const approvalState = demoApproval[account.id] || 'pending';
  const outcomeState = demoOutcome[account.id] || 'pending';

  useEffect(() => {
    if (!isAutoPlaying) return;
    const timer = window.setInterval(() => {
      setStage((prev) => {
        if (prev >= 7) {
          setIsAutoPlaying(false);
          return 7;
        }
        return prev + 1;
      });
    }, 9000);
    return () => window.clearInterval(timer);
  }, [isAutoPlaying]);

  const resetDemo = () => {
    setStage(1);
    setIsAutoPlaying(false);
    setSelectedAccountId(ILLUSTRATIVE_ACCOUNTS[0].id);
    setChannel('email');
    setDraftOverrides({});
    setIsEditingDraft(false);
    setDemoApproval({});
    setDemoOutcome({});
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
      {/* Top Disclosure Bar */}
      <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">Interactive Workflow Walkthrough</span>
          <span aria-hidden="true">·</span>
          <span>60–90 second self-guided tour</span>
          <span aria-hidden="true">·</span>
          <span className="text-amber-800 font-medium">Illustrative sample data only (no real emails sent)</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsAutoPlaying((p) => !p)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {isAutoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isAutoPlaying ? 'Pause Tour' : 'Auto-Play Tour'}</span>
          </button>
          <button
            type="button"
            onClick={resetDemo}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Reset walkthrough"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* 7-Stage Stepper */}
      <div className="px-4 py-3 border-b border-slate-200 overflow-x-auto scrollbar-none bg-white">
        <div className="flex items-center gap-1.5 min-w-max">
          {STAGES.map((s) => {
            const Icon = s.icon;
            const active = stage === s.id;
            const completed = stage > s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setIsAutoPlaying(false);
                  setStage(s.id);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-blue-900 text-white'
                    : completed
                    ? 'bg-slate-100 text-slate-900 hover:bg-slate-200/80'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{s.id}. {s.short}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Stage Content Body */}
      <div className="p-6 md:p-8 min-h-[380px] flex flex-col justify-between gap-6">
        {/* Stage 1: Connect Data */}
        {stage === 1 && (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-slate-500 mb-1">Stage 1 of 7 · Real product integrations</p>
              <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                Start with the billing, product, and support data you already have
              </h3>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                Upload a CSV or PDF in minutes, or connect existing integrations. Churnveda labels missing fields as <span className="font-semibold text-slate-800">Insufficient Data</span> instead of guessing scores.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {REAL_DATA_SOURCES.map((src) => (
                <div key={src.name} className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60">
                  <div className="text-xs font-semibold text-slate-900">{src.name}</div>
                  <div className="text-[11px] text-slate-500 mt-1">{src.category} · {src.status}</div>
                </div>
              ))}
            </div>
            <p className="text-xs text-slate-500">
              Note: GA4 and Microsoft Clarity provide aggregate site-level friction insights rather than per-account event logs; Churnveda displays them with that caveat.
            </p>
          </div>
        )}

        {/* Stage 2: Analyze Behaviour */}
        {stage === 2 && (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-slate-500 mb-1">Stage 2 of 7 · Customer-specific baselines</p>
              <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                Compare each customer against their own history, not a flat threshold
              </h3>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                A monthly billing customer using your app 6 times a month every month stays healthy. A daily power user dropping from 142 events to 39 events is flagged immediately.
              </p>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="py-3 px-4">Illustrative Account</th>
                    <th className="py-3 px-4">Lifecycle Stage</th>
                    <th className="py-3 px-4">Prior 30d Events</th>
                    <th className="py-3 px-4">Current 30d Events</th>
                    <th className="py-3 px-4">Active Users</th>
                    <th className="py-3 px-4">Baseline Verdict</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {ILLUSTRATIVE_ACCOUNTS.map((item) => {
                    const pct = Math.round(((item.baselineEventsCurr - item.baselineEventsPrev) / item.baselineEventsPrev) * 100);
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-semibold text-slate-900">{item.name}</td>
                        <td className="py-3 px-4 text-slate-600">{item.lifecycleStage}</td>
                        <td className="py-3 px-4 tabular-nums font-mono text-slate-700">{item.baselineEventsPrev}</td>
                        <td className="py-3 px-4 tabular-nums font-mono text-slate-900">{item.baselineEventsCurr}</td>
                        <td className="py-3 px-4 tabular-nums font-mono text-slate-700">{item.wauPrev} → {item.wauCurr}</td>
                        <td className="py-3 px-4 font-medium text-slate-800">
                          {pct === 0 ? 'Steady cadence (no false positive)' : `${pct}% vs own baseline`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Stage 3: Detect Churn Risk */}
        {stage === 3 && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-xl">
                <p className="text-xs font-medium text-slate-500 mb-1">Stage 3 of 7 · Explainable heuristic risk index</p>
                <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                  Every risk score shows the exact reasons and data confidence
                </h3>
                <p className="text-sm text-slate-600 mt-1.5">
                  Scores are rule-based heuristic indices (0–100) — never black-box probabilities presented as guaranteed churn.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {ILLUSTRATIVE_ACCOUNTS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedAccountId(a.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      selectedAccountId === a.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {a.name.replace(' (Illustrative)', '')}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
              <div className="p-5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2">
                <div className="text-xs font-medium text-slate-500">Heuristic Risk Index</div>
                <div className="text-4xl font-bold tracking-tight tabular-nums font-mono text-slate-900">
                  {account.heuristicScore}<span className="text-lg font-medium text-slate-400">/100</span>
                </div>
                <div className="text-xs text-slate-600">
                  Confidence: <span className="font-semibold text-slate-900">{account.confidence}</span> · Stage: <span className="font-semibold text-slate-900">{account.lifecycleStage}</span>
                </div>
              </div>
              <div className="md:col-span-2 divide-y divide-slate-200 border border-slate-200 rounded-xl px-5">
                {account.topReasons.map((r) => (
                  <div key={r.label} className="py-3.5 flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{r.label}</div>
                      <div className="text-xs text-slate-600 mt-0.5">{r.detail}</div>
                    </div>
                    <div className="text-xs font-mono tabular-nums font-semibold text-slate-700 whitespace-nowrap shrink-0">
                      {r.points > 0 ? `+${r.points} pts` : '0 pts'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Stage 4: Prioritize Customers */}
        {stage === 4 && (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-slate-500 mb-1">Stage 4 of 7 · Revenue-weighted daily focus</p>
              <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                Help Customer Success focus on the accounts that matter most today
              </h3>
              <p className="text-sm text-slate-600 mt-2">
                Combine MRR exposure, heuristic risk index, lifecycle stage, and days until renewal so your team starts every morning with a clear shortlist.
              </p>
            </div>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
              {[...ILLUSTRATIVE_ACCOUNTS]
                .sort((a, b) => b.heuristicScore * b.mrr - a.heuristicScore * a.mrr)
                .map((item, idx) => (
                  <div key={item.id} className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/70">
                    <div className="flex items-center gap-4 min-w-0">
                      <span className="text-sm font-mono tabular-nums font-bold text-slate-400">0{idx + 1}</span>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900">{item.name}</div>
                        <div className="text-xs text-slate-500">
                          {item.plan} · {item.lifecycleStage} · Renewal in {item.renewalDays} days
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-6 text-right">
                      <div>
                        <div className="text-[11px] text-slate-500">MRR Exposure</div>
                        <div className="text-sm font-mono tabular-nums font-semibold text-slate-900">${item.mrr.toLocaleString()}/mo</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Risk Index</div>
                        <div className="text-sm font-mono tabular-nums font-bold text-slate-900">{item.heuristicScore}/100</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAccountId(item.id);
                          setStage(6);
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-800 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Review Draft
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* Stage 5: Generate Retention Actions */}
        {stage === 5 && (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-slate-500 mb-1">Stage 5 of 7 · Context-specific playbooks</p>
              <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                Recommend the right next step for the actual reason behind the risk
              </h3>
              <p className="text-sm text-slate-600 mt-2">
                Churnveda separates onboarding friction, open support blockers, missed workflows, and healthy steady accounts — so recommendations match the customer’s real situation.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {ILLUSTRATIVE_ACCOUNTS.map((item) => (
                <div key={item.id} className="p-5 rounded-xl border border-slate-200 flex flex-col justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-slate-500">{item.lifecycleStage} · {item.heuristicScore}/100</div>
                    <h4 className="text-base font-semibold text-slate-900 mt-1">{item.name}</h4>
                    <p className="text-sm text-slate-600 mt-2 leading-relaxed">{item.recommendedAction}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAccountId(item.id);
                      setStage(6);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-900 hover:underline cursor-pointer w-fit"
                  >
                    <span>Open draft for approval</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Stage 6: Human Approval */}
        {stage === 6 && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-xl">
                <p className="text-xs font-medium text-slate-500 mb-1">Stage 6 of 7 · Human-in-the-loop control</p>
                <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                  Nothing is sent until a human edits and approves it
                </h3>
                <p className="text-sm text-slate-600 mt-1.5">
                  Try switching between Email and WhatsApp, editing the text, and clicking Approve. This is a <span className="font-semibold text-slate-800">demo preview</span> — no external message is sent.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => { setChannel('email'); setIsEditingDraft(false); }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                    channel === 'email' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  Email Draft
                </button>
                <button
                  type="button"
                  onClick={() => { setChannel('whatsapp'); setIsEditingDraft(false); }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                    channel === 'whatsapp' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  WhatsApp Draft
                </button>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/50 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 border-b border-slate-200 pb-3">
                <div>
                  <span className="font-semibold text-slate-900">To:</span> {account.name}
                  {channel === 'email' && (
                    <>
                      <span className="mx-2" aria-hidden="true">·</span>
                      <span className="font-semibold text-slate-900">Subject:</span> {account.emailSubject}
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setIsEditingDraft((e) => !e)}
                  className="inline-flex items-center gap-1 text-blue-900 font-semibold hover:underline cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>{isEditingDraft ? 'Done Editing' : 'Edit Draft'}</span>
                </button>
              </div>

              {isEditingDraft ? (
                <textarea
                  value={currentDraft}
                  onChange={(e) => setDraftOverrides((prev) => ({ ...prev, [draftKey]: e.target.value }))}
                  rows={6}
                  className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-900/20 focus:border-blue-900"
                />
              ) : (
                <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 leading-relaxed">{currentDraft}</pre>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                <div className="text-xs text-slate-600">
                  Demo status:{' '}
                  <span className="font-semibold text-slate-900">
                    {approvalState === 'approved'
                      ? 'Approved in demo (would queue via Resend/WhatsApp when connected — nothing sent)'
                      : approvalState === 'dismissed'
                      ? 'Dismissed in demo (no message queued)'
                      : 'Waiting for human approval'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDemoApproval((prev) => ({ ...prev, [account.id]: 'dismissed' }))}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={() => setDemoApproval((prev) => ({ ...prev, [account.id]: 'approved' }))}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-900 text-white hover:bg-blue-800 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve (Demo Only)
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Stage 7: Track Outcomes */}
        {stage === 7 && (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-slate-500 mb-1">Stage 7 of 7 · Honest outcome tracking</p>
              <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                Record what actually happened — never confuse estimates with saved revenue
              </h3>
              <p className="text-sm text-slate-600 mt-2">
                After outreach, your team marks each account as Recovered, Pending, or Churned. Only confirmed outcomes count toward real retention reporting.
              </p>
            </div>
            <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/50 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900">{account.name}</div>
                <div className="text-xs text-slate-600 mt-0.5">
                  Demo approval state: <span className="font-semibold text-slate-800">{approvalState}</span> · Recorded demo outcome: <span className="font-semibold text-slate-800">{outcomeState}</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDemoOutcome((p) => ({ ...p, [account.id]: 'recovered' }))}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                    outcomeState === 'recovered'
                      ? 'bg-emerald-900 text-white border-emerald-900'
                      : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Mark Recovered (Demo)
                </button>
                <button
                  type="button"
                  onClick={() => setDemoOutcome((p) => ({ ...p, [account.id]: 'churned' }))}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                    outcomeState === 'churned'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Mark Churned (Demo)
                </button>
              </div>
            </div>
            <div className="pt-1 flex flex-wrap items-center justify-between gap-4">
              <p className="text-xs text-slate-500">
                Ready to test this workflow on your own CSV or connected billing/analytics tools?
              </p>
              <button
                type="button"
                onClick={onStartTrial}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-blue-900 text-white hover:bg-blue-800 transition-colors cursor-pointer"
              >
                <span>Start 14-Day Free Trial — No Card Required</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Footer Step Controls */}
        <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => {
              setIsAutoPlaying(false);
              setStage((prev) => Math.max(1, prev - 1));
            }}
            disabled={stage === 1}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Previous Step
          </button>
          <span className="text-xs text-slate-500 tabular-nums">
            Step {stage} of 7
          </span>
          <button
            type="button"
            onClick={() => {
              setIsAutoPlaying(false);
              setStage((prev) => Math.min(7, prev + 1));
            }}
            disabled={stage === 7}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Next Step
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
