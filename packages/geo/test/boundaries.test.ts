import { describe, expect, it } from 'vitest';
import { SERVICE_AREAS, inCanadaBox, resolveJurisdiction } from '../src/index';

// Real addresses on each side of the river (coordinates from the cities' address points).
export const PLACES = {
  aylmer: { lat: 45.3964, lng: -75.8445 }, // Rue Principale, Aylmer sector (Gatineau)
  aylmerMarina: { lat: 45.3906, lng: -75.8386 }, // Marina d'Aylmer, on the shore
  hull: { lat: 45.4296, lng: -75.7166 }, // Place du Portage, Hull sector (Gatineau)
  hullPromenade: { lat: 45.4277, lng: -75.7135 }, // Rue Laval / Promenade du Portage
  byward: { lat: 45.4286, lng: -75.6923 }, // ByWard Market Square, Ottawa
  bywardNorth: { lat: 45.4315, lng: -75.6935 }, // Murray St at Sussex, north edge of the market
  downtownOttawa: { lat: 45.4218, lng: -75.699 }, // Bank St at Sparks St
  parliament: { lat: 45.4236, lng: -75.7009 },
};

const chain = (p: { lat: number; lng: number }) => resolveJurisdiction(p)?.codes;
const QC = ['CA-QC-GATINEAU', 'CA-QC', 'CA'];
const ON = ['CA-ON-OTTAWA', 'CA-ON', 'CA'];

describe('official city boundaries', () => {
  it('puts Aylmer in Gatineau, Quebec', () => {
    expect(chain(PLACES.aylmer)).toEqual(QC);
    expect(chain(PLACES.aylmerMarina)).toEqual(QC);
  });

  it('puts Hull in Gatineau, Quebec', () => {
    expect(chain(PLACES.hull)).toEqual(QC);
    expect(chain(PLACES.hullPromenade)).toEqual(QC);
  });

  it('puts the ByWard Market in Ottawa, Ontario', () => {
    expect(chain(PLACES.byward)).toEqual(ON);
    expect(chain(PLACES.bywardNorth)).toEqual(ON);
  });

  it('puts downtown Ottawa in Ottawa, Ontario', () => {
    expect(chain(PLACES.downtownOttawa)).toEqual(ON);
    expect(chain(PLACES.parliament)).toEqual(ON);
  });

  it('covers the outer sectors and rural Ottawa', () => {
    expect(chain({ lat: 45.5878, lng: -75.4097 })).toEqual(QC); // Buckingham
    expect(chain({ lat: 45.5368, lng: -75.4269 })).toEqual(QC); // Masson-Angers
    expect(chain({ lat: 45.2601, lng: -75.9235 })).toEqual(ON); // Stittsville
    expect(chain({ lat: 45.1475, lng: -75.6036 })).toEqual(ON); // Osgoode
  });

  it('sends a point in the unclaimed river strip to the nearer city', () => {
    // Neither city's file claims these bits of water.
    expect(chain({ lat: 45.4096, lng: -75.7604 })).toEqual(ON); // Champlain Bridge, ~65 m from Ottawa, ~85 m from Gatineau
    expect(chain({ lat: 45.5014, lng: -75.5169 })).toEqual(QC); // river off Petrie Island, nearer the Quebec side
  });

  it("covers the municipalities of Les Collines-de-l'Outaouais, on the Quebec side", () => {
    const at = (lat: number, lng: number) => { const j = resolveJurisdiction({ lat, lng }); return [j?.city, j?.side, j?.codes.join('>')]; };
    expect(at(45.6405, -75.9287)).toEqual(['La Pêche', 'QC', 'CA-QC-LA-PECHE>CA-QC>CA']); // Wakefield village
    expect(at(45.5017, -75.8158)).toEqual(['Chelsea', 'QC', 'CA-QC-CHELSEA>CA-QC>CA']);
    expect(at(45.5276, -76.0257)).toEqual(['Pontiac', 'QC', 'CA-QC-PONTIAC>CA-QC>CA']); // Luskville
  });

  it('takes addresses from coast to coast, not abroad', () => {
    for (const a of SERVICE_AREAS) expect(a.polygons.every((poly) => poly[0]!.every(([lng, lat]) => inCanadaBox({ lat, lng }))), a.city).toBe(true);
    expect(inCanadaBox({ lat: 47.5615, lng: -52.7126 })).toBe(true); // St. John's
    expect(inCanadaBox({ lat: 42.3149, lng: -83.0364 })).toBe(true); // Windsor
    expect(inCanadaBox({ lat: 48.4284, lng: -123.3656 })).toBe(true); // Victoria
    expect(inCanadaBox({ lat: 40.7128, lng: -74.006 })).toBe(false); // New York
    expect(inCanadaBox({ lat: 48.8566, lng: 2.3522 })).toBe(false); // Paris
  });

  it('leaves places beyond the municipalities on file to the API', () => {
    expect(resolveJurisdiction({ lat: 45.9, lng: -76.05 })).toBeNull(); // north of La Pêche (Low)
    expect(resolveJurisdiction({ lat: 45.2008, lng: -76.1997 })).toBeNull(); // Almonte, ON
  });

});
