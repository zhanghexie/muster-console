import { installStyles } from '../../install-styles.js';

export const DISCORD_STYLE_ID = 'muster-channel-discord-settings';

const CSS = String.raw`
.ddc-page { --ddt-accent: #5865f2; --ddt-accent-deep: #4752c4; --ddt-accent-wash: #eef0ff; }
.ddc-avatar { color: #fff; background: #5865f2; }
.ddc-avatar svg { display: block; }
`;

export function installDiscordStyles() {
  return installStyles(DISCORD_STYLE_ID, CSS);
}
