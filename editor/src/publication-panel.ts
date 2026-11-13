import type { PublicationJob, PublicationSnapshot } from '../server/publications.ts';
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export function setupPublicationPanel(context: () => { region: string | null; revision: string; dirty: boolean; ready: boolean; buildBusy: boolean }, activeChanged: (active: boolean) => void) {
  let state: PublicationSnapshot = { active: null, job: null }, starting = false, checked = false, active = false, error = '', fetchError = '', timer: number | undefined, generation = 0;
  async function request<T>(path: string, value?: unknown): Promise<T> {
    const response = await fetch(`/api/editor/publications${path}`, value === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Publication request failed'); return result;
  }
  function update() {
    const current = context(), job = state.job?.region === current.region ? state.job : null, publication = job?.publication;
    const busy = starting || !!state.active;
    if (active !== busy) { active = busy; activeChanged(active); }
    const disabled = !checked || !current.ready || !current.region || current.dirty || busy || current.buildBusy;
    get<HTMLButtonElement>('prepare-publication').disabled = disabled;
    get<HTMLButtonElement>('publish-publication').disabled = disabled || !publication || publication.revision !== current.revision;
    get<HTMLButtonElement>('preview-publication').disabled = !publication || busy;
    get('publication-status').textContent = error || fetchError || (busy ? `${state.active?.action === 'publish' ? 'Publishing' : 'Preparing'} ${state.active?.region ?? current.region}… You can reload; work continues.` : current.dirty ? 'Save changes before preparing or publishing.' : !checked ? 'Checking publications…' : job?.status === 'failed' || job?.status === 'interrupted' ? `${job.status}: ${job.message}` : publication ? `${job?.action === 'publish' ? 'Published' : 'Prepared'} ${publication.region}. Preview before publishing.` : 'Prepare this region for review, then explicitly publish it.');
    get('publication-summary').textContent = publication ? `Included: ${publication.areas.join(', ')}. Excluded: ${publication.excluded.join(', ') || 'none'}. Painted ${publication.coverage.painted} · draft ${publication.coverage.draft} · raw ${publication.coverage.raw}. R2 region: ${publication.region} · ${publication.files.toLocaleString()} files · ${(publication.bytes / 1048576).toFixed(1)} MiB total.` : '';
    get('publication-log').textContent = (job ?? state.active)?.log || 'No publication output yet.';
    const link = get<HTMLAnchorElement>('publication-link');
    link.hidden = !publication?.url; link.href = publication?.url ?? ''; link.textContent = publication?.url ?? '';
    get<HTMLButtonElement>('copy-publication-link').hidden = !publication?.url;
  }
  async function refresh() {
    window.clearTimeout(timer);
    if (!context().ready || starting) return;
    const requestGeneration = ++generation, region = context().region;
    try { const next = await request<PublicationSnapshot>(region ? `?region=${encodeURIComponent(region)}` : ''); if (requestGeneration !== generation) return; state = next; checked = true; fetchError = ''; }
    catch (e) { if (requestGeneration !== generation) return; checked = false; fetchError = (e as Error).message; }
    update(); timer = window.setTimeout(refresh, 1500);
  }
  async function start(action: 'prepare' | 'publish') {
    const current = context(), publication = state.job?.region === current.region ? state.job.publication : undefined;
    if (!checked || current.dirty || current.buildBusy || active || !current.region || action === 'publish' && (!publication || publication.revision !== current.revision)) return;
    starting = true; generation++; error = ''; update();
    try { const job = await request<PublicationJob>(`/${action}`, { [action === 'prepare' ? 'region' : 'id']: action === 'prepare' ? current.region : publication!.id, revision: current.revision }); state = { active: job, job }; }
    catch (e) { error = (e as Error).message; }
    finally { starting = false; update(); void refresh(); }
  }
  get('prepare-publication').addEventListener('click', () => void start('prepare'));
  get('publish-publication').addEventListener('click', () => void start('publish'));
  get('preview-publication').addEventListener('click', async () => {
    const publication = state.job?.region === context().region ? state.job.publication : undefined;
    if (!publication) return;
    error = ''; update();
    const preview = window.open('about:blank', '_blank'); if (preview) preview.opener = null;
    try { const result = await request<{ url: string }>('/preview', { id: publication.id }); if (preview) preview.location.href = result.url; update(); }
    catch (e) { preview?.close(); error = (e as Error).message; update(); }
  });
  get('copy-publication-link').addEventListener('click', () => { void navigator.clipboard.writeText(get<HTMLAnchorElement>('publication-link').href).catch(() => { error = 'Could not copy link. Select and copy the public link.'; update(); }); });
  window.addEventListener('pagehide', () => { generation++; window.clearTimeout(timer); });
  window.addEventListener('pageshow', () => void refresh());
  return { update, refresh };
}
