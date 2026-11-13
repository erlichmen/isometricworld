type P2 = [number, number];

// shortcut: schematic rows follow the longest edge; use surveyed spaces when those are available.
export function parkingBays(ring: P2[]): P2[][] {
  if (ring.length < 3) return [];
  const origin = ring[0];
  let dx = 0, dy = 0, longest = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length > longest) { longest = length; dx = b[0] - a[0]; dy = b[1] - a[1]; }
  }
  if (!longest) return [];
  dx /= longest; dy /= longest;
  const u = ring.map(p => (p[0] - origin[0]) * dx + (p[1] - origin[1]) * dy);
  const v = ring.map(p => -(p[0] - origin[0]) * dy + (p[1] - origin[1]) * dx);
  const x0 = Math.min(...u) + 0.5, y0 = Math.min(...v) + 0.5;
  const width = Math.max(...u) - x0 - 0.5, depth = Math.max(...v) - y0 - 0.5;
  const columns = Math.floor(width / 2.5), rows = Math.floor(depth / 11);
  const point = (x: number, y: number): P2 => [origin[0] + x * dx - y * dy, origin[1] + x * dy + y * dx];
  const bays: P2[][] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const x = x0 + column * 2.5, y = y0 + row * 11;
    bays.push([point(x, y + 5), point(x, y), point(x + 2.5, y), point(x + 2.5, y + 5)]);
  }
  return bays;
}
