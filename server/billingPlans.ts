import type { AuthoritativeBillingPlanRecord } from '../src/config/pricing.ts';
import { isStagingRuntime, KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS } from './stagingGuard.ts';

/**
 * Server-only builder for Razorpay billing plan records.
 * Reads Razorpay plan IDs strictly from server-side environment variables.
 * Never reuses legacy $29/$290/$79/$790 Razorpay Plan IDs for Standard Starter ($99/$999) or Growth ($199/$1,999).
 * Preserves existing Enterprise ($349/$3,490) Plan IDs and reads separate env vars for Founding Member Edition Plan IDs.
 * In staging runtime, production plan ID fallbacks are disabled and live plan IDs are rejected.
 */
export function buildAuthoritativeBillingPlans(): AuthoritativeBillingPlanRecord[] {
  const now = new Date().toISOString();
  const env = process.env;
  const isStaging = isStagingRuntime(env);
  const resolvePlanId = (candidates: Array<string | undefined>, prodFallback: string): string => {
    for (const raw of candidates) {
      const val = (raw || '').trim();
      if (!val) continue;
      if (isStaging && KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS.has(val)) {
        throw new Error(`[Staging Isolation] Refusing production Razorpay plan ID "${val}" in staging.`);
      }
      return val;
    }
    return isStaging ? '' : prodFallback;
  };
  return [
    // =========================================================================
    // STANDARD EDITION (Regular Pricing — Default Edition)
    // Never reuse legacy $29/$290/$79/$790 Razorpay Plan IDs for $99/$999/$199/$1,999 plans.
    // =========================================================================
    {
      id: 'plan_tier_starter_monthly',
      name: 'Churnveda Starter (Standard) — Monthly',
      tier: 'starter',
      plan_edition: 'standard',
      billing_cycle: 'monthly',
      billing_interval: 'monthly',
      amount_usd: 99,
      amount_cents: 9900,
      amount_inr: 9409,
      amount_paise: 940900,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$99/month',
      formattedInr: '₹9,409/month',
      checkout_label: '$99 USD / month',
      checkout_label_inr: '₹9,409 INR / month',
      discountDescription: 'Standard Regular Pricing — Monthly',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_STARTER_MONTHLY_PLAN_ID, env.RAZORPAY_PLAN_STARTER_MONTHLY], ''),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_starter_annual',
      name: 'Churnveda Starter (Standard) — Annual',
      tier: 'starter',
      plan_edition: 'standard',
      billing_cycle: 'annual',
      billing_interval: 'annual',
      amount_usd: 999,
      amount_cents: 99900,
      amount_inr: 94945,
      amount_paise: 9494500,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$999/year',
      formattedInr: '₹94,945/year',
      checkout_label: '$999 USD / year (Save $189/yr)',
      checkout_label_inr: '₹94,945 INR / year (Save ₹17,963/yr)',
      discountDescription: 'Standard Regular Pricing — Annual (Save ~16%)',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_STARTER_ANNUAL_PLAN_ID, env.RAZORPAY_PLAN_STARTER_YEARLY, env.RAZORPAY_PLAN_STARTER_ANNUAL], ''),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_growth_monthly',
      name: 'Churnveda Growth (Standard) — Monthly',
      tier: 'growth',
      plan_edition: 'standard',
      billing_cycle: 'monthly',
      billing_interval: 'monthly',
      amount_usd: 199,
      amount_cents: 19900,
      amount_inr: 18913,
      amount_paise: 1891300,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$199/month',
      formattedInr: '₹18,913/month',
      checkout_label: '$199 USD / month',
      checkout_label_inr: '₹18,913 INR / month',
      discountDescription: 'Standard Regular Pricing — Monthly',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_GROWTH_MONTHLY_PLAN_ID, env.RAZORPAY_PLAN_GROWTH_MONTHLY], ''),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_growth_annual',
      name: 'Churnveda Growth (Standard) — Annual',
      tier: 'growth',
      plan_edition: 'standard',
      billing_cycle: 'annual',
      billing_interval: 'annual',
      amount_usd: 1999,
      amount_cents: 199900,
      amount_inr: 189985,
      amount_paise: 18998500,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$1,999/year',
      formattedInr: '₹1,89,985/year',
      checkout_label: '$1,999 USD / year (Save $389/yr)',
      checkout_label_inr: '₹1,89,985 INR / year (Save ₹36,971/yr)',
      discountDescription: 'Standard Regular Pricing — Annual (Save ~16%)',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_GROWTH_ANNUAL_PLAN_ID, env.RAZORPAY_PLAN_GROWTH_YEARLY, env.RAZORPAY_PLAN_GROWTH_ANNUAL], ''),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    },

    // =========================================================================
    // LEGACY FOUNDING MEMBER RECORDS (DISCONTINUED — is_active: false)
    // Kept inactive solely for historical record lookup compatibility.
    // =========================================================================
    {
      id: 'plan_tier_starter_founding_monthly',
      name: 'Churnveda Starter (Founding Member Edition) — Monthly',
      tier: 'starter',
      plan_edition: 'founding',
      billing_cycle: 'monthly',
      billing_interval: 'monthly',
      amount_usd: 19,
      amount_cents: 1900,
      amount_inr: 1806,
      amount_paise: 180600,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$19/month',
      formattedInr: '₹1,806/month',
      checkout_label: '$19 USD / month',
      checkout_label_inr: '₹1,806 INR / month',
      discountDescription: 'Founding Member Edition — Exclusive Early Customer Pricing',
      razorpay_plan_id: (env.RAZORPAY_FOUNDING_STARTER_MONTHLY_PLAN_ID || env.RAZORPAY_PLAN_FOUNDING_STARTER_MONTHLY || '').trim(),
      is_active: false,
      is_founding_offer: true,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_starter_founding_annual',
      name: 'Churnveda Starter (Founding Member Edition) — Annual',
      tier: 'starter',
      plan_edition: 'founding',
      billing_cycle: 'annual',
      billing_interval: 'annual',
      amount_usd: 190,
      amount_cents: 19000,
      amount_inr: 18058,
      amount_paise: 1805800,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$190/year',
      formattedInr: '₹18,058/year',
      checkout_label: '$190 USD / year (2 months free)',
      checkout_label_inr: '₹18,058 INR / year (2 months free)',
      discountDescription: 'Founding Member Edition — 2 months free (10 months of monthly price)',
      razorpay_plan_id: (env.RAZORPAY_FOUNDING_STARTER_ANNUAL_PLAN_ID || env.RAZORPAY_PLAN_FOUNDING_STARTER_ANNUAL || '').trim(),
      is_active: false,
      is_founding_offer: true,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_growth_founding_monthly',
      name: 'Churnveda Growth (Founding Member Edition) — Monthly',
      tier: 'growth',
      plan_edition: 'founding',
      billing_cycle: 'monthly',
      billing_interval: 'monthly',
      amount_usd: 59,
      amount_cents: 5900,
      amount_inr: 5607,
      amount_paise: 560700,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$59/month',
      formattedInr: '₹5,607/month',
      checkout_label: '$59 USD / month',
      checkout_label_inr: '₹5,607 INR / month',
      discountDescription: 'Founding Member Edition — Exclusive Early Customer Pricing',
      razorpay_plan_id: (env.RAZORPAY_FOUNDING_GROWTH_MONTHLY_PLAN_ID || env.RAZORPAY_PLAN_FOUNDING_GROWTH_MONTHLY || '').trim(),
      is_active: false,
      is_founding_offer: true,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_growth_founding_annual',
      name: 'Churnveda Growth (Founding Member Edition) — Annual',
      tier: 'growth',
      plan_edition: 'founding',
      billing_cycle: 'annual',
      billing_interval: 'annual',
      amount_usd: 590,
      amount_cents: 59000,
      amount_inr: 56073,
      amount_paise: 5607300,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$590/year',
      formattedInr: '₹56,073/year',
      checkout_label: '$590 USD / year (2 months free)',
      checkout_label_inr: '₹56,073 INR / year (2 months free)',
      discountDescription: 'Founding Member Edition — 2 months free (10 months of monthly price)',
      razorpay_plan_id: (env.RAZORPAY_FOUNDING_GROWTH_ANNUAL_PLAN_ID || env.RAZORPAY_PLAN_FOUNDING_GROWTH_ANNUAL || '').trim(),
      is_active: false,
      is_founding_offer: true,
      created_at: now,
      updated_at: now
    },

    // =========================================================================
    // ENTERPRISE (Unchanged Pricing)
    // =========================================================================
    {
      id: 'plan_tier_pro_monthly',
      name: 'Churnveda Enterprise — Monthly',
      tier: 'pro',
      plan_edition: 'standard',
      billing_cycle: 'monthly',
      billing_interval: 'monthly',
      amount_usd: 349,
      amount_cents: 34900,
      amount_inr: 33169,
      amount_paise: 3316900,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$349/month',
      formattedInr: '₹33,169/month',
      checkout_label: '$349 USD / month',
      checkout_label_inr: '₹33,169 INR / month',
      discountDescription: 'Fixed monthly billing in USD (International) / INR (India)',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_ENTERPRISE_MONTHLY_PLAN_ID, env.RAZORPAY_PLAN_ENTERPRISE_MONTHLY, env.RAZORPAY_PLAN_PRO_MONTHLY], 'plan_U1vwty43aSFOmP'),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 'plan_tier_pro_annual',
      name: 'Churnveda Enterprise — Annual',
      tier: 'pro',
      plan_edition: 'standard',
      billing_cycle: 'annual',
      billing_interval: 'annual',
      amount_usd: 3490,
      amount_cents: 349000,
      amount_inr: 331690,
      amount_paise: 33169000,
      currency: 'USD',
      currency_inr: 'INR',
      formatted: '$3,490/year',
      formattedInr: '₹331,690/year',
      checkout_label: '$3,490 USD / year (2 months free)',
      checkout_label_inr: '₹331,690 INR / year (2 months free)',
      discountDescription: '2 months free — 10 months of monthly price',
      razorpay_plan_id: resolvePlanId([env.RAZORPAY_ENTERPRISE_ANNUAL_PLAN_ID, env.RAZORPAY_PLAN_ENTERPRISE_YEARLY, env.RAZORPAY_PLAN_PRO_ANNUAL], 'plan_U1w0VddfSIKKQG'),
      is_active: true,
      is_founding_offer: false,
      created_at: now,
      updated_at: now
    }
  ];
}

