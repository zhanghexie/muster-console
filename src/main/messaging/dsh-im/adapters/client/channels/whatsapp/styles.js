import { installStyles } from '../../install-styles.js';

export const WHATSAPP_STYLE_ID = 'muster-channel-whatsapp-settings';

const CSS = String.raw`
.dwa-page { --ddt-accent: #25d366; --ddt-accent-deep: #128c7e; --ddt-accent-wash: #eafbf0; }
.dwa-avatar { color: #fff; background: #25d366; }
.dwa-avatar svg { display: block; }
`;

export function installWhatsappStyles() {
  return installStyles(WHATSAPP_STYLE_ID, CSS);
}
