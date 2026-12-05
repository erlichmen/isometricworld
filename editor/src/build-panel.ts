import OpenSeadragon from "openseadragon";
import type { BuildJob, BuildSnapshot, PaintMode } from "../server/builds.ts";
import { paintTileAt, paintWindows, type PaintGrid } from "../../shared/src/paint-tiles.ts";
import type { PaintStyle } from "../../pipeline/src/paint-style.ts";
import type { CodexSeat } from '../server/codex-seat.ts';
import { setupPreviewTooltip } from './preview-tooltip.ts';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);

export function setupBuildPanel(context: () => { area: string | null; revision: string; dirty: boolean; ready: boolean; externalBusy?: boolean }, activeChanged: (active: boolean) => void) {
  let state: BuildSnapshot = { active: null, job: null };
  let checked = false;
  let events: EventSource | undefined;
  let eventArea: string | null | undefined;
  let reconnect: number | undefined;
  let generation = 0;
  let starting = false;
  let savingStyle = false;
  let styleArea: string | null = null;
  let styleSaved = "";
  let suggestionsSaved = '';
  let styleDirty = false;
  let styleMessage = "";
  let mode: Exclude<PaintMode, 'test'> = 'draft';
  let modeJob: string | undefined;
  let active = false;
  let error = "";
  let startError = "";
  let startArea: string | null = null;
  let viewer: OpenSeadragon.Viewer | undefined;
  let tooltip: ReturnType<typeof setupPreviewTooltip> | undefined;
  let previewArea: string | null = null;
  let imageVersion = "";
  let imageSourceKey: string | undefined;
  let imageLoading = false;
  let imageGeneration = 0;
  let imageBlob: string | undefined;
  let grid: PaintGrid | undefined;
  let gridArea: string | null = null;
  const selected = new Set<string>();
  const overlays = new Map<string, HTMLElement>();
  let overlayKey = '';
  let previewHasGrid = false;
  const preview = get<HTMLDialogElement>("render-preview-dialog");
  const styleDialog = get<HTMLDialogElement>('paint-style-dialog');
  button('paint-style-panel').addEventListener('click', () => styleDialog.showModal());
  button('close-paint-style').addEventListener('click', () => styleDialog.close());

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`/api/editor/${path}`, init);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Build request failed (${response.status})`);
    return data;
  }

  let seatLoading = false;
  async function refreshSeat() {
    if (seatLoading) return;
    seatLoading = true; button('refresh-codex-seat').disabled = true;
    let text = 'Seat allowance · unavailable. Open the usage dashboard for current limits.';
    try {
      const seat = await request<CodexSeat>('codex-seat');
      if (seat.limits.length) {
        text = 'Seat allowance · ' + seat.limits.flatMap(limit => limit.windows.map(w => {
          const duration = w.windowDurationMins === null ? 'window' : w.windowDurationMins >= 1440 ? `${w.windowDurationMins / 1440}d` : `${w.windowDurationMins / 60}h`;
          return `${limit.name} ${duration}: ${(100 - w.usedPercent).toFixed(1)}% remaining${w.resetsAt ? `, resets ${new Date(w.resetsAt * 1000).toLocaleString()}` : ''}`;
        })).join(' · ') + ` · checked ${new Date(seat.checkedAt).toLocaleTimeString()}`;
      }
    } catch { /* Account status must not block local painting. */ }
    get('preview-codex-seat-status').textContent = text;
    seatLoading = false; button('refresh-codex-seat').disabled = false;
  }
  button('refresh-codex-seat').addEventListener('click', () => void refreshSeat());
  void refreshSeat();
  window.setInterval(() => { if (state.active?.kind) void refreshSeat(); }, 60000);

  function update() {
    const current = context();
    const job = current.area && state.job?.area === current.area ? state.job : null;
    if (gridArea !== current.area) { grid = undefined; selected.clear(); overlays.clear(); overlayKey = ''; gridArea = current.area; }
    if (job?.previewGrid) setGrid(job.previewGrid);
    tooltip?.refresh();
    const ownBusy = starting || savingStyle || !!state.active;
    if (ownBusy !== active) { active = ownBusy; activeChanged(active); }
    const busy = ownBusy || !!current.externalBusy;
    button("build-area").textContent = starting ? "Starting build…" : job && !job.kind && (job.status === "failed" || job.status === "interrupted") ? "Retry build" : "Build isometric preview";
    button("view-render").hidden = !job?.previewUrl;
    if (job?.id !== modeJob && job?.mode) { mode = job.mode === 'test' ? 'tiles' : job.mode; modeJob = job.id; }
    get<HTMLSelectElement>('preview-paint-mode').value = mode;
    get<HTMLSelectElement>('preview-paint-mode').disabled = busy;
    get('paint-style-panel').hidden = !current.area;
    const style = state.style === undefined ? job?.style ?? null : state.style;
    const instructions = get<HTMLTextAreaElement>('painting-instructions');
    const suggestions = get<HTMLTextAreaElement>('painting-suggestions');
    if (styleArea !== current.area || !styleDirty && (styleSaved !== (style?.instructions ?? '') || suggestionsSaved !== (style?.suggestedCharacter ?? ''))) {
      styleArea = current.area;
      styleSaved = style?.instructions ?? '';
      suggestionsSaved = style?.suggestedCharacter ?? '';
      styleDirty = false;
      styleMessage = '';
      instructions.value = styleSaved;
      suggestions.value = suggestionsSaved;
    }
    button("build-area").disabled = !current.area || current.dirty || styleDirty || !current.ready || !checked || busy;
    button("build-area").title = styleDirty ? "Save local style instructions before building." : "Render the area using its saved style instructions.";
    instructions.disabled = busy;
    suggestions.disabled = busy;
    button('classify-area').disabled = !job?.previewUrl || current.dirty || styleDirty || !checked || busy;
    button('save-paint-style').disabled = !styleDirty || !instructions.value.trim() || current.dirty || !checked || busy;
    get('paint-style-message').textContent = styleMessage || (styleDirty ? 'Save these instructions before building or painting.' : style ? style.suggestedCharacter === undefined ? 'Older profile: Analyze area style to add local-character suggestions.' : 'Saved guidance and local-character suggestions will be used by the 3D building render and painting.' : 'Save instructions or analyze local style to customize the 3D buildings. Painting can also analyze style automatically.');
    get('paint-style-evidence').textContent = style?.evidence.length ? `Observed facts: ${style.evidence.join(' · ')}` : '';
    get('paint-style-constraints').textContent = `Geometry constraints: ${style?.geometryConstraints?.join(' · ') || 'Keep footprints, relative building heights, streets and vegetation positions unchanged; use city-specific roof forms.'}`;
    get('paint-style-unknowns').textContent = style?.uncertainties.length ? `Unknown: ${style.uncertainties.join(' · ')}` : '';
    const paint = button('paint-preview');
    paint.hidden = !job?.previewUrl;
    paint.disabled = !current.area || current.dirty || styleDirty || !current.ready || !checked || busy || mode === 'tiles' && !selected.size;
    paint.textContent = mode === 'tiles' ? selected.size ? `Paint ${selected.size} selected tile${selected.size === 1 ? '' : 's'}` : 'Select tiles to paint' : mode === 'draft' ? 'Paint quick draft' : job?.kind === "paint" && (!job.mode || job.mode === 'final') ? "Resume painting" : "Paint preview";
    // Output-only API reference checked 2026-11-14; token baseline is rounded from 7 tile runs.
    const usdPerImage = 0.211, tokensPerImage = 45_000;
    const estimate = job?.paintEstimate ?? (grid ? { tiles: grid.tiles.length, windows: paintWindows(grid.tiles).length } : undefined);
    const images = mode === 'draft' ? 1 : mode === 'tiles' ? selected.size : estimate?.windows;
    const scope = mode === 'final' && estimate ? `${images} windows across ${estimate.tiles} tiles`
      : mode === 'tiles' ? `${images} selected tile${images === 1 ? '' : 's'}` : '1 draft image';
    const price = images === undefined ? 'Paint estimate · build a raw preview to count the tiles.'
      : `${mode === 'final' ? 'Full final' : 'Paint'} estimate · ${scope} · ~${(images * tokensPerImage).toLocaleString('en-US')} Codex tokens · ${(images * usdPerImage).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 })} API output.`;
    get('preview-paint-price').textContent = price;
    get('preview-raw-price').textContent = `Raw · ${estimate ? `${estimate.tiles} tiles · ` : ''}no image generation · $0.00 image cost.`;
    const usage = job?.codexUsage;
    const used = usage ? `Job usage · ${(usage.inputTokens + usage.outputTokens).toLocaleString('en-US')} reported Codex tokens · ${usage.inputTokens.toLocaleString('en-US')} input (${usage.cachedInputTokens.toLocaleString('en-US')} cached) · ${usage.outputTokens.toLocaleString('en-US')} output.`
      : job?.kind ? 'Job usage · waiting for Codex token reports. Updates when a turn finishes.' : 'Job usage · raw rendering uses no AI tokens.';
    get('preview-codex-usage').textContent = used;
    const painting = job?.kind === "paint";
    const count = job?.progress ? ` · ${job.progress.completed}/${job.progress.total} ${job.mode === 'tiles' ? 'tiles' : 'windows'}` : "";
    const paintingReady = `${job?.mode === 'draft' ? 'Draft area painting' : job?.mode === 'test' ? 'Style test patch' : job?.mode === 'tiles' ? 'Selected tile painting' : 'AI painting'} is ready${count}. Open it to pan and zoom.`;
    get('tile-selection-controls').hidden = mode !== 'tiles';
    get('tile-selection-count').textContent = `${selected.size} tile${selected.size === 1 ? '' : 's'} selected`;
    button('clear-paint-tiles').disabled = busy || !selected.size;
    drawSelection();
    get("build-status").textContent = (current.area === startArea ? startError : "") || error || (starting ? "Starting the local build…"
      : state.active && state.active.area !== current.area ? `Building ${state.active.title}. One pipeline build runs at a time.`
      : !current.area ? "Select an area to build its raw isometric map."
      : current.dirty ? "Save your changes before building."
      : styleDirty ? "Save local style instructions before building."
      : !checked ? "Checking local builds…"
      : job?.status === "running" ? job.stage === 'classify' ? `Analyzing local architecture and vegetation for ${job.title}…` : painting ? `Painting ${job.title}${count}… You can reload this page; painting continues.` : `Building ${job.title} · ${job.stage}… You can reload this page; the build continues.`
      : job?.status === "succeeded" ? job.kind === 'classify' ? 'Local style is ready. Review the instructions before building or painting.' : painting ? paintingReady : "3D isometric preview is ready."
      : job?.status === "failed" || job?.status === "interrupted" ? `${painting ? "Painting" : "Build"} ${job.status === "interrupted" ? "interrupted" : "failed"}: ${job.message || "See the log for details."}`
      : "Fetch open data, build terrain and geometry, then render a raw preview. Start with a small area.");
    get('build-status').hidden = painting && get('build-status').textContent === paintingReady;
    const displayed = job ?? state.active;
    get("build-stages").hidden = !displayed;
    for (const step of document.querySelectorAll<HTMLElement>("#build-stages [data-stage]")) {
      const name = step.dataset.stage!;
      step.hidden = name === 'classify' ? !displayed?.kind : name === "paint" ? displayed?.kind !== 'paint' : !!displayed?.kind && name !== "preview";
      step.dataset.state = displayed?.completedStages.includes(name as BuildJob["stage"]) ? "complete" : displayed?.stage === name ? displayed.status : "pending";
    }
    const log = get("build-log");
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    if (log.textContent !== (displayed?.log || "No build output yet.")) {
      log.textContent = displayed?.log || "No build output yet.";
      if (atBottom) log.scrollTop = log.scrollHeight;
    }
    get("build-log-details").hidden = !displayed;
    get("render-preview-status").textContent = preview.open ? get("build-status").textContent : "";
    get("render-preview-label").textContent = mode === 'tiles' && job?.mode !== 'tiles' ? 'SELECT TILES TO PAINT' : painting ? `${job.mode === 'draft' ? 'DRAFT AREA OVERVIEW' : job.mode === 'test' ? 'STYLE TEST PATCH' : job.mode === 'tiles' ? 'SELECTED TILES' : 'AI PAINTING'} · PAINTED WITH AI` : "RAW ISOMETRIC RENDER";
    const progress = get<HTMLProgressElement>("render-paint-progress");
    progress.hidden = !job?.progress;
    progress.max = Math.max(1, job?.progress?.total ?? 1);
    progress.value = job?.progress?.completed ?? 0;
    get("render-paint-details").hidden = !painting;
    get("render-paint-log").textContent = job?.log || "Waiting for painting output…";
    if (job && preview.open && previewArea === job.area) {
      get("render-preview-credits").textContent = job.credits.join("\n");
      void refreshImage(job);
    }
  }

  async function refreshImage(job: BuildJob) {
    const version = `${job.id}:${job.previewVersion ?? 0}`;
    if (!viewer || !job.previewUrl || imageLoading || version === imageVersion) return;
    imageLoading = true;
    tooltip?.hide();
    const generation = imageGeneration;
    let url: string | undefined;
    try {
      let tileSource: string | { type: 'image'; url: string };
      if (job.previewDziUrl) tileSource = job.previewDziUrl;
      else {
      const response = await fetch(job.previewUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load painting preview");
      url = URL.createObjectURL(await response.blob());
      if (generation !== imageGeneration || !viewer) { URL.revokeObjectURL(url); return; }
      tileSource = { type: 'image', url };
      }
      const next = url;
      await new Promise<void>((resolve, reject) => viewer!.addTiledImage({
        tileSource, index: 0, replace: true,
        success: () => resolve(), error: () => reject(new Error("Could not display painting preview")),
      }));
      if (generation !== imageGeneration) { if (next) URL.revokeObjectURL(next); return; }
      if (imageBlob) URL.revokeObjectURL(imageBlob);
      imageBlob = next; previewHasGrid = !!job.previewDziUrl; imageSourceKey = job.previewGrid?.sourceKey; overlayKey = ''; drawSelection();
      get("render-preview-error").hidden = true;
    } catch {
      if (url) URL.revokeObjectURL(url);
      if (generation === imageGeneration) { imageSourceKey = undefined; get("render-preview-error").hidden = false; }
    } finally {
      if (generation === imageGeneration) { imageVersion = version; imageLoading = false; update(); }
    }
  }

  function refresh() {
    if (starting || !context().ready) return;
    const area = context().area;
    if (events && eventArea === area && events.readyState !== EventSource.CLOSED) return;
    window.clearTimeout(reconnect);
    reconnect = undefined;
    events?.close();
    const requestGeneration = ++generation;
    eventArea = area;
    const source = events = new EventSource(`/api/editor/builds/events${area ? `?area=${encodeURIComponent(area)}` : ""}`);
    source.addEventListener("build-state", event => {
      if (requestGeneration !== generation || starting) return;
      try {
        const result = JSON.parse((event as MessageEvent).data) as BuildSnapshot;
        if (!result || !Object.hasOwn(result, "active") || !Object.hasOwn(result, "job")) throw new Error("Invalid build state");
        state.active = result.active;
        if (context().area === area) { state.job = result.job; state.style = result.style; }
        checked = true;
        error = "";
      } catch { checked = false; error = "Could not read live build updates. Waiting for the next update…"; }
      update();
    });
    source.addEventListener("build-error", () => {
      if (requestGeneration !== generation) return;
      checked = false;
      error = "Could not read live build updates. Retrying…";
      update();
    });
    source.onerror = () => {
      if (requestGeneration !== generation) return;
      checked = false;
      error = "Live build updates disconnected. Reconnecting…";
      update();
      if (source.readyState === EventSource.CLOSED) {
        window.clearTimeout(reconnect);
        reconnect = window.setTimeout(() => { if (requestGeneration === generation) refresh(); }, 1000);
      }
    };
  }

  async function start(action: 'build' | 'paint' | 'classify' = 'build') {
    const current = context();
    if (!current.area || current.dirty || current.externalBusy || active || starting || !checked || (action === 'paint' || action === 'build') && styleDirty) return;
    if (action === 'paint' && mode === 'tiles' && !selected.size) { await openPreview(); return; }
    starting = true;
    generation++;
    window.clearTimeout(reconnect);
    events?.close();
    events = undefined;
    error = "";
    startError = "";
    startArea = current.area;
    update();
    try {
      const path = action === 'build' ? 'builds' : action === 'classify' ? 'builds/classify' : `builds/${mode === 'final' ? 'paint' : mode}`;
      const job = await request<BuildJob>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ area: current.area, revision: current.revision, ...(action === 'paint' && mode === 'tiles' ? { tiles: [...selected].map(key => { const [x, y] = key.split('_').map(Number); return { x, y }; }) } : {}) }) });
      state = { ...state, active: job.status === "running" ? job : null, job };
    } catch (e) { startError = e instanceof Error ? e.message : String(e); }
    finally { starting = false; update(); }
    // A fresh snapshot after POST cannot be overwritten by a queued pre-start event.
    refresh();
  }
  button("build-area").addEventListener("click", () => {
    void start('build');
  });
  button("paint-preview").addEventListener("click", () => void start('paint'));
  button('classify-area').addEventListener('click', () => void start('classify'));
  get<HTMLSelectElement>('preview-paint-mode').addEventListener('change', () => {
    mode = get<HTMLSelectElement>('preview-paint-mode').value as typeof mode;
    update();
    if (mode === 'tiles' && preview.open && !previewHasGrid) void openPreview();
  });
  for (const id of ['painting-instructions', 'painting-suggestions']) get<HTMLTextAreaElement>(id).addEventListener('input', () => {
    styleDirty = get<HTMLTextAreaElement>('painting-instructions').value !== styleSaved || get<HTMLTextAreaElement>('painting-suggestions').value !== suggestionsSaved;
    styleMessage = '';
    update();
  });
  button('save-paint-style').addEventListener('click', async () => {
    const current = context();
    if (!current.area || current.dirty || current.externalBusy || active || !checked) return;
    savingStyle = true;
    update();
    try {
      const style = await request<PaintStyle>('paint-style', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ area: current.area, revision: current.revision, instructions: get<HTMLTextAreaElement>('painting-instructions').value, suggestedCharacter: get<HTMLTextAreaElement>('painting-suggestions').value }) });
      if (context().area === current.area) { state.style = style; styleDirty = false; styleMessage = 'Painting instructions saved.'; }
    } catch (error) { styleMessage = error instanceof Error ? error.message : String(error); }
    finally { savingStyle = false; update(); }
  });

  function setGrid(next: PaintGrid) {
    if (grid?.sourceKey !== next.sourceKey) { tooltip?.hide(); selected.clear(); overlayKey = ''; }
    grid = next;
  }
  function toggleTile(key: string) {
    if (active || starting) return;
    if (selected.has(key)) selected.delete(key); else selected.add(key);
    update();
  }
  function drawSelection() {
    if (!viewer?.world.getItemAt(0)) return;
    const key = mode === 'tiles' && previewHasGrid && grid ? `${grid.sourceKey}:${grid.tilePixels}` : '';
    if (key !== overlayKey) {
      viewer.clearOverlays(); overlays.clear(); overlayKey = key;
      if (key && grid) for (const tile of grid.tiles) {
        const id = `${tile.x}_${tile.y}`, element = document.createElement('div');
        element.className = 'paint-tile'; element.tabIndex = 0; element.setAttribute('role', 'button');
        element.setAttribute('aria-label', `Paint tile ${tile.x}, ${tile.y}`); element.textContent = `${tile.x}, ${tile.y}`;
        element.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleTile(id); } });
        viewer.addOverlay({ element, location: viewer.world.getItemAt(0).imageToViewportRectangle((tile.x - grid.minX) * grid.tilePixels, (tile.y - grid.minY) * grid.tilePixels, grid.tilePixels, grid.tilePixels), checkResize: false });
        overlays.set(id, element);
      }
    }
    for (const [key, element] of overlays) { element.setAttribute('aria-pressed', String(selected.has(key))); element.setAttribute('aria-disabled', String(active)); }
  }
  button('clear-paint-tiles').addEventListener('click', () => { selected.clear(); update(); });
  async function openPreview() {
    const job = state.job;
    if (!job?.previewUrl) return;
    let tileSource: string | { type: 'image'; url: string } = job.previewDziUrl || { type: 'image', url: job.previewUrl };
    if (mode === 'tiles' && !job.previewGrid) {
      try {
        const data = await request<{ grid: PaintGrid; tileSource: string }>(`builds/${job.id}/selection`);
        if (context().area !== job.area) return;
        setGrid(data.grid); tileSource = data.tileSource;
      }
      catch (error) {
        startArea = context().area; startError = (error as Error).message; update();
        // Saved style-test previews remain readable after their render changes.
        if (job.mode !== 'test') return;
      }
    } else if (job.previewGrid) setGrid(job.previewGrid);
    tooltip?.destroy(); tooltip = undefined;
    if (viewer) { viewer.destroy(); viewer = undefined; overlayKey = ''; overlays.clear(); }
    previewHasGrid = typeof tileSource === 'string';
    imageSourceKey = previewHasGrid ? grid?.sourceKey : undefined;
    previewArea = job.area;
    imageVersion = `${job.id}:${job.previewVersion ?? 0}`;
    get("render-preview-title").textContent = job.title;
    get("render-preview-credits").textContent = job.credits.join("\n");
    get("render-preview-error").hidden = true;
    if (!preview.open) preview.showModal();
    viewer = OpenSeadragon({
      element: get("render-preview"),
      showNavigationControl: false,
      showFullPageControl: false,
      preserveViewport: true,
      maxZoomPixelRatio: 8,
      visibilityRatio: 0.5,
      constrainDuringPan: true,
      tileSources: tileSource,
    });
    tooltip = setupPreviewTooltip(viewer, get('render-preview'), get('render-preview-tooltip'), () => {
      const displayed = state.job;
      if (!preview.open || imageLoading || !previewHasGrid || !grid || grid.sourceKey !== imageSourceKey || context().area !== previewArea || displayed?.area !== previewArea || imageVersion !== `${displayed.id}:${displayed.previewVersion ?? 0}`) return null;
      return { id: displayed.id, version: imageVersion, grid };
    });
    viewer.addOnceHandler("open", () => { viewer?.viewport?.goHome(true); overlayKey = ''; drawSelection(); });
    viewer.addHandler('canvas-click', event => {
      if (mode !== 'tiles' || !previewHasGrid || !grid || !event.quick || active) return;
      const point = viewer!.world.getItemAt(0).viewportToImageCoordinates(viewer!.viewport.pointFromPixel(event.position));
      const tile = paintTileAt(grid, point.x, point.y);
      if (tile) { event.preventDefaultAction = true; toggleTile(`${tile.x}_${tile.y}`); }
    });
    viewer.addHandler("open-failed", () => { get("render-preview-error").hidden = false; });
    update();
    get("render-preview").focus();
  }
  button("view-render").addEventListener("click", () => void openPreview());
  button("close-render-preview").addEventListener("click", () => preview.close());
  preview.addEventListener("close", () => {
    tooltip?.destroy(); tooltip = undefined;
    imageGeneration++;
    imageLoading = false;
    viewer?.destroy(); viewer = undefined; overlayKey = ''; overlays.clear();
    if (imageBlob) URL.revokeObjectURL(imageBlob);
    imageBlob = undefined;
    previewArea = null;
    get("render-preview-status").textContent = "";
  });
  button("render-zoom-in").addEventListener("click", () => { viewer?.viewport?.zoomBy(1.5); viewer?.viewport?.applyConstraints(); });
  button("render-zoom-out").addEventListener("click", () => { viewer?.viewport?.zoomBy(1 / 1.5); viewer?.viewport?.applyConstraints(); });
  button("render-home").addEventListener("click", () => viewer?.viewport?.goHome());
  window.addEventListener("pagehide", () => { generation++; window.clearTimeout(reconnect); events?.close(); events = undefined; });
  window.addEventListener("pageshow", refresh);
  return { refresh, update };
}
