import React, { useState } from 'react';
import { ArrowRight, ShieldCheck, Users, Check, Menu, X } from 'lucide-react';
import { InteractiveWorkflowDemo } from './InteractiveWorkflowDemo';

interface LandingPageViewProps {
  onNavigate: (view: string, params?: Record<string, string>) => void;
}

const STANDARD_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    monthly: '$99',
    annual: '$999/yr',
    audience: 'Early B2B SaaS teams up to 250 customers',
    highlights: [
      '250 customers monitored',
      'CSV & PDF imports plus 1 billing/CRM integration',
      'Daily retention brief & top 10 priorities',
      '150 drafted outreach messages per month'
    ]
  },
  {
    id: 'growth',
    name: 'Growth',
    monthly: '$199',
    annual: '$1,999/yr',
    audience: 'Growing CS teams managing higher-value renewals',
    highlights: [
      'Higher customer capacity & team workspaces',
      'Multi-source analytics (PostHog, Mixpanel, Amplitude)',
      'Explainable risk factors & workflow playbooks',
      'Human-approved Email & WhatsApp draft queues'
    ],
    featured: true
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    monthly: '$349',
    annual: '$3,490/yr',
    audience: 'Larger SaaS portfolios needing custom governance',
    highlights: [
      'Expanded customer limits & retention history',
      'Role-based access, audit logs & security controls',
      'Dedicated onboarding & early-access feedback loop',
      'Priority support & custom billing integration'
    ]
  }
];

export const LandingPageView: React.FC<LandingPageViewProps> = ({ onNavigate }) => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const scrollToSection = (id: string) => {
    setMobileNavOpen(false);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const navigateAndClose = (view: string, params?: Record<string, string>) => {
    setMobileNavOpen(false);
    onNavigate(view, params);
  };

  return (
    <div className="min-h-screen bg-white text-slate-900 flex flex-col">
      {/* Clean 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#landing"
            onClick={(e) => {
              e.preventDefault();
              setMobileNavOpen(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Churnveda
          </a>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => scrollToSection('workflow')}
              className="hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Workflow
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('demo')}
              className="hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Walkthrough
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('pricing')}
              className="hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('security')}
              className="hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Security
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('contact')}
              className="hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Contact
            </button>
          </nav>

          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            <button
              type="button"
              onClick={() => navigateAndClose('login')}
              className="hidden sm:inline-block text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap shrink-0"
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('signup', { plan: 'growth' })}
              className="px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-blue-900 text-white hover:bg-blue-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Start 14-Day Trial
            </button>
            <button
              type="button"
              aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileNavOpen}
              aria-controls="landing-mobile-nav"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="md:hidden p-2 rounded-lg text-slate-700 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              {mobileNavOpen ? <X className="w-5 h-5" aria-hidden="true" /> : <Menu className="w-5 h-5" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {/* Accessible Mobile Navigation Menu */}
        {mobileNavOpen && (
          <nav
            id="landing-mobile-nav"
            aria-label="Mobile navigation"
            className="md:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1 shadow-sm"
          >
            <button
              type="button"
              onClick={() => scrollToSection('workflow')}
              className="w-full text-left px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Workflow
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('demo')}
              className="w-full text-left px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Walkthrough
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('pricing')}
              className="w-full text-left px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('security')}
              className="w-full text-left px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Security
            </button>
            <button
              type="button"
              onClick={() => navigateAndClose('contact')}
              className="w-full text-left px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Contact
            </button>
            <div className="pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => navigateAndClose('login')}
                className="w-full text-left px-3 py-2 text-sm font-semibold text-blue-900 hover:bg-blue-50 rounded-lg cursor-pointer"
              >
                Log in
              </button>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-16 lg:pt-20 lg:pb-20">
          <div className="max-w-3xl space-y-6">
            <p className="text-xs font-medium text-slate-500">
              Built for B2B SaaS founders and Customer Success teams · Early-access cohort open
            </p>
            <h1 className="text-[clamp(2.25rem,4.2vw,3.5rem)] leading-[1.1] font-bold tracking-tight text-slate-900 [text-wrap:balance]">
              Spot silent SaaS churn before renewal — and keep a human in charge of every message.
            </h1>
            <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
              Most teams only notice churn after a cancellation email arrives. Churnveda watches billing, product usage, and support signals against each customer’s own baseline, explains why an account looks at risk, and prepares Email and WhatsApp drafts for your team to edit and approve.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('signup', { plan: 'growth' })}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold rounded-lg bg-blue-900 text-white hover:bg-blue-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Start 14-Day Free Trial</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('demo')}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold rounded-lg border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Try 60s Interactive Walkthrough</span>
              </button>
            </div>
            <p className="text-xs text-slate-500">
              No credit card required at signup · Cancel anytime · Fixed INR rates shown on Pricing page
            </p>
          </div>
        </section>

        {/* Problem & CS Team Positioning */}
        <section id="workflow" className="border-t border-slate-200 bg-slate-50/60">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-12">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 items-start">
              <div className="space-y-3">
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                  The problem Churnveda solves
                </h2>
                <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                  Renewal risk hides across disconnected tools: failed charges in Stripe or your billing system, quieter usage in PostHog or Mixpanel, and unresolved tickets in Intercom. Manually checking spreadsheets every week means high-value accounts slip away silently.
                </p>
              </div>
              <div className="space-y-3">
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
                  <Users className="w-5 h-5 text-blue-900 shrink-0" />
                  <span>Built to assist Customer Success — never replace it</span>
                </h2>
                <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                  Churnveda does the repetitive signal-gathering and first-drafting. Your founders and Customer Success managers keep the judgment, tone, and relationships — no message is ever sent without human review and approval.
                </p>
              </div>
            </div>

            {/* Clean 7-Step Flow Overview */}
            <div className="border-t border-slate-200 pt-10 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">The 7-step retention workflow</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  { n: '01', title: 'Connect Data', desc: 'CSV, PDF, billing, analytics & support' },
                  { n: '02', title: 'Analyze Behaviour', desc: 'Compare to each account’s own baseline' },
                  { n: '03', title: 'Detect Risk', desc: 'Explainable heuristic score & confidence' },
                  { n: '04', title: 'Prioritize', desc: 'Rank by MRR, urgency & renewal window' },
                  { n: '05', title: 'Actions', desc: 'Context-matched next step recommendations' },
                  { n: '06', title: 'Human Approval', desc: 'Edit and approve Email or WhatsApp drafts' },
                  { n: '07', title: 'Track Outcomes', desc: 'Log real Recovered vs Churned results' }
                ].map((step) => (
                  <div key={step.n} className="p-4 bg-white border border-slate-200 rounded-xl space-y-1.5">
                    <div className="text-xs font-mono tabular-nums text-slate-400 font-semibold">{step.n}</div>
                    <div className="text-sm font-semibold text-slate-900">{step.title}</div>
                    <p className="text-xs text-slate-600 leading-snug">{step.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive 7-Stage Product Walkthrough */}
        <section id="demo" className="border-t border-slate-200">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-6">
            <div className="max-w-2xl space-y-2">
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                Walk through the entire product in 60–90 seconds
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Click through all seven stages using realistic, clearly labeled illustrative accounts. Test draft editing, human approval, and outcome tracking before creating an account.
              </p>
            </div>
            <InteractiveWorkflowDemo onStartTrial={() => onNavigate('signup', { plan: 'growth' })} />
          </div>
        </section>

        {/* Transparent Working vs Early-Stage Honesty */}
        <section className="border-t border-slate-200 bg-slate-50/60">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="p-6 bg-white border border-slate-200 rounded-2xl space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <ShieldCheck className="w-4 h-4 text-blue-900" />
                  <span>What works today in Churnveda</span>
                </div>
                <ul className="space-y-2 text-sm text-slate-600">
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-800 mt-0.5 shrink-0" /><span>CSV/PDF customer import plus Stripe, PostHog, Mixpanel, Amplitude, GA4, Clarity, and Intercom connectors.</span></li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-800 mt-0.5 shrink-0" /><span>Baseline-relative heuristic risk scoring distinguishing onboarding accounts from established churn and flagging insufficient data honestly.</span></li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-800 mt-0.5 shrink-0" /><span>Human-approval message queues and workspace-isolated Early Access Feedback Loop tracking.</span></li>
                </ul>
              </div>
              <div className="p-6 bg-white border border-slate-200 rounded-2xl space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">What we do not overpromise</h3>
                <ul className="space-y-2 text-sm text-slate-600 leading-relaxed">
                  <li>Risk scores are transparent rule-based heuristic indices — not ML-calibrated churn probabilities until real customer cohorts provide historical outcome labels.</li>
                  <li>Projected ROI figures are scenario estimates only; Churnveda never reports simulated numbers as verified saved revenue.</li>
                  <li>We are onboarding a small early-access group of 5–10 SaaS teams closely so real workflows shape what we build next.</li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Transparent Pricing Preview */}
        <section id="pricing-preview" className="border-t border-slate-200">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-xl space-y-2">
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                  Straightforward pricing with a 14-day free trial
                </h2>
                <p className="text-sm sm:text-base text-slate-600">
                  No credit card required at signup. Save roughly 16% on annual billing. Fixed published INR rates are shown on the full pricing page.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('pricing')}
                className="text-sm font-semibold text-blue-900 hover:underline cursor-pointer whitespace-nowrap"
              >
                View full pricing & INR rates →
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {STANDARD_PLANS.map((plan) => (
                <div
                  key={plan.id}
                  className={`p-6 rounded-2xl border flex flex-col justify-between gap-6 ${
                    plan.featured ? 'border-blue-900 bg-slate-50/50' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="space-y-4">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-lg font-bold text-slate-900">{plan.name}</h3>
                        {plan.featured && (
                          <span className="text-xs font-semibold text-blue-900">Most common</span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-1">{plan.audience}</p>
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">{plan.monthly}</span>
                      <span className="text-xs text-slate-500">/month · or {plan.annual}</span>
                    </div>
                    <ul className="space-y-2 text-xs text-slate-700">
                      {plan.highlights.map((h) => (
                        <li key={h} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-slate-800 mt-0.5 shrink-0" />
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('signup', { plan: plan.id })}
                    className={`w-full py-2.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      plan.featured
                        ? 'bg-blue-900 text-white hover:bg-blue-800'
                        : 'bg-white text-slate-900 border border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Start 14-Day Free Trial
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Bottom Conversion Band */}
        <section className="border-t border-slate-200 bg-slate-900 text-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 flex flex-wrap items-center justify-between gap-6">
            <div className="max-w-xl space-y-2">
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
                See which accounts need attention before your next renewal cycle.
              </h2>
              <p className="text-sm text-slate-300">
                Upload a CSV or connect your billing & analytics tools in minutes. Every outreach draft waits for your team’s approval.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('signup', { plan: 'growth' })}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold rounded-lg bg-white text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>Start 14-Day Free Trial</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>© {new Date().getFullYear()} Churnveda. All rights reserved.</span>
          <div className="flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => onNavigate('pricing')} className="hover:text-slate-900 cursor-pointer">Pricing</button>
            <button type="button" onClick={() => onNavigate('security')} className="hover:text-slate-900 cursor-pointer">Security</button>
            <button type="button" onClick={() => onNavigate('privacy')} className="hover:text-slate-900 cursor-pointer">Privacy</button>
            <button type="button" onClick={() => onNavigate('terms')} className="hover:text-slate-900 cursor-pointer">Terms</button>
            <button type="button" onClick={() => onNavigate('contact')} className="hover:text-slate-900 cursor-pointer">Contact</button>
            <button type="button" onClick={() => onNavigate('login')} className="hover:text-slate-900 cursor-pointer">Log in</button>
          </div>
        </div>
      </footer>
    </div>
  );
};
