// Finds the facility's BRP booking host by reading its public website.

export const DEFAULT_SITE = 'https://www.enskederackethall.se';
const PAGES = ['/', '/boka', '/boka-bana', '/bokning', '/booking', '/boka-tid'];

/** Extract BRP hosts from HTML. Exported for tests. */
export function findBrpHosts(html) {
  const hosts = new Set();
  for (const m of html.matchAll(/https?:\/\/([a-z0-9.-]+\.brpsystems\.(?:com|se))/gi)) hosts.add(m[1].toLowerCase());
  // Facilities on their own domain still expose /brponline/ paths.
  for (const m of html.matchAll(/https?:\/\/([a-z0-9.-]+)\/brponline\b/gi)) hosts.add(m[1].toLowerCase());
  return [...hosts];
}

export async function discoverHost(site = DEFAULT_SITE, fetchImpl = globalThis.fetch) {
  const base = site.replace(/\/+$/, '');
  const found = new Set();
  const checked = [];
  for (const page of PAGES) {
    const url = base + page;
    try {
      const res = await fetchImpl(url, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (court-booking helper)' } });
      checked.push({ url, status: res.status });
      if (!res.ok) continue;
      // A redirect straight to BRP counts too.
      for (const h of findBrpHosts(res.url || '')) found.add(h);
      for (const h of findBrpHosts(await res.text())) found.add(h);
      if (found.size) break;
    } catch (e) {
      checked.push({ url, error: e.message });
    }
  }
  return { hosts: [...found], checked };
}
