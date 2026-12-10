import type { ImageSourcePropType } from 'react-native';
import { workspaceIconId, type WorkspaceIconId } from '../../../src/shared/workspaceIcons';

const assets: Record<WorkspaceIconId, ImageSourcePropType> = {
  news: require('../../../src/renderer/src/assets/workspaces/news.webp'),
  social: require('../../../src/renderer/src/assets/workspaces/social.webp'),
  messaging: require('../../../src/renderer/src/assets/workspaces/messaging.webp'),
  development: require('../../../src/renderer/src/assets/workspaces/development.webp'),
  video: require('../../../src/renderer/src/assets/workspaces/video.webp'),
  music: require('../../../src/renderer/src/assets/workspaces/music.webp'),
  live: require('../../../src/renderer/src/assets/workspaces/live.webp'),
  photography: require('../../../src/renderer/src/assets/workspaces/photography.webp'),
  design: require('../../../src/renderer/src/assets/workspaces/design.webp'),
  writing: require('../../../src/renderer/src/assets/workspaces/writing.webp'),
  reading: require('../../../src/renderer/src/assets/workspaces/reading.webp'),
  education: require('../../../src/renderer/src/assets/workspaces/education.webp'),
  calendar: require('../../../src/renderer/src/assets/workspaces/calendar.webp'),
  tasks: require('../../../src/renderer/src/assets/workspaces/tasks.webp'),
  notes: require('../../../src/renderer/src/assets/workspaces/notes.webp'),
  mail: require('../../../src/renderer/src/assets/workspaces/mail.webp'),
  cloud: require('../../../src/renderer/src/assets/workspaces/cloud.webp'),
  security: require('../../../src/renderer/src/assets/workspaces/security.webp'),
  data: require('../../../src/renderer/src/assets/workspaces/data.webp'),
  finance: require('../../../src/renderer/src/assets/workspaces/finance.webp'),
  shopping: require('../../../src/renderer/src/assets/workspaces/shopping.webp'),
  travel: require('../../../src/renderer/src/assets/workspaces/travel.webp'),
  maps: require('../../../src/renderer/src/assets/workspaces/maps.webp'),
  health: require('../../../src/renderer/src/assets/workspaces/health.webp'),
  gamepad: require('../../../src/renderer/src/assets/workspaces/gamepad.webp'),
  action: require('../../../src/renderer/src/assets/workspaces/action.webp'),
  shooter: require('../../../src/renderer/src/assets/workspaces/shooter.webp'),
  rpg: require('../../../src/renderer/src/assets/workspaces/rpg.webp'),
  strategy: require('../../../src/renderer/src/assets/workspaces/strategy.webp'),
  racing: require('../../../src/renderer/src/assets/workspaces/racing.webp'),
  sports: require('../../../src/renderer/src/assets/workspaces/sports.webp'),
  puzzle: require('../../../src/renderer/src/assets/workspaces/puzzle.webp'),
  simulation: require('../../../src/renderer/src/assets/workspaces/simulation.webp'),
  sandbox: require('../../../src/renderer/src/assets/workspaces/sandbox.webp'),
  rhythm: require('../../../src/renderer/src/assets/workspaces/rhythm.webp'),
  cards: require('../../../src/renderer/src/assets/workspaces/cards.webp'),
};

export function mobileWorkspaceIconSource(value?: string): ImageSourcePropType | undefined {
  const id = workspaceIconId(value);
  return id ? assets[id] : undefined;
}
