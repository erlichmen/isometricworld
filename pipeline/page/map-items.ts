import * as THREE from 'three';
import { signElevation, type BusinessSign, type MapItem } from '../src/map-items.ts';

export function buildBusStops(items: MapItem[], ground: (x: number, y: number) => number) {
  const group = new THREE.Group();
  const steel = new THREE.MeshBasicMaterial({ color: 0x526775 });
  const roof = new THREE.MeshBasicMaterial({ color: 0xc6d7da });
  const blue = new THREE.MeshBasicMaterial({ color: 0x2876af });
  for (const item of items.filter(i => i.kind === 'bus-stop')) {
    const stop = new THREE.Group();
    stop.position.set(...item.p, ground(...item.p)); stop.rotation.z = item.angle ?? 0;
    const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, material: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
      mesh.position.set(x, y, z); stop.add(mesh);
    };
    box(0.1, 0.1, 2.8, -1.7, 0, 1.4, steel);
    box(0.65, 0.12, 0.8, -1.7, 0, 2.5, blue);
    box(0.38, 0.14, 0.12, -1.7, 0, 2.6, roof);
    if (item.shelter) {
      for (const x of [-1.25, 1.25]) box(0.12, 0.12, 2.4, x, 1.5, 1.2, steel);
      box(2.9, 1.7, 0.16, 0, 0.85, 2.5, roof);
      box(2.2, 0.5, 0.12, 0, 1.25, 0.55, steel);
      for (const x of [-0.85, 0.85]) box(0.1, 0.4, 0.5, x, 1.25, 0.25, steel);
    }
    group.add(stop);
  }
  return group;
}

/** Exact, shaped canvas text; null means the full name will not fit at a readable physical size. */
export function signTexture(sign: BusinessSign): THREE.CanvasTexture | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sign.width * 128); canvas.height = Math.round(sign.height * 128);
  const ctx = canvas.getContext('2d')!;
  let font = canvas.height * 0.82;
  ctx.font = `600 ${font}px sans-serif`;
  font *= Math.min(1, (canvas.width - 48) / Math.max(1, ctx.measureText(sign.name).width));
  if (font < 90) return null;
  ctx.fillStyle = '#38594d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#80735d'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
  ctx.font = `600 ${font}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.direction = /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(sign.name) ? 'rtl' : 'ltr';
  ctx.fillStyle = '#fff3d4'; ctx.fillText(sign.name, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function buildBusinessSigns(signs: BusinessSign[], ground: (x: number, y: number) => number,
  grid: { x0: number; y0: number; step: number }) {
  const group = new THREE.Group();
  for (const sign of signs) {
    const z = signElevation(sign, ground, grid);
    if (z === null) continue;
    const texture = signTexture(sign);
    if (!texture) continue;
    // Plane local +Z becomes local +Y, facing out from the wall, with text upright in world Z.
    const geometry = new THREE.PlaneGeometry(sign.width, sign.height).rotateY(Math.PI).rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
    mesh.rotation.z = sign.angle;
    mesh.position.set(...sign.p, z);
    group.add(mesh);
  }
  return group;
}

export function disposeSigns(group: THREE.Group) {
  for (const child of group.children) {
    const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.dispose();
  }
  group.clear();
}
