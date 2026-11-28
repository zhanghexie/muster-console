import assert from 'node:assert/strict';
import { macSigningEnvironment, readSelfSignedFingerprint, selectMacSigning, sign,
  verifySelfSignedRequirement, verifySigningDetails } from '../scripts/build-mac.mjs';

const selected = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const other = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const developerId = `  1) ${selected} "Developer ID Application: Example Company (TEAM000001)"`;
const otherDeveloperId = `  2) ${other} "Developer ID Application: Another Company (TEAM000002)"`;
const development = `  2) ${other} "Apple Development: Example Person (TEAM000001)"`;
const invalidDeveloperId = `${otherDeveloperId} (CSSMERR_TP_CERT_EXPIRED)`;
const keychain = () => [developerId, invalidDeveloperId, development, '     2 valid identities found'].join('\n');
const multiple = () => [developerId, otherDeveloperId, '     2 valid identities found'].join('\n');
const adHoc = { mode: 'ad-hoc', identity: '-' };
const stable = { mode: 'developer-id', identity: selected };

assert.deepEqual(selectMacSigning({}, keychain), stable);
assert.deepEqual(selectMacSigning({ CSC_NAME: selected.toLowerCase() }, multiple), stable);
assert.deepEqual(selectMacSigning({ CSC_NAME: 'Example Company (TEAM000001)' }, multiple), stable);
assert.deepEqual(selectMacSigning({ CSC_NAME: 'Developer ID Application: Example Company (TEAM000001)' }, multiple), stable);
assert.throws(() => selectMacSigning({}, multiple), /Multiple Developer ID/);
assert.throws(() => selectMacSigning({ CSC_NAME: other }, keychain), /did not match/);
assert.throws(() => selectMacSigning({}, () => { throw new Error('Could not read Keychain'); }), /Could not read Keychain/);
assert.deepEqual(selectMacSigning({}, () => development), adHoc);
assert.deepEqual(selectMacSigning({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, () => assert.fail('keychain discovery is disabled')), adHoc);
assert.deepEqual(selectMacSigning({ CSC_LINK: 'fixture-certificate' }, () => assert.fail('configured certificate precedes discovery')),
  { mode: 'developer-id' });
assert.deepEqual(selectMacSigning({ CSC_KEYCHAIN: '/tmp/muster-signing.keychain-db' }, keychainPath => {
  assert.equal(keychainPath, '/tmp/muster-signing.keychain-db');
  return developerId;
}), stable);
const imported = { CSC_LINK: 'fixture-certificate', CSC_NAME: selected, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
assert.deepEqual(macSigningEnvironment(imported), { CSC_LINK: 'fixture-certificate', CSC_IDENTITY_AUTO_DISCOVERY: 'true' });
assert.equal(imported.CSC_NAME, selected, 'selecting the imported certificate must not modify the parent environment');
assert.deepEqual(macSigningEnvironment({ CSC_LINK: ' ', CSC_NAME: selected }), { CSC_NAME: selected });

const selfSignedEnv = { MUSTER_MAC_SELF_SIGNED_SHA1: selected.toLowerCase(), CSC_LINK: 'fixture.p12' };
assert.deepEqual(selectMacSigning(selfSignedEnv, () => assert.fail('self-signed selection is explicit')),
  { mode: 'self-signed', identity: '-' });
assert.deepEqual(selectMacSigning({ MUSTER_MAC_SELF_SIGNED_SHA1: selected, CSC_KEYCHAIN: '/tmp/self-signed.keychain' },
  () => assert.fail('self-signed selection is explicit')), { mode: 'self-signed', identity: '-' });
assert.throws(() => selectMacSigning({ MUSTER_MAC_SELF_SIGNED_SHA1: selected }, keychain), /requires CSC_LINK or CSC_KEYCHAIN/);
assert.throws(() => readSelfSignedFingerprint({ MUSTER_MAC_SELF_SIGNED_SHA1: 'invalid' }), /40-digit/);

const options = { identity: selected, app: 'App.app', identityValidation: false, optionsForFile: () => ({}) };
const builder = identity => ({ platformSpecificBuildOptions: { identity } });
await sign(options, builder(selected), async actual => assert.equal(actual, options,
  'the local signer must use the resolved hash rather than the certificate name'));
await sign(options, builder(undefined), async actual => assert.equal(actual.identity, selected));
await sign({ ...options, identity: '-' }, builder('-'), async actual => assert.equal(actual.identity, '-'));
await assert.rejects(sign({ ...options, identity: other }, builder(selected), () => assert.fail('must not sign with the wrong certificate')),
  /does not match the requested certificate fingerprint/);
await assert.rejects(sign({ ...options, identity: 'Developer ID Application: Example Company (TEAM000001)' }, builder(selected),
  () => assert.fail('a certificate name does not identify the selected certificate')), /did not resolve an exact certificate fingerprint/);

const appId = 'com.example.desktop';
const selfSignedBuilder = { ...builder('-'), appInfo: { id: appId } };
const selfSignedOptions = { ...options, identity: '-', platform: 'darwin', keychain: '/tmp/isolated.keychain',
  optionsForFile: () => ({ hardenedRuntime: true, entitlements: 'product.plist' }) };
const pinned = `designated => identifier "${appId}" and certificate leaf = H"${selected.toLowerCase()}"`;
await sign(selfSignedOptions, selfSignedBuilder, async actual => {
  assert.equal(actual.identity, selected, 'codesign receives the pinned certificate fingerprint');
  assert.equal(actual.keychain, selfSignedOptions.keychain);
  assert.equal(actual.preAutoEntitlements, false);
  assert.deepEqual(actual.optionsForFile('App.app'), {
    hardenedRuntime: true, entitlements: 'product.plist', timestamp: 'none', requirements: `=${pinned}`
  });
  assert.deepEqual(actual.optionsForFile('App.app/Contents/MacOS/Helper'), {
    hardenedRuntime: true, entitlements: 'product.plist', timestamp: 'none'
  });
}, selfSignedEnv);
await assert.rejects(sign({ ...selfSignedOptions, keychain: undefined }, selfSignedBuilder,
  () => assert.fail('self-signed builds need a keychain'), selfSignedEnv), /requires the dedicated/);
await assert.rejects(sign({ ...selfSignedOptions, identity: other }, selfSignedBuilder,
  () => assert.fail('do not let an auto-discovered identity replace the pinned signer'), selfSignedEnv), /requires the dedicated/);
verifySelfSignedRequirement(pinned, appId, selected);
assert.throws(() => verifySelfSignedRequirement(`designated => identifier "${appId}"`, appId, selected), /must pin/);
assert.throws(() => verifySelfSignedRequirement(pinned, appId, other), /must pin/);
assert.throws(() => verifySelfSignedRequirement(`${pinned} or identifier "${appId}"`, appId, selected), /must pin/);

const sealedBundle = [`Identifier=${appId}`, 'Info.plist entries=32', 'Sealed Resources version=2 rules=13 files=1'];
verifySigningDetails([...sealedBundle, 'Signature=adhoc', 'TeamIdentifier=not set'].join('\n'), appId, 'ad-hoc');
verifySigningDetails([...sealedBundle, 'Authority=Developer ID Application: Example Company (TEAM000001)',
  'TeamIdentifier=TEAM000001'].join('\n'), appId, 'developer-id');
verifySigningDetails([...sealedBundle, 'Signature size=1234', 'TeamIdentifier=not set'].join('\n'), appId, 'self-signed');
assert.throws(() => verifySigningDetails(`Identifier=${appId}\nSignature=adhoc\nInfo.plist=not bound\nSealed Resources=none`,
  appId, 'ad-hoc'), /sealed/);
assert.throws(() => verifySigningDetails([...sealedBundle, 'Signature=adhoc'].join('\n'), appId, 'developer-id'), /expected developer-id/);
assert.throws(() => verifySigningDetails([...sealedBundle, 'Signature=adhoc'].join('\n'), appId, 'self-signed'), /expected self-signed/);

console.log('macOS packaging signing: Developer ID, ad-hoc and certificate-pinned self-signing passed');
