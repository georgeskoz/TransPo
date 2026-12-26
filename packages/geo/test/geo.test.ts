import { describe, expect, it } from 'vitest';
import {
  GAZETTEER, createGeoProvider, decodePolyline, demoProvider, fitViewport, fromScreen, googleProvider, mapboxProvider,
  resolveJurisdiction, toScreen,
} from '../src/index';

const at = (label: string) => GAZETTEER.find((p) => p.label.startsWith(label))!;

describe('jurisdiction', () => {
  it('puts each side of the river in the right city', () => {
    expect(resolveJurisdiction(at('Casino'))?.codes).toEqual(['CA-QC-GATINEAU', 'CA-QC', 'CA']);
    expect(resolveJurisdiction(at('Musée'))?.side).toBe('QC');
    expect(resolveJurisdiction(at('Parliament'))?.codes).toEqual(['CA-ON-OTTAWA', 'CA-ON', 'CA']);
    expect(resolveJurisdiction(at('Ottawa Airport'))?.city).toBe('Ottawa');
  });

  it('places every quick-pick place inside the service area', () => {
    for (const p of GAZETTEER) expect(resolveJurisdiction(p), p.label).not.toBeNull();
  });

  it('returns null outside the service area', () => {
    expect(resolveJurisdiction({ lat: 45.5017, lng: -73.5673 })).toBeNull(); // Montréal
    expect(resolveJurisdiction({ lat: 43.6532, lng: -79.3832 })).toBeNull(); // Toronto
  });
});

describe('viewport', () => {
  it('round-trips a tap to the same coordinate', () => {
    const v = fitViewport([at('Casino'), at('Ottawa Airport')], 360, 220, at('Casino'));
    const p = at('Rideau');
    const s = toScreen(v, p);
    const back = fromScreen(v, s.x, s.y);
    expect(back.lat).toBeCloseTo(p.lat, 6);
    expect(back.lng).toBeCloseTo(p.lng, 6);
  });

  it('fits both ends inside the frame', () => {
    const v = fitViewport([at('Casino'), at('Ottawa Airport')], 360, 220, at('Casino'));
    for (const p of [at('Casino'), at('Ottawa Airport')]) {
      const s = toScreen(v, p);
      expect(s.x).toBeGreaterThan(0); expect(s.x).toBeLessThan(360);
      expect(s.y).toBeGreaterThan(0); expect(s.y).toBeLessThan(220);
    }
  });

  it('decodes Google polylines', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 },
    ]);
  });
});

describe('demo provider', () => {
  const geo = createGeoProvider();
  it('is used when no key is configured', () => expect(geo.name).toBe('demo'));

  it('finds places by name, alias and without accents', async () => {
    expect((await geo.search('rideau'))[0]?.label).toBe('Rideau Centre');
    expect((await geo.search('aeroport'))[0]?.label).toBe('Ottawa Airport (YOW)');
    expect((await geo.search('musee histoire'))[0]?.label).toBe('Musée canadien de l’histoire');
  });

  it('places any other typed address in Gatineau, so demo rides can be priced', async () => {
    const [s] = await geo.search('123 rue Principale');
    expect(s?.label).toBe('123 rue Principale');
    expect(resolveJurisdiction(s!.place!)?.side).toBe('QC');
    expect((await geo.search('123 rue Principale'))[0]?.place).toEqual(s?.place);
    expect(await geo.search('x')).toEqual([]);
  });

  it('accepts raw coordinates and reverse-geocodes taps', async () => {
    const [s] = await geo.search('45.4236, -75.7009');
    expect(s?.place?.lat).toBe(45.4236);
    expect((await geo.reverse({ lat: 45.4237, lng: -75.701 })).label).toBe('Parliament Hill');
    expect((await geo.reverse({ lat: 45.5, lng: -75.6 })).label).toContain('Gatineau');
  });

  it('draws a straight route with the demo road factor', async () => {
    const r = await geo.route(at('Casino'), at('Parliament'));
    expect(r.path.length).toBeGreaterThan(2);
    expect(r.distance_m).toBeGreaterThan(2000);
  });
});

function recorder(responses: unknown[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(responses.shift()), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, f };
}

describe('mapbox provider', () => {
  it('suggests, then retrieves with the same session token, then starts a new one', async () => {
    const { calls, f } = recorder([
      { suggestions: [{ mapbox_id: 'abc', name: 'Rideau Centre', full_address: '50 Rideau St, Ottawa' }] },
      { features: [{ geometry: { coordinates: [-75.6925, 45.4255] }, properties: { name: 'Rideau Centre', full_address: '50 Rideau St' } }] },
      { suggestions: [] },
    ]);
    const geo = mapboxProvider('tok', f);
    const [s] = await geo.search('rideau', { locale: 'en' });
    const place = await geo.resolve(s!);
    await geo.search('x');
    expect(place).toMatchObject({ label: 'Rideau Centre', lat: 45.4255, lng: -75.6925 });
    const token = (u: string) => new URL(u).searchParams.get('session_token');
    expect(token(calls[0]!.url)).toBe(token(calls[1]!.url));
    expect(token(calls[2]!.url)).not.toBe(token(calls[0]!.url));
    expect(new URL(calls[0]!.url).searchParams.get('language')).toBe('en');
  });
});

describe('google provider', () => {
  it('autocompletes, fetches details with a field mask and decodes routes', async () => {
    const { calls, f } = recorder([
      { suggestions: [{ placePrediction: { placeId: 'p1', text: { text: 'Rideau Centre, Ottawa' }, structuredFormat: { mainText: { text: 'Rideau Centre' }, secondaryText: { text: 'Ottawa, ON' } } } }] },
      { displayName: { text: 'Rideau Centre' }, formattedAddress: '50 Rideau St, Ottawa', location: { latitude: 45.4255, longitude: -75.6925 } },
      { routes: [{ distanceMeters: 4200, duration: '540s', polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC' } }] },
    ]);
    const geo = googleProvider('key', f);
    const [s] = await geo.search('rideau');
    const sent = JSON.parse(calls[0]!.init!.body as string);
    expect(sent).toMatchObject({ includedRegionCodes: ['ca'], locationBias: { circle: { radius: 50_000 } } });
    expect(sent.locationRestriction).toBeUndefined(); // the whole country, nearby first
    expect(s).toMatchObject({ id: 'p1', label: 'Rideau Centre', secondary: 'Ottawa, ON' });
    expect(await geo.resolve(s!)).toMatchObject({ lat: 45.4255, lng: -75.6925 });
    expect((calls[1]!.init!.headers as Record<string, string>)['X-Goog-FieldMask']).toContain('location');
    const r = await geo.route({ lat: 0, lng: 0 }, { lat: 1, lng: 1 });
    expect(r).toMatchObject({ distance_m: 4200, duration_s: 540 });
    expect(r.path).toHaveLength(2);
  });

  it('reverse-geocodes to a street address, and reports a refused key as an error', async () => {
    const { f } = recorder([
      { status: 'OK', results: [
        { formatted_address: 'Hull, Gatineau, QC, Canada', types: ['sublocality'] },
        { formatted_address: '25 Rue Laurier, Gatineau, QC J8X 4C8, Canada', types: ['street_address'] },
      ] },
      { status: 'REQUEST_DENIED', error_message: 'This API is not activated', results: [] },
    ]);
    const geo = googleProvider('key', f);
    expect(await geo.reverse({ lat: 45.43, lng: -75.71 })).toMatchObject({ label: '25 Rue Laurier', address: '25 Rue Laurier, Gatineau, QC J8X 4C8, Canada' });
    await expect(geo.reverse({ lat: 45.43, lng: -75.71 })).rejects.toThrow(/REQUEST_DENIED/);
  });
});

describe('turn-by-turn steps (driver navigation)', () => {
  it('asks Google for steps in the driver language and maps its manoeuvres', async () => {
    const { calls, f } = recorder([{
      routes: [{
        distanceMeters: 900, duration: '120s', polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC' },
        legs: [{ steps: [
          { distanceMeters: 400, startLocation: { latLng: { latitude: 45.1, longitude: -75.1 } }, endLocation: { latLng: { latitude: 45.2, longitude: -75.2 } }, navigationInstruction: { maneuver: 'DEPART', instructions: 'Prendre la direction nord' } },
          { distanceMeters: 500, startLocation: { latLng: { latitude: 45.2, longitude: -75.2 } }, endLocation: { latLng: { latitude: 45.3, longitude: -75.3 } }, navigationInstruction: { maneuver: 'TURN_RIGHT', instructions: 'Tourner à droite' } },
        ] }],
      }],
    }]);
    const geo = googleProvider('key', f);
    const r = await geo.route({ lat: 45.1, lng: -75.1 }, { lat: 45.3, lng: -75.3 }, { steps: true, locale: 'fr' });
    expect((calls[0]!.init!.headers as Record<string, string>)['X-Goog-FieldMask']).toContain('navigationInstruction');
    expect(JSON.parse(calls[0]!.init!.body as string).languageCode).toBe('fr');
    expect(r.steps!.map((x) => x.maneuver)).toEqual(['depart', 'turn_right', 'arrive']);
    expect(r.steps![1]).toMatchObject({ instruction: 'Tourner à droite', distance_m: 500, start: { lat: 45.2, lng: -75.2 } });
  });

  it('gives a demo route one step to the destination, in English or French', async () => {
    const r = await demoProvider().route({ lat: 45.4, lng: -75.7 }, { lat: 45.43, lng: -75.71 }, { steps: true, locale: 'en' });
    expect(r.steps![0]!.instruction).toBe('Head to the destination');
    expect(r.steps!.at(-1)!.maneuver).toBe('arrive');
  });
});
