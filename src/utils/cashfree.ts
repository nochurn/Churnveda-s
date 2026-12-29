export interface CashfreeCheckoutOptions {
  paymentSessionId: string;
  mode: 'sandbox' | 'production';
  redirectTarget?: '_self' | '_blank' | '_top' | '_modal';
}

export interface CashfreeCheckoutResult {
  error?: { message?: string; code?: string };
  redirect?: boolean;
  paymentDetails?: { paymentMessage?: string };
}

type CashfreeSdkFactory = (opts: { mode: 'sandbox' | 'production' }) => {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget?: '_self' | '_blank' | '_top' | '_modal';
  }) => Promise<CashfreeCheckoutResult>;
};

declare global {
  interface Window {
    Cashfree?: CashfreeSdkFactory;
  }
}

const CASHFREE_SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';
let sdkLoadPromise: Promise<CashfreeSdkFactory> | null = null;

/**
 * Lazily loads Cashfree JS SDK v3 only when a user initiates checkout.
 * Avoids adding third-party script weight to initial page load.
 */
export function loadCashfreeSdk(): Promise<CashfreeSdkFactory> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Cashfree checkout requires a browser environment.'));
  }
  if (typeof window.Cashfree === 'function') {
    return Promise.resolve(window.Cashfree);
  }
  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise<CashfreeSdkFactory>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CASHFREE_SDK_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => {
        if (typeof window.Cashfree === 'function') resolve(window.Cashfree);
        else reject(new Error('Cashfree SDK loaded without global initializer.'));
      });
      existing.addEventListener('error', () => {
        sdkLoadPromise = null;
        reject(new Error('Failed to load Cashfree checkout script.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = CASHFREE_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.Cashfree === 'function') {
        resolve(window.Cashfree);
      } else {
        sdkLoadPromise = null;
        reject(new Error('Cashfree SDK failed to initialize.'));
      }
    };
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(new Error('Unable to reach Cashfree checkout SDK. Check network or content blocker settings.'));
    };
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

export async function openCashfreeCheckout(options: CashfreeCheckoutOptions): Promise<CashfreeCheckoutResult> {
  const factory = await loadCashfreeSdk();
  const cashfree = factory({ mode: options.mode });
  return cashfree.checkout({
    paymentSessionId: options.paymentSessionId,
    redirectTarget: options.redirectTarget || '_modal'
  });
}
