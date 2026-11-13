import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mapItems, businessSigns, signElevation, itemSelectors, type MapItem } from '../src/map-items.ts';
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
  assert.equal(signs.length, 2);
  assert.equal(signs[0].name, 'Corner Café');
  assert.equal(signs[0].p[1], -0.08);
  assert.ok(Math.abs(signs[0].p[0]) + signs[0].width / 2 < 10);
  assert.deepEqual(businessSigns([...items].reverse(), [building], roads), signs);
  assert.deepEqual(businessSigns(items, [building, building], roads), [], 'overlapping buildings are ambiguous');
  assert.deepEqual(businessSigns(items, [{ ...building, h: 2 }], roads), []);
  assert.deepEqual(businessSigns(items, [building], []), []);
});


test('named commercial buildings join the existing item path with duplicate suppression', () => {
  const building = { type: 'way', id: 8, tags: { building: 'commercial', name: 'פז - yellow' }, geometry: [
    { lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: 10, lat: 10 }, { lon: 0, lat: 10 }, { lon: 0, lat: 0 },
  ] };
  assert.deepEqual(mapItems([building, building], project, roads).map(i => i.name), ['פז - yellow']);
});

test('visible road-facing walls use free bounded slots and respect small roofs', () => {
  const building = { ring: [[-10, 0], [10, 0], [10, 15], [-10, 15]] as [number, number][], h: 4 };
  const items: MapItem[] = [1, 2, 3].map(id => ({ id: String(id), kind: 'business', name: 'Shop', p: [0, 3] }));
  const signs = businessSigns(items, [building], roads, [0, 1, -1]);
  assert.equal(signs.length, 2);
  for (const sign of signs) {
    assert.ok(Math.abs(sign.p[0]) + sign.width / 2 <= 9.61);
    assert.ok(sign.z + sign.height / 2 <= building.h - 0.29);
    assert.ok(sign.z - sign.height / 2 >= 1.39);
    assert.equal(sign.p[1], -0.08);
  }
  for (let i = 1; i < signs.length; i++) for (let j = 0; j < i; j++)
    assert.ok(Math.abs(signs[i].p[0] - signs[j].p[0]) >= (signs[i].width + signs[j].width) / 2 + 0.39);
  assert.deepEqual(businessSigns([...items].reverse(), [building], roads, [0, 1, -1]), signs);
  assert.deepEqual(businessSigns(items, [building], roads, [0, -1, -1]), [], 'back walls cannot face the camera');
  const narrow = { ring: [[-2, 0], [2, 0], [2, 5], [-2, 5]] as [number, number][], h: 3.5 };
  const small = businessSigns(items, [narrow], roads, [0, 1, -1]);
  assert.equal(small.length, 1); assert.ok(small[0].width <= 3.2);
});


test('crowded façades pack separate bounded rows and omit full names that cannot fit a short wall', () => {
  const building = { ring: [[-5, 0], [5, 0], [5, 10], [-5, 10]] as [number, number][], h: 13 };
  const items: MapItem[] = [1, 2, 3, 4, 5].map(id => ({ id: String(id), kind: 'business', name: 'Store', p: [0, 3] }));
  const signs = businessSigns(items, [building], roads, [0, 1, -1]);
  assert.equal(signs.length, 4);
  for (let i = 0; i < signs.length; i++) {
    assert.ok(signs[i].z + signs[i].height / 2 <= 12.71);
    assert.ok(signs[i].z - signs[i].height / 2 >= 0.29);
    if (i) assert.ok(signs[i-1].z - signs[i].z >= signs[i].height + 0.39);
  }
  assert.deepEqual(businessSigns([{ ...items[0], name: 'An excessively long business name that cannot fit' }], [building], roads), []);
});


test('world sign bounds share the rendered roof datum on humped terrain', () => {
  const building = { ring: [[-10, 0], [10, 0], [10, 15], [-10, 15]] as [number, number][], h: 10 };
  const items: MapItem[] = [1, 2, 3].map(id => ({ id: String(id), kind: 'business', name: 'Shop', p: [0, 3] }));
  const signs = businessSigns(items, [building], roads, [0, 1, -1]);
  const ground = (x: number) => 2 * Math.max(0, 1 - Math.abs(x) / 10);
  const grid = { x0: -10, y0: -10, step: 10 };
  const roof = Math.max(...building.ring.map(([x, y]) => ground(x))) + building.h;
  for (const sign of signs) {
    const z = signElevation(sign, ground, grid);
    if (z === null) continue;
    assert.ok(z + sign.height / 2 <= roof - 0.29, 'top never rises above actual vertex-based roof');
    for (let x = -10; x <= 10; x += 0.1) assert.ok(z - sign.height / 2 >= ground(x) + 0.29);
  }
  assert.equal(signElevation(signs[0], ground, grid), signs[0].z);
  assert.equal(signElevation({ ...signs[0], z: 1 }, ground, grid), null, 'terrain intersecting a lower row omits the board');
});
