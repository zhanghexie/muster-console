import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';

function der(tag, ...values) {
  const body = Buffer.concat(values);
  const size = body.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...values) => der(0x30, ...values);
const hex = value => Buffer.from(value, 'hex');

function loopbackCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const algorithm = hex('300d06092a864886f70d01010b0500'); // sha256WithRSAEncryption
  const name = sequence(der(0x31, sequence(hex('0603550403'), der(0x0c, Buffer.from('Android release test')))));
  const validity = sequence(der(0x17, Buffer.from('200101000000Z')), der(0x18, Buffer.from('20991231235959Z')));
  const localhost = sequence(hex('0603551d11'), der(0x04, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))));
  const caConstraint = sequence(hex('0603551d13'), hex('0101ff'), der(0x04, sequence(hex('0101ff'))));
  const body = sequence(hex('a003020102'), hex('020101'), algorithm, name, validity, name,
    publicKey.export({ format: 'der', type: 'spki' }), der(0xa3, sequence(localhost, caConstraint)));
  const cert = sequence(body, algorithm, der(0x03, Buffer.from([0]), sign('RSA-SHA256', body, privateKey)));
  const pem = `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ format: 'pem', type: 'pkcs8' }), cert: pem };
}

export async function androidReleaseHttpsFixture(directory, t) {
  const tls = loopbackCertificate();
  const certificate = join(directory, 'trusted-fixture.pem');
  await writeFile(certificate, tls.cert);
  const ordinary = new Map();
  const revalidated = new Map();
  const server = createServer(tls, (request, response) => {
    const useRevalidated = request.headers['cache-control'] === 'no-cache' && revalidated.has(request.url);
    const view = useRevalidated ? revalidated : ordinary;
    const body = view.get(request.url);
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Length': body.length }).end(body);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { ordinary, revalidated, certificate, url: `https://127.0.0.1:${server.address().port}/android/latest.jws` };
}
