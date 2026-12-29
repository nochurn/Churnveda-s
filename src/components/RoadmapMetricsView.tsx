import React from 'react';
import { CheckCircle2, Clock, Calendar, TrendingUp, Target, Shield, Sparkles, ArrowRight } from 'lucide-react';
import { formatCurrency } from '../utils/formatters';

export const RoadmapMetricsView: React.FC = () => {
  const roadmapWeeks = [
    {
      week: 'Week 1',
      title: 'First-Value Onboarding & Action Queue',
      status: 'Completed',
      statusColor: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      items: [
        '4-step onboarding wizard with downloadable CSV template & instant 50-account demo seed',
        'Revenue-prioritized Action Queue formula (Priority = Risk × MRR Weight × Urgency Multiplier)',
        'Indian B2B SaaS accounts (QuickPay, CloudKite Pune, MetricPulse, FinVenture, ZetaFlow)',
        '1-click customized email script inspector with human-in-the-loop review disclaimer'
      ]
    },
    {
      week: 'Week 2',
      title: 'Beta Validation & Health Pillar Calibration',
      status: 'In Progress',
      statusColor: 'bg-blue-100 text-blue-800 border-blue-300',
      items: [
        '5-pillar health scoring model (Product 35%, Billing 25%, Support 15%, Relationship 15%, Engagement 10%)',
        'Transparent root-cause diagnosis ("Why is this customer high risk?") for every account',
        'Customer detail modal integration with 5-pillar breakdown meters and seat utilization flags',
        'Feedback weighting recalibration based on CSM false-alert reports'
      ]
    },
    {
      week: 'Week 3',
      title: 'Closed-Loop Outcome Tracking & Daily Digest',
      status: 'Active',
      statusColor: 'bg-indigo-100 text-indigo-800 border-indigo-300',
      items: [
        'Outcome tracking modal recording protected MRR for rescued accounts and 8 churn reasons for lost accounts',
        'Rescued vs. Churned Cohort Performance Matrix with 30/60/90-day win-rates',
        'Root-cause churn attribution analytics with concrete preventative product fixes',
        'AI prompt tuning loop syncing proven customer success playbooks back into Gemini prompts'
      ]
    },
    {
      week: 'Week 4',
      title: 'Payment Provider & HubSpot Live Sync & ROI Reports',
      status: 'Ready for Rollout',
      statusColor: 'bg-purple-100 text-purple-800 border-purple-300',
      items: [
        'Payment provider webhooks for payment failed, subscription updated, and smart retry tracking',
        'HubSpot deal stage & ticket sync to monitor champion departures and open CS issues',
        'Board-ready executive PDF report generator calculating net retained revenue (NRR)',
        'Logical workspace isolation, customer data purge trigger, and privacy disclosures'
      ]
    }
  ];

  const successMetrics = [
    {
      label: 'Time to First Value',
      current: 'Not measured yet',
      target: '≤ 8 mins',
      status: 'Tracking Needed',
      statusType: 'pending',
      desc: 'Median time from signup to reviewing a first evidence-backed retention action with an early-access team.'
    },
    {
      label: 'First-Session Data Connection',
      current: 'Not measured yet',
      target: '≥ 70%',
      status: 'Tracking Needed',
      statusType: 'pending',
      desc: 'Share of new early-access workspaces connecting billing, product analytics, or real CSV data on day 1.'
    },
    {
      label: 'Week-1 Action Execution Rate',
      current: 'Not measured yet',
      target: '≥ 60%',
      status: 'Tracking Needed',
      statusType: 'pending',
      desc: 'Teams approving and sending at least one contextual retention follow-up within 7 days.'
    },
    {
      label: 'Weekly Active Usage',
      current: 'Not measured yet',
      target: '≥ 45%',
      status: 'Tracking Needed',
      statusType: 'pending',
      desc: 'Early-access teams returning weekly to review risk changes and log intervention outcomes.'
    },
    {
      label: 'Actual Verified Saved MRR',
      current: 'Live data only',
      target: 'Track in Outcomes',
      status: 'Cohort Pending',
      statusType: 'pending',
      desc: 'Measured strictly from customer-confirmed rescued accounts in Closed-Loop Learning — never estimated.'
    },
    {
      label: 'Paid Conversion Willingness',
      current: 'Not measured yet',
      target: 'Validate with 5–10 teams',
      status: 'Cohort Pending',
      statusType: 'pending',
      desc: 'Validated only after early-access teams confirm retained value and convert to Standard plans ($99 / $199 / $349).'
    }
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-900 text-white rounded-2xl p-6 shadow-md border border-slate-800">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-blue-700/60 text-blue-200 border border-blue-400/30 text-xs font-black uppercase tracking-wider flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5 text-blue-300" />
              Product Strategy & Early-Access Targets
            </span>
            <span className="text-xs text-blue-300 font-medium">Evidence-First Tracking</span>
          </div>
          <h1 className="text-2xl font-black tracking-tight">
            From "Churn Prediction Dashboard" to "Retention Operating System"
          </h1>
          <p className="text-xs text-blue-200/90 max-w-2xl leading-relaxed">
            Target milestones for our first 5–10 early-access SaaS teams. No placeholder validation numbers are displayed here — metrics update only when backed by real customer outcomes.
          </p>
        </div>
      </div>

      {/* Success Metrics Grid */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-emerald-600" />
          Early-Access Validation Targets (Live Measurement Pending)
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {successMetrics.map((metric, idx) => (
            <div
              key={idx}
              className="bg-white rounded-xl border border-gray-200 p-4 shadow-xs space-y-2"
            >
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-semibold text-gray-600">{metric.label}</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
                  {metric.status}
                </span>
              </div>

              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-lg font-black text-gray-900">{metric.current}</span>
                <span className="text-xs text-gray-500">Target: {metric.target}</span>
              </div>

              <p className="text-[11px] text-gray-500 leading-relaxed">
                {metric.desc}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* 4-Week Roadmap Timeline */}
      <div className="space-y-3 pt-2">
        <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
          <Calendar className="w-4 h-4 text-blue-600" />
          4-Week Product Execution Roadmap
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {roadmapWeeks.map((week, idx) => (
            <div
              key={idx}
              className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs flex flex-col justify-between space-y-4"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-gray-400 uppercase tracking-wider">
                    {week.week}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${week.statusColor}`}
                  >
                    {week.status}
                  </span>
                </div>

                <h4 className="font-bold text-gray-900 text-sm leading-tight">
                  {week.title}
                </h4>

                <ul className="space-y-2 text-[11px] text-gray-600 pt-1">
                  {week.items.map((item, itemIdx) => (
                    <li key={itemIdx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-2 border-t border-gray-100 text-[10px] text-gray-400 font-medium">
                Milestone {idx + 1} of 4
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
