import type { MiaMoreClient } from '../types';
import type { FunnelProduct, FunnelStore, Period, PurchaseStatus, StoreItem } from './store';

interface Subscription {
  remove(): void;
}

/** The part of `expo-iap` used here: pass the whole module, `import * as iap from 'expo-iap'`. */
export interface ExpoIap {
  initConnection(): Promise<unknown>;
  fetchProducts(params: { skus: string[]; type: 'subs' | 'in-app' }): Promise<unknown>;
  // Method syntax: the module's own, stricter types fit.
  requestPurchase(params: any): Promise<unknown>;
  finishTransaction(params: any): Promise<unknown>;
  restorePurchases(): Promise<unknown>;
  getAvailablePurchases(options?: any): Promise<unknown>;
  purchaseUpdatedListener(listener: (purchase: any) => void): Subscription;
  purchaseErrorListener(listener: (error: any) => void): Subscription;
  isEligibleForIntroOfferIOS(groupId: string): Promise<boolean>;
}

interface Phase {
  billingCycleCount: number;
  billingPeriod: string;
  formattedPrice: string;
  priceAmountMicros: string;
  priceCurrencyCode: string;
  recurrenceMode: number;
}
interface Offer {
  id?: string | null;
  type?: string | null;
  basePlanIdAndroid?: string | null;
  offerTokenAndroid?: string | null;
  displayPrice: string;
  paymentMode?: string | null;
  period?: { unit: string; value: number } | null;
  periodCount?: number | null;
  pricingPhasesAndroid?: { pricingPhaseList: Phase[] } | null;
}
interface Product {
  id: string;
  platform: 'ios' | 'android';
  displayPrice: string;
  price?: number | null;
  currency: string;
  subscriptionOffers?: Offer[] | null;
  subscriptionPeriodNumberIOS?: string | null;
  subscriptionPeriodUnitIOS?: string | null;
  subscriptionGroupIdIOS?: string | null;
}
interface Purchase {
  platform?: string | null;
  store?: string | null;
  productId: string;
  purchaseState: string;
  purchaseToken?: string | null;
  transactionId?: string | null;
  originalTransactionIdentifierIOS?: string | null;
  environmentIOS?: string | null;
  expirationDateIOS?: number | null;
}

const LINK_ATTEMPTS = 3;
const LINK_PAUSE_MS = 1500;
/** Google Play: a price phase that repeats until the subscription is cancelled. */
const REPEATS_FOREVER = 1;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const periodOf = (unit?: string | null, value?: number): Period | undefined =>
  value && (unit === 'day' || unit === 'week' || unit === 'month' || unit === 'year')
    ? { unit, value }
    : undefined;

/** ISO 8601 period of Google Play: `P1M`, `P7D`, `P1W2D`. */
const isoPeriod = (iso: string): Period | undefined => {
  const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/.exec(iso);

  if (!m) return undefined;

  const [years, months, weeks, days] = m.slice(1).map((x) => Number(x ?? 0));

  if (days) return periodOf('day', days + weeks * 7);
  if (weeks) return periodOf('week', weeks);
  if (months) return periodOf('month', months + years * 12);

  return periodOf('year', years);
};

const introKind = (mode?: string | null) =>
  mode === 'free-trial'
    ? ('free_trial' as const)
    : mode === 'pay-as-you-go'
      ? ('pay_as_you_go' as const)
      : mode === 'pay-up-front'
        ? ('pay_up_front' as const)
        : null;

const fromApple = (product: Product, eligible: boolean): StoreItem | null => {
  if (product.price == null) return null;

  const offer = product.subscriptionOffers?.find((o) => o.type === 'introductory');
  const kind = introKind(offer?.paymentMode);
  const period = periodOf(offer?.period?.unit, offer?.period?.value);

  return {
    displayPrice: product.displayPrice,
    price: product.price,
    currency: product.currency,
    period: periodOf(
      product.subscriptionPeriodUnitIOS,
      Number(product.subscriptionPeriodNumberIOS ?? 0),
    ),
    ...(eligible &&
      offer &&
      kind &&
      period && {
        intro: {
          kind,
          period,
          displayPrice: offer.displayPrice,
          cycles: offer.periodCount ?? 1,
        },
      }),
  };
};

const phasesOf = (offer: Offer) => offer.pricingPhasesAndroid?.pricingPhaseList ?? [];
const isFree = (phase?: Phase) => phase?.priceAmountMicros === '0';

/** Google Play returns only offers this user can have: a free trial first, then any discount. */
const offerOf = (product: Product, basePlanId?: string) => {
  const offers = (product.subscriptionOffers ?? []).filter(
    (o) => !basePlanId || o.basePlanIdAndroid === basePlanId,
  );
  const withIntro = offers.filter((o) => phasesOf(o).length > 1);

  return withIntro.find((o) => isFree(phasesOf(o)[0])) ?? withIntro[0] ?? offers[0];
};

const fromGoogle = (product: Product, item: FunnelProduct): StoreItem | null => {
  // The backend cannot check one-time purchases of Google Play: paid for, they would give nothing.
  if (item.kind !== 'subscription') return null;

  const offer = offerOf(product, item.basePlanId);
  const phases = offer ? phasesOf(offer) : [];
  const main =
    phases.find((p) => p.recurrenceMode === REPEATS_FOREVER) ?? phases[phases.length - 1];

  if (!main) return null;

  const first = phases[0] !== main ? phases[0] : undefined;
  const introPeriod = first && isoPeriod(first.billingPeriod);

  return {
    displayPrice: main.formattedPrice,
    price: Number(main.priceAmountMicros) / 1_000_000,
    currency: main.priceCurrencyCode,
    period: isoPeriod(main.billingPeriod),
    ...(first &&
      introPeriod && {
        intro: {
          kind: isFree(first)
            ? ('free_trial' as const)
            : first.billingCycleCount > 1
              ? ('pay_as_you_go' as const)
              : ('pay_up_front' as const),
          period: introPeriod,
          displayPrice: first.formattedPrice,
          cycles: first.billingCycleCount || 1,
        },
      }),
  };
};

const isApple = (p: Purchase) => p.platform === 'ios' || p.store === 'apple';

/** A new purchase made in the funnel. */
export interface FunnelPurchase {
  planId: string;
  productId: string;
  /** Transaction id of the App Store / order id of Google Play. */
  transactionId: string | null;
}

export interface ExpoIapStoreOptions {
  /**
   * Bought just now, for the app's own analytics, e.g. `logTransaction` of Firebase. Not called for
   * restored purchases. To unlock the app use `onClose` of the funnel.
   */
  onPurchase?(purchase: FunnelPurchase): void;
}

/**
 * Sells funnel plans with `expo-iap`: buys with the client's `accountId`, finishes the purchase and
 * links it in MiaMore. Keep one per client (`useMemo`).
 *
 * Only purchases started by the funnel are handled. The app's own `purchaseUpdatedListener` stays
 * responsible for the rest, such as a purchase a parent approves a day later.
 */
export const expoIapStore = (
  iap: ExpoIap,
  client: MiaMoreClient,
  { onPurchase }: ExpoIapStoreOptions = {},
): FunnelStore => {
  const { accountId } = client.config;
  const known = new Map<string, Product>();
  let connected: Promise<unknown> | null = null;

  const connect = () => {
    connected ??= iap.initConnection().catch((e: unknown) => {
      connected = null;
      throw e;
    });

    return connected;
  };

  const link = async (purchase: Purchase) => {
    const { purchaseToken, productId } = purchase;
    const original = purchase.originalTransactionIdentifierIOS ?? purchase.transactionId;

    if (isApple(purchase) ? !original : !purchaseToken) throw new Error('purchase_without_id');

    for (let attempt = 1; ; attempt += 1) {
      try {
        await client.link(
          isApple(purchase)
            ? {
                kind: 'apple',
                originalTransactionId: original!,
                ...(purchase.environmentIOS && {
                  environment: /^prod/i.test(purchase.environmentIOS) ? 'PROD' : 'SANDBOX',
                }),
              }
            : { kind: 'android', purchaseToken: purchaseToken!, productId },
        );

        return;
      } catch (e) {
        if (attempt === LINK_ATTEMPTS) throw e;
        await wait(LINK_PAUSE_MS * attempt);
      }
    }
  };

  const restore = async () => {
    await connect();

    try {
      await iap.restorePurchases();
    } catch (e) {
      // The user closed the App Store sign-in.
      if ((e as { code?: string })?.code === 'user-cancelled') return false;
      throw e;
    }

    const owned = ((await iap.getAvailablePurchases({ onlyIncludeActiveItemsIOS: true })) ??
      []) as Purchase[];
    const paid = owned.filter((p) => p.purchaseState === 'purchased');

    for (const purchase of paid) await link(purchase);

    return paid.length > 0;
  };

  /** The user has paid: whatever fails from here on, the funnel must not offer to pay again. */
  const complete = async (purchase: Purchase, item: FunnelProduct) => {
    try {
      onPurchase?.({
        planId: item.planId,
        productId: item.productId,
        transactionId: purchase.transactionId ?? null,
      });
    } catch (e) {
      console.warn('MiaMore: onPurchase of the app failed', e);
    }

    try {
      await iap.finishTransaction({ purchase, isConsumable: item.kind === 'consumable' });
    } catch (e) {
      console.warn('MiaMore: the purchase was not finished, the store will send it again', e);
    }

    try {
      await link(purchase);
    } catch (e) {
      console.warn('MiaMore: the purchase was not linked, restoring purchases will link it', e);
    }
  };

  const request = (item: FunnelProduct) => {
    const { productId } = item;

    if (item.kind !== 'subscription') {
      return iap.requestPurchase({
        type: 'in-app',
        request: {
          apple: { sku: productId, appAccountToken: accountId },
          google: { skus: [productId], obfuscatedAccountId: accountId },
        },
      });
    }

    const product = known.get(productId);
    const offerToken = product && offerOf(product, item.basePlanId)?.offerTokenAndroid;

    return iap.requestPurchase({
      type: 'subs',
      request: {
        apple: { sku: productId, appAccountToken: accountId },
        google: {
          skus: [productId],
          obfuscatedAccountId: accountId,
          ...(offerToken && { subscriptionOffers: [{ sku: productId, offerToken }] }),
        },
      },
    });
  };

  return {
    async products(items) {
      await connect();
      const ask = async (type: 'subs' | 'in-app', of: FunnelProduct[]) =>
        of.length
          ? (((await iap.fetchProducts({
              skus: [...new Set(of.map((i) => i.productId))],
              type,
            })) ?? []) as Product[])
          : [];
      const found = await Promise.all([
        ask(
          'subs',
          items.filter((i) => i.kind === 'subscription'),
        ),
        ask(
          'in-app',
          items.filter((i) => i.kind !== 'subscription'),
        ),
      ]);

      for (const product of found.flat()) known.set(product.id, product);

      const eligible = new Map<string, Promise<boolean>>();
      // Unknown means no promise of a trial.
      const canHaveIntro = (group?: string | null) => {
        if (!group) return Promise.resolve(false);
        if (!eligible.has(group)) {
          eligible.set(
            group,
            iap.isEligibleForIntroOfferIOS(group).catch(() => false),
          );
        }

        return eligible.get(group)!;
      };
      const out: Record<string, StoreItem> = {};

      for (const item of items) {
        const product = known.get(item.productId);

        if (!product) continue;

        const sold =
          product.platform === 'ios'
            ? fromApple(product, await canHaveIntro(product.subscriptionGroupIdIOS))
            : fromGoogle(product, item);

        if (sold) out[item.planId] = sold;
      }

      return out;
    },

    async purchase(item) {
      await connect();
      const listeners: Subscription[] = [];

      try {
        const bought = await new Promise<Purchase | Exclude<PurchaseStatus, 'purchased'>>(
          (resolve, reject) => {
            const failed = (e: { code?: string; message?: string }) => {
              if (e?.code === 'user-cancelled') resolve('cancelled');
              else if (e?.code === 'pending' || e?.code === 'deferred-payment') resolve('pending');
              else {
                // Listeners get plain objects, not errors.
                const message = e?.message ?? 'purchase_failed';

                reject(
                  e instanceof Error ? e : Object.assign(new Error(message), { code: e?.code }),
                );
              }
            };

            listeners.push(
              iap.purchaseUpdatedListener((p: Purchase) => {
                if (p.productId !== item.productId) return;
                // An old renewal the store sends again is not this purchase.
                if (p.expirationDateIOS && p.expirationDateIOS < Date.now()) return;
                resolve(p.purchaseState === 'pending' ? 'pending' : p);
              }),
              iap.purchaseErrorListener(failed),
            );
            // The result comes to the listeners; here only a request that did not start.
            request(item).catch(failed);
          },
        );

        if (typeof bought === 'string') return bought;
        await complete(bought, item);

        return 'purchased';
      } catch (e) {
        if ((e as { code?: string })?.code === 'already-owned' && (await restore())) {
          return 'purchased';
        }

        throw e;
      } finally {
        listeners.forEach((l) => l.remove());
      }
    },

    restore,
  };
};
