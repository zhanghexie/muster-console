// Check an explicit local review. Never infer an aesthetic verdict from a PNG or test exit code.
import fs from 'node:fs/promises';
import path from 'node:path';
import { checked, hash } from './paths.mjs';

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error('review-ui.mjs <run-dir>');
  await checked(dir, true);
  const read = async (file) => fs.readFile(await checked(path.join(dir, file), true));
  const report = JSON.parse(await read('manifest.json'));
  const reviews = JSON.parse(await read('review.json'));
  const shots = report.cases.flatMap((c) => c.screenshots);
  if (report.schema !== 2 || !shots.length || !Array.isArray(reviews) || shots.length !== reviews.length)
    throw new Error('Incomplete review list');
  let pending = 0,
    failed = 0;
  for (const shot of shots) {
    const matches = reviews.filter((r) => r.file === shot.file);
    const row = matches[0];
    if (
      !/^[a-z0-9-]+\.png$/.test(shot.file) ||
      matches.length !== 1 ||
      row.sha256 !== shot.sha256 ||
      hash(await read(shot.file)) !== shot.sha256
    )
      throw new Error('Missing, duplicate or stale review: ' + shot.file);
    if (row.verdict === 'failed') failed++;
    else if (row.verdict !== 'passed' || typeof row.note !== 'string' || !row.note.trim()) pending++;
  }
  const visualReview = failed ? 'failed' : pending ? 'pending' : 'passed';
  console.log(
    JSON.stringify(
      {
        capture: report.status,
        behavior: report.behavior,
        visualReview,
        pending,
        failed,
        total: shots.length,
        warnings: report.cases.flatMap((c) => c.warnings)
      },
      null,
      2
    )
  );
  if (report.status !== 'complete' || visualReview !== 'passed') process.exitCode = 1;
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
