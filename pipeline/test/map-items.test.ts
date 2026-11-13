import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mapItems, businessSigns, itemSelectors, type MapItem } from '../src/map-items.ts';
import { buildBusStops } from '../page/map-items.ts';

const project = (lon: number, lat: number): [number, number] => [lon, lat];
const roads = [{ k: 'street', l: [[-100, -10], [100, -10]] as [number, number][], w: 6 }];
const node = (id: number, lon: number, lat: number, tags: Record<string, string>) => ({ type: 'node', id, lon, lat, tags });

test('passenger stops deduplicate, preserve explicit shelter and stay off the carriageway', () => {
  const items = mapItems([
    node(1, 0, -5, { highway: 'bus_stop' }),
    node(2, 0, -5, { public_transport: 'platform', bus: 'yes', shelter: 'yes' }),
    node(3, 20, -5, { highway: 'bus_stop', shelter: 'no' }),
    node(4, 30, -10, { highway: 'bus_stop', public_transport: 'stop_position', shelter: 'yes' }),
    node(5, 40, -10, { highway: 'bus_stop' }),
    node(6, 50, 50, { highway: 'bus_stop' }),
    node(7, 60, -5, { public_transport: 'platform', tram: 'yes' }),
    node(8, 70, -5, { highway: 'bus_stop' }),
    node(9, 0, -15, { highway: 'bus_stop' }),
  ], project, roads);
  assert.equal(items.length, 4);
  assert.equal(items.filter(i => i.shelter).length, 1);
  assert.equal(items.find(i => i.shelter)?.id, 'node/2');
  const group = buildBusStops(items, () => 19);
  assert.equal(group.children.length, 4);
  for (const stop of group.children) {
    const bounds = new THREE.Box3().setFromObject(stop);
    assert.ok(bounds.min.z >= 18.99 && bounds.max.z <= 21.91);
    assert.ok(bounds.min.y > -7 || bounds.max.y < -13, 'no geometry in the six metre carriageway');
  }
  assert.ok(group.children[0].children.length > group.children[1].children.length, 'only the explicit shelter gets a roof');
  assert.equal(mapItems([
    node(1, 0, 1.5, { highway: 'bus_stop' }), node(2, 0, -1.5, { highway: 'bus_stop' }),
  ], project, [{ k: 'lane', l: [[-10, 0], [10, 0]], w: 2 }]).length, 2, 'nearby stops on opposite sides stay separate');
});

test('business extraction preserves names and scripts, filters inactive, unnamed and upper-floor businesses', () => {
  const items = mapItems([
    node(1, 0, 0, { shop: 'bakery', name: 'לחם טוב' }),
    node(1, 0, 0, { shop: 'bakery', name: 'לחם טוב' }),
    node(2, 0, 0, { amenity: 'cafe', name: 'Café & Co.' }),
    node(3, 0, 0, { shop: 'vacant', name: 'Old shop' }),
    node(4, 0, 0, { shop: 'bakery' }),
    node(5, 0, 0, { shop: 'bakery', name: 'Closed', disused: 'yes' }),
    node(6, 0, 0, { shop: 'bakery', name: 'Closed', 'disused:shop': 'bakery' }),
    node(7, 0, 0, { shop: 'bakery', name: 'Upstairs', level: '2' }),
  ], project, roads);
  assert.deepEqual(items.map(i => i.name).sort(), ['Café & Co.', 'לחם טוב'].sort());
  assert.match(itemSelectors('(1,2,3,4)'), /\["shop"\]\["name"\]/);
});

test('façade matching is deterministic, attached to the correct building, and omits ambiguity/collisions', () => {
  const building = { ring: [[-10, 0], [10, 0], [10, 15], [-10, 15]] as [number, number][], h: 10 };
  const business = (id: string, p: [number, number], name = 'Corner Café'): MapItem => ({ kind: 'business', id, p, name });
  const items = [business('a', [0, 3]), business('b', [1, 3]), business('c', [80, 80])];
  const signs = businessSigns(items, [building], roads);
  assert.equal(signs.length, 1);
  assert.equal(signs[0].name, 'Corner Café');
  assert.equal(signs[0].p[1], -0.08);
  assert.ok(Math.abs(signs[0].p[0]) + signs[0].width / 2 < 10);
  assert.deepEqual(businessSigns([...items].reverse(), [building], roads), signs);
  assert.deepEqual(businessSigns(items, [building, building], roads), [], 'overlapping buildings are ambiguous');
  assert.deepEqual(businessSigns(items, [{ ...building, h: 2 }], roads), []);
  assert.deepEqual(businessSigns(items, [building], []), []);
});
