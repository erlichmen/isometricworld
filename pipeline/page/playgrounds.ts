import * as THREE from 'three';
import type { Feature } from './ground.ts';

type P2 = [number, number];

/** Schematic equipment needs a clear 7 m circle inside the polygon, including any holes. */
export function playgroundSites(rings: P2[][]): P2[] {
  const points = rings.flat();
  if (points.length < 3) return [];
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const fits = (x: number, y: number) => {
    let inside = false;
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j], [bx, by] = ring[i];
      if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < 3.5) return false;
    }
    return inside;
  };
  const sites: P2[] = [];
  const add = (x: number, y: number) => {
    if (fits(x, y) && sites.every(p => Math.hypot(x - p[0], y - p[1]) >= 8)) sites.push([x, y]);
  };
  add((x0 + x1) / 2, (y0 + y1) / 2);
  // shortcut: up to three generic pieces per polygon; use surveyed equipment when available.
  for (let y = y0 + 3.5; y <= y1 - 3.5 && sites.length < 3; y += 4)
    for (let x = x0 + 3.5; x <= x1 - 3.5 && sites.length < 3; x += 4) add(x, y);
  return sites;
}

export function buildPlaygrounds(features: Feature[], ground: (x: number, y: number) => number) {
  const group = new THREE.Group();
  const materials = new Map<number, THREE.MeshBasicMaterial>();
  const material = (colour: number) => {
    if (!materials.has(colour)) materials.set(colour, new THREE.MeshBasicMaterial({ color: colour }));
    return materials.get(colour)!;
  };
  for (const feature of features.filter(f => f.k === 'playground' && f.r)) {
    playgroundSites(feature.r!).forEach(([x, y], index) => {
      const equipment = new THREE.Group();
      equipment.position.set(x, y, ground(x, y));
      const box = (sx: number, sy: number, sz: number, px: number, py: number, pz: number, colour: number) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material(colour));
        mesh.position.set(px, py, pz); equipment.add(mesh); return mesh;
      };
      const beam = (a: number[], b: number[], radius: number, colour: number) => {
        const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b), delta = end.clone().sub(start);
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, delta.length(), 6), material(colour));
        mesh.position.copy(start.add(end).multiplyScalar(0.5));
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()); equipment.add(mesh);
      };
      if (index === 0) { // raised platform, ladder and yellow slide
        for (const px of [-1.1, -0.1]) for (const py of [-0.55, 0.55]) beam([px, py, 0], [px, py, 2.6], 0.09, 0x287db0);
        box(1.4, 1.4, 0.2, -0.6, 0, 1.9, 0xd85b45);
        for (let step = 0; step < 7; step++) box(0.22, 1.1, 0.13, -2.1 + step * 0.2, 0, 0.2 + step * 0.25, 0x287db0);
        const a = new THREE.Vector3(-0.1, 0, 2), b = new THREE.Vector3(2.5, 0, 0.2), delta = b.clone().sub(a);
        const slide = box(0.14, 1.1, delta.length(), 0, 0, 0, 0xf2c547);
        slide.position.copy(a.add(b).multiplyScalar(0.5));
        slide.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), delta.normalize());
      } else if (index === 1) { // A-frame swing with two suspended seats
        for (const px of [-2, 2]) for (const py of [-1.2, 1.2]) beam([px, py, 0], [px, 0, 2.8], 0.1, 0xd85b45);
        beam([-2, 0, 2.8], [2, 0, 2.8], 0.12, 0xd85b45);
        for (const px of [-0.8, 0.8]) {
          for (const py of [-0.35, 0.35]) beam([px, py, 0.6], [px, py, 2.8], 0.025, 0x555d65);
          box(0.55, 0.85, 0.12, px, 0, 0.6, 0x287db0);
        }
      } else { // open climbing frame
        for (const px of [-1.2, 1.2]) for (const py of [-1.2, 1.2]) beam([px, py, 0], [px, py, 2.4], 0.08, 0x38935c);
        for (let z = 0.4; z <= 2.4; z += 0.4) {
          for (const px of [-1.2, 1.2]) beam([px, -1.2, z], [px, 1.2, z], 0.06, 0xf2c547);
          for (const py of [-1.2, 1.2]) beam([-1.2, py, z], [1.2, py, z], 0.06, 0x287db0);
        }
      }
      group.add(equipment);
    });
  }
  return group;
}
