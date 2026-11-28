import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export async function hashFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}
