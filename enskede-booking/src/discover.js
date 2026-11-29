// Finds a facility's BRP API host from its website. For Enskede Rackethall the
// answer is built in (enskederackethall.brpsystems.com); this is only a fallback
// if that ever moves.
//
// enskederackethall.se links to its Go Active web booking
// (https://enskederackethall.goactivebooking.com), whose page embeds
// {"api3Url":"https://enskederackethall.brpsystems.com/brponline", ...}.

export const DEFAULT_SITE = 'https://www.enskederackethall.se';
const UA = { 'User-Agent': 'Mozilla/5.0 (court-booking helper)' };

export function findBookingSites(html) {
  return [...new Set([...html.matchAll(/https?:\/\/[a-z0-9-]+\.goactivebooking\.com/gi)].map((m) => m[0].toLowerCase()))];
}

export function findApiHosts(html) {
  const hosts = new Set();
  for (const m of html.matchAll(/"api3Url"\s*:\s*"https?:\/\/([^"/]+)/gi)) hosts.add(m[1].toLowerCase());
  for (const m of html.matchAll(/https?:\/\/([a-z0-9.-]+\.brpsystems\.com)\/brponline/gi)) hosts.add(m[1].toLowerCase());
  return [...hosts];
}

export async function discoverHost(site = DEFAULT_SITE, fetchImpl = globalThis.fetch) {
  const checked = [];
  const get = async (url) => {
    try {
      const res = await fetchImpl(url, { redirect: 'follow', headers: UA });
      checked.push({ url, status: res.status });
      return res.ok ? await res.text() : '';
    } catch (e) {
      checked.push({ url, error: e.message });
      return '';
    }
  };
  const home = await get(site);
  let hosts = findApiHosts(home);
  const webs = findBookingSites(home);
  for (const w of webs) {
    if (hosts.length) break;
    hosts = findApiHosts(await get(w));
  }
  return { hosts, webBase: webs[0] ?? null, checked };
}
