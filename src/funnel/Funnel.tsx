import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, BackHandler, Linking, Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { useMiaMore } from '../provider';
import type { FunnelProduct, FunnelStore } from './store';
import { visitorOf } from './visitor';

/** `dismissed`: closed without buying. A funnel may name reasons of its own. */
export type CloseReason = 'purchased' | 'restored' | 'dismissed' | 'completed' | (string & {});

export interface FunnelResult {
  /**
   * The user bought or restored something in this funnel. Not the same as `reason`: after a purchase
   * the funnel may show one more offer, and closing that one is `dismissed`.
   */
  purchased: boolean;
  reason: CloseReason;
  /** Quiz answers by question id. */
  answers: Record<string, string | string[]>;
}

/** Something the user did in the funnel, for the app's own analytics. */
export interface FunnelEvent {
  type: string;
  [key: string]: unknown;
}

export interface FunnelProps {
  /** Funnel service URL from the funnel's "Подключение" tab. */
  url: string;
  /** Funnel code from the same tab. */
  code: string;
  /** Sells the plans, e.g. `expoIapStore(iap, client)`. `null` while it is not ready. */
  store: FunnelStore | null;
  onClose(result: FunnelResult): void;
  /** The app's own paywall: shown when the funnel or the store prices could not load. */
  fallback: ReactNode;
  /** Why the fallback is shown. */
  onUnavailable?(reason: string): void;
  onEvent?(event: FunnelEvent): void;
  /** Asks for push permission. Without it, push screens of the funnel go on without asking. */
  requestPush?(): Promise<boolean>;
  /** Preferred language, e.g. `de`. Default: the phone's. */
  locale?: string;
  /** Shown until the first screen is ready. */
  loading?: ReactNode;
  /** How long to wait for the first screen before the fallback. Default 8000. */
  timeoutMs?: number;
}

interface Call {
  id: string;
  method: string;
  params: any;
}

const TIMEOUT_MS = 8000;
const EXTERNAL = /^(https?|mailto):/i;

/**
 * A funnel from the Grandioso Mafioso admin. Screens, texts, prices and tests change there without
 * an app release. Must be inside `MiaMoreProvider`.
 */
export const Funnel = (props: FunnelProps) => {
  const { code, store, fallback, locale, timeoutMs = TIMEOUT_MS } = props;
  const base = props.url.replace(/\/+$/, '');
  const client = useMiaMore();
  const web = useRef<WebView<object>>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const latest = useRef({ props, state });
  latest.current = { props, state };
  const purchased = useRef(false);
  const push = !!props.requestPush;

  const page = `${base}/a/${encodeURIComponent(code)}`;
  const uri = useMemo(() => {
    if (!client) return null;

    const { accountId, customerUserId } = client.config;
    const visitor = visitorOf(accountId);
    // After the # nothing leaves the phone.
    const about = [
      ['visitor', visitor],
      ['user', customerUserId],
      ['lang', locale ?? ''],
      ['push', push ? '1' : ''],
    ]
      .filter(([, value]) => value)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');
    const platform = Platform.OS === 'android' ? 'android' : 'ios';

    return `${page}?platform=${platform}&v=${visitor.slice(0, 4)}#${about}`;
  }, [client, page, locale, push]);

  const unavailable = (reason: string) => {
    if (latest.current.state === 'unavailable') return;
    latest.current.state = 'unavailable';
    setState('unavailable');
    latest.current.props.onUnavailable?.(reason);
  };
  const crashed = () => {
    // Whoever has just paid must not see a paywall again.
    if (purchased.current)
      latest.current.props.onClose({ purchased: true, reason: 'purchased', answers: {} });
    else unavailable('crashed');
  };
  const giveUp = useRef(unavailable);
  giveUp.current = unavailable;

  useEffect(() => {
    if (state !== 'loading') return undefined;

    const timer = setTimeout(() => giveUp.current('timeout'), timeoutMs);

    return () => clearTimeout(timer);
  }, [state, timeoutMs]);

  useEffect(() => {
    if (state !== 'ready') return undefined;

    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      web.current?.injectJavaScript('window.grandioso && window.grandioso.back(); true;');

      return true;
    });

    return () => back.remove();
  }, [state]);

  const answer = async ({ method, params }: Call): Promise<unknown> => {
    const now = latest.current.props;

    switch (method) {
      case 'products':
        return now.store!.products(params.items as FunnelProduct[]);
      case 'purchase': {
        const status = await now.store!.purchase(params as FunnelProduct);

        if (status === 'purchased') purchased.current = true;

        return { status };
      }
      case 'restore': {
        const restored = await now.store!.restore();

        if (restored) purchased.current = true;

        return { restored };
      }
      case 'requestPush':
        return { granted: (await now.requestPush?.()) ?? false };
      case 'openUrl':
        if (!EXTERNAL.test(params.url)) throw new Error('unsupported_url');
        await Linking.openURL(params.url);

        return null;
      case 'ready':
        if (latest.current.state === 'loading') {
          latest.current.state = 'ready';
          setState('ready');
        }

        return null;
      case 'failed':
        unavailable(String(params.reason));

        return null;
      case 'close':
        now.onClose({
          purchased: purchased.current,
          reason: params.reason,
          answers: params.answers ?? {},
        });

        return null;
      case 'event':
        now.onEvent?.(params as FunnelEvent);

        return null;
      default:
        // The page is newer than this SDK.
        throw new Error('unsupported_method');
    }
  };

  const onMessage = async ({ nativeEvent }: WebViewMessageEvent) => {
    // Only our own page may ask to buy something.
    if (!nativeEvent.url.startsWith(`${page}?`)) return;

    let call: Call;

    try {
      call = JSON.parse(nativeEvent.data) as Call;
    } catch {
      return;
    }

    const reply = await answer(call).then(
      (result) => ({ ok: true, result }),
      (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : 'app_error' }),
    );

    web.current?.injectJavaScript(
      `window.grandioso && window.grandioso.reply(${JSON.stringify(call.id)}, ${JSON.stringify(reply)}); true;`,
    );
  };

  if (state === 'unavailable') return <>{fallback}</>;

  return (
    <View style={styles.fill}>
      {uri && store ? (
        <WebView<object>
          ref={web}
          source={{ uri }}
          style={styles.fill}
          originWhitelist={['*']}
          onMessage={onMessage}
          onError={() => unavailable('network')}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.url.startsWith(page)) unavailable(`http_${nativeEvent.statusCode}`);
          }}
          onContentProcessDidTerminate={crashed}
          onRenderProcessGone={crashed}
          onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
            if (isTopFrame === false || url.startsWith(page)) return true;
            if (EXTERNAL.test(url)) Linking.openURL(url).catch(() => {});

            return false;
          }}
          bounces={false}
          overScrollMode="never"
          textZoom={100}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          hideKeyboardAccessoryView
          setSupportMultipleWindows={false}
        />
      ) : null}
      {state === 'loading' ? (
        <View style={styles.cover}>{props.loading ?? <ActivityIndicator />}</View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: 'transparent' },
  cover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
  },
});
