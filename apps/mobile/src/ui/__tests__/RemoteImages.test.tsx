import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Image } from 'react-native';
import { MOBILE_WORKSPACE_AVATAR_PREFIX } from '@muster/mobile-protocol';
import type { MobileModel } from '../../model';
import { MessageImage, WorkspaceIdentity } from '../RemoteImages';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);

const ref = { hostId: 'host', kind: 'worker', id: 'thread' } as const;
const image = { id: 'cached-image', name: '缓存图片', mimeType: 'image/png', source: 'muster-mobile-image:cached-image' };
const avatarUri = 'file:///app-cache/restored-avatar.png';
const imageUri = 'file:///app-cache/restored-image.png';

function Preview({ online, mediaVersion, loadImage, loadAvatar }: {
  online: boolean; mediaVersion?: number; loadImage?: MobileModel['loadImage']; loadAvatar?: MobileModel['loadWorkspaceAvatar'];
}) {
  const { colors } = useMobileTheme();
  return <>
    {loadAvatar && <WorkspaceIdentity title="设计工作区" colors={colors} hostId="host" workspaceId="design"
      glyph={`${MOBILE_WORKSPACE_AVATAR_PREFIX}avatar`} online={online} mediaVersion={mediaVersion} loadAvatar={loadAvatar} />}
    <MessageImage reference={ref} image={image} messageId="photo-message" mediaVersion={mediaVersion}
      colors={colors} online={online} loadImage={loadImage} onOpen={() => {}} />
  </>;
}

test('attempts a restored avatar and photo while the paired desktop is offline', async () => {
  const loadAvatar = jest.fn(async () => avatarUri);
  const loadImage = jest.fn(async () => imageUri);
  render(<Preview online={false} loadImage={loadImage} loadAvatar={loadAvatar} />);

  const avatar = await screen.findByTestId('workspace-avatar', { includeHiddenElements: true });
  expect(avatar).toHaveProp('source', { uri: avatarUri });
  const card = screen.getByTestId('message-image-cached-image');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri: imageUri }));
  expect(loadAvatar).toHaveBeenCalledWith('host', 'design', 'avatar');
  expect(loadImage).toHaveBeenCalledWith(ref, 'photo-message', 'cached-image');
});

test('retries an offline miss on reconnection and invalidates the URI after re-pairing', async () => {
  const loadImage = jest.fn<Promise<string>, []>().mockRejectedValueOnce(new Error('没有缓存')).mockResolvedValueOnce(imageUri)
    .mockRejectedValueOnce(new Error('新的配对尚无历史图片'));
  const { rerender } = render(<Preview online={false} mediaVersion={1} loadImage={loadImage} />);
  await screen.findByText('电脑离线，图片暂时不可用');
  rerender(<Preview online mediaVersion={1} loadImage={loadImage} />);
  const card = screen.getByTestId('message-image-cached-image');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri: imageUri }));
  rerender(<Preview online={false} mediaVersion={2} loadImage={loadImage} />);
  await screen.findByText('电脑离线，图片暂时不可用');
  expect(within(screen.getByTestId('message-image-cached-image')).UNSAFE_queryByType(Image)).toBeNull();
  expect(loadImage).toHaveBeenCalledTimes(3);
});

test('can regenerate an offline preview after the operating system discards its temporary file', async () => {
  const regenerated = 'file:///app-cache/regenerated-image.png';
  const loadImage = jest.fn<Promise<string>, []>().mockResolvedValueOnce(imageUri).mockResolvedValueOnce(regenerated);
  render(<Preview online={false} loadImage={loadImage} />);
  const card = screen.getByTestId('message-image-cached-image');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri: imageUri }));
  fireEvent(within(card).UNSAFE_getByType(Image), 'error');
  fireEvent.press(card);
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri: regenerated }));
  expect(loadImage).toHaveBeenCalledTimes(2);
});
