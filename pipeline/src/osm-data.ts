import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { generationCoverage } from './areas.ts';
import { checkedOsmData, fetchOsm } from './osm-fetch.ts';
import { itemSelectors } from './map-items.ts';

type OsmData = Awaited<ReturnType<typeof fetchOsm>>;

/** The editor and renderer share complete datasets and resumable Overpass patches. */
export async function loadOsmData(dir: string, generation: ReturnType<typeof generationCoverage>, refresh = false) {
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, 'osm-coverage.json');
  const prior = existsSync(marker) ? marker : join(dir, 'coverage.json');
  let compatible = false;
  try { compatible = isDeepStrictEqual(JSON.parse(readFileSync(prior, 'utf8')), generation); } catch { /* Missing or invalid provenance requires a download. */ }
  const bbox = generation.bbox;
  const result = {} as Record<'osm' | 'roads' | 'ground' | 'items', OsmData>;
  async function load(name: keyof typeof result, bounds: typeof bbox, selectors: (box: string) => string) {
    const file = join(dir, `${name}.json`);
    if (compatible && !refresh) {
      try { result[name] = checkedOsmData(JSON.parse(readFileSync(file, 'utf8'))); return; }
      catch { /* Recover incomplete datasets from cached patches or the provider. */ }
    }
    result[name] = await fetchOsm(bounds, selectors, file, name, refresh);
  }
  await load('osm', bbox, b => `way["building"]${b}; relation["building"]${b}; node["natural"="tree"]${b};`);
  await load('roads', bbox, b => `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|living_street|service)$"]["area"!="yes"]${b};`);
  const [s, w, n, e] = bbox, m = 0.02;
  await load('ground', [Math.max(-90, s - m), Math.max(-180, w - m), Math.min(90, n + m), Math.min(180, e + m)], b => `
  way["highway"]["tunnel"!~"yes|building_passage"]${b};
  way["area:highway"]${b};
  way["railway"~"^(rail|light_rail|tram)$"]["tunnel"!="yes"]${b};
  nwr["landuse"]${b};
  nwr["leisure"~"^(park|garden|pitch|playground|stadium|track|golf_course|swimming_pool|dog_park|nature_reserve|recreation_ground|marina|sports_centre)$"]${b};
  nwr["natural"~"^(water|beach|sand|scrub|grassland|wood|wetland|coastline|bare_rock|heath)$"]${b};
  nwr["water"]${b};
  nwr["waterway"="riverbank"]${b};
  nwr["amenity"~"^(parking|school|university|college|hospital|grave_yard)$"]${b};
  nwr["man_made"~"^(pier|breakwater|groyne|bridge)$"]${b};
  nwr["place"="square"]${b};
`);
  await load('items', bbox, itemSelectors);
  if (!compatible || !existsSync(marker)) {
    writeFileSync(`${marker}.tmp`, JSON.stringify(generation));
    renameSync(`${marker}.tmp`, marker);
  }
  return result;
}
