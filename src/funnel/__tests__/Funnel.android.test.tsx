import { act, render, screen } from '@testing-library/react';
import { MiaMoreProvider } from '../../provider';
import { Funnel } from '../Funnel';

let web: any = null;
const keyboard: Record<string, () => void> = {};

jest.mock('react-native', () => {
  const View = ({ children, style }: any) => (
    <div data-testid="view" data-style={JSON.stringify([style].flat())}>
      {children}
    </div>
  );

  return {
    View,
    KeyboardAvoidingView: ({ children, behavior }: any) => (
      <div data-testid={`keyboard-${behavior}`}>{children}</div>
    ),
    ActivityIndicator: () => <i>loading</i>,
    StyleSheet: { create: (s: unknown) => s },
    Platform: { OS: 'android' },
    Linking: { openURL: async () => undefined },
    BackHandler: { addEventListener: () => ({ remove: () => {} }) },
    Keyboard: {
      addListener: (event: string, run: () => void) => {
        keyboard[event] = run;

        return { remove: () => delete keyboard[event] };
      },
    },
  };
});
jest.mock('react-native-webview', () => ({
  WebView: (props: any) => {
    web = props;

    return <b>web</b>;
  },
}));

const CONFIG = {
  baseUrl: 'https://sdk.test',
  bundleId: 'com.example.app',
  apiKey: 'k',
  customerUserId: 'user 1',
  accountId: 'acc-1',
};

it('on Android the page is neither under the system bars nor under the keyboard', () => {
  const { unmount } = render(
    <MiaMoreProvider config={CONFIG}>
      <Funnel
        url="https://edge.test"
        code="main"
        store={{
          products: async () => ({}),
          purchase: async () => 'cancelled',
          restore: async () => false,
        }}
        insets={{ top: 24, right: 0, bottom: 48, left: 0 }}
        onClose={() => {}}
        fallback={null}
      />
    </MiaMoreProvider>,
  );
  const padding = () => JSON.parse(screen.getAllByTestId('view')[0]!.dataset.style!)[1];

  expect(web.source.uri).toContain('?platform=android&');
  expect(screen.queryByTestId('keyboard-padding')).not.toBeNull();
  expect(padding()).toMatchObject({ paddingTop: 24, paddingBottom: 48 });
  act(() => keyboard.keyboardDidShow!());
  expect(padding()).toMatchObject({ paddingTop: 24, paddingBottom: 0 });
  act(() => keyboard.keyboardDidHide!());
  expect(padding()).toMatchObject({ paddingBottom: 48 });
  unmount();
  expect(keyboard).toEqual({});
});
