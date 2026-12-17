// The public parcel tracking page the texted link opens (served by the API, no database needed).
import { afterAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { TRACKING_PAGE_CSP, TRACKING_PAGE_JS, registerTrackingPage } from '../src/tracking-page';
import { checkTrackingBaseUrl, recipientText, trackingBaseUrl, trackingUrl } from '../src/parcels';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWx';

describe('tracking link address', () => {
  it('uses PUBLIC_TRACKING_BASE_URL, else the API domain, else localhost', () => {
    expect(trackingBaseUrl({ PUBLIC_TRACKING_BASE_URL: 'https://suivi.example.ca/track/', API_DOMAIN: 'api.example.ca' } as NodeJS.ProcessEnv)).toBe('https://suivi.example.ca/track');
    expect(trackingBaseUrl({ API_DOMAIN: 'api.example.ca' } as NodeJS.ProcessEnv)).toBe('https://api.example.ca/track');
    expect(trackingBaseUrl({ API_DOMAIN: 'https://api.example.ca/' } as NodeJS.ProcessEnv)).toBe('https://api.example.ca/track');
    expect(trackingBaseUrl({ PORT: '4000' } as NodeJS.ProcessEnv)).toBe('http://localhost:4000/track');
    expect(trackingUrl(TOKEN, 'https://api.example.ca/track')).toBe(`https://api.example.ca/track/${TOKEN}`);
  });

  it('refuses to start in production with a link recipients could not open', () => {
    const prod = (env: Record<string, string>) => () => checkTrackingBaseUrl({ NODE_ENV: 'production', ...env } as NodeJS.ProcessEnv);
    expect(prod({})).toThrow(/PUBLIC_TRACKING_BASE_URL/);
    expect(prod({ PUBLIC_TRACKING_BASE_URL: 'http://localhost:8081/track' })).toThrow(/https/);
    expect(prod({ PUBLIC_TRACKING_BASE_URL: 'http://api.example.ca/track' })).toThrow(/https/);
    expect(prod({ API_DOMAIN: 'api.example.ca' })).not.toThrow();
    expect(prod({ PUBLIC_TRACKING_BASE_URL: 'https://api.example.ca/track' })).not.toThrow();
    expect(() => checkTrackingBaseUrl({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).not.toThrow();
  });

  it('the text carries the link the page is served at', () => {
    const url = trackingUrl(TOKEN, trackingBaseUrl({ API_DOMAIN: 'api.example.ca' } as NodeJS.ProcessEnv));
    const body = recipientText({ sender: 'Sam Roy', url, pin: '4821', brand: 'Pro Taxi' });
    expect(body).toContain(`Suivi : https://api.example.ca/track/${TOKEN}`);
    expect(body).toContain(`Track: https://api.example.ca/track/${TOKEN}`);
    expect(new URL(url).pathname).toBe(`/track/${TOKEN}`);
  });
});

describe('tracking page routes', () => {
  const app = Fastify();
  registerTrackingPage(app);
  afterAll(() => app.close());

  it('serves the page in French first, locked down, with no parcel data in it', async () => {
    const res = await app.inject({ method: 'GET', url: `/track/${TOKEN}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.body).toContain('<html lang="fr">');
    expect(res.body).toContain('Suivi de colis');
    expect(res.body).toMatch(/<script src="\/track\/assets\/track\.js\?v=\w+" defer><\/script>/);
    expect(res.body).not.toContain(TOKEN);
    expect(res.body).not.toMatch(/<script>(?!<)/); // no inline script: the CSP would block it
    expect(res.headers['content-security-policy']).toBe(TRACKING_PAGE_CSP);
    expect(TRACKING_PAGE_CSP).toContain("script-src 'self'");
    expect(TRACKING_PAGE_CSP).toContain("connect-src 'self'");
    expect(TRACKING_PAGE_CSP).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-robots-tag']).toContain('noindex');
  });

  it('answers 404 (same page, which says "not found") for a malformed or missing token', async () => {
    for (const url of ['/track/short', '/track/bad%20token%3Cscript%3E', '/track']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      expect(res.headers['content-security-policy']).toBe(TRACKING_PAGE_CSP);
      expect(res.body).not.toContain('<script>');
    }
  });

  it('serves the script and styles, cacheable', async () => {
    const js = await app.inject({ method: 'GET', url: '/track/assets/track.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toMatch(/javascript/);
    expect(js.headers['cache-control']).toContain('max-age');
    const css = await app.inject({ method: 'GET', url: '/track/assets/track.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toMatch(/text\/css/);
  });

  it('the script parses, polls the tracking API, and never writes API data as HTML', () => {
    expect(() => new Function(TRACKING_PAGE_JS)).not.toThrow();
    expect(TRACKING_PAGE_JS).toContain("'/v1/track/' + encodeURIComponent(token)");
    expect(TRACKING_PAGE_JS).toContain('/v1/geo/map?');
    expect(TRACKING_PAGE_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    // Both languages carry every status the API can return.
    // Parcel and taxi-passenger wording, in both languages.
    for (const s of ['finding_courier', 'courier_assigned', 'on_the_way', 'delivered', 'cancelled', 'not_delivered']) {
      expect(TRACKING_PAGE_JS.match(new RegExp(`[{,] ${s}: `, "g"))).toHaveLength(4);
    }
    expect(TRACKING_PAGE_JS.match(/[{,] driver_here: /g)).toHaveLength(2);
  });
});
