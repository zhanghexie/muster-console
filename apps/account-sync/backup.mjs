import { mkdtempSync, linkSync, rmSync, chmodSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/** Produce a consistent, portable snapshot, even while the main database has an open WAL.
 * Publish only after validation. One-time codes, device sessions and expired historical
 * grants must never be reactivated by restoring the snapshot. */
export async function exportAccounts(source, destination) {
  if (!source || !destination || !isAbsolute(source) || !isAbsolute(destination)) {
    throw new Error('Use absolute paths for MUSTER_SYNC_DATABASE and the backup destination.');
  }
  const dir = mkdtempSync(join(dirname(destination), '.muster-backup-'));
  const staging = join(dir, 'accounts.sqlite');
  try {
    const live = new DatabaseSync(source, { readOnly: true });
    try { await backup(live, staging); }
    finally { live.close(); }
    const copy = new DatabaseSync(staging);
    try {
      copy.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;
        DELETE FROM devices; DELETE FROM history; DELETE FROM codes; DELETE FROM budgets;
        VACUUM;`);
      if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Backup integrity check failed.');
      copy.prepare('SELECT id,email,revision,vault,verifier FROM accounts LIMIT 1').get();
    } finally { copy.close(); }
    chmodSync(staging, 0o600);
    linkSync(staging, destination); // Fails instead of replacing an existing file.
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  await exportAccounts(process.env.MUSTER_SYNC_DATABASE, process.argv[2]);
  console.log('Backup verified. Sign in again after restoring. Legacy accounts also need their recovery code.');
}
