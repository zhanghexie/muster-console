import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Match the host's models.json shape. The key is sent only in the private create operation. */
export function workerCredential(home, id, provider = {}) {
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'models.json'), JSON.stringify({ providers: { [id]: provider } }));
  return { key: 'offline-fixture', providerDigest: createHash('sha256').update(JSON.stringify(provider)).digest('base64url') };
}
