export interface Period {
  unit: 'day' | 'week' | 'month' | 'year';
  value: number;
}

/** A store product a funnel plan is sold as. */
export interface FunnelProduct {
  planId: string;
  /** App Store / Google Play product id. */
  productId: string;
  /** Google Play subscriptions only. */
  basePlanId?: string;
  kind: 'subscription' | 'non_consumable' | 'consumable';
}

/** The product as the store describes it to this user. */
export interface StoreItem {
  displayPrice: string;
  price: number;
  currency: string;
  /** Subscriptions only. */
  period?: Period;
  /** Only if this user can still have it: the funnel promises it on screen. */
  intro?: {
    kind: 'free_trial' | 'pay_as_you_go' | 'pay_up_front';
    period: Period;
    displayPrice?: string;
    cycles?: number;
  };
}

/** `pending`: someone else has to approve first; the purchase may arrive later. */
export type PurchaseStatus = 'purchased' | 'cancelled' | 'pending';

/** What a funnel needs from the app's store library. `expoIapStore` is ready for expo-iap. */
export interface FunnelStore {
  /** Store products by `planId`. Leave out what the store does not sell. */
  products(items: FunnelProduct[]): Promise<Record<string, StoreItem>>;
  /** Buys, finishes and links the purchase. Throws when it failed, not when the user cancelled. */
  purchase(item: FunnelProduct): Promise<PurchaseStatus>;
  /** `true` when there was something to restore. */
  restore(): Promise<boolean>;
}
