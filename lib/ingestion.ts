import { lookup } from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import { Parser } from 'htmlparser2';
export async function safeFetch(
  url: string,
  maxBytes = 500000,
  contentTypes = ['text/html', 'text/plain'],
  options: { userAgent?: string; allow404?: boolean } = {},
): Promise<{ body: Buffer; type: string; status: number }> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443'))
    throw new Error('Only public HTTPS URLs on port 443 are supported');
  const addresses = await lookup(u.hostname, { all: true });
  if (!addresses.length || addresses.some((x) => ipaddr.process(x.address).range() !== 'unicast'))
    throw new Error('Private, reserved or local addresses are blocked');
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const request = https.get(
      u,
      {
        family: address.family,
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
        timeout: 7000,
        headers: {
          'User-Agent': options.userAgent || 'WorldTechnologiesKnowledgeReview/1.0',
          Accept: contentTypes.join(', '),
        },
      },
      (res) => {
        if (res.statusCode === 404 && options.allow404) {
          res.resume();
          resolve({ body: Buffer.alloc(0), type: 'text/plain', status: 404 });
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('URL returned an error or redirect. Redirects are not followed.'));
          return;
        }
        const type = String(res.headers['content-type'] || '').split(';')[0];
        if (!contentTypes.some((x) => type.startsWith(x))) {
          res.resume();
          reject(new Error('Unsupported response content type'));
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            res.destroy(new Error('Response exceeds size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ body: Buffer.concat(chunks), type, status: 200 }));
        res.on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error('URL fetch timed out')));
    request.on('error', reject);
    const deadline = setTimeout(
      () => request.destroy(new Error('URL fetch deadline exceeded')),
      10000,
    );
    request.on('close', () => clearTimeout(deadline));
  });
}
export async function ingestWebsite(url: string) {
  const { body } = await safeFetch(url);
  let skip = 0;
  let text = '';
  const parser = new Parser(
    {
      onopentag(name) {
        if (['script', 'style', 'noscript'].includes(name)) skip++;
      },
      onclosetag(name) {
        if (['script', 'style', 'noscript'].includes(name)) skip = Math.max(0, skip - 1);
        if (['p', 'div', 'h1', 'h2', 'li', 'br'].includes(name)) text += '\n';
      },
      ontext(value) {
        if (!skip) text += value;
      },
    },
    { decodeEntities: true },
  );
  parser.write(body.toString('utf8'));
  parser.end();
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n/g, '\n')
    .trim()
    .slice(0, 20000);
}
