import { Parser } from 'htmlparser2';
import robotsParser from 'robots-parser';
import { z } from 'zod';
import { safeFetch } from './ingestion';
import { normalizePhone } from './validation';
import { mode, required } from './config';
export const crawlerAgent = 'WorldTechnologiesProspectBot';
const deniedHosts = [
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'google.com',
  'youtube.com',
  'x.com',
  'twitter.com',
  'worldtechnologies.sg',
];
export function discoveryUrl(value: string) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443'))
    throw new Error('Discovery supports public HTTPS URLs on port 443 only');
  if (deniedHosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h)))
    throw new Error('Social networks, search pages and own business are excluded');
  if (
    /\.(pdf|jpg|png|zip|docx?|xlsx?)$/i.test(u.pathname) ||
    /login|sign[-_]?in|logout|checkout|\/account\b/i.test(u.pathname)
  )
    throw new Error('Protected and unsupported pages are excluded');
  u.hash = '';
  u.search = '';
  return u.href;
}
export function hostKey(value: string) {
  return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
}
export function robotsRules(origin: string, text: string, url: string) {
  const rules = robotsParser(origin + '/robots.txt', text);
  if (rules.isAllowed(url, crawlerAgent) === false)
    throw new Error('Skipped: robots.txt disallows this page');
  const delay = rules.getCrawlDelay(crawlerAgent) || 0;
  if (delay > 86400) throw new Error('Skipped: crawl delay exceeds one day');
  return Math.max(3, delay);
}
export async function fetchRobots(origin: string) {
  const r = await safeFetch(origin + '/robots.txt', 200000, ['text/plain', 'text/html'], {
    userAgent: crawlerAgent + '/1.0',
    allow404: true,
  });
  return r.body.toString('utf8');
}
export async function fetchDiscoveryPage(url: string) {
  return (
    await safeFetch(discoveryUrl(url), 500000, ['text/html'], { userAgent: crawlerAgent + '/1.0' })
  ).body.toString('utf8');
}
export async function searchBusinesses(query: string, offset = 0) {
  if (mode() === 'demo') throw new Error('Demo never contacts a web search provider');
  const u = new URL('https://api.search.brave.com/res/v1/web/search');
  u.search = new URLSearchParams({
    q: query,
    country: 'SG',
    search_lang: 'en',
    count: '10',
    offset: String(offset),
    result_filter: 'web',
    text_decorations: 'false',
  }).toString();
  const r = await fetch(u, {
    headers: {
      'X-Subscription-Token': required('BRAVE_SEARCH_API_KEY'),
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  if (!r.ok)
    throw new Error(
      `Brave search returned ${r.status}; check account quota and configuration. No automatic paid retry.`,
    );
  if (!r.body) throw new Error('Empty search response');
  const reader = r.body.getReader(),
    chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 1000000) {
      await reader.cancel();
      throw new Error('Search response exceeds limit');
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const data = z
    .object({ web: z.object({ results: z.array(z.object({ url: z.url() })).max(20) }).optional() })
    .parse(JSON.parse(text));
  return (data.web?.results || []).flatMap((r) => {
    try {
      return [discoveryUrl(r.url)];
    } catch {
      return [];
    }
  });
}
export function extractBusiness(html: string, url: string, terms: string[]) {
  let text = '',
    title = '',
    h1 = '',
    skip = 0,
    inTitle = false,
    inH1 = false;
  const links: string[] = [],
    emails: string[] = [],
    phones: string[] = [];
  const addPhone = (v: string) => {
    try {
      const p = normalizePhone(v);
      if (p) phones.push(p);
    } catch {}
  };
  const p = new Parser(
    {
      onopentag(tag, a) {
        if (['script', 'style', 'noscript'].includes(tag)) skip++;
        if (skip) return;
        if (tag === 'title') inTitle = true;
        if (tag === 'h1') inH1 = true;
        if (tag === 'a' && a.href) {
          if (/^mailto:/i.test(a.href)) emails.push(a.href.slice(7).split('?')[0].toLowerCase());
          else if (/^tel:/i.test(a.href)) addPhone(a.href.slice(4));
          else
            try {
              links.push(discoveryUrl(new URL(a.href, url).href));
            } catch {}
        }
      },
      onclosetag(tag) {
        if (['script', 'style', 'noscript'].includes(tag)) skip = Math.max(0, skip - 1);
        if (tag === 'title') inTitle = false;
        if (tag === 'h1') inH1 = false;
        if (['p', 'div', 'h1', 'h2', 'li', 'br'].includes(tag)) text += '\n';
      },
      ontext(v) {
        if (!skip) {
          text += v + ' ';
          if (inTitle) title += v;
          if (inH1) h1 += v;
        }
      },
    },
    { decodeEntities: true },
  );
  p.end(html);
  text = text.replace(/[ \t]+/g, ' ').slice(0, 50000);
  for (const m of text.matchAll(
    /(?:telephone|phone|tel|contact)\s*[:.]?\s*((?:\+65[ -]?)?[689]\d{3}[ -]?\d{4})\b/gi,
  ))
    addPhone(m[1]);
  const host = hostKey(url);
  const email =
    emails.find(
      (e) =>
        z.email().safeParse(e).success &&
        /^(info|sales|enquir(?:y|ies)|contact|hello|office|admin|general|reception)@/i.test(e) &&
        hostKey('https://' + e.split('@')[1]) === host,
    ) || '';
  const phone =
    [...new Set(phones)].find((p) =>
      mode() === 'demo' ? /^\+120255501\d\d$/.test(p) : /^\+65/.test(p),
    ) || '';
  const matched = terms.filter((t) => text.toLowerCase().includes(t.toLowerCase()));
  const singapore = /\bsingapore\b/i.test(text) || host.endsWith('.sg');
  const company = (
    title
      .split(/\s[|–—]\s/)
      .find((x) => !/^(contact( us)?|home|about( us)?|welcome)$/i.test(x.trim())) ||
    h1 ||
    host
  )
    .trim()
    .slice(0, 200);
  const companyNamed =
    company !== host && !/^(contact( us)?|home|about( us)?|welcome)$/i.test(company);
  const isDirectory = /business directory|member directory|company listings/i.test(
    title + ' ' + h1,
  );
  const evidence = [
    ...new Set(
      matched.flatMap((t) => {
        const at = text.toLowerCase().indexOf(t.toLowerCase());
        return [text.slice(Math.max(0, at - 70), at + t.length + 140).trim()];
      }),
    ),
  ].slice(0, 4);
  return {
    company,
    companyNamed,
    isDirectory,
    phone,
    email,
    host,
    url,
    matched,
    singapore,
    evidence,
    links: [...new Set(links)].slice(0, 150),
    hasContact: !!(phone || email),
  };
}
export const demoDirectory = 'https://directory.example.test/';
export function discoveryFixture(url: string) {
  if (mode() !== 'demo') throw new Error('Fictional pages cannot run outside demo');
  const u = new URL(url),
    tag = u.hostname.split('.')[0].replace(/^factory-/, '');
  if (u.hostname === 'directory.example.test')
    return `<title>Fictional Singapore business directory</title><a href="https://factory-${tag === 'directory' ? 'alpha' : tag}.example.test/">Factory</a><a href="https://factory-beta.example.test/">Factory</a>`;
  if (!/^factory-[a-z0-9-]+\.example\.test$/.test(u.hostname))
    throw new Error('Demo accepts included fictional sources only');
  return `<html><title>Example ${tag} Foods (fictional)</title><p>Singapore food manufacturing facility.</p><p>Public business enquiries</p><a href="tel:+120255501${tag.match(/-(\d{2})$/)?.[1] || '82'}">Business phone</a><a href="mailto:info@${u.hostname}">Business email</a></html>`;
}
