import OpenSeadragon from 'openseadragon';
import { paintTileAt, type PaintGrid } from '../../shared/src/paint-tiles.ts';
import type { PreviewDetails } from '../server/preview-details.ts';

type PreviewContext = { id: string; version: string; grid: PaintGrid };

export function setupPreviewTooltip(viewer: OpenSeadragon.Viewer, element: HTMLElement, tooltip: HTMLElement, current: () => PreviewContext | null) {
  let timer: number | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let contextKey = '';
  const key = (context: PreviewContext | null) => context ? `${context.id}:${context.version}:${context.grid.sourceKey}:${context.grid.tilePixels}` : '';
  function hide() {
    generation++;
    window.clearTimeout(timer);
    controller?.abort();
    controller = undefined;
    tooltip.hidden = true;
    tooltip.textContent = '';
    element.setAttribute('aria-describedby', 'render-preview-help');
  }
  function refresh() {
    const next = key(current());
    if (next !== contextKey) { hide(); contextKey = next; }
  }
  function inspect(x: number, y: number) {
    hide();
    const context = current(), item = viewer.world.getItemAt(0);
    if (!context || !item || !/^[a-f0-9]{64}$/i.test(context.grid.sourceKey)) return;
    const point = item.viewportToImageCoordinates(viewer.viewport.pointFromPixel(new OpenSeadragon.Point(x, y), true));
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !paintTileAt(context.grid, point.x, point.y)) return;
    const source = key(context), requestGeneration = generation;
    timer = window.setTimeout(async () => {
      if (source !== key(current())) return;
      const request = controller = new AbortController();
      const query = new URLSearchParams({
        x: String((context.grid.minX + point.x / context.grid.tilePixels) * 1024),
        y: String((context.grid.minY + point.y / context.grid.tilePixels) * 1024),
        source: context.grid.sourceKey,
      });
      try {
        const response = await fetch(`/api/editor/builds/${context.id}/details?${query}`, { signal: request.signal, cache: 'no-store' });
        if (!response.ok) return;
        const detail: PreviewDetails | null = await response.json();
        if (!detail || request.signal.aborted || requestGeneration !== generation || source !== key(current())) return;
        const tags = detail.tags;
        const lines = [detail.kind === 'building' ? 'Building' : detail.nearby ? 'Nearby street' : 'Street'];
        if (tags.name || detail.kind === 'street' && tags.ref) lines.push(tags.name || tags.ref);
        const address = tags['addr:full'] || [tags['addr:housenumber'], tags['addr:street'], tags['addr:place'], tags['addr:city'], tags['addr:postcode']].filter(Boolean).join(' ');
        if (address) lines.push(`Address: ${address}`);
        const businesses = [...new Set((detail.businesses ?? []).map(business => business.name).filter(name => name && name !== tags.name))];
        if (businesses.length) {
          lines.push('Mapped businesses:', ...businesses.slice(0, 6).map(name => `• ${name}`));
          if (businesses.length > 6) lines.push(`+ ${businesses.length - 6} more`);
        }
        const type = detail.kind === 'building' ? tags.building : tags.highway;
        if (type) lines.push(`Type: ${type}`);
        if (tags['building:levels']) lines.push(`Levels: ${tags['building:levels']}`);
        if (tags.height) lines.push(`Height: ${tags.height}`);
        lines.push(`OSM ${detail.osmType} ${detail.osmId}`);
        tooltip.textContent = lines.join('\n');
        tooltip.hidden = false;
        tooltip.style.left = `${Math.max(8, Math.min(x + 16, element.clientWidth - tooltip.offsetWidth - 8))}px`;
        tooltip.style.top = `${Math.max(8, Math.min(y + 16, element.clientHeight - tooltip.offsetHeight - 8))}px`;
        element.setAttribute('aria-describedby', `render-preview-help ${tooltip.id}`);
      } catch { /* Pointer movement and unavailable local data need no error message. */ }
    }, 200);
  }
  function move(event: PointerEvent) {
    if (event.buttons || event.pointerType === 'touch' || (event.target as HTMLElement).closest('button, input, select, a')) { hide(); return; }
    const bounds = element.getBoundingClientRect();
    inspect(event.clientX - bounds.left, event.clientY - bounds.top);
  }
  function focus(event: FocusEvent) { if (event.target === element) inspect(element.clientWidth / 2, element.clientHeight / 2); }
  element.addEventListener('pointermove', move);
  element.addEventListener('focus', focus);
  const hideEvents = ['pointerleave', 'pointerdown', 'wheel', 'blur', 'keydown'] as const;
  for (const event of hideEvents) element.addEventListener(event, hide);
  const viewerEvents = ['animation-start', 'animation', 'viewport-change', 'zoom', 'pan', 'open', 'open-failed'] as const;
  for (const event of viewerEvents) viewer.addHandler(event, hide);
  return { refresh, hide, destroy() {
    hide();
    element.removeEventListener('pointermove', move);
    element.removeEventListener('focus', focus);
    for (const event of hideEvents) element.removeEventListener(event, hide);
    for (const event of viewerEvents) viewer.removeHandler(event, hide);
  } };
}
