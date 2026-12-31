import React from 'react';
import type { ChatAvatarFace, ChatAvatarSender } from '../../../shared/userAvatar';
import { IconHost } from './icons';

const avatarIcons = { host: IconHost };

export function ChatMessageAvatar(props: {
  sender: ChatAvatarSender;
  face: ChatAvatarFace;
  omitted?: boolean;
  /** The sender name is already visible alongside the avatar. */
  decorative?: boolean;
  label: string;
}): React.JSX.Element {
  const { sender, face, omitted, decorative, label } = props;
  const Icon = !omitted && face.type === 'icon' ? avatarIcons[face.value] : null;
  const iconLabel = Icon && !decorative ? label : undefined;
  return (
    <span
      className={`chat-msg-avatar is-${face.shape}${omitted ? ' is-omitted' : ''}`}
      data-avatar-sender={sender}
      data-avatar-face={face.type}
      data-avatar-omitted={omitted ? '1' : undefined}
      role={iconLabel ? 'img' : undefined}
      aria-label={iconLabel}
      aria-hidden={omitted || decorative || undefined}
      title={omitted ? undefined : label}
    >
      {Icon && <Icon size={16} />}
      {!omitted && face.type === 'image' && (
        <img className="chat-msg-avatar-img" src={face.value} alt="" draggable={false} />
      )}
      {!omitted && face.type === 'text' && (
        <span className="chat-msg-avatar-glyph">{face.value}</span>
      )}
    </span>
  );
}
