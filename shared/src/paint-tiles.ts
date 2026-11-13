export type PaintTile = { x: number; y: number };
export type PaintGrid = { tiles: PaintTile[]; minX: number; minY: number; tilePixels: number; sourceKey: string };

export function selectedPaintTiles(value: unknown, available: PaintTile[]): PaintTile[] {
  if (!Array.isArray(value) || !value.length || value.length > available.length) throw new Error('Select at least one rendered tile');
  const allowed = new Set(available.map(t => `${t.x}_${t.y}`)), seen = new Set<string>();
  for (const tile of value) {
    if (!tile || Object.keys(tile).sort().join(',') !== 'x,y' || !Number.isSafeInteger(tile.x) || !Number.isSafeInteger(tile.y)) throw new Error('Invalid selected tile');
    const key = `${tile.x}_${tile.y}`;
    if (!allowed.has(key) || seen.has(key)) throw new Error('Selected tiles must be unique and belong to the render');
    seen.add(key);
  }
  return value.map(({ x, y }) => ({ x, y })).sort((a, b) => a.y - b.y || a.x - b.x);
}

export function paintTileAt(grid: PaintGrid, x: number, y: number): PaintTile | undefined {
  const tx = grid.minX + Math.floor(x / grid.tilePixels), ty = grid.minY + Math.floor(y / grid.tilePixels);
  return grid.tiles.find(t => t.x === tx && t.y === ty);
}
