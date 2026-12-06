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

export function loopbackCertificate() {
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
  const ordinaryHeaders = new Map();
  const revalidated = new Map();
  const rangeOptions = new Map();
  const rangeRequests = [];
  const server = createServer(tls, (request, response) => {
    const useRevalidated = request.headers['cache-control'] === 'no-cache' && revalidated.has(request.url);
    const view = useRevalidated ? revalidated : ordinary;
    const body = view.get(request.url);
    if (!body) { response.writeHead(404).end(); return; }
    const options = rangeOptions.get(request.url);
    const headers = options?.etag ? { ETag: options.etag } : {};
    const range = request.headers.range;
    if (range) {
      rangeRequests.push({ range, ifRange: request.headers['if-range'], encoding: request.headers['accept-encoding'] });
      const parsed = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (parsed && options?.etag && request.headers['if-range'] === options.etag && options.mode !== 'ignore') {
        if (options.mode === 'unavailable') { response.destroy(); return; }
        const start = Number(parsed[1]);
        const end = parsed[2] ? Number(parsed[2]) : body.length - 1;
        const slice = Buffer.from(body.subarray(start, end + 1));
        if (options.mode === 'wrong-slice') slice[0] ^= 255;
        response.writeHead(206, {
          ...headers,
          ...(options.mode === 'wrong-etag' ? { ETag: '"different-apk"' } : {}),
          'Content-Range': `bytes ${start}-${end}/${body.length + (options.mode === 'wrong-total' ? 1 : 0)}`,
          'Content-Length': slice.length,
        }).end(slice);
        return;
      }
    }
    const fullHeaders = useRevalidated ? undefined : ordinaryHeaders.get(request.url);
    response.writeHead(200, { ...headers, 'Content-Length': body.length, ...fullHeaders }).end(body);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { ordinary, ordinaryHeaders, revalidated, rangeOptions, rangeRequests, certificate,
    url: `https://127.0.0.1:${server.address().port}/android/latest.jws` };
}
