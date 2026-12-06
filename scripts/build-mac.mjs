import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildMacReleaseInstallers } from './release-build-retry.mjs';

const developerIdPrefix = 'Developer ID Application: ';
const certificateHash = /^[A-Fa-f0-9]{40}$/;
const require = createRequire(import.meta.url);

export function readSelfSignedFingerprint(env = process.env) {
  const value = env.MUSTER_MAC_SELF_SIGNED_SHA1;
  if (value == null) return undefined;
  const fingerprint = value.trim();
  if (!certificateHash.test(fingerprint)) {
    throw new Error('MUSTER_MAC_SELF_SIGNED_SHA1 must be the 40-digit SHA-1 fingerprint of the signing certificate.');
  }
  return fingerprint.toUpperCase();
}

export function selectMacSigning(env, findIdentities) {
  if (readSelfSignedFingerprint(env)) {
    if (!env.CSC_LINK?.trim() && !env.CSC_KEYCHAIN?.trim()) {
      throw new Error('Self-signed macOS packaging requires CSC_LINK or CSC_KEYCHAIN for the pinned signing identity.');
    }
    // The builder calls our hook for this selector even when the certificate
    // is absent from macOS's trusted Developer ID identities.
    return { mode: 'self-signed', identity: '-' };
  }
  const requested = env.CSC_NAME?.trim();
  if (env.CSC_LINK?.trim()) return { mode: 'developer-id' };
  if (!requested && env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return { mode: 'ad-hoc', identity: '-' };

  const developerIds = new Map();
  for (const line of findIdentities(env.CSC_KEYCHAIN || undefined).split(/\r?\n/)) {
    const match = /^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"(Developer ID Application: [^"]+)"\s*$/.exec(line);
    if (match) developerIds.set(match[1].toUpperCase(), match[2]);
  }
  const matching = [...developerIds].filter(([hash, name]) => !requested || hash === requested.toUpperCase() ||
    requested === name || requested === name.slice(developerIdPrefix.length));
  if (matching.length === 1) return { mode: 'developer-id', identity: matching[0][0] };
  if (requested && !matching.length) throw new Error('CSC_NAME did not match a valid Developer ID Application identity in the macOS Keychain.');
  if (matching.length > 1) throw new Error('Multiple Developer ID Application identities match. Set CSC_NAME to the SHA-1 of the intended certificate.');
  return { mode: 'ad-hoc', identity: '-' };
}

export function macSigningEnvironment(env) {
  const signingEnv = { ...env };
  if (signingEnv.CSC_LINK?.trim()) {
    // The imported certificate is in a temporary keychain. Discover it there
    // without applying the user's filters for the regular keychain.
    delete signingEnv.CSC_NAME;
    signingEnv.CSC_IDENTITY_AUTO_DISCOVERY = 'true';
  } else {
    delete signingEnv.CSC_LINK;
  }
  return signingEnv;
}

function runSecurity(message, args) {
  const result = spawnSync('/usr/bin/security', args, { encoding: 'utf8', timeout: 15_000 });
  if (result.error || result.status !== 0) throw new Error(message);
  return result.stdout;
}

function checkSigningIdentity(keychain, fingerprint) {
  // Include identities that are usable by an explicit certificate requirement but
  // absent from the trusted identity list shown by security find-identity -v.
  const identities = runSecurity('Could not read the macOS signing keychain. Check CSC_KEYCHAIN.', [
    'find-identity', '-p', 'codesigning', keychain
  ]);
  if (!new RegExp(`^\\s*\\d+\\)\\s+${fingerprint}\\s+"`, 'mi').test(identities)) {
    throw new Error('The signing keychain does not contain the pinned certificate and its private key.');
  }
}

/** Import a release identity into an isolated, unlocked keychain for the build. */
export function prepareSelfSignedKeychain(env) {
  const fingerprint = readSelfSignedFingerprint(env);
  if (!fingerprint) return;
  const source = env.CSC_LINK?.trim();
  if (!source) {
    if (!env.CSC_KEYCHAIN?.trim()) throw new Error('Set CSC_LINK or CSC_KEYCHAIN for self-signed packaging.');
    checkSigningIdentity(env.CSC_KEYCHAIN, fingerprint);
    return;
  }

  const directory = fs.mkdtempSync(path.join(tmpdir(), 'mac-release-signing-'));
  const keychain = path.join(directory, 'release.keychain-db');
  const password = randomBytes(32).toString('hex');
  let created = false;
  const cleanup = () => {
    try {
      if (created) runSecurity('Could not remove the temporary macOS signing keychain.', ['delete-keychain', keychain]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };

  try {
    let certificate = source.startsWith('file:') ? fileURLToPath(source) : source;
    if (!fs.existsSync(certificate)) {
      const encoded = source.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('CSC_LINK must be a .p12 file or its base64 contents.');
      certificate = path.join(directory, 'certificate.p12');
      fs.writeFileSync(certificate, Buffer.from(encoded, 'base64'), { flag: 'wx', mode: 0o600 });
    }
    runSecurity('Could not create a temporary macOS signing keychain.', ['create-keychain', '-p', password, keychain]);
    created = true;
    runSecurity('Could not unlock the temporary macOS signing keychain.', ['unlock-keychain', '-p', password, keychain]);
    runSecurity('Could not configure the temporary macOS signing keychain.', ['set-keychain-settings', keychain]);
    runSecurity('Could not import CSC_LINK. Check the .p12 file and CSC_KEY_PASSWORD.', [
      'import', certificate, '-k', keychain, '-P', env.CSC_KEY_PASSWORD ?? '', '-T', '/usr/bin/codesign'
    ]);
    runSecurity('Could not grant codesign access to the temporary signing keychain.', [
      'set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain
    ]);
    checkSigningIdentity(keychain, fingerprint);
    // macOS uses the search list to resolve the certificate chain even with --keychain.
    const searchList = runSecurity('Could not read the macOS user keychain search list.', [
      'list-keychains', '-d', 'user'
    ]).split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => line.slice(1, -1));
    runSecurity('Could not add the temporary signing keychain to the macOS user search list.', [
      'list-keychains', '-d', 'user', '-s', keychain, ...searchList
    ]);
    const probe = path.join(directory, 'signing-probe');
    fs.copyFileSync('/usr/bin/true', probe);
    const signature = spawnSync('/usr/bin/codesign', [
      '--force', '--sign', fingerprint, '--keychain', keychain, '--timestamp=none', probe
    ], { encoding: 'utf8', timeout: 15_000 });
    if (signature.error || signature.status !== 0) {
      throw new Error(`Could not sign a probe with the imported macOS release identity. ${signature.error?.message ?? signature.stderr.trim()}`);
    }
    delete env.CSC_LINK;
    delete env.CSC_KEY_PASSWORD;
    env.CSC_KEYCHAIN = keychain;
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

function signWithElectronBuilder(options) {
  const builder = createRequire(require.resolve('electron-builder/package.json'));
  return builder('app-builder-lib/out/codeSign/macCodeSign.js').sign(options);
}

function selfSignedRequirement(appId, fingerprint) {
  if (!/^[a-zA-Z0-9.-]+$/.test(appId)) throw new Error('Invalid macOS bundle identifier for code signing.');
  return `identifier "${appId}" and certificate leaf = H"${fingerprint.toLowerCase()}"`;
}

export function verifySelfSignedRequirement(output, appId, fingerprint) {
  const designated = output.split(/\r?\n/).find(line => line.startsWith('designated => '));
  const expected = `designated => ${selfSignedRequirement(appId, fingerprint)}`;
  const normalize = value => value?.replace(/H"([a-fA-F0-9]+)"/g, (_, hash) => `H"${hash.toLowerCase()}"`);
  if (normalize(designated) !== expected) {
    throw new Error('The macOS app must pin its bundle identifier and the configured self-signed certificate in its designated requirement.');
  }
}

/** The named mac.sign hook preserves the resolved fingerprint in signing options. */
export async function sign(options, packager, signApp = signWithElectronBuilder, env = process.env) {
  const { identity } = options;
  const expected = packager.platformSpecificBuildOptions.identity;
  const selfSigned = readSelfSignedFingerprint(env);
  if (selfSigned) {
    if (options.platform !== 'darwin' || identity !== '-' || expected !== '-' || !options.keychain) {
      throw new Error('Self-signed packaging requires the dedicated macOS signing hook and a signing keychain.');
    }
    const requirement = selfSignedRequirement(packager.appInfo.id, selfSigned);
    await signApp({
      ...options,
      identity: selfSigned,
      identityValidation: false,
      preAutoEntitlements: false,
      optionsForFile(file) {
        return {
          ...options.optionsForFile?.(file),
          timestamp: 'none',
          ...(file === options.app ? { requirements: `=designated => ${requirement}` } : {})
        };
      }
    });
    return;
  }
  if (identity !== '-' && (typeof identity !== 'string' || !certificateHash.test(identity))) {
    throw new Error('The macOS signer did not resolve an exact certificate fingerprint.');
  }
  if (expected !== undefined && (typeof expected !== 'string' || expected.toUpperCase() !== identity.toUpperCase())) {
    throw new Error('The resolved macOS signing identity does not match the requested certificate fingerprint.');
  }
  // The default electron-builder sign path replaces this hash with the
  // certificate's name. Renewed certificates can share that same name.
  await signApp(options);
}

export function verifySigningDetails(details, appId, mode) {
  const lines = details.split(/\r?\n/);
  if (!lines.includes(`Identifier=${appId}`) || !lines.some(line => /^Info\.plist entries=[1-9]\d*$/.test(line)) ||
      !lines.some(line => line.startsWith('Sealed Resources version='))) {
    throw new Error('The packaged app must have its expected bundle identifier, Info.plist and resources sealed by the signature.');
  }
  if (mode === 'ad-hoc' && lines.includes('Signature=adhoc')) return;
  if (mode === 'self-signed' && lines.some(line => /^Signature size=[1-9]\d*$/.test(line))) return;
  if (mode === 'developer-id' && lines.some(line => line.startsWith(`Authority=${developerIdPrefix}`)) &&
      lines.some(line => /^TeamIdentifier=[A-Z0-9]{10}$/.test(line))) return;
  throw new Error(`The packaged app does not have the expected ${mode} signature.`);
}

/** electron-builder calls this for each architecture before creating its DMG. */
export default async function verifyLocalMacSigning({ appOutDir, packager }) {
  const bundle = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', bundle], { stdio: 'inherit' });
  const details = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', bundle], { encoding: 'utf8' });
  if (details.error) throw details.error;
  if (details.status !== 0) throw new Error('Could not read the packaged app signature.');
  const appId = packager.appInfo.id;
  const selfSigned = readSelfSignedFingerprint();
  if (selfSigned) {
    verifySigningDetails(details.stderr, appId, 'self-signed');
    const requirements = spawnSync('/usr/bin/codesign', ['--display', '-r-', bundle], { encoding: 'utf8' });
    if (requirements.error) throw requirements.error;
    if (requirements.status !== 0) throw new Error('Could not read the designated requirement of the packaged app.');
    verifySelfSignedRequirement(`${requirements.stdout}\n${requirements.stderr}`, appId, selfSigned);
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures',
      `-R=${selfSignedRequirement(appId, selfSigned)}`, bundle], { stdio: 'inherit' });
  } else {
    verifySigningDetails(details.stderr, appId, packager.platformSpecificBuildOptions.identity === '-' ? 'ad-hoc' : 'developer-id');
  }
}

async function buildMac(args) {
  if (process.platform !== 'darwin') throw new Error('Local macOS packaging requires macOS.');
  const signing = selectMacSigning(process.env, keychain => execFileSync('/usr/bin/security',
    ['find-identity', '-v', '-p', 'codesigning', ...(keychain ? [keychain] : [])], { encoding: 'utf8', timeout: 10_000 }));
  if (signing.mode === 'ad-hoc') {
    console.log('[mac package] Ad-hoc signature. New builds may require granting macOS desktop permissions again.');
  } else if (signing.mode === 'self-signed') {
    console.log('[mac package] Self-signed with a pinned certificate. Keep the same certificate and bundle ID for updates.');
  } else {
    console.log('[mac package] Developer ID Application signature. Keep the same signing team and bundle ID across builds.');
  }
  const targets = args[0] === '--mac' ? args : ['--mac', ...args];
  const signingEnv = macSigningEnvironment(process.env);
  const cleanup = prepareSelfSignedKeychain(signingEnv);
  try {
    const builderArgs = [require.resolve('electron-builder/cli.js'), ...targets, '--publish', 'never',
      '-c.forceCodeSigning=true', '-c.mac.type=distribution', '-c.mac.notarize=false', '-c.afterSign=./scripts/build-mac.mjs',
      '-c.mac.sign=./scripts/build-mac.mjs',
      ...(signing.identity ? [`-c.mac.identity=${signing.identity}`] : []),
      `-c.mac.hardenedRuntime=${signing.mode !== 'ad-hoc'}`];
    const app = process.env.MUSTER_RELEASE_MAC_APP;
    if (app) {
      process.exitCode = await buildMacReleaseInstallers(builderArgs, { env: signingEnv, app });
      return;
    }
    const result = spawnSync(process.execPath, builderArgs, { env: signingEnv, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    cleanup?.();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await buildMac(process.argv.slice(2)); }
  catch (error) { console.error(`[mac package] ${error.message}`); process.exitCode = 1; }
}
