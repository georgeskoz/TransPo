/**
 * The public parcel tracking page, served by the API itself so the link texted to the recipient
 * works without the rider web build:
 *
 *   GET /track/:token            the page (French first, English toggle; no sign-in)
 *   GET /track/assets/track.js   its script: polls GET /v1/track/:token every 10 s
 *   GET /track/assets/track.css  its styles
 *
 * The page itself carries no parcel data: the script reads the token from the address bar and
 * asks /v1/track/:token, which decides what the link may reveal (no pickup address, no courier
 * position before pickup, nothing 48 h after the delivery ends). Data is written with
 * textContent only, and a strict Content-Security-Policy allows scripts, styles and API calls
 * from this origin only. The map is the API's own /v1/geo/map image (key stays on the server).
 *
 * PUBLIC_TRACKING_BASE_URL must point here: https://<API_DOMAIN>/track (the default when
 * API_DOMAIN is set, see trackingBaseUrl in parcels.ts).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

export const TRACKING_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  // Map images come from this API; a market's logo may be any https address.
  "img-src 'self' https: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function pageHeaders(reply: FastifyReply) {
  return reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', TRACKING_PAGE_CSP)
    // The token is in the address: never cache the page or send it on as a referrer.
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff')
    .header('x-frame-options', 'DENY')
    .header('x-robots-tag', 'noindex, nofollow');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The HTML shell. Same for every token: the script fills it in. */
export function trackingPageHtml(assetVersion = ASSET_VERSION): string {
  const v = esc(assetVersion);
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Suivi de colis · Parcel tracking</title>
<link rel="stylesheet" href="/track/assets/track.css?v=${v}">
<script src="/track/assets/track.js?v=${v}" defer></script>
</head>
<body>
<main id="app" aria-live="polite">
  <p class="muted" id="loading">Chargement… · Loading…</p>
  <noscript><p>Activez JavaScript pour suivre votre colis. · Turn on JavaScript to track your parcel.</p></noscript>
</main>
</body>
</html>
`;
}

export const TRACKING_PAGE_CSS = `
:root { --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --bg:#f6f7f9; --brand:#1d4ed8; --ok:#0f766e; --bad:#b91c1c; --warn:#b45309; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
main { max-width:560px; margin:0 auto; padding:16px 16px 40px; }
header.brand { display:flex; align-items:center; gap:12px; margin:4px 0 14px; }
.logo { width:40px; height:40px; border-radius:8px; display:flex; align-items:center; justify-content:center; font-weight:900; color:#fff; background:var(--brand); overflow:hidden; flex:none; }
.logo img { width:100%; height:100%; object-fit:cover; }
.brand-name { font-size:19px; font-weight:800; }
.powered { font-size:12px; color:var(--muted); font-weight:600; }
.lang { margin-left:auto; display:flex; border:1px solid var(--line); border-radius:999px; overflow:hidden; background:#fff; }
.lang button { border:0; background:none; padding:6px 12px; font:inherit; font-size:14px; cursor:pointer; color:var(--muted); }
.lang button[aria-pressed="true"] { background:var(--ink); color:#fff; }
h1 { font-size:24px; margin:6px 0 2px; }
.sub { color:var(--muted); margin:0 0 14px; }
.card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:14px 16px; margin:0 0 12px; }
.status { border-width:2px; }
.status-line { display:flex; align-items:center; gap:10px; font-size:20px; font-weight:800; }
.dot { width:12px; height:12px; border-radius:50%; flex:none; background:currentColor; }
.eta { font-size:17px; margin-top:6px; }
.row { display:flex; justify-content:space-between; gap:12px; padding:6px 0; border-top:1px solid var(--line); }
.row:first-child { border-top:0; }
.row span:first-child { color:var(--muted); }
.row span:last-child { text-align:right; font-weight:600; }
.done { color:var(--ok); font-weight:700; margin-top:8px; }
.banner { border-radius:12px; padding:10px 14px; margin:0 0 12px; font-weight:600; background:#eff6ff; color:#1e3a8a; }
.banner.danger { background:#fef2f2; color:var(--bad); }
.banner.warn { background:#fffbeb; color:var(--warn); }
.map { position:relative; height:260px; border-radius:14px; overflow:hidden; background:#e8ecef; border:1px solid var(--line); margin:0 0 12px; }
.map img.base { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
.pin { position:absolute; transform:translate(-50%,-100%); background:var(--ink); color:#fff; font-size:12px; font-weight:700; padding:3px 8px; border-radius:999px; white-space:nowrap; box-shadow:0 1px 4px rgba(0,0,0,.3); }
.pin.courier { background:var(--brand); transform:translate(-50%,-50%); }
.muted { color:var(--muted); }
`;

/**
 * Browser script. Plain ES2017, no build step, no innerHTML: every value from the API goes in
 * through textContent or a setAttribute on a known-safe attribute.
 */
export const TRACKING_PAGE_JS = String.raw`(function () {
  'use strict';
  var POLL_MS = 10000;
  var ENDED = ['delivered', 'cancelled', 'not_delivered'];
  var T = {
    fr: {
      title: 'Suivi de colis', from: 'De la part de', for: 'Pour', to: 'Destination',
      eta: 'Arrivée dans', min: 'min', requested: 'Demande envoyée', pickedUp: 'Colis récupéré',
      deliveredAt: 'Livré', cancelledAt: 'Annulé', deliveredBy: 'Livré · preuve :', pin: 'NIP remis en main propre', photo: 'photo à la porte',
      pinReminder: 'Ayez votre NIP de livraison à portée de main (il est dans le texto reçu).',
      notFound: 'Lien de suivi introuvable. Demandez un nouveau lien à l’expéditeur.',
      expired: 'Ce lien de suivi a expiré.', offline: 'Connexion perdue, nouvel essai…',
      courier: 'Livreur', dropoff: 'Arrivée', loading: 'Chargement…', updated: 'Mis à jour à',
      status: { finding_courier: 'Recherche d’un livreur', courier_assigned: 'Livreur en route vers la collecte', on_the_way: 'Colis en route', delivered: 'Colis livré', cancelled: 'Envoi annulé', not_delivered: 'Aucun livreur disponible' },
      express: 'Express', estimate: 'Estimation seulement, l’heure n’est pas garantie.', stop1: 'Le livreur fait 1 autre arrêt avant le vôtre.', stops: 'Le livreur fait {n} autres arrêts avant le vôtre.',
      taxi: { title: 'Votre taxi', from: 'Commandé par', for: 'Pour', pickup: 'Départ', to: 'Destination', driver: 'Chauffeur', car: 'Voiture', plate: 'Plaque',
        pickedUp: 'Monté à bord', deliveredAt: 'Arrivé', taxiPin: 'Taxi', notFound: 'Lien de suivi introuvable. Demandez un nouveau lien à la personne qui a commandé le taxi.',
        status: { finding_courier: 'Recherche d’un chauffeur', courier_assigned: 'Chauffeur en route vers vous', driver_here: 'Votre taxi est arrivé', on_the_way: 'En route vers la destination', delivered: 'Course terminée', cancelled: 'Course annulée', not_delivered: 'Aucun taxi disponible' } }
    },
    en: {
      title: 'Parcel tracking', from: 'From', for: 'For', to: 'Drop-off',
      eta: 'Arriving in', min: 'min', requested: 'Request sent', pickedUp: 'Picked up',
      deliveredAt: 'Delivered', cancelledAt: 'Cancelled', deliveredBy: 'Delivered · proof:', pin: 'PIN, handed over in person', photo: 'photo at the door',
      pinReminder: 'Have your delivery PIN ready (it is in the text you received).',
      notFound: 'Tracking link not found. Ask the sender for a new link.',
      expired: 'This tracking link has expired.', offline: 'Connection lost, retrying…',
      courier: 'Courier', dropoff: 'Drop-off', loading: 'Loading…', updated: 'Updated at',
      status: { finding_courier: 'Finding a courier', courier_assigned: 'Courier heading to pickup', on_the_way: 'On its way', delivered: 'Delivered', cancelled: 'Cancelled', not_delivered: 'No courier available' },
      express: 'Express', estimate: 'Estimate only, the time is not guaranteed.', stop1: 'The courier makes 1 other stop before yours.', stops: 'The courier makes {n} other stops before yours.',
      taxi: { title: 'Your taxi', from: 'Ordered by', for: 'For', pickup: 'Pickup', to: 'Destination', driver: 'Driver', car: 'Car', plate: 'Plate',
        pickedUp: 'On board', deliveredAt: 'Arrived', taxiPin: 'Taxi', notFound: 'Tracking link not found. Ask the person who ordered the taxi for a new link.',
        status: { finding_courier: 'Finding a driver', courier_assigned: 'Driver on the way to you', driver_here: 'Your taxi is here', on_the_way: 'On the way to the destination', delivered: 'Ride complete', cancelled: 'Ride cancelled', not_delivered: 'No taxi available' } }
    }
  };

  var parts = location.pathname.split('/').filter(Boolean);
  var token = parts[parts.length - 1] || '';
  var apiBase = location.pathname.replace(/\/track\/[^/]*\/?$/, '');
  var lang = 'fr';
  try { var q = new URLSearchParams(location.search).get('lang'); var saved = localStorage.getItem('transpo.lang'); lang = q === 'en' || q === 'fr' ? q : saved === 'en' ? 'en' : 'fr'; } catch (e) {}
  var view = null, error = null, timer = null, updatedAt = null, mapKey = '';
  var app = document.getElementById('app');

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'style') Object.keys(attrs.style).forEach(function (s) { el.style[s] = attrs.style[s]; });
      else if (k === 'onclick') el.addEventListener('click', attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c == null || c === false) return; el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function time(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleTimeString(lang === 'en' ? 'en-CA' : 'fr-CA', { hour: '2-digit', minute: '2-digit' });
  }
  function row(label, value) { return h('div', { class: 'row' }, [h('span', null, [label]), h('span', null, [value])]); }

  // ------------------------------------------------------------------ map (web mercator, 512 px tiles)
  var TILE = 512;
  function project(p, z) { var size = TILE * Math.pow(2, z), s = Math.sin(p.lat * Math.PI / 180); return { x: (p.lng + 180) / 360 * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size }; }
  function unproject(pt, z) { var size = TILE * Math.pow(2, z), n = Math.PI - 2 * Math.PI * pt.y / size; return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lng: pt.x / size * 360 - 180 }; }
  function fit(points, w, hgt) {
    if (points.length === 1) return { center: points[0], zoom: 14 };
    var lats = points.map(function (p) { return p.lat; }), lngs = points.map(function (p) { return p.lng; });
    var sw = { lat: Math.min.apply(null, lats), lng: Math.min.apply(null, lngs) }, ne = { lat: Math.max.apply(null, lats), lng: Math.max.apply(null, lngs) };
    var z = 15, a, b;
    for (; z > 8; z--) { a = project(sw, z); b = project(ne, z); if (b.x - a.x <= w - 80 && a.y - b.y <= hgt - 80) break; }
    a = project(sw, z); b = project(ne, z);
    return { center: unproject({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, z), zoom: z };
  }
  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  function renderMap(t) {
    var w = Math.min(640, Math.max(200, Math.round(app.clientWidth - 32 || 360))), hgt = 260;
    var pts = [t.dropoff].concat(t.courier_location ? [t.courier_location] : []);
    var v = fit(pts, w, hgt);
    // Round the centre so a courier creeping along doesn't fetch a new image on every poll.
    var c = { lat: round(v.center.lat, 3), lng: round(v.center.lng, 3) };
    var src = apiBase + '/v1/geo/map?lat=' + c.lat + '&lng=' + c.lng + '&zoom=' + v.zoom + '&w=' + w + '&h=' + hgt;
    var box = h('div', { class: 'map', role: 'img', 'aria-label': (T[lang].dropoff) }, []);
    var img = h('img', { class: 'base', alt: '', src: src });
    img.addEventListener('error', function () { img.remove(); });
    box.appendChild(img);
    var origin = project(c, v.zoom);
    function place(p, label, cls) {
      var q = project(p, v.zoom);
      var x = q.x - origin.x + w / 2, y = q.y - origin.y + hgt / 2;
      box.appendChild(h('div', { class: 'pin' + (cls ? ' ' + cls : ''), style: { left: (x / w * 100) + '%', top: (y / hgt * 100) + '%' } }, [label]));
    }
    var taxi = t.kind === 'taxi', X = T[lang].taxi;
    place(t.dropoff, '📍 ' + (taxi ? (t.map_target === 'dropoff' ? X.to : X.pickup) : T[lang].dropoff));
    if (t.courier_location) place(t.courier_location, taxi ? '🚕 ' + X.taxiPin : '🚚 ' + T[lang].courier, 'courier');
    mapKey = src;
    return box;
  }

  // ------------------------------------------------------------------ page
  function render() {
    var s = T[lang];
    // A taxi passenger's link (taxi ordered for someone else): the taxi words over the parcel ones.
    var taxi = !!(view && view.kind === 'taxi');
    if (taxi) { s = Object.assign({}, s, s.taxi); }
    document.documentElement.lang = lang;
    document.title = s.title + (view && view.brand ? ' · ' + view.brand.name : '');
    var b = view && view.brand ? view.brand : { name: 'TransPo', logo_url: null, color: null, powered_by_fr: null, powered_by_en: null };
    var logo = h('div', { class: 'logo' }, []);
    if (b.color) { logo.style.background = b.color; logo.style.color = 'var(--ink)'; }
    if (b.logo_url && /^https:\/\//.test(b.logo_url)) logo.appendChild(h('img', { src: b.logo_url, alt: b.name }));
    else logo.textContent = b.name.split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase();
    var powered = lang === 'en' ? b.powered_by_en : b.powered_by_fr;
    var langBtn = function (code, label) {
      return h('button', { type: 'button', 'aria-pressed': String(lang === code), onclick: function () { lang = code; try { localStorage.setItem('transpo.lang', code); var u = new URL(location.href); u.searchParams.set('lang', code); history.replaceState(null, '', u); } catch (e) {} render(); } }, [label]);
    };
    var kids = [
      h('header', { class: 'brand' }, [logo, h('div', null, [h('div', { class: 'brand-name' }, [b.name]), powered ? h('div', { class: 'powered' }, [powered]) : null]),
        h('div', { class: 'lang', role: 'group', 'aria-label': 'Langue / Language' }, [langBtn('fr', 'Français'), langBtn('en', 'English')])]),
      h('h1', null, [(taxi ? '🚕 ' : '📦 ') + s.title]),
      view && view.sender_first_name ? h('p', { class: 'sub' }, [s.from + ' ' + view.sender_first_name]) : null
    ];
    if (error) kids.push(h('div', { class: 'banner ' + (error === 'offline' ? 'warn' : 'danger'), role: 'alert' }, [s[error]]));
    if (!view && !error) kids.push(h('p', { class: 'muted' }, [s.loading]));
    if (view) {
      var st = view.status;
      var tone = st === 'delivered' ? 'var(--ok)' : ENDED.indexOf(st) >= 0 ? 'var(--bad)' : 'var(--brand)';
      var card = h('section', { class: 'card status', style: { borderColor: tone } }, [
        h('div', { class: 'status-line', style: { color: tone } }, [h('span', { class: 'dot' }), h('span', { style: { color: 'var(--ink)' } }, [s.status[st] || st])]),
        view.eta_sec != null ? h('div', { class: 'eta' }, [s.eta + ' ' + Math.max(1, Math.round(view.eta_sec / 60)) + ' ' + s.min]) : null,
        !taxi && (st === 'courier_assigned' || st === 'on_the_way') ? h('div', { class: 'muted' }, [(view.stops_before ? (view.stops_before === 1 ? s.stop1 : s.stops.replace('{n}', view.stops_before)) + ' ' : '') + s.estimate]) : null
      ]);
      var details = h('div', { style: { marginTop: '8px' } }, [
        view.recipient_first_name ? row(s.for, view.recipient_first_name) : null,
        taxi && view.driver ? row(s.driver, (view.driver.first_name || '—') + (view.driver.number != null ? ' #' + view.driver.number : '')) : null,
        taxi && view.driver && view.driver.car ? row(s.car, view.driver.car) : null,
        taxi && view.driver && view.driver.plate ? row(s.plate, view.driver.plate) : null,
        taxi && view.pickup_address ? row(s.pickup, view.pickup_address) : null,
        view.dropoff_address ? row(s.to, view.dropoff_address) : null
      ]);
      card.appendChild(details);
      if (view.proof_method) card.appendChild(h('div', { class: 'done' }, ['✓ ' + s.deliveredBy + ' ' + (view.proof_method === 'photo' ? s.photo : s.pin) + (view.timeline.delivered_at ? ' · ' + time(view.timeline.delivered_at) : '')]));
      kids.push(card);
      if (view.needs_pin) kids.push(h('div', { class: 'banner' }, [s.pinReminder]));
      if (view.dropoff && st !== 'cancelled' && st !== 'not_delivered') kids.push(renderMap(view));
      kids.push(h('section', { class: 'card' }, [
        row(s.requested, time(view.timeline.requested_at)),
        row(s.pickedUp, time(view.timeline.picked_up_at)),
        view.timeline.cancelled_at ? row(s.cancelledAt, time(view.timeline.cancelled_at)) : row(s.deliveredAt, time(view.timeline.delivered_at))
      ]));
      if (updatedAt && ENDED.indexOf(st) < 0) kids.push(h('p', { class: 'muted', style: { fontSize: '13px', textAlign: 'center' } }, [s.updated + ' ' + time(updatedAt.toISOString())]));
    }
    app.replaceChildren.apply(app, kids.filter(Boolean));
  }

  function schedule() { clearTimeout(timer); timer = setTimeout(load, POLL_MS); }
  function load() {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) { error = 'notFound'; render(); return; }
    if (document.hidden) { schedule(); return; }
    fetch(apiBase + '/v1/track/' + encodeURIComponent(token), { cache: 'no-store', credentials: 'omit' })
      .then(function (res) {
        if (res.status === 404) { error = 'notFound'; view = null; return; }
        if (res.status === 410) { error = 'expired'; view = null; return; }
        if (!res.ok) throw new Error('http ' + res.status);
        return res.json().then(function (v) {
          view = v; error = null; updatedAt = new Date();
          if (ENDED.indexOf(v.status) < 0) schedule();
        });
      })
      .catch(function () { error = 'offline'; schedule(); })
      .then(render);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && view && ENDED.indexOf(view.status) < 0) load(); });
  render();
  load();
})();
`;

/** Changes whenever the script or styles change, so browsers drop the cached copy. */
export const ASSET_VERSION = (() => {
  let h = 0;
  for (const ch of TRACKING_PAGE_JS + TRACKING_PAGE_CSS) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
})();

export function registerTrackingPage(app: FastifyInstance) {
  const assetHeaders = (reply: FastifyReply, type: string) => reply
    .header('content-type', type)
    .header('cache-control', 'public, max-age=86400')
    .header('x-content-type-options', 'nosniff');

  app.get('/track/assets/track.js', async (_req, reply) => assetHeaders(reply, 'text/javascript; charset=utf-8').send(TRACKING_PAGE_JS));
  app.get('/track/assets/track.css', async (_req, reply) => assetHeaders(reply, 'text/css; charset=utf-8').send(TRACKING_PAGE_CSS));

  // Same shell for a malformed token: the script shows "link not found" in the right language.
  // The status code still says 404 so crawlers and link checkers don't keep it.
  app.get('/track/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    return pageHeaders(reply).status(TOKEN.test(token) ? 200 : 404).send(trackingPageHtml());
  });
  app.get('/track', async (_req, reply) => pageHeaders(reply).status(404).send(trackingPageHtml()));
}
