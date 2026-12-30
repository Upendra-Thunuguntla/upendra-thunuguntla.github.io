// Cloudflare Worker — anonymous copy-count ranking for the Mule Debug Package Finder.
// Routed only at upendra.fyi/api/pkg-ranks/* (see wrangler.toml); this is namespaced
// to avoid any collision with the existing api.upendra.fyi Vercel resume backend.
// Everything else on the zone continues to be served by GitHub Pages, untouched.
//
// Storage model: a single KV key ("ranks") holding { "Connector Name": count, ... }.
// Counts are keyed by connector, not package, because one package can appear in
// several connectors' rows (which skewed the "Most Copied" sort).
// This keeps each request to exactly one KV read (+ one write for /api/pkg-ranks/track),
// well inside the Workers free-tier KV limits for a low-traffic personal site.
//
// Connector validation is redeploy-free by design:
//   1. Structural check — short, plain connector-name characters only.
//   2. Best-effort stricter check against the live connectors.json published by
//      the static site (scripts/render-debug-packages.js keeps it in sync with
//      the CSV on every push). Cached at the edge; if unreachable, we simply
//      fall back to the structural check alone rather than failing closed.

const RANKS_KEY = 'ranks';
const CONNECTOR_NAME_RE = /^[\w .()&+\/'-]+$/;
const MAX_CONNECTOR_LENGTH = 100;
const MAX_TRACKED_CONNECTORS = 300; // bounds storage/abuse even without a fixed allowlist

const LIVE_ALLOWLIST_URL = 'https://upendra.fyi/tools/mule-debug-package-finder/connectors.json';
const LIVE_ALLOWLIST_CACHE_TTL = 3600; // seconds

// Counts are anonymous/aggregate (no PII), so open CORS is safe here and lets
// the page call this API from any origin (production domain, localhost, previews).
const CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type'
};
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS };

function json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function isValidConnectorFormat(name) {
    return typeof name === 'string' && name.length > 0 && name.length <= MAX_CONNECTOR_LENGTH && CONNECTOR_NAME_RE.test(name);
}

// Returns a Set of currently-known connectors, or null if the live list couldn't be fetched.
async function fetchLiveAllowlist() {
    try {
        const res = await fetch(LIVE_ALLOWLIST_URL, {
            cf: { cacheTtl: LIVE_ALLOWLIST_CACHE_TTL, cacheEverything: true }
        });
        if (!res.ok) return null;
        const list = await res.json();
        return Array.isArray(list) ? new Set(list) : null;
    } catch {
        return null;
    }
}

async function handleGetRanks(env) {
    const raw = await env.PACKAGE_RANKS.get(RANKS_KEY);
    return new Response(raw || '{}', {
        headers: { ...JSON_HEADERS, 'cache-control': 'public, max-age=30' }
    });
}

async function handleTrack(request, env) {
    let body;
    try {
        body = await request.json();
    } catch {
        return json({ error: 'Invalid JSON body' }, 400);
    }

    const connector = typeof body?.connector === 'string' ? body.connector.trim() : '';
    if (!isValidConnectorFormat(connector)) {
        return json({ error: 'Invalid connector name' }, 400);
    }

    // Best-effort stricter check — only enforced when the live list is reachable.
    const liveAllowlist = await fetchLiveAllowlist();
    if (liveAllowlist && !liveAllowlist.has(connector)) {
        return json({ error: 'Unknown connector' }, 400);
    }

    const raw = await env.PACKAGE_RANKS.get(RANKS_KEY);
    const ranks = raw ? JSON.parse(raw) : {};

    if (!(connector in ranks) && Object.keys(ranks).length >= MAX_TRACKED_CONNECTORS) {
        return json({ error: 'Tracking capacity reached' }, 429);
    }

    ranks[connector] = (ranks[connector] || 0) + 1;
    await env.PACKAGE_RANKS.put(RANKS_KEY, JSON.stringify(ranks));

    return json({ ok: true, connector, count: ranks[connector] });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        if (url.pathname === '/api/pkg-ranks/ranks' && request.method === 'GET') {
            return handleGetRanks(env);
        }
        if (url.pathname === '/api/pkg-ranks/track' && request.method === 'POST') {
            return handleTrack(request, env);
        }
        return json({ error: 'Not found' }, 404);
    }
};
