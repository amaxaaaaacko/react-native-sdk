import type { MiaMoreClient } from '../../types';
import { expoIapStore, type ExpoIap } from '../expoIap';
import type { FunnelProduct } from '../store';
import { visitorOf } from '../visitor';

const weekly: FunnelProduct = { planId: 'weekly', productId: 'app.weekly', kind: 'subscription' };
const apple = {
  id: 'app.weekly',
  platform: 'ios',
  displayPrice: '$4.99',
  price: 4.99,
  currency: 'USD',
  subscriptionPeriodNumberIOS: '1',
  subscriptionPeriodUnitIOS: 'week',
  subscriptionGroupIdIOS: 'g1',
  subscriptionOffers: [
    {
      id: '',
      type: 'introductory',
      displayPrice: '$0.00',
      paymentMode: 'free-trial',
      period: { unit: 'day', value: 3 },
      periodCount: 1,
    },
  ],
};
const phase = (price: string, period: string, recurrenceMode: number, billingCycleCount = 0) => ({
  billingCycleCount,
  billingPeriod: period,
  formattedPrice: `$${price}`,
  priceAmountMicros: String(Math.round(Number(price) * 1e6)),
  priceCurrencyCode: 'USD',
  recurrenceMode,
});
const offer = (plan: string, token: string, ...pricingPhaseList: ReturnType<typeof phase>[]) => ({
  basePlanIdAndroid: plan,
  offerTokenAndroid: token,
  displayPrice: '',
  pricingPhasesAndroid: { pricingPhaseList },
});
const google = {
  id: 'premium',
  platform: 'android',
  displayPrice: '$39.99',
  price: 39.99,
  currency: 'USD',
  subscriptionOffers: [
    offer('weekly', 'w', phase('4.99', 'P1W', 1)),
    offer('yearly', 'y', phase('39.99', 'P1Y', 1)),
    offer('yearly', 'y-half', phase('19.99', 'P1Y', 2, 1), phase('39.99', 'P1Y', 1)),
    offer('yearly', 'y-trial', phase('0', 'P1W', 2, 1), phase('39.99', 'P1Y', 1)),
  ],
};

const setup = (over: Partial<Record<keyof ExpoIap, unknown>> = {}) => {
  let updated: (p: unknown) => void = () => {};
  let failed: (e: unknown) => void = () => {};
  const remove = jest.fn();
  const iap = {
    initConnection: jest.fn(async () => true),
    fetchProducts: jest.fn(async () => [apple]),
    requestPurchase: jest.fn(async () => null),
    finishTransaction: jest.fn(async () => undefined),
    restorePurchases: jest.fn(async () => undefined),
    getAvailablePurchases: jest.fn(async () => []),
    purchaseUpdatedListener: (l: typeof updated) => ((updated = l), { remove }),
    purchaseErrorListener: (l: typeof failed) => ((failed = l), { remove }),
    isEligibleForIntroOfferIOS: jest.fn(async () => true),
    ...over,
  };
  const link = jest.fn(async () => undefined);
  const client = { config: { accountId: 'acc-1' }, link } as unknown as MiaMoreClient;

  return {
    iap,
    link,
    remove,
    store: expoIapStore(iap as unknown as ExpoIap, client),
    updated: (p: unknown) => updated(p),
    failed: (e: unknown) => failed(e),
  };
};
const tick = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const bought = {
  platform: 'ios',
  productId: 'app.weekly',
  purchaseState: 'purchased',
  transactionId: '2',
  originalTransactionIdentifierIOS: '1',
  environmentIOS: 'Sandbox',
};

describe('expoIapStore', () => {
  it('tells App Store prices, and a trial only to those who can still have it', async () => {
    const item = {
      displayPrice: '$4.99',
      price: 4.99,
      currency: 'USD',
      period: { unit: 'week', value: 1 },
    };
    const intro = {
      kind: 'free_trial',
      period: { unit: 'day', value: 3 },
      displayPrice: '$0.00',
      cycles: 1,
    };

    expect(await setup().store.products([weekly])).toEqual({ weekly: { ...item, intro } });

    const used = setup({ isEligibleForIntroOfferIOS: async () => false });

    expect(await used.store.products([weekly])).toEqual({ weekly: item });
  });

  it('leaves out what the store does not sell', async () => {
    const { store } = setup({ fetchProducts: async () => [] });

    expect(await store.products([weekly])).toEqual({});
  });

  it('takes the price and the best offer of a Google Play base plan', async () => {
    const { store, iap, updated } = setup({ fetchProducts: async () => [google] });
    const plan = (basePlanId: string): FunnelProduct => ({
      planId: basePlanId,
      productId: 'premium',
      basePlanId,
      kind: 'subscription',
    });
    const found = await store.products([plan('weekly'), plan('yearly')]);

    expect(found.weekly).toEqual({
      displayPrice: '$4.99',
      price: 4.99,
      currency: 'USD',
      period: { unit: 'week', value: 1 },
    });
    expect(found.yearly).toMatchObject({
      price: 39.99,
      period: { unit: 'year', value: 1 },
      intro: { kind: 'free_trial', period: { unit: 'week', value: 1 } },
    });

    const result = store.purchase(plan('yearly'));

    await tick();
    updated({
      store: 'google',
      productId: 'premium',
      purchaseState: 'purchased',
      purchaseToken: 't',
    });
    expect(await result).toBe('purchased');
    expect(iap.requestPurchase).toHaveBeenCalledWith({
      type: 'subs',
      request: expect.objectContaining({
        google: {
          skus: ['premium'],
          obfuscatedAccountId: 'acc-1',
          subscriptionOffers: [{ sku: 'premium', offerToken: 'y-trial' }],
        },
      }),
    });
  });

  it('buys with the account id, finishes and links the purchase', async () => {
    const { store, iap, link, updated, remove } = setup();
    const result = store.purchase(weekly);

    await tick();
    updated({ ...bought, productId: 'app.other' });
    updated({ ...bought, expirationDateIOS: 1 });
    updated(bought);
    expect(await result).toBe('purchased');
    expect(iap.requestPurchase).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          apple: { sku: 'app.weekly', appAccountToken: 'acc-1' },
        }),
      }),
    );
    expect(iap.finishTransaction).toHaveBeenCalledTimes(1);
    expect(iap.finishTransaction).toHaveBeenCalledWith({ purchase: bought, isConsumable: false });
    expect(link).toHaveBeenCalledWith({
      kind: 'apple',
      originalTransactionId: '1',
      environment: 'SANDBOX',
    });
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('tells a cancel, a pending purchase and an error apart', async () => {
    const run = async (event: (s: ReturnType<typeof setup>) => void) => {
      const s = setup();
      const result = s.store.purchase(weekly);

      result.catch(() => {});
      await tick();
      event(s);

      return result;
    };

    expect(await run((s) => s.failed({ code: 'user-cancelled' }))).toBe('cancelled');
    expect(await run((s) => s.failed({ code: 'deferred-payment' }))).toBe('pending');
    expect(await run((s) => s.updated({ ...bought, purchaseState: 'pending' }))).toBe('pending');
    await expect(
      run((s) => s.failed({ code: 'network-error', message: 'no net' })),
    ).rejects.toThrow('no net');
  });

  it('never says a paid purchase failed because linking did', async () => {
    jest.useFakeTimers();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, link, updated } = setup();

    link.mockRejectedValue(new Error('offline'));
    const result = store.purchase(weekly);

    await tick();
    updated(bought);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe('purchased');
    expect(link).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    jest.useRealTimers();
  });

  it('restores and links what the user owns', async () => {
    const { store, link } = setup({ getAvailablePurchases: async () => [bought] });

    expect(await store.restore()).toBe(true);
    expect(link).toHaveBeenCalledTimes(1);
    expect(await setup().store.restore()).toBe(false);
  });

  it('a cancelled restore is not an error, a failed one is', async () => {
    const restore = (code: string) =>
      setup({
        restorePurchases: () => Promise.reject(Object.assign(new Error(code), { code })),
      }).store.restore();

    expect(await restore('user-cancelled')).toBe(false);
    await expect(restore('service-error')).rejects.toThrow('service-error');
  });

  it('does not sell one-time products of Google Play', async () => {
    const { store } = setup({ fetchProducts: async () => [google] });

    expect(
      await store.products([{ planId: 'book', productId: 'premium', kind: 'non_consumable' }]),
    ).toEqual({});
  });

  it('tells the app about a new purchase, and its mistake does not break the sale', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { iap, link, updated } = setup();
    const onPurchase = jest.fn(() => {
      throw new Error('analytics');
    });
    const client = { config: { accountId: 'acc-1' }, link } as unknown as MiaMoreClient;
    const store = expoIapStore(iap as unknown as ExpoIap, client, { onPurchase });
    const result = store.purchase(weekly);

    await tick();
    updated(bought);
    expect(await result).toBe('purchased');
    expect(onPurchase).toHaveBeenCalledTimes(1);
    expect(onPurchase).toHaveBeenCalledWith({
      planId: 'weekly',
      productId: 'app.weekly',
      transactionId: '2',
    });
    expect(iap.finishTransaction).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a user who already owns the plan gets it, not an error', async () => {
    const { store, failed } = setup({ getAvailablePurchases: async () => [bought] });
    const result = store.purchase(weekly);

    await tick();
    failed({ code: 'already-owned' });
    expect(await result).toBe('purchased');
  });
});

it('the visitor id is stable, valid and differs between installs', () => {
  const ids = Array.from({ length: 2000 }, (_, i) => visitorOf(`install-${i}`));

  // The Swift SDK has the same line: one person must be one visitor in both.
  expect(visitorOf('6F1C2D3E-4B5A-4678-9ABC-DEF012345678')).toBe(
    '9ed0e5b1-03e8-40c8-8d73-3a568a0dd32a',
  );
  expect(visitorOf('install-1')).toBe(ids[1]);
  expect(new Set(ids).size).toBe(2000);
  ids.forEach((id) => expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/));

  // A/B tests split by the first four digits: halves must be about equal.
  const low = ids.filter((id) => parseInt(id.slice(0, 4), 16) < 0x8000).length;

  expect(low).toBeGreaterThan(900);
  expect(low).toBeLessThan(1100);
});
