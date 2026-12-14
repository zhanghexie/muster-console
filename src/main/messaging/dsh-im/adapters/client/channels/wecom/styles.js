import { installStyles } from '../../install-styles.js';

export const WECOM_STYLE_ID = 'muster-channel-wecom-settings';

const CSS = String.raw`
.dwecom-page { --ddt-accent: #3370ff; --ddt-accent-deep: #245bdb; --ddt-accent-wash: #eef4ff; }
.dwecom-avatar, .dwecom-brand { color: #3370ff; background: #fff; border: 1px solid var(--dsw-alias-border-l2, #e5e6eb); }
.dwecom-avatar svg, .dwecom-brand svg { display: block; }
`;

export function installWecomStyles() {
  return installStyles(WECOM_STYLE_ID, CSS);
}
