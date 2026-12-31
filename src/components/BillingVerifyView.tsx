import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Lock,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  RefreshCw,
  CreditCard,
  Smartphone
} from 'lucide-react';
import { apiService, CashfreeStatusResponse } from '../services/api';
import { authService } from '../services/authService';
import {
  INR_FIXED_PAYMENT_DISCLOSURE,
  PAYMENT_UNAVAILABLE_MESSAGE,
  USD_RECURRING_CARD_DISCLOSURE,
  getAuthoritativePlan
} from '../config/billingDisclosures';
import { getEditionLabel, normalizePlanEdition, PlanEdition } from '../config/pricing';
import { openCashfreeCheckout } from '../utils/cashfree';

interface BillingVerifyViewProps {
  onNavigate: (view: string, queryParams?: Record<string, string>) => void;
  onShowToast: (message: string, type?: 'success' | 'info' | 'error') => void;
}

export const BillingVerifyView: React.FC<BillingVerifyViewProps> = ({
  onNavigate,
  onShowToast
}) => {
  const currentUser = authService.getCurrentUser();
  const pendingPlan = authService.getPendingPlan();

  const tier: 'starter' | 'growth' | 'pro' =
    (currentUser?.plan as any) ||
    (pendingPlan?.tier as any) ||
    'growth';

  const billingCycle: 'monthly' | 'annual' =
    (currentUser?.billingCycle as any) ||
    (pendingPlan?.billingCycle as any) ||
    'monthly';

  const planEdition: PlanEdition = normalizePlanEdition(
    currentUser?.planEdition || pendingPlan?.planEdition || 'standard',
    'standard'
  );
  const editionLabel = getEditionLabel(planEdition);

  const [currency, setCurrency] = useState<'USD' | 'INR'>('INR');
  const [currencyNotice, setCurrencyNotice] = useState<string | null>(null);
  const [customerPhone, setCustomerPhone] = useState(currentUser?.phone || '');
  const [cashfreeStatus, setCashfreeStatus] = useState<CashfreeStatusResponse | null>(null);
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiService
      .getCashfreeStatus()
      .then((status) => {
        if (cancelled) return;
        setCashfreeStatus(status);
        const supported = status?.supportedCurrencies || ['INR'];
        if (!supported.includes('INR') && supported.includes('USD')) {
          setCurrency('USD');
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
  }, []);

  const authoritativePlan = getAuthoritativePlan(tier, planEdition);
  const isInr = currency === 'INR';
  const authoritativePrice = isInr
    ? billingCycle === 'annual'
      ? authoritativePlan.formattedAnnualInr
      : authoritativePlan.formattedMonthlyInr
    : billingCycle === 'annual'
      ? authoritativePlan.formattedAnnual
      : authoritativePlan.formattedMonthly;

  const isCashfreeReady = Boolean(cashfreeStatus?.configured);
  const modeLabel = cashfreeStatus?.mode === 'production' ? 'Live' : 'Sandbox';
  const billingPeriodLabel = billingCycle === 'annual' ? 'Annual' : 'Monthly';
  const ctaLabel = isCheckingStatus
    ? 'Checking Cashfree Status...'
    : isCashfreeReady
      ? `Pay ${authoritativePrice} via Cashfree (${modeLabel})`
      : 'Cashfree Checkout Unavailable';

  const handleStartCheckout = async () => {
    setErrorMessage(null);
    if (!isCashfreeReady) {
      setErrorMessage(PAYMENT_UNAVAILABLE_MESSAGE);
      onShowToast(PAYMENT_UNAVAILABLE_MESSAGE, 'info');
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
        currency,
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
        onShowToast(msg, 'error');
        return;
      }

      onShowToast('Verifying payment with Cashfree...', 'info');
      const verified = await apiService.verifyCashfreeOrder(order.orderId);

      if (!verified?.verified) {
        const msg = verified?.error || 'Payment has not been completed yet.';
        setErrorMessage(msg);
        onShowToast(msg, 'info');
        return;
      }

      const periodEnd = verified.subscription?.current_period_end || new Date(
        Date.now() + (billingCycle === 'annual' ? 365 : 30) * 86400000
      ).toISOString();

      authService.updateSubscriptionState('active', tier, {
        planEdition,
        autopayStatus: 'authenticated',
        trialEndDate: periodEnd
      });
      authService.clearPendingPlan();

      onShowToast(
        verified.message || `Payment verified via Cashfree! ${authoritativePlan.name} (${editionLabel}) is active.`,
        'success'
      );
      onNavigate('dashboard');
    } catch (err: any) {
      const rawMsg = String(err?.message || 'Unable to start Cashfree checkout.');
      const isCurrencyDisabled =
        err?.data?.code === 'CURRENCY_NOT_ENABLED' ||
        /currency not enabled/i.test(rawMsg);
      if (isCurrencyDisabled) {
        setCurrency('INR');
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
        onShowToast(notice, 'info');
        return;
      }
      setErrorMessage(rawMsg);
      onShowToast(rawMsg, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const isUsdSupported = !cashfreeStatus || cashfreeStatus.supportedCurrencies.includes('USD');

  return (
    <div className="min-h-[calc(100vh-14rem)] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-lg">
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 sm:p-8">
          {/* Header */}
          <div className="text-center mb-6">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-blue-900 text-white shadow-xs mb-3">
              <ShieldCheck className="w-6 h-6 text-blue-100" />
            </div>
            <h1 className="text-2xl font-bold text-gray-900 tracking-tight">
              Complete Cashfree Checkout
            </h1>
            <p className="text-xs text-gray-600 mt-1">
              Pay securely via Cashfree Payment Gateway ({isCashfreeReady ? `${modeLabel} mode` : 'checking status'}).
            </p>
          </div>

          {/* Selected Plan Card */}
          <div
            id="selected-plan-card"
            className="mb-5 p-4 bg-blue-50/90 border border-blue-200 rounded-xl space-y-3 text-xs shadow-2xs"
          >
            <div className="flex items-center justify-between pb-2 border-b border-blue-200/70">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
                <span className="font-bold text-blue-950 text-sm">
                  {authoritativePlan.name} ({editionLabel})
                </span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                {billingPeriodLabel}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <span className="text-gray-500 block text-[11px]">Selected Plan Rate:</span>
                <strong className="text-gray-900 font-bold text-sm">
                  {authoritativePrice}
                </strong>
              </div>
              <div>
                <span className="text-gray-500 block text-[11px]">Due Today:</span>
                <strong className="text-blue-950 font-bold text-sm">
                  {isCashfreeReady ? authoritativePrice : 'Unavailable'}
                </strong>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-blue-200/70 text-[11px]">
              <span className="text-gray-600 font-medium">Payment Currency:</span>
              <div className="inline-flex rounded-lg bg-white border border-blue-200 p-0.5">
                <button
                  type="button"
                  disabled={!isUsdSupported}
                  title={!isUsdSupported ? 'USD is not enabled on this Cashfree merchant account yet' : undefined}
                  onClick={() => {
                    setCurrency('USD');
                    setConsentAccepted(false);
                    setCurrencyNotice(null);
                    setErrorMessage(null);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
                    !isUsdSupported
                      ? 'text-gray-400 cursor-not-allowed'
                      : !isInr
                        ? 'bg-blue-900 text-white cursor-pointer'
                        : 'text-gray-600 hover:text-gray-900 cursor-pointer'
                  }`}
                >
                  {isUsdSupported ? 'USD' : 'USD (Not Enabled)'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCurrency('INR');
                    setConsentAccepted(false);
                    setErrorMessage(null);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                    isInr ? 'bg-blue-900 text-white' : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  ₹ INR
                </button>
              </div>
            </div>
            {currencyNotice && (
              <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 font-medium">
                {currencyNotice}
              </p>
            )}

            <div className="pt-2 border-t border-blue-200/70 space-y-1 text-xs text-gray-700 leading-relaxed">
              <div className="flex items-start gap-1.5 text-blue-950 font-bold">
                <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>Verified server-side with Cashfree before activating your plan.</span>
              </div>
              <p className="text-[10px] text-gray-600 pt-0.5 font-medium">
                {isInr ? INR_FIXED_PAYMENT_DISCLOSURE : USD_RECURRING_CARD_DISCLOSURE}
              </p>
            </div>
          </div>

          {/* Phone input required by Cashfree */}
          <div className="mb-4 text-xs">
            <label htmlFor="billing-verify-phone" className="block font-semibold text-gray-700 mb-1">
              Phone Number <span className="text-red-500">*</span>
            </label>
            <input
              id="billing-verify-phone"
              name="customerPhone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="9876543210 (10–15 digits required by Cashfree)"
              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-900/20 focus:border-blue-900"
            />
          </div>

          {/* Unchecked Pre-Authorization Consent */}
          <div className="mb-4 p-3 bg-amber-50/70 border border-amber-200 rounded-xl">
            <label htmlFor="billing-verify-consent" className="flex items-start gap-2 text-[11px] text-gray-800 cursor-pointer select-none">
              <input
                id="billing-verify-consent"
                name="billingVerifyConsent"
                type="checkbox"
                disabled={!isCashfreeReady}
                checked={isCashfreeReady && consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-blue-900 focus:ring-blue-900/20 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              />
              <span className="leading-relaxed">
                {!isCashfreeReady
                  ? 'Online checkout is temporarily unavailable. No payment will be charged today.'
                  : cashfreeStatus?.mode === 'production'
                    ? `I authorize a live Cashfree payment of ${authoritativePrice} for ${authoritativePlan.name} (${billingPeriodLabel}) and understand I can cancel anytime in Billing Settings.`
                    : `I confirm launching Cashfree ${modeLabel} checkout for ${authoritativePrice} (${authoritativePlan.name} · ${billingPeriodLabel}).`}
              </span>
            </label>
          </div>

          {errorMessage && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Action CTA */}
          <button
            type="button"
            onClick={handleStartCheckout}
            disabled={isLoading || isCheckingStatus || !consentAccepted || !isCashfreeReady}
            className="w-full py-3 px-4 bg-blue-900 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {isLoading || isCheckingStatus ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>{isLoading ? 'Opening Cashfree Checkout...' : 'Checking Cashfree Status...'}</span>
              </>
            ) : (
              <>
                {isInr ? <Smartphone className="w-4 h-4" /> : <CreditCard className="w-4 h-4" />}
                <span>{ctaLabel}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>

          <div className="mt-2 text-[10px] text-center text-gray-500 font-medium flex items-center justify-center gap-1">
            <Lock className="w-3 h-3" />
            <span>TLS 1.3 Encrypted Checkout via Cashfree Payment Gateway</span>
          </div>

          <div className="mt-4 pt-4 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
            <span>Logged in as <strong>{currentUser?.email || 'Guest'}</strong></span>
            <button
              type="button"
              onClick={() => onNavigate('pricing')}
              className="text-blue-900 hover:underline font-semibold cursor-pointer"
            >
              Choose different plan
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
