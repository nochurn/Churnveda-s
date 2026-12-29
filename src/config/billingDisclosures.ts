import { getPlanPricing, normalizePlanEdition, normalizePlanTier, PlanEdition } from './pricing';

export const ONE_TIME_PAYMENT_DISCLOSURE =
  'Secure checkout powered by Cashfree Payment Gateway. You are only charged the exact plan amount shown above when you confirm payment.';

export const RECURRING_MANDATE_DISCLOSURE =
  'Secure billing powered by Cashfree Payment Gateway. You can cancel or change your plan anytime in Billing Settings.';

export const USD_RECURRING_CARD_DISCLOSURE =
  'Plans are priced in USD (or fixed INR for Indian customers). Secure checkout is processed via Cashfree Payment Gateway.';

export const INR_FIXED_PAYMENT_DISCLOSURE =
  'Fixed INR pricing processed securely via Cashfree Payment Gateway (UPI, Cards, Netbanking, and Wallets).';

export const INR_MONTHLY_PAYMENT_DISCLOSURE =
  'Fixed monthly INR pricing processed securely via Cashfree Payment Gateway (UPI, Cards, Netbanking, and Wallets).';

export const PAYMENT_UNAVAILABLE_MESSAGE =
  'Cashfree checkout is currently unavailable. Please verify your Cashfree API credentials or try again shortly.';

export function getAuthoritativePlan(tier: string, edition?: PlanEdition | string) {
  const normalizedTier = normalizePlanTier(tier);
  const normalizedEdition = normalizePlanEdition(edition, 'standard');
  const pricing = getPlanPricing(normalizedTier, normalizedEdition);
  return {
    id: normalizedTier,
    tier: normalizedTier,
    edition: normalizedEdition,
    name: pricing.displayName,
    monthlyPrice: pricing.monthly.amountUsd,
    annualPrice: pricing.annual.monthlyEquivalentUsd,
    annualTotalPrice: pricing.annual.totalAmountUsd,
    monthlyPriceInr: pricing.monthly.amountInr,
    annualTotalPriceInr: pricing.annual.totalAmountInr,
    monthlyUsd: pricing.monthly.amountUsd,
    annualUsd: pricing.annual.totalAmountUsd,
    monthlyInr: pricing.monthly.amountInr,
    annualInr: pricing.annual.totalAmountInr,
    formattedMonthly: pricing.monthly.formatted,
    formattedAnnual: pricing.annual.formatted,
    formattedMonthlyInr: pricing.monthly.formattedInr,
    formattedAnnualInr: pricing.annual.formattedInr
  };
}
