import { installStyles } from '../../install-styles.js';

export const QQ_STYLE_ID = 'muster-channel-qq-settings';

const CSS = String.raw`
.dqq-page { --ddt-accent: #1677ff; --ddt-accent-deep: #0958d9; --ddt-accent-wash: #eaf3ff; }
.dqq-avatar, .dqq-brand { color: #fff; background: #1677ff; }
.dqq-avatar svg, .dqq-brand svg { display: block; }
`;

export function installQqStyles() {
  return installStyles(QQ_STYLE_ID, CSS);
}
