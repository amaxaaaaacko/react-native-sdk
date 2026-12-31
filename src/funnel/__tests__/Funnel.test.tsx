import { act, render, screen } from '@testing-library/react';
import { MiaMoreProvider } from '../../provider';
import { Funnel, type FunnelProps } from '../Funnel';
import type { FunnelStore } from '../store';

let web: any = null;
let back: (() => boolean) | null = null;
const mockInject = jest.fn();
const mockOpenUrl = jest.fn(async () => undefined);

jest.mock('react-native', () => ({
  View: ({ children }: any) => <div>{children}</div>,
  ActivityIndicator: () => <i>loading</i>,
  StyleSheet: { create: (s: unknown) => s },
  Platform: { OS: 'ios' },
  Keyboard: { addListener: () => ({ remove: () => {} }) },
  KeyboardAvoidingView: ({ children }: any) => <div>{children}</div>,
  Linking: { openURL: (url: string) => (mockOpenUrl as any)(url) },
  BackHandler: {
    addEventListener: (_: string, run: () => boolean) => {
      back = run;

      return { remove: () => (back = null) };
    },
  },
}));
jest.mock('react-native-webview', () => {
  const { useImperativeHandle } = jest.requireActual('react');

  return {
    WebView: ({ ref, ...props }: any) => {
      web = props;
      useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));

      return <b>web</b>;
    },
  };
});

const CONFIG = {
  baseUrl: 'https://sdk.test',
  bundleId: 'com.example.app',
  apiKey: 'k',
  customerUserId: 'user 1',
  accountId: 'acc-1',
};
const PAGE = 'https://edge.test/a/main';

const open = (extra: Partial<FunnelProps> = {}) => {
  const store: FunnelStore = {
    products: jest.fn(async () => ({ weekly: { displayPrice: '$1', price: 1, currency: 'USD' } })),
    purchase: jest.fn(async () => 'purchased' as const),
    restore: jest.fn(async () => false),
  };
  const props = {
    url: 'https://edge.test/',
    code: 'main',
    store,
    onClose: jest.fn(),
    onUnavailable: jest.fn(),
    onEvent: jest.fn(),
    fallback: <p>own paywall</p>,
    ...extra,
  };

  render(
    <MiaMoreProvider config={CONFIG}>
      <Funnel {...props} />
    </MiaMoreProvider>,
  );

  return props;
};
const say = async (method: string, params: unknown = {}, url = `${PAGE}?platform=ios`) => {
  mockInject.mockClear();
  await act(async () =>
    web.onMessage({ nativeEvent: { url, data: JSON.stringify({ id: 'g1', method, params }) } }),
  );

  const js = mockInject.mock.calls[0]?.[0] as string | undefined;

  return js && JSON.parse(/reply\("g1", (.*)\); true;$/.exec(js)![1]!);
};

describe('Funnel', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    web = null;
    mockOpenUrl.mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it('opens the page with the ids of the client only after the #', () => {
    open({ locale: 'de', requestPush: async () => true });
    const [address, about] = web.source.uri.split('#');

    // The key opens the funnel. Not in the address: addresses are written to logs.
    expect(web.source.headers).toEqual({ Authorization: 'Bearer k' });
    expect(web.source.uri).not.toMatch(/key|Bearer/i);

    expect(address).toMatch(/^https:\/\/edge\.test\/a\/main\?platform=ios&v=[0-9a-f]{4}$/);
    expect(about).toMatch(/^visitor=[0-9a-f-]{36}&user=user%201&lang=de&push=1$/);
    expect(about.slice(8, 12)).toBe(address.slice(-4));
  });

  it('answers the page: prices, purchase, restore, push', async () => {
    const { store } = open({ requestPush: async () => true });
    const item = { planId: 'weekly', productId: 'app.weekly', kind: 'subscription' };

    expect(await say('products', { items: [item] })).toEqual({
      ok: true,
      result: { weekly: { displayPrice: '$1', price: 1, currency: 'USD' } },
    });
    expect(await say('purchase', item)).toEqual({ ok: true, result: { status: 'purchased' } });
    expect(store!.purchase).toHaveBeenCalledWith(item);
    expect(await say('restore')).toEqual({ ok: true, result: { restored: false } });
    expect(await say('requestPush')).toEqual({ ok: true, result: { granted: true } });
    expect(await say('from_the_future')).toEqual({ ok: false, error: 'unsupported_method' });
  });

  it('passes on events and the end of the funnel', async () => {
    const { onClose, onEvent } = open();

    await say('event', { type: 'screen', screen: 'quiz' });
    expect(onEvent).toHaveBeenCalledWith({ type: 'screen', screen: 'quiz' });
    await say('close', { reason: 'dismissed', answers: { goal: 'a' } });
    expect(onClose).toHaveBeenCalledWith({
      purchased: false,
      reason: 'dismissed',
      answers: { goal: 'a' },
    });
  });

  it('a purchase counts even if the offer after it was closed', async () => {
    const { onClose } = open();

    await say('purchase', { planId: 'weekly', productId: 'app.weekly', kind: 'subscription' });
    await say('close', { reason: 'dismissed', answers: {} });
    expect(onClose).toHaveBeenCalledWith({ purchased: true, reason: 'dismissed', answers: {} });
  });

  it('a crash after a purchase does not bring the paywall back', async () => {
    const { onClose, onUnavailable } = open();

    await say('purchase', { planId: 'weekly', productId: 'app.weekly', kind: 'subscription' });
    await act(async () => web.onRenderProcessGone());
    expect(onClose).toHaveBeenCalledWith({ purchased: true, reason: 'purchased', answers: {} });
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(screen.queryByText('own paywall')).toBeNull();
  });

  it('waits for the store when the page crashes under its sheet', async () => {
    const crashDuringPurchase = async (status: 'purchased' | 'cancelled') => {
      let finish: (s: typeof status) => void = () => {};
      const store: FunnelStore = {
        products: async () => ({}),
        purchase: () => new Promise((resolve) => (finish = resolve)),
        restore: async () => false,
      };
      const props = open({ store });

      await say('ready');
      await act(async () => {
        web.onMessage({
          nativeEvent: {
            url: `${PAGE}?platform=ios`,
            data: JSON.stringify({ id: 'g2', method: 'purchase', params: {} }),
          },
        });
      });
      await act(async () => web.onContentProcessDidTerminate());
      expect(props.onUnavailable).not.toHaveBeenCalled();
      await act(async () => finish(status));

      return props;
    };

    const paid = await crashDuringPurchase('purchased');

    expect(paid.onClose).toHaveBeenCalledWith({
      purchased: true,
      reason: 'purchased',
      answers: {},
    });
    expect(paid.onUnavailable).not.toHaveBeenCalled();

    const cancelled = await crashDuringPurchase('cancelled');

    expect(cancelled.onClose).not.toHaveBeenCalled();
    expect(cancelled.onUnavailable).toHaveBeenCalledWith('crashed');
  });

  it('ends once, and nothing comes after the end', async () => {
    const { onClose, onUnavailable } = open();

    await say('close', { reason: 'completed', answers: {} });
    await say('close', { reason: 'dismissed', answers: {} });
    await act(async () => web.onContentProcessDidTerminate());
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('a network error does not close a funnel that is already open', async () => {
    const { onUnavailable } = open();

    await say('ready');
    await act(async () => web.onError());
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(screen.queryByText('web')).not.toBeNull();
  });

  it('listens to nobody but its own page', async () => {
    const { store } = open();

    expect(await say('purchase', {}, 'https://evil.test/a/main?x')).toBeUndefined();
    expect(await say('purchase', {}, 'https://edge.test/f/main')).toBeUndefined();
    expect(await say('purchase', {}, 'https://edge.test/a/main2?x')).toBeUndefined();
    expect(store!.purchase).not.toHaveBeenCalled();
  });

  it('opens other addresses outside the app', async () => {
    open();
    const load = (url: string, isTopFrame = true) =>
      web.onShouldStartLoadWithRequest({ url, isTopFrame });

    expect(load(web.source.uri)).toBe(true);
    expect(load('https://other.test/frame', false)).toBe(true);
    expect(load('https://example.com/terms')).toBe(false);
    expect(mockOpenUrl).toHaveBeenCalledWith('https://example.com/terms');
    expect(load('javascript:alert(1)')).toBe(false);
    expect(mockOpenUrl).toHaveBeenCalledTimes(1);
    expect(await say('openUrl', { url: 'tel:911' })).toEqual({
      ok: false,
      error: 'unsupported_url',
    });
  });

  it.each([
    ['timeout', async () => void (await act(async () => jest.advanceTimersByTime(8000)))],
    ['network', async () => void (await act(async () => web.onError()))],
    ['crashed', async () => void (await act(async () => web.onContentProcessDidTerminate()))],
    [
      'http_404',
      async () =>
        void (await act(async () =>
          web.onHttpError({ nativeEvent: { url: `${PAGE}?platform=ios`, statusCode: 404 } }),
        )),
    ],
    [
      'no_products: weekly',
      async () => void (await say('failed', { reason: 'no_products: weekly' })),
    ],
  ])('shows the own paywall of the app: %s', async (reason, happen) => {
    const { onUnavailable } = open();

    await happen();
    expect(screen.queryByText('own paywall')).not.toBeNull();
    expect(screen.queryByText('web')).toBeNull();
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledWith(reason);
  });

  it('shows the own paywall when the store never gets ready', async () => {
    open({ store: null });
    expect(web).toBeNull();
    await act(async () => jest.advanceTimersByTime(8000));
    expect(screen.queryByText('own paywall')).not.toBeNull();
  });

  it('once ready it stays, and the back button belongs to the funnel', async () => {
    open();
    expect(screen.queryByText('loading')).not.toBeNull();
    expect(back).toBeNull();
    await say('ready', { protocol: 1 });
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(screen.queryByText('web')).not.toBeNull();
    expect(screen.queryByText('loading')).toBeNull();
    mockInject.mockClear();
    expect(back!()).toBe(true);
    expect(mockInject.mock.calls[0]![0]).toContain('window.grandioso.back()');
  });
});
