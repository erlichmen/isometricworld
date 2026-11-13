/** Public R2 publication protocol, shared by the uploader and Worker. */
export interface RegionAlias { version: 1; region: string }
export interface RegionPointer extends RegionAlias { id: string; routes: string[]; home: string }

export const isRegionSlug = (value: unknown): value is string => typeof value === 'string' && value.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
export const isPublicRouteSlug = (value: unknown): value is string => isRegionSlug(value) && value !== 'p' && value !== 'releases';
export const isReleaseId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

function shape(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export function parseRegionAlias(value: unknown): RegionAlias | undefined {
  if (shape(value, ['version', 'region']) && value.version === 1 && isPublicRouteSlug(value.region)) return value as unknown as RegionAlias;
}
export function parseRegionPointer(value: unknown, expectedRegion?: string): RegionPointer | undefined {
  if (!shape(value, ['version', 'region', 'id', 'routes', 'home']) || value.version !== 1 || !isPublicRouteSlug(value.region) || (expectedRegion !== undefined && value.region !== expectedRegion) || !isReleaseId(value.id) || !Array.isArray(value.routes) || !value.routes.every(isPublicRouteSlug) || new Set(value.routes).size !== value.routes.length || !value.routes.includes(value.region) || !isPublicRouteSlug(value.home) || !value.routes.includes(value.home)) return;
  return value as unknown as RegionPointer;
}

/** Return only known public release keys; never metadata or source snapshots. */
export function publicReleaseKey(pathname: string): string | undefined {
  const parts = pathname.replace(/^\//, '').split('/');
  if (parts[0] !== 'releases' || !isReleaseId(parts[1]) || parts.some(part => !part || part === '.' || part === '..' || !/^[a-zA-Z0-9_.-]+$/.test(part))) return;
  const relative = parts.slice(3).join('/');
  if (parts[2] === 'site') {
    if (/^_astro\/[a-zA-Z0-9_.-]+\.(?:js|css|woff2?|ttf|svg|png|avif|webp)$/.test(relative) || /^(?:favicon\.(?:ico|svg)|apple-touch-icon\.png|icon-(?:192|512)\.png|icon-maskable-512\.png|site\.webmanifest)$/.test(relative) || /^og\/[a-z0-9-]+\.(?:jpg|avif|png)$/.test(relative) || /^(?:index|404)\.html$/.test(relative) || (isRegionSlug(parts[3]) && parts.length === 5 && parts[4] === 'index.html') || (parts.length === 4 && relative.endsWith('.html') && isRegionSlug(relative.slice(0, -5)))) return parts.join('/');
  }
  if (parts[2] === 'regions' && isRegionSlug(parts[3])) {
    const asset = parts.slice(4).join('/');
    if (/^data\/(?:world\.json|(?:tiles-map|borders|roads)\.[a-f0-9]+\.json)$/.test(asset) || /^tiles\/map\/\d+\/-?\d+\/-?\d+\.(?:avif|png)$/.test(asset) || /^preview\/[a-z0-9-]+-(?:land|port)\.[a-f0-9]+\.(?:avif|png)$/.test(asset)) return parts.join('/');
  }
}
