// node discover.mjs [port ... | --pid <verified-main-pid>] -- no reload, launch, or app API calls.
import { discoverCandidates, portsForPid } from './process-tree.mjs';
import { describeApplicationTargets, listTargets } from './cdp-client.mjs';

try {
  const args = process.argv.slice(2);
  if (args[0] === '--pid' && args.length !== 2) throw new Error('Pass --pid and one verified main PID');
  const candidates = !args.length ? discoverCandidates() : args[0] === '--pid'
    ? portsForPid(Number(args[1])) : args.map(port => ({ port: Number(port) }));
  if (!candidates.length) throw new Error('No debugging port discovered. Pass the known port explicitly, without restarting the app.');
  const results = await Promise.allSettled(candidates.map(async candidate => ({ ...candidate, targets: describeApplicationTargets(await listTargets(candidate.port)) })));
  const available = results.filter(result => result.status === 'fulfilled' && result.value.targets.length).map(result => result.value);
  if (!available.length) throw new Error('No local CDP endpoint found; do not restart or attach a different instance without checking');
  console.log(JSON.stringify(available, null, 2));
} catch (error) { console.error(`[discover] ${error.message}`); process.exitCode = 1; }
