import { act, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { formatMobilePairingCode } from '@muster/mobile-protocol/wire';
import App from '../../App';

const mockPair = jest.fn();
const mockSnapshot = { ready: true, devices: [], pair: mockPair };
jest.mock('../mobileRuntime', () => ({
  mobileRuntime: {
    controller: { getSnapshot: () => mockSnapshot, subscribe: () => () => {} },
    getAndroidStatus: () => null, subscribeAndroidStatus: () => () => {}, attachSurface: () => () => {},
  },
}));
jest.mock('../androidRemoteConnection', () => ({ registerAndroidRemoteHeadlessTask: jest.fn() }));
jest.mock('../systemHandoff', () => ({ useSystemHandoff: () => undefined }));
jest.mock('../ui/TaskAlertSettings', () => ({ TaskAlertSettings: () => null }));
jest.mock('../ui/AndroidUpdatePanel', () => ({ AndroidUpdatePanel: () => null }));
jest.mock('../ui/MobileRoot', () => ({
  MobileRoot({ incomingInvite }: { incomingInvite?: { url: string } }) {
    const { Text } = require('react-native');
    return <Text>{incomingInvite?.url ?? 'none'}</Text>;
  },
}));

afterEach(() => jest.restoreAllMocks());

test('cold and warm URLs accept the same v2 and v3 short pairing codes as the scanner, without pairing automatically', async () => {
  const fields = { endpoint: 'http://127.0.0.1:8765/mobile/v1/connect', pairingId: 'a'.repeat(42) + 'A', exchangeToken: 'b'.repeat(42) + 'A' };
  const v2 = formatMobilePairingCode(fields)!;
  const v3 = formatMobilePairingCode({ ...fields, alternates: ['https://example.test/mobile/v1/connect'] })!;
  expect(v2).toContain('/v2?');
  expect(v3).toContain('/v3?');
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(v2);
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  render(<App />);
  await act(async () => {});
  expect(screen.getByText(v2)).toBeOnTheScreen();
  const link = subscribe.mock.calls[0][1];
  act(() => link({ url: v3 }));
  expect(screen.getByText(v3)).toBeOnTheScreen();
  act(() => link({ url: v2 + '&secret=not-a-short-code' }));
  expect(screen.getByText(v3)).toBeOnTheScreen();
  expect(mockPair).not.toHaveBeenCalled();
});
