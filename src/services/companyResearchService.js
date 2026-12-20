const dns = require('dns').promises;
const net = require('net');

const GENERIC_COMPANY_PATTERNS = [
  /^self[\s-]*employed$/i,
  /^freelance(r)?$/i,
  /^independent$/i,
  /^personal$/i,
  /^confidential$/i,
  /^n\/?a$/i,
  /^none$/i,
];

const IGNORED_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'github.com',
  'gitlab.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'medium.com',
  'vercel.app',
  'netlify.app',
  'herokuapp.com',
  'render.com',
  'localhost',
  'example.com',
]);

const isPrivateIp = (ip) => {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')) {
    return true;
  }
  return false;
};

async function isPublicHostname(hostname) {
  try {
    if (!hostname || net.isIP(hostname)) return false;
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => !isPrivateIp(rec.address));
  } catch {
    return false;
  }
}

async function fetchWikipediaSummary(companyName) {
  const cleanName = String(companyName || '').trim();
  if (!cleanName) return null;

  const variants = [
    cleanName.replace(/\s+/g, '_'),
    `${cleanName}_(company)`.replace(/\s+/g, '_'),
  ];

  for (const slug of variants) {
    try {
      const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'HireView-InterviewPrep/1.0' },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (!data || data.type === 'disambiguation' || !data.extract) continue;

      const text = `${data.description || ''} ${data.extract || ''}`.toLowerCase();
      const looksLikeOrg =
        /company|corporation|enterprise|software|technology|startup|platform|firm|provider|saas|bank|consult/i.test(
          text
        );
      if (!looksLikeOrg) continue;

      return {
        source: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}`,
        sourceType: 'wikipedia',
        title: data.title || cleanName,
        description: data.description || '',
        extract: String(data.extract).slice(0, 1200),
      };
    } catch {
      // Ignore network/timeout failures gracefully
    }
  }
  return null;
}

function extractMatchingCompanyDomains(companyName, resumeText) {
  if (!companyName || !resumeText) return [];
  const token = companyName
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|pvt|technologies|tech|solutions|systems|software)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (token.length < 3) return [];

  const matches = resumeText.match(/\b(?:https?:\/\/)?(?:www\.)?([a-zA-Z0-9-]+\.[a-zA-Z]{2,})\b/g) || [];
  const candidates = [];

  for (const raw of matches) {
    const cleanHost = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();
    if (IGNORED_DOMAINS.has(cleanHost)) continue;
    const hostBase = cleanHost.split('.')[0].replace(/[^a-z0-9]/g, '');
    if (hostBase && (hostBase.includes(token) || token.includes(hostBase))) {
      candidates.push(cleanHost);
    }
  }

  return Array.from(new Set(candidates)).slice(0, 1);
}

async function fetchWebsiteMetadata(hostname) {
  try {
    if (!(await isPublicHostname(hostname))) return null;
    const res = await fetch(`https://${hostname}`, {
      headers: { 'User-Agent': 'HireView-InterviewPrep/1.0' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const contentType = String(res.headers.get('content-type') || '');
    if (!contentType.includes('text/html')) return null;

    const html = (await res.text()).slice(0, 24000);
    const titleMatch = html.match(/<title[^>]*>([^<]{2,140})<\/title>/i);
    const descMatch =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{5,400})["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']{5,400})["'][^>]+name=["']description["']/i);

    if (!titleMatch && !descMatch) return null;

    return {
      source: `https://${hostname}`,
      sourceType: 'official_website',
      title: titleMatch ? titleMatch[1].trim() : hostname,
      description: descMatch ? descMatch[1].trim() : '',
      extract: descMatch ? descMatch[1].trim() : titleMatch?.[1]?.trim() || '',
    };
  } catch {
    return null;
  }
}

/**
 * Research up to 3 distinct companies from candidate roles using reliable public endpoints.
 * Falls back cleanly with sourceType='unavailable' when public info cannot be verified.
 */
async function gatherPublicCompanySources(roles = [], resumeText = '') {
  const uniqueCompanies = [];
  const seen = new Set();

  for (const role of roles || []) {
    const name = String(role?.company || '').trim();
    if (!name || name.length < 2) continue;
    if (GENERIC_COMPANY_PATTERNS.some((re) => re.test(name))) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCompanies.push(name);
    if (uniqueCompanies.length >= 3) break;
  }

  if (uniqueCompanies.length === 0) return [];

  const results = await Promise.all(
    uniqueCompanies.map(async (companyName) => {
      const domainCandidates = extractMatchingCompanyDomains(companyName, resumeText);
      const [wikiInfo, siteInfo] = await Promise.all([
        fetchWikipediaSummary(companyName),
        domainCandidates[0] ? fetchWebsiteMetadata(domainCandidates[0]) : Promise.resolve(null),
      ]);

      return {
        companyName,
        wikiInfo,
        siteInfo,
      };
    })
  );

  return results;
}

module.exports = {
  gatherPublicCompanySources,
};
