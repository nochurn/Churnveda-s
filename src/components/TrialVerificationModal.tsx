import React, { useState } from 'react';
import {
  ShieldCheck,
  Calendar,
  Lock,
  AlertCircle,
  X,
  ArrowRight,
  Sparkles,
  RefreshCw,
  Smartphone,
  CreditCard,
  Building2,
  Wallet
} from 'lucide-react';
import { apiService, CashfreeStatusResponse } from '../services/api';
import { authService } from '../services/authService';
import {
  INR_FIXED_PAYMENT_DISCLOSURE,
  ONE_TIME_PAYMENT_DISCLOSURE,
  PAYMENT_UNAVAILABLE_MESSAGE,
  USD_RECURRING_CARD_DISCLOSURE,
  getAuthoritativePlan
} from '../config/billingDisclosures';
import { getEditionLabel, getEditionMarketing, PlanEdition } from '../config/pricing';
import { openCashfreeCheckout } from '../utils/cashfree';

interface TrialVerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  tier: 'starter' | 'growth' | 'pro';
  billingCycle: 'monthly' | 'annual';
  currency?: 'USD' | 'INR';
  planEdition?: PlanEdition;
  isFoundingOffer?: boolean;
  onSuccess: (result: {
    tier: string;
    billing_cycle: string;
    plan_edition?: PlanEdition;
    autopay_status?: string;
    autopay_authorized?: boolean;
    trial_ends_at: string;
    message: string;
  }) => void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export const TrialVerificationModal: React.FC<TrialVerificationModalProps> = ({
  isOpen,
  onClose,
  tier,
  billingCycle,
  currency = 'USD',
  onSuccess,
  onShowToast
}) => {
  const currentUser = authService.getCurrentUser();
  const resolvedEdition: PlanEdition = 'standard';
  const editionLabel = getEditionLabel(resolvedEdition);
  const editionMarketing = getEditionMarketing(resolvedEdition);

  const [name, setName] = useState(currentUser?.name || '');
  const [email, setEmail] = useState(currentUser?.email || '');
  const [customerPhone, setCustomerPhone] = useState(currentUser?.phone || '');
  const [isLoading, setIsLoading] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [cashfreeStatus, setCashfreeStatus] = useState<CashfreeStatusResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [displayRate, setDisplayRate] = useState<string>('1 USD = ₹95.04');
  const [paymentCurrency, setPaymentCurrency] = useState<'USD' | 'INR'>('INR');
  const [currencyNotice, setCurrencyNotice] = useState<string | null>(null);

  React.useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setCurrencyNotice(null);
    setConsentAccepted(false);
    setName(currentUser?.name || '');
    setEmail(currentUser?.email || '');
    if (currentUser?.phone && !customerPhone) {
      setCustomerPhone(currentUser.phone);
    }
    // Start with the parent's currency only if Cashfree hasn't already marked it unsupported
    const initialCurrency: 'INR' | 'USD' = 'INR';
    setPaymentCurrency(initialCurrency);

    let cancelled = false;
    setIsCheckingStatus(true);
    apiService
      .getCashfreeStatus()
      .then((status) => {
        if (cancelled) return;
        setCashfreeStatus(status);
        const supported: Array<'INR' | 'USD'> =
          status?.supportedCurrencies?.length ? status.supportedCurrencies : ['INR'];
        if (currency === 'USD' && supported.includes('USD')) {
          setPaymentCurrency('USD');
        } else if (currency === 'USD' && !supported.includes('USD')) {
          setPaymentCurrency('INR');
          setCurrencyNotice('USD is not enabled on this Cashfree merchant account yet. Switched to fixed INR pricing.');
        } else if (!supported.includes(initialCurrency)) {
          setPaymentCurrency(supported[0] || 'INR');
        }
      })
      .catch(() => {
        if (!cancelled) setCashfreeStatus(null);
      })
      .finally(() => {
        if (!cancelled) setIsCheckingStatus(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, currency]);

  React.useEffect(() => {
    apiService
      .fetchExchangeRate()
      .then((res) => {
        if (res.rate) {
          setDisplayRate(res.displayRate || `1 USD = ₹${res.rate.toFixed(2)}`);
        }
      })
      .catch(() => {});
  }, []);

  if (!isOpen) return null;

  const authoritativePlan = getAuthoritativePlan(tier, resolvedEdition);
  const isInrSelected = paymentCurrency === 'INR';
  const authoritativePrice = isInrSelected
    ? billingCycle === 'annual'
      ? authoritativePlan.formattedAnnualInr
      : authoritativePlan.formattedMonthlyInr
    : billingCycle === 'annual'
      ? authoritativePlan.formattedAnnual
      : authoritativePlan.formattedMonthly;

  const billingPeriodLabel = billingCycle === 'annual' ? 'Annual' : 'Monthly';
  const isCashfreeReady = Boolean(cashfreeStatus?.configured);
  const cashfreeModeLabel = cashfreeStatus?.mode === 'production' ? 'Live' : 'Sandbox';
  const nextRenewalDate = new Date(
    Date.now() + (billingCycle === 'annual' ? 365 : 30) * 86400000
  ).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  });

  const activeDisclosure = isInrSelected
    ? `${ONE_TIME_PAYMENT_DISCLOSURE} ${INR_FIXED_PAYMENT_DISCLOSURE}`
    : USD_RECURRING_CARD_DISCLOSURE;

  const ctaLabel = isCheckingStatus
    ? 'Checking Cashfree Status...'
    : isCashfreeReady
      ? `Pay ${authoritativePrice} via Cashfree (${cashfreeModeLabel})`
      : 'Cashfree Checkout Unavailable';

  const handleStartCheckout = async () => {
    setErrorMessage(null);

    if (!isCashfreeReady) {
      setErrorMessage(PAYMENT_UNAVAILABLE_MESSAGE);
      onShowToast?.(PAYMENT_UNAVAILABLE_MESSAGE, 'info');
      return;
    }

    if (!consentAccepted) {
      setErrorMessage('Please confirm the billing disclosure before proceeding.');
      return;
    }

    const cleanPhone = customerPhone.replace(/\D/g, '');
    if (cleanPhone.length < 10 || cleanPhone.length > 15) {
      setErrorMessage('Please enter a valid 10–15 digit phone number for Cashfree checkout.');
      return;
    }

    setIsLoading(true);
    try {
      const order = await apiService.createCashfreeOrder({
        tier,
        billingCycle,
        currency: paymentCurrency,
        customerPhone: cleanPhone
      });

      const checkoutResult = await openCashfreeCheckout({
        paymentSessionId: order.paymentSessionId,
        mode: order.mode,
        redirectTarget: '_modal'
      });

      if (checkoutResult?.error) {
        const msg = checkoutResult.error.message || 'Cashfree checkout was cancelled or failed.';
        setErrorMessage(msg);
        onShowToast?.(msg, 'error');
        return;
      }

      onShowToast?.('Verifying payment with Cashfree...', 'info');
      const verified = await apiService.verifyCashfreeOrder(order.orderId);

      if (!verified?.verified) {
        const msg = verified?.error || 'Payment has not been completed yet.';
        setErrorMessage(msg);
        onShowToast?.(msg, 'info');
        return;
      }

      const trialEndsAt = verified.subscription?.current_period_end || new Date(
        Date.now() + (billingCycle === 'annual' ? 365 : 30) * 86400000
      ).toISOString();

      authService.updateSubscriptionState('active', tier, {
        planEdition: resolvedEdition,
        autopayStatus: 'authenticated',
        trialEndDate: trialEndsAt
      });

      const successMessage = verified.message || `Payment verified via Cashfree! ${authoritativePlan.name} is now active.`;
      onShowToast?.(successMessage, 'success');
      onSuccess({
        tier,
        billing_cycle: billingCycle,
        plan_edition: resolvedEdition,
        autopay_status: 'authenticated',
        autopay_authorized: true,
        trial_ends_at: trialEndsAt,
        message: successMessage
      });
      onClose();
    } catch (err: any) {
      const rawMsg = String(err?.message || 'Unable to start Cashfree checkout.');
      const isCurrencyDisabled =
        err?.data?.code === 'CURRENCY_NOT_ENABLED' ||
        /currency not enabled/i.test(rawMsg);
      if (isCurrencyDisabled) {
        setPaymentCurrency('INR');
        setConsentAccepted(false);
        setCashfreeStatus((prev) =>
          prev
            ? {
                ...prev,
                supportedCurrencies: Array.isArray(err?.data?.supportedCurrencies)
                  ? err.data.supportedCurrencies
                  : ['INR']
              }
            : prev
        );
        const notice =
          'USD is not enabled on this Cashfree merchant account yet. Switched to INR — please review the INR amount and confirm to continue.';
        setCurrencyNotice(notice);
        setErrorMessage(notice);
        onShowToast?.(notice, 'info');
        return;
      }
      setErrorMessage(rawMsg);
      onShowToast?.(rawMsg, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const isUsdSupported = !cashfreeStatus || cashfreeStatus.supportedCurrencies.includes('USD');

  return (
    <div
      id="trial-verification-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/60 backdrop-blur-xs animate-in fade-in duration-200 overflow-y-auto"
    >
      <div
        id="trial-verification-modal-card"
        className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-gray-100 overflow-hidden my-6"
      >
        {/* Top Header */}
        <div className="bg-[#1E3A8A] text-white p-6 relative">
          <button
            type="button"
            id="close-trial-modal-btn"
            onClick={onClose}
            aria-label="Close checkout modal"
            className="absolute top-4 right-4 p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-white/15 text-blue-100 mb-2">
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            <span>
              Cashfree Checkout · {isCheckingStatus ? 'Checking Availability' : isCashfreeReady ? `${cashfreeModeLabel} Mode` : 'Temporarily Unavailable'}
            </span>
          </div>

          <h2 className="text-xl font-bold tracking-tight">
            Activate {authoritativePlan.name} Plan
          </h2>
          <p className="text-xs text-blue-100 mt-1">
            {authoritativePlan.name} ({editionLabel}) · {billingCycle === 'annual' ? 'Annual Billing' : 'Monthly Billing'} · {authoritativePrice}
          </p>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-4">
          {/* Selected Plan Card */}
          <div
            id="selected-plan-card"
            className="bg-blue-50/90 border border-blue-200 rounded-xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-blue-200/70">
              <div>
                <span className="text-[11px] text-gray-500 font-medium block">Selected Plan &amp; Edition</span>
                <span className="text-sm font-bold text-blue-900">
                  {authoritativePlan.name} — {editionLabel}
                </span>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
                {editionMarketing.badge}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-gray-500 block text-[11px]">Billing Cycle:</span>
                <strong className="text-gray-900 font-bold text-sm">
                  {billingPeriodLabel}
                </strong>
              </div>
              <div>
                <span className="text-gray-500 block text-[11px]">Charge Today:</span>
                <strong className="text-blue-950 font-bold text-sm">
                  {isCashfreeReady ? authoritativePrice : 'Unavailable'}
                </strong>
                <span className="block text-[10px] text-gray-500">
                  {isCheckingStatus
                    ? 'Checking checkout availability...'
                    : isCashfreeReady
                      ? `Charged via Cashfree (${cashfreeModeLabel})`
                      : 'Online checkout temporarily unavailable'}
                </span>
              </div>
            </div>

            {/* Region / Currency Selector */}
            <div className="pt-2 border-t border-blue-200/70 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-gray-600 font-medium">Payment Currency:</span>
                <div className="inline-flex rounded-lg bg-white border border-blue-200 p-0.5">
                  <button
                    type="button"
                    disabled={!isUsdSupported}
                    title={!isUsdSupported ? 'USD is not enabled on this Cashfree merchant account yet' : undefined}
                    onClick={() => {
                      setPaymentCurrency('USD');
                      setConsentAccepted(false);
                      setCurrencyNotice(null);
                      setErrorMessage(null);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                      !isUsdSupported
                        ? 'text-gray-400 cursor-not-allowed'
                        : !isInrSelected
                          ? 'bg-[#1E3A8A] text-white cursor-pointer'
                          : 'text-gray-600 hover:text-gray-900 cursor-pointer'
                    }`}
                  >
                    {isUsdSupported ? 'Global (USD)' : 'USD (Not Enabled)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentCurrency('INR');
                      setConsentAccepted(false);
                      setErrorMessage(null);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                      isInrSelected
                        ? 'bg-[#1E3A8A] text-white'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    India (₹ INR)
                  </button>
                </div>
              </div>
              {currencyNotice && (
                <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 font-medium">
                  {currencyNotice}
                </p>
              )}
              <p className="text-[10px] text-blue-900 font-medium">
                {isInrSelected
                  ? `Fixed INR pricing (${displayRate}). Pay securely using UPI, Cards, Netbanking, or Wallets via Cashfree.`
                  : 'Pay securely in USD with international or domestic cards via Cashfree Payment Gateway.'}
              </p>
            </div>
          </div>

          {/* Supported Payment Methods Display */}
          <div
            id="supported-payment-methods-box"
            className="bg-gray-50 rounded-xl p-3.5 border border-gray-200 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-800">
                {isInrSelected ? 'Supported INR Payment Methods:' : 'Supported USD Payment Methods:'}
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  isCashfreeReady
                    ? cashfreeStatus?.mode === 'production'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                    : 'bg-gray-200 text-gray-700'
                }`}
              >
                {isCashfreeReady ? `Cashfree ${cashfreeModeLabel}` : 'Unavailable'}
              </span>
            </div>

            {isInrSelected ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="flex items-center gap-1.5 p-2 bg-white rounded-lg border border-gray-200 text-xs font-medium text-gray-700">
                  <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="truncate">UPI</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 bg-white rounded-lg border border-gray-200 text-xs font-medium text-gray-700">
                  <CreditCard className="w-4 h-4 text-blue-600 shrink-0" />
                  <span className="truncate">Credit/Debit</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 bg-white rounded-lg border border-gray-200 text-xs font-medium text-gray-700">
                  <Building2 className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span className="truncate">Netbanking</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 bg-white rounded-lg border border-gray-200 text-xs font-medium text-gray-700">
                  <Wallet className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="truncate">Wallets</span>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 p-2.5 bg-white rounded-lg border border-blue-200 text-xs font-semibold text-blue-950">
                <CreditCard className="w-4 h-4 text-blue-700 shrink-0" />
                <span>International &amp; Domestic Cards (Visa, Mastercard, Amex)</span>
              </div>
            )}

            <p className="text-[11px] text-gray-600 font-medium">
              {activeDisclosure}
            </p>
          </div>

          {/* Billing Period Transparency */}
          <div className="bg-gray-50/60 rounded-xl p-3 border border-gray-200/80 space-y-1.5 text-xs text-gray-600">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-700" />
                Current Period Ends:
              </span>
              <span className="font-semibold text-gray-800">{nextRenewalDate}</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Amount Due Today:</span>
              <span className="font-semibold text-gray-800 text-right">
                {authoritativePrice} ({billingPeriodLabel})
              </span>
            </div>
          </div>

          {/* Billing Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label htmlFor="trial-modal-billing-name" className="block font-semibold text-gray-700 mb-1">
                Billing Name
              </label>
              <input
                id="trial-modal-billing-name"
                name="billingName"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Full Name"
                className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20 focus:border-[#1E3A8A]"
              />
            </div>
            <div>
              <label htmlFor="trial-modal-receipt-email" className="block font-semibold text-gray-700 mb-1">
                Receipt Email
              </label>
              <input
                id="trial-modal-receipt-email"
                name="receiptEmail"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="founder@company.com"
                className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20 focus:border-[#1E3A8A]"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="trial-modal-phone" className="block font-semibold text-gray-700 mb-1">
                Phone Number <span className="text-red-500">*</span>
              </label>
              <input
                id="trial-modal-phone"
                name="customerPhone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="9876543210 (10–15 digits required by Cashfree)"
                className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20 focus:border-[#1E3A8A]"
              />
            </div>
          </div>

          {/* Explicit Payment Consent (Unchecked by Default) */}
          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3">
            <label
              htmlFor="autopay-consent-checkbox"
              className="flex items-start gap-2.5 text-[11px] text-gray-800 cursor-pointer select-none"
            >
              <input
                type="checkbox"
                id="autopay-consent-checkbox"
                name="autopayConsent"
                disabled={!isCashfreeReady}
                checked={isCashfreeReady && consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-[#1E3A8A] focus:ring-[#1E3A8A]/30 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              />
              <span className="leading-relaxed">
                {!isCashfreeReady
                  ? 'Online checkout is temporarily unavailable. No payment will be charged today.'
                  : cashfreeStatus?.mode === 'production'
                    ? `I authorize a live Cashfree payment of ${authoritativePrice} for the ${authoritativePlan.name} (${billingPeriodLabel}) plan and understand I can cancel anytime in Billing Settings.`
                    : `I confirm launching Cashfree ${cashfreeModeLabel} checkout for ${authoritativePrice} (${authoritativePlan.name} · ${billingPeriodLabel}).`}
              </span>
            </label>
          </div>

          {/* Error notice */}
          {errorMessage && (
            <div className="flex items-start gap-2 bg-red-50 border border-red-200 p-3 rounded-xl text-xs text-red-700">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Trust Guarantees */}
          <div className="grid grid-cols-2 gap-2 text-[11px] text-gray-500">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
              <span>TLS 1.3 Encrypted Checkout</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
              <span>Cancel Anytime in Settings</span>
            </div>
          </div>

          {/* Action Button */}
          <div className="space-y-2 pt-1">
            <button
              type="button"
              id="pay-trial-verification-button"
              disabled={isLoading || isCheckingStatus || !consentAccepted || !isCashfreeReady}
              onClick={handleStartCheckout}
              className="w-full py-3.5 px-4 bg-[#1E3A8A] hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {isLoading || isCheckingStatus ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>{isLoading ? 'Opening Cashfree Checkout...' : 'Checking Cashfree Status...'}</span>
                </>
              ) : (
                <>
                  {isInrSelected ? (
                    <Smartphone className="w-4 h-4 shrink-0" />
                  ) : (
                    <CreditCard className="w-4 h-4 shrink-0" />
                  )}
                  <span>{ctaLabel}</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </>
              )}
            </button>

            {isInrSelected && (
              <div
                id="inr-upi-methods-note"
                className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-gray-600 pt-0.5"
              >
                <span className="font-medium text-gray-500">Pay via:</span>
                <span className="px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md font-semibold text-gray-800">GPay</span>
                <span className="px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md font-semibold text-gray-800">PhonePe</span>
                <span className="px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md font-semibold text-gray-800">Paytm</span>
                <span className="px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md font-semibold text-gray-800">UPI</span>
                <span className="px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md font-medium text-gray-700">Cards &amp; Netbanking</span>
              </div>
            )}

            <div className="text-[10px] text-center text-gray-500">
              {activeDisclosure}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
