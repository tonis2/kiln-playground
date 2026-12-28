import { createBridge } from './webgpu.js';
import { PRESETS } from './presets.js';
import { BrowserVfs, normalizeVfsPath } from './vfs.js';
import { parseGlbMaterials, linearToHexColor, buildMaterialPreviewSource, resolveMaterialNameInSource } from './materials.js';
import { McpClient } from './mcp-client.js';

// Kiln WASM flags (kiln/src/wasm/api.c3)
const KILN_FLAG_BAKE = 1 << 0;
const KILN_FLAG_SKIP_FLAT = 1 << 1;
const KILN_FLAG_QUANTIZE = 1 << 3;
const KILN_FLAG_SINGLE_ATLAS = 1 << 5;
const KILN_FLAG_FAST_BAKE = 1 << 8;

// Viewer WASM flags (src/renderer.c3)
const VIEW_FLAG_GRID = 1 << 0;
const VIEW_FLAG_COLLIDERS = 1 << 1;
const VIEW_FLAG_LIGHTS = 1 << 2;
const VIEW_FLAG_WIREFRAME = 1 << 3;
const VIEW_FLAG_STUDIO_FILL = 1 << 4;
const VIEW_FLAG_ANIM_PLAY = 1 << 5;

const FORMAT_MAP = {
	'rgba8unorm': 22,
	'rgba8unorm-srgb': 23,
	'bgra8unorm': 27,
	'bgra8unorm-srgb': 28,
};

const els = {
	splitRoot: document.getElementById('split-root'),
	editorPane: document.getElementById('editor-pane'),
	splitter: document.getElementById('splitter'),
	paneTabs: Array.from(document.querySelectorAll('.pane-tab[data-tab]')),
	tabCode: document.getElementById('tab-code'),
	tabMaterials: document.getElementById('tab-materials'),
	tabAssets: document.getElementById('tab-assets'),
	matCountBadge: document.getElementById('mat-count-badge'),
	assetCountBadge: document.getElementById('asset-count-badge'),
	materialsList: document.getElementById('materials-list'),
	assetsList: document.getElementById('assets-list'),
	btnLoadSamples: document.getElementById('btn-load-samples'),
	btnClearAssets: document.getElementById('btn-clear-assets'),
	vfsDropzone: document.getElementById('vfs-dropzone'),
	vfsFileInput: document.getElementById('vfs-file-input'),
	vfsUrlInput: document.getElementById('vfs-url-input'),
	vfsPathInput: document.getElementById('vfs-path-input'),
	btnVfsFetch: document.getElementById('btn-vfs-fetch'),
	vfsFeedback: document.getElementById('vfs-feedback'),
	previewBanner: document.getElementById('preview-banner'),
	previewBannerText: document.getElementById('preview-banner-text'),
	btnExitPreview: document.getElementById('btn-exit-preview'),
	texModal: document.getElementById('tex-modal'),
	texModalBackdrop: document.getElementById('tex-modal-backdrop'),
	texModalTitle: document.getElementById('tex-modal-title'),
	texModalImg: document.getElementById('tex-modal-img'),
	btnTexModalClose: document.getElementById('btn-tex-modal-close'),
	btnMcpToggle: document.getElementById('btn-mcp-toggle'),
	mcpDot: document.getElementById('mcp-dot'),
	mcpLabel: document.getElementById('mcp-label'),
	mcpPopover: document.getElementById('mcp-popover'),
	mcpHostedSection: document.getElementById('mcp-hosted-section'),
	mcpAgentUrl: document.getElementById('mcp-agent-url'),
	btnMcpCopy: document.getElementById('btn-mcp-copy'),
	btnMcpCopyJson: document.getElementById('btn-mcp-copy-json'),
	btnMcpRotate: document.getElementById('btn-mcp-rotate'),
	btnMcpHostedToggle: document.getElementById('btn-mcp-hosted-toggle'),
	mcpHostedStatus: document.getElementById('mcp-hosted-status'),
	mcpActivity: document.getElementById('mcp-activity'),
	mcpLocalDetails: document.getElementById('mcp-local-details'),
	mcpUrl: document.getElementById('mcp-url'),
	btnMcpConnect: document.getElementById('btn-mcp-connect'),
	mcpStatusText: document.getElementById('mcp-status-text'),
	presetSelect: document.getElementById('preset-select'),
	optBake: document.getElementById('opt-bake'),
	optBakeRes: document.getElementById('opt-bake-res'),
	optFastBake: document.getElementById('opt-fast-bake'),
	optAtlas: document.getElementById('opt-atlas'),
	optQuantize: document.getElementById('opt-quantize'),
	btnRebuild: document.getElementById('btn-rebuild'),
	buildSpinner: document.getElementById('build-spinner'),
	rebuildLabel: document.getElementById('rebuild-label'),
	dirtyDot: document.getElementById('dirty-dot'),
	gutter: document.getElementById('gutter'),
	editor: document.getElementById('code-editor'),
	buildStatus: document.getElementById('build-status'),
	statsLine: document.getElementById('stats-line'),
	consoleOutput: document.getElementById('console-output'),
	btnDownload: document.getElementById('btn-download'),
	shadingSelect: document.getElementById('shading-select'),
	chips: Array.from(document.querySelectorAll('.chip[data-flag]')),
	gpuCanvas: document.getElementById('gpu-canvas'),
	fallbackCanvas: document.getElementById('fallback-canvas'),
	fallbackBanner: document.getElementById('fallback-banner'),
	loadingOverlay: document.getElementById('loading-overlay'),
	loadingText: document.getElementById('loading-text'),
	btnPhysPlay: document.getElementById('btn-phys-play'),
	btnPhysDrop: document.getElementById('btn-phys-drop'),
	btnPhysReset: document.getElementById('btn-phys-reset'),
	btnAnimPlay: document.getElementById('btn-anim-play'),
	btnResetCam: document.getElementById('btn-reset-cam'),
};

const worker = new Worker('./kiln-worker.js', { type: 'module' });
let reqSeq = 1;
const pending = new Map();

worker.onmessage = ({ data }) => {
	const entry = pending.get(data.id);
	if (!entry) return;
	pending.delete(data.id);
	entry.resolve(data);
};

function callWorker(payload, transfer = []) {
	const id = reqSeq++;
	return new Promise((resolve) => {
		pending.set(id, { resolve });
		worker.postMessage({ ...payload, id }, transfer);
	});
}

let viewer = null;
let viewerReady = false;
let isSoftwareGpu = false;
let sceneHasAnims = false;
let needsRender = true;
let rafId = 0;
let useFallback = false;
let lastGlb = null;
let lastInfo = null;
let lastMaterials = [];
let matBlobUrls = [];
let inMaterialPreview = false;
let dirty = false;
let building = false;
let physPlaying = false;
let animPlaying = true;
let errorLine = -1;
let lastFrameTime = performance.now();
const pendingScreenshots = [];

const flagState = {
	grid: true,
	colliders: true,
	lights: true,
	wireframe: false,
	studio: true,
};

const vfs = new BrowserVfs({
	onChange: () => renderAssetsList(),
	syncWorker: (msg) => callWorker(msg),
});
window.kilnVfs = vfs;

function computeViewerFlags() {
	let f = 0;
	if (flagState.grid) f |= VIEW_FLAG_GRID;
	if (flagState.colliders) f |= VIEW_FLAG_COLLIDERS;
	if (flagState.lights) f |= VIEW_FLAG_LIGHTS;
	if (flagState.wireframe) f |= VIEW_FLAG_WIREFRAME;
	if (flagState.studio) f |= VIEW_FLAG_STUDIO_FILL;
	if (animPlaying) f |= VIEW_FLAG_ANIM_PLAY;
	return f;
}

function updateGutter() {
	const count = els.editor.value.split('\n').length;
	let html = '';
	for (let i = 1; i <= count; i++) {
		html += i === errorLine ? `<div class="err-line">${i}</div>` : `<div>${i}</div>`;
	}
	els.gutter.innerHTML = html;
	els.gutter.scrollTop = els.editor.scrollTop;
}

function setDirty(v) {
	dirty = v;
	els.dirtyDot.hidden = !v;
}

function setStatus(text, kind = '') {
	els.buildStatus.textContent = text;
	els.buildStatus.className = kind;
}

function showConsole(text, isWarn = false) {
	if (!text) {
		els.consoleOutput.hidden = true;
		els.consoleOutput.textContent = '';
		return;
	}
	els.consoleOutput.hidden = false;
	els.consoleOutput.className = isWarn ? 'console-output warn' : 'console-output';
	els.consoleOutput.textContent = text;
}

function showVfsFeedback(text, kind = '') {
	if (!text) {
		els.vfsFeedback.hidden = true;
		els.vfsFeedback.textContent = '';
		return;
	}
	els.vfsFeedback.hidden = false;
	els.vfsFeedback.className = kind ? `vfs-feedback ${kind}` : 'vfs-feedback';
	els.vfsFeedback.textContent = text;
}

function setActiveTab(tabName) {
	for (const btn of els.paneTabs) {
		const active = btn.dataset.tab === tabName;
		btn.classList.toggle('active', active);
		btn.setAttribute('aria-selected', String(active));
	}
	els.tabCode.hidden = tabName !== 'code';
	els.tabMaterials.hidden = tabName !== 'materials';
	els.tabAssets.hidden = tabName !== 'assets';
}

function parseErrorLine(msg) {
	const m = String(msg).match(/line\s+(\d+)/i) || String(msg).match(/:(\d+):\d+/);
	return m ? Number(m[1]) : -1;
}

function formatBytes(n) {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function updateStatsLine(info, elapsedMs) {
	if (!info) {
		els.statsLine.textContent = '';
		return;
	}
	const parts = [`${(elapsedMs / 1000).toFixed(2)}s`];
	if (info.bytes != null) parts.push(formatBytes(info.bytes));
	if (info.triangles != null) parts.push(`${info.triangles} tris`);
	if (info.materials != null) parts.push(`${info.materials} mats`);
	if (info.lights) parts.push(`${info.lights} lights`);
	if (info.colliders) parts.push(`${info.colliders} colliders`);
	if (info.animations) parts.push(`${info.animations} anims`);
	if (info.skins) parts.push(`${info.skins} skins`);
	els.statsLine.textContent = parts.join(' · ');
}

function openTexModal(title, url) {
	els.texModalTitle.textContent = title;
	els.texModalImg.src = url;
	els.texModal.hidden = false;
}

function closeTexModal() {
	els.texModal.hidden = true;
	els.texModalImg.src = '';
}

function refreshMaterialInspector(glbBytes) {
	for (const url of matBlobUrls) URL.revokeObjectURL(url);
	matBlobUrls = [];

	const parsed = parseGlbMaterials(glbBytes);
	lastMaterials = parsed.materials;
	matBlobUrls = parsed.blobUrls;
	els.matCountBadge.textContent = String(lastMaterials.length);

	els.materialsList.innerHTML = '';
	if (lastMaterials.length === 0) {
		els.materialsList.innerHTML = '<div class="empty-state">No materials found in the built GLB.</div>';
		return;
	}

	for (const mat of lastMaterials) {
		const card = document.createElement('div');
		card.className = 'mat-card';

		const top = document.createElement('div');
		top.className = 'mat-card-top';

		const titleRow = document.createElement('div');
		titleRow.className = 'mat-title-row';
		const swatch = document.createElement('span');
		swatch.className = 'mat-swatch';
		swatch.style.background = linearToHexColor(mat.baseColor);
		const nameEl = document.createElement('span');
		nameEl.className = 'mat-name';
		nameEl.textContent = mat.name;
		titleRow.append(swatch, nameEl);

		top.appendChild(titleRow);
		if (resolveMaterialNameInSource(mat.name, els.editor.value) != null) {
			const previewBtn = document.createElement('button');
			previewBtn.className = 'btn btn-sm';
			previewBtn.textContent = 'Shaderball';
			previewBtn.addEventListener('click', () => previewMaterialOnShaderball(mat.name, null));
			top.appendChild(previewBtn);
		}
		card.appendChild(top);

		const meta = document.createElement('div');
		meta.className = 'mat-meta';
		meta.textContent = `rough ${mat.roughness.toFixed(2)} · metal ${mat.metallic.toFixed(2)} · ${mat.textures.length} maps`;
		if (mat.badges.length > 0) {
			for (const b of mat.badges) {
				const tag = document.createElement('span');
				tag.className = 'mat-badge';
				tag.textContent = b;
				meta.appendChild(tag);
			}
		}
		card.appendChild(meta);

		if (mat.textures.length > 0) {
			const thumbs = document.createElement('div');
			thumbs.className = 'mat-thumbs';
			for (const t of mat.textures) {
				const btn = document.createElement('button');
				btn.className = 'tex-thumb';
				btn.type = 'button';
				btn.title = t.tooltip || `${mat.name} — ${t.slot} (${formatBytes(t.bytes)})`;
				const img = document.createElement('img');
				img.src = t.url;
				img.alt = `${mat.name} ${t.slot}`;
				const lbl = document.createElement('span');
				lbl.textContent = t.slot;
				img.addEventListener('load', () => {
					lbl.textContent = `${t.slot} (${img.naturalWidth}px)`;
				});
				btn.append(img, lbl);
				btn.addEventListener('click', () => openTexModal(`${mat.name} — ${t.slot} (${formatBytes(t.bytes)})`, t.url));
				thumbs.appendChild(btn);
			}
			card.appendChild(thumbs);
		}

		els.materialsList.appendChild(card);
	}
}

function renderAssetsList() {
	const items = vfs.list();
	els.assetCountBadge.textContent = String(items.length);
	els.assetsList.innerHTML = '';

	if (items.length === 0) {
		els.assetsList.innerHTML = '<div class="empty-state">No external assets loaded. External bytes are also accessible via <code>window.kilnVfs</code>.</div>';
		return;
	}

	for (const item of items) {
		const row = document.createElement('div');
		row.className = 'asset-row';

		const info = document.createElement('div');
		info.className = 'asset-info';
		const badge = document.createElement('span');
		badge.className = `fmt-badge ${item.format}`;
		badge.textContent = item.format;
		const pathEl = document.createElement('span');
		pathEl.className = 'asset-path';
		pathEl.textContent = item.path;
		pathEl.title = item.path;
		const sizeEl = document.createElement('span');
		sizeEl.className = 'asset-size';
		sizeEl.textContent = formatBytes(item.size);
		info.append(badge, pathEl, sizeEl);

		const actions = document.createElement('div');
		actions.className = 'asset-actions';

		if (item.format !== 'KILN' && item.format !== 'BIN') {
			const prevBtn = document.createElement('button');
			prevBtn.className = 'btn btn-sm';
			prevBtn.textContent = 'Preview';
			prevBtn.addEventListener('click', () => previewMaterialOnShaderball(item.path, item.path));
			actions.appendChild(prevBtn);

			const copyBtn = document.createElement('button');
			copyBtn.className = 'btn btn-sm';
			copyBtn.textContent = 'Copy load_mat';
			copyBtn.addEventListener('click', async () => {
				const snippet = `material m = load_mat("${item.path}", tileable=true, uv_scale=(2.0, 2.0))`;
				try {
					await navigator.clipboard.writeText(snippet);
					showVfsFeedback(`Copied: ${snippet}`, 'ok');
				} catch {
					showVfsFeedback(snippet, 'ok');
				}
			});
			actions.appendChild(copyBtn);
		}

		const rmBtn = document.createElement('button');
		rmBtn.className = 'btn btn-sm';
		rmBtn.textContent = 'Remove';
		rmBtn.addEventListener('click', async () => {
			await vfs.remove(item.path);
			showVfsFeedback(`Removed ${item.path}`, '');
		});
		actions.appendChild(rmBtn);

		row.append(info, actions);
		els.assetsList.appendChild(row);
	}
}

function computeKilnFlags() {
	const bake = els.optBake.checked;
	let kilnFlags = 0;
	if (bake) {
		kilnFlags |= KILN_FLAG_BAKE;
		if (els.optFastBake?.checked) kilnFlags |= KILN_FLAG_FAST_BAKE | KILN_FLAG_SKIP_FLAT;
		if (els.optAtlas?.checked) kilnFlags |= KILN_FLAG_SINGLE_ATLAS;
	}
	if (els.optQuantize.checked) kilnFlags |= KILN_FLAG_QUANTIZE;
	return kilnFlags;
}

async function previewMaterialOnShaderball(label, vfsPath) {
	if (building) return;
	const src = buildMaterialPreviewSource(label, els.editor.value, vfsPath);
	building = true;
	els.btnRebuild.disabled = true;
	els.buildSpinner.hidden = false;
	setStatus(`Previewing ${label}…`, 'busy');

	const res = await callWorker({
		type: 'build_glb',
		source: src,
		bakeRes: Number(els.optBakeRes.value),
		flags: computeKilnFlags() & ~KILN_FLAG_SINGLE_ATLAS,
	});

	building = false;
	els.btnRebuild.disabled = false;
	els.buildSpinner.hidden = true;

	if (!res.ok) {
		setStatus('Material preview failed', 'err');
		showConsole(res.error, false);
		return;
	}

	inMaterialPreview = true;
	els.previewBanner.hidden = false;
	els.previewBannerText.textContent = `Viewing Material Preview: ${label}`;
	setStatus(`Previewing ${label}`, 'ok');
	if (viewerReady) {
		loadGlbIntoViewer(res.bytes);
	} else if (useFallback) {
		await renderFallbackPreview(src, Number(els.optBakeRes.value), computeKilnFlags());
	}
}

function exitMaterialPreview() {
	if (!inMaterialPreview) return;
	inMaterialPreview = false;
	els.previewBanner.hidden = true;
	if (lastGlb && viewerReady) {
		loadGlbIntoViewer(lastGlb);
		setStatus('Restored scene', 'ok');
	} else {
		rebuild();
	}
}

function syncCanvasSize() {
	const rect = els.gpuCanvas.parentElement.getBoundingClientRect();
	const dpr = Math.min(window.devicePixelRatio || 1, isSoftwareGpu ? 1 : 2);
	const w = Math.max(1, Math.floor(rect.width * dpr));
	const h = Math.max(1, Math.floor(rect.height * dpr));
	if (els.gpuCanvas.width !== w || els.gpuCanvas.height !== h) {
		els.gpuCanvas.width = w;
		els.gpuCanvas.height = h;
		if (viewerReady) viewer.viewer_resize(w, h);
		requestRender();
	}
}

async function initWebGPU() {
	if (!navigator.gpu) return false;
	const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
	if (!adapter) return false;
	const adapterInfo = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo().catch(() => null) : null);
	const adapterDesc = [adapterInfo?.vendor, adapterInfo?.architecture, adapterInfo?.device, adapterInfo?.description]
		.filter(Boolean).join(' ').toLowerCase();
	isSoftwareGpu = Boolean(
		adapter.isFallbackAdapter ||
		adapterInfo?.isFallbackAdapter ||
		/swiftshader|llvmpipe|softpipe|lavapipe|software|warp|basic render/.test(adapterDesc)
	);
	if (isSoftwareGpu) {
		console.info('[kiln-playground] Software WebGPU adapter detected; capping canvas DPR to 1 and rendering on demand.');
	}
	const device = await adapter.requestDevice();
	device.addEventListener('uncapturederror', (e) => {
		const msg = e.error?.message ?? String(e.error);
		console.error('WebGPU uncaptured error:', msg);
		showConsole(`WebGPU error: ${msg}`, false);
	});
	const queue = device.queue;
	const context = els.gpuCanvas.getContext('webgpu');
	const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
	const formatInt = FORMAT_MAP[canvasFormat] ?? 27;

	syncCanvasSize();

	const bridge = createBridge();
	bridge.setPreInitialized(adapter, device, queue, context, canvasFormat);

	const response = await fetch('./viewer.wasm');
	if (!response.ok) throw new Error(`Failed to load viewer.wasm (HTTP ${response.status})`);
	const { instance } = await WebAssembly.instantiateStreaming(response, { env: bridge.env });
	bridge.setMemory(instance.exports.memory);
	if (instance.exports._initialize) instance.exports._initialize();

	viewer = instance.exports;
	viewer.viewer_init(els.gpuCanvas.width, els.gpuCanvas.height, formatInt);
	viewer.viewer_set_flags(computeViewerFlags());
	viewer.viewer_set_shading_mode(Number(els.shadingSelect.value));
	viewerReady = true;
	return true;
}

function captureCanvasNow() {
	const canvas = viewerReady ? els.gpuCanvas : els.fallbackCanvas;
	const dataUrl = canvas.toDataURL('image/png');
	const prefix = 'data:image/png;base64,';
	return {
		pngBase64: dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl,
		width: canvas.width,
		height: canvas.height,
		mode: viewerReady ? 'webgpu' : 'cpu-fallback',
	};
}

function isContinuousRenderNeeded() {
	if (!viewerReady || document.hidden) return false;
	return physPlaying || (animPlaying && sceneHasAnims);
}

function requestRender() {
	needsRender = true;
	if (!viewerReady || document.hidden) return;
	if (rafId === 0) {
		lastFrameTime = performance.now();
		rafId = requestAnimationFrame(renderTick);
	}
}

function renderTick(now) {
	rafId = 0;
	if (!viewerReady || document.hidden) return;

	const continuous = isContinuousRenderNeeded();
	if (!needsRender && !continuous && pendingScreenshots.length === 0) {
		return;
	}

	const dt = continuous ? Math.min((now - lastFrameTime) / 1000, 0.05) : 0;
	lastFrameTime = now;
	needsRender = false;

	viewer.viewer_render_frame(dt);

	while (pendingScreenshots.length > 0) {
		const resolve = pendingScreenshots.shift();
		try {
			resolve(captureCanvasNow());
		} catch (err) {
			resolve({ error: err?.message ?? String(err) });
		}
	}

	if (needsRender || isContinuousRenderNeeded() || pendingScreenshots.length > 0) {
		rafId = requestAnimationFrame(renderTick);
	}
}

function requestScreenshot() {
	if (!viewerReady) return Promise.resolve(captureCanvasNow());
	if (document.hidden) {
		try {
			viewer.viewer_render_frame(0);
			return Promise.resolve(captureCanvasNow());
		} catch (err) {
			return Promise.reject(err);
		}
	}
	return new Promise((resolve, reject) => {
		pendingScreenshots.push((res) => {
			if (res?.error) reject(new Error(res.error));
			else resolve(res);
		});
		requestRender();
	});
}

function loadGlbIntoViewer(bytes) {
	if (!viewerReady || !bytes || bytes.length === 0) return;
	const ptr = viewer.viewer_alloc(bytes.length);
	try {
		new Uint8Array(viewer.memory.buffer, ptr, bytes.length).set(bytes);
		const rc = viewer.viewer_load_glb(ptr, bytes.length);
		if (rc !== 0) {
			showConsole(`Viewer failed to load GLB (code ${rc})`, false);
		}
	} finally {
		if (ptr) viewer.viewer_free(ptr);
	}
	if (viewer.viewer_get_stats) {
		const statsPtr = viewer.viewer_alloc(32);
		try {
			viewer.viewer_get_stats(statsPtr);
			const stats = new Uint32Array(viewer.memory.buffer, statsPtr, 8);
			sceneHasAnims = stats[5] > 0;
		} finally {
			if (statsPtr) viewer.viewer_free(statsPtr);
		}
	} else {
		sceneHasAnims = false;
	}
	physPlaying = false;
	els.btnPhysPlay.textContent = 'Physics: Play';
	els.btnPhysPlay.classList.remove('active');
	requestRender();
}

function getCameraState() {
	if (!viewerReady || !viewer.viewer_get_camera) return null;
	const ptr = viewer.viewer_alloc(24);
	try {
		viewer.viewer_get_camera(ptr);
		const f = new Float32Array(viewer.memory.buffer, ptr, 6);
		return {
			yaw: f[0],
			pitch: f[1],
			distance: f[2],
			target: [f[3], f[4], f[5]],
		};
	} finally {
		viewer.viewer_free(ptr);
	}
}

async function renderFallbackPreview(source, bakeRes, kilnFlags) {
	const rect = els.fallbackCanvas.parentElement.getBoundingClientRect();
	const w = Math.max(128, Math.min(512, Math.floor(rect.width)));
	const h = Math.max(128, Math.min(512, Math.floor(rect.height)));
	const res = await callWorker({
		type: 'preview_rgba',
		source,
		width: w,
		height: h,
		viewOrd: 1,
		channelOrd: 0,
		bakeRes,
		flags: kilnFlags,
	});
	if (!res.ok) return;
	const rw = res.info.width ?? w;
	const rh = res.info.height ?? h;
	els.fallbackCanvas.width = rw;
	els.fallbackCanvas.height = rh;
	const ctx = els.fallbackCanvas.getContext('2d');
	const imgData = new ImageData(new Uint8ClampedArray(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength), rw, rh);
	ctx.putImageData(imgData, 0, 0);
}

async function rebuild() {
	if (building) return { ok: false, error: 'Build already in progress' };
	building = true;
	inMaterialPreview = false;
	els.previewBanner.hidden = true;
	errorLine = -1;
	updateGutter();
	els.btnRebuild.disabled = true;
	els.buildSpinner.hidden = false;
	els.rebuildLabel.textContent = 'Building…';
	setStatus('Compiling Kiln script…', 'busy');
	showConsole('');

	const source = els.editor.value;
	const bake = els.optBake.checked;
	const bakeRes = Number(els.optBakeRes.value);
	const kilnFlags = computeKilnFlags();

	const res = await callWorker({
		type: 'build_glb',
		source,
		bakeRes: bake ? bakeRes : 0,
		flags: kilnFlags,
	});

	building = false;
	els.btnRebuild.disabled = false;
	els.buildSpinner.hidden = true;
	els.rebuildLabel.textContent = 'Rebuild GLB';
	els.loadingOverlay.hidden = true;

	if (!res.ok) {
		errorLine = parseErrorLine(res.error);
		updateGutter();
		setStatus(`Build failed (${(res.elapsedMs / 1000).toFixed(2)}s)`, 'err');
		showConsole(res.error, false);
		return { ok: false, error: res.error, elapsedMs: res.elapsedMs };
	}

	lastGlb = res.bytes;
	lastInfo = res.info;
	setDirty(false);
	els.btnDownload.disabled = false;
	setStatus('Built successfully', 'ok');
	updateStatsLine(res.info, res.elapsedMs);
	refreshMaterialInspector(res.bytes);

	if (res.info?.warnings?.length > 0) {
		showConsole(res.info.warnings.join('\n'), true);
	}

	if (viewerReady) {
		loadGlbIntoViewer(res.bytes);
	} else if (useFallback) {
		await renderFallbackPreview(source, bake ? bakeRes : 0, kilnFlags);
	}

	return { ok: true, info: res.info, elapsedMs: res.elapsedMs };
}

function applyBuildOverrides(params = {}) {
	if (typeof params.bake === 'boolean') els.optBake.checked = params.bake;
	if (params.bake_res != null) els.optBakeRes.value = String(params.bake_res);
	if (typeof params.fast_bake === 'boolean') els.optFastBake.checked = params.fast_bake;
	if (typeof params.atlas === 'boolean') els.optAtlas.checked = params.atlas;
	if (typeof params.quantize === 'boolean') els.optQuantize.checked = params.quantize;
}

function base64ToBytes(b64) {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

const SESSION_TOKEN_KEY = 'kiln_mcp_session_token';
let hostedRelayMode = false;
let hostedToken = '';

function generateSessionToken() {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	let bin = '';
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getOrCreateSessionToken() {
	try {
		const existing = sessionStorage.getItem(SESSION_TOKEN_KEY);
		if (existing && /^[A-Za-z0-9_-]{12,64}$/.test(existing)) return existing;
	} catch {
		// ignore storage restrictions
	}
	const tok = generateSessionToken();
	try {
		sessionStorage.setItem(SESSION_TOKEN_KEY, tok);
	} catch {
		// ignore storage restrictions
	}
	return tok;
}

function rotateSessionToken() {
	const tok = generateSessionToken();
	try {
		sessionStorage.setItem(SESSION_TOKEN_KEY, tok);
	} catch {
		// ignore storage restrictions
	}
	return tok;
}

function buildHostedUrls(token) {
	const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
	return {
		wsUrl: `${wsProto}//${location.host}/ws/${token}`,
		mcpUrl: `${location.origin}/mcp/${token}`,
	};
}

function connectHostedSession(token) {
	hostedToken = token;
	const { wsUrl, mcpUrl } = buildHostedUrls(token);
	els.mcpAgentUrl.value = mcpUrl;
	mcpClient.connect(wsUrl, { autoReconnect: true });
}

async function copyTextWithFeedback(btn, text, copiedLabel = 'Copied!') {
	const prev = btn.textContent;
	try {
		await navigator.clipboard.writeText(text);
		btn.textContent = copiedLabel;
	} catch {
		els.mcpAgentUrl.focus();
		els.mcpAgentUrl.select();
		btn.textContent = 'Select & Copy';
	}
	setTimeout(() => {
		btn.textContent = prev;
	}, 1500);
}

const mcpClient = new McpClient({
	onStatus: ({ state, error }) => {
		els.mcpDot.className = `mcp-dot ${state}`;
		els.mcpLabel.textContent = state === 'connected' ? 'MCP: Live' : (state === 'connecting' ? 'MCP: …' : 'MCP: Off');
		els.btnMcpConnect.textContent = state === 'connected' ? 'Disconnect' : 'Connect';
		els.btnMcpHostedToggle.textContent = (state === 'connected' || state === 'connecting') ? 'Disconnect' : 'Reconnect';
		els.mcpStatusText.className = `popover-status ${state === 'connected' ? 'ok' : (state === 'error' ? 'err' : '')}`;
		els.mcpStatusText.textContent = state === 'connected'
			? 'Connected to MCP bridge'
			: (state === 'connecting' ? (error || 'Connecting…') : (error || 'Disconnected'));
		els.mcpHostedStatus.className = `popover-status ${state === 'connected' ? 'ok' : (state === 'error' ? 'err' : '')}`;
		els.mcpHostedStatus.textContent = state === 'connected'
			? 'Live — waiting for AI agent calls'
			: (state === 'connecting' ? (error || 'Connecting…') : (error || 'Disconnected'));
	},
	onCall: ({ method, ok, error }) => {
		const stamp = new Date().toLocaleTimeString([], { hour12: false });
		els.mcpActivity.hidden = false;
		els.mcpActivity.className = `popover-activity${ok ? '' : ' err'}`;
		els.mcpActivity.textContent = ok
			? `Last tool: ${method} · ${stamp}`
			: `Last tool: ${method} failed (${error}) · ${stamp}`;
	},
	handlers: {
		get_code: async () => ({
			code: els.editor.value,
			preset: els.presetSelect.value,
			dirty,
			bake: els.optBake.checked,
			bake_res: Number(els.optBakeRes.value),
			fast_bake: els.optFastBake.checked,
			atlas: els.optAtlas.checked,
			quantize: els.optQuantize.checked,
		}),
		set_code: async (params) => {
			if (typeof params.code !== 'string') throw new Error('code must be a string');
			els.editor.value = params.code;
			setDirty(true);
			updateGutter();
			applyBuildOverrides(params);
			if (params.rebuild === false) {
				return { ok: true, rebuilt: false };
			}
			const r = await rebuild();
			return { ...r, rebuilt: true };
		},
		rebuild: async (params) => {
			applyBuildOverrides(params);
			return rebuild();
		},
		get_scene_info: async () => ({
			stats: lastInfo,
			materials: lastMaterials.map(({ index, name, metallic, roughness, clearcoat, transmission, ior, badges, textures }) => ({
				index, name, metallic, roughness, clearcoat, transmission, ior, badges,
				textures: textures.map((t) => t.slot),
			})),
			assets: vfs.list(),
			camera: getCameraState(),
			flags: { ...flagState, anim_play: animPlaying, physics_playing: physPlaying },
			shading_mode: Number(els.shadingSelect.value),
			in_material_preview: inMaterialPreview,
		}),
		put_asset: async (params) => {
			const target = normalizeVfsPath(params.path);
			if (!target) throw new Error('path is required');
			const bytes = base64ToBytes(params.base64 || '');
			const entry = await vfs.put(target, bytes, { source: 'mcp' });
			return { path: entry.path, format: entry.format, size: entry.size };
		},
		remove_asset: async (params) => ({
			removed: await vfs.remove(params.path),
			path: normalizeVfsPath(params.path),
		}),
		set_view: async (params) => {
			if (params.reset_camera && viewerReady) {
				viewer.viewer_reset_camera();
			}
			if (viewerReady && (params.yaw != null || params.pitch != null || params.distance != null || Array.isArray(params.target))) {
				const cur = getCameraState() ?? { yaw: 0.62, pitch: 0.38, distance: 3.2, target: [0, 0.5, 0] };
				const t = Array.isArray(params.target) && params.target.length === 3 ? params.target : cur.target;
				viewer.viewer_set_camera(
					params.yaw ?? cur.yaw,
					params.pitch ?? cur.pitch,
					params.distance ?? cur.distance,
					t[0], t[1], t[2]
				);
			}
			if (params.shading_mode != null) {
				els.shadingSelect.value = String(params.shading_mode);
				if (viewerReady) viewer.viewer_set_shading_mode(Number(params.shading_mode));
			}
			for (const key of ['grid', 'colliders', 'lights', 'wireframe', 'studio']) {
				if (typeof params[key] === 'boolean') {
					flagState[key] = params[key];
					const chip = els.chips.find((c) => c.dataset.flag === key);
					if (chip) chip.classList.toggle('active', params[key]);
				}
			}
			if (typeof params.anim_play === 'boolean') {
				animPlaying = params.anim_play;
				els.btnAnimPlay.textContent = animPlaying ? 'Anim: On' : 'Anim: Off';
				els.btnAnimPlay.classList.toggle('active', animPlaying);
			}
			if (viewerReady) viewer.viewer_set_flags(computeViewerFlags());
			if (params.physics && viewerReady) {
				if (params.physics === 'play') {
					physPlaying = true;
					viewer.viewer_set_physics_playing(1);
					els.btnPhysPlay.textContent = 'Physics: Pause';
					els.btnPhysPlay.classList.add('active');
				} else if (params.physics === 'pause') {
					physPlaying = false;
					viewer.viewer_set_physics_playing(0);
					els.btnPhysPlay.textContent = 'Physics: Play';
					els.btnPhysPlay.classList.remove('active');
				} else if (params.physics === 'drop_test') {
					viewer.viewer_physics_drop_test();
					physPlaying = true;
					els.btnPhysPlay.textContent = 'Physics: Pause';
					els.btnPhysPlay.classList.add('active');
				} else if (params.physics === 'reset') {
					viewer.viewer_physics_reset();
					physPlaying = false;
					els.btnPhysPlay.textContent = 'Physics: Play';
					els.btnPhysPlay.classList.remove('active');
				}
			}
			requestRender();
			return { ok: true, camera: getCameraState() };
		},
		capture_screenshot: async () => requestScreenshot(),
	},
});

function wireEvents() {
	// Tabs
	for (const btn of els.paneTabs) {
		btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
	}

	// Texture modal
	els.btnTexModalClose.addEventListener('click', closeTexModal);
	els.texModalBackdrop.addEventListener('click', closeTexModal);

	// Exit shaderball preview
	els.btnExitPreview.addEventListener('click', exitMaterialPreview);

	// Assets / VFS
	els.btnLoadSamples.addEventListener('click', async () => {
		try {
			showVfsFeedback('Loading sample KTX2 textures…', '');
			const loaded = await vfs.ensureSamplePack();
			showVfsFeedback(`Loaded ${loaded.length} sample KTX2 files into browser VFS.`, 'ok');
		} catch (err) {
			showVfsFeedback(err?.message ?? String(err), 'err');
		}
	});
	els.btnClearAssets.addEventListener('click', async () => {
		await vfs.clear();
		showVfsFeedback('Cleared all VFS assets.', '');
	});
	els.vfsFileInput.addEventListener('change', async () => {
		if (!els.vfsFileInput.files?.length) return;
		try {
			const added = await vfs.loadFromFiles(els.vfsFileInput.files);
			showVfsFeedback(`Added ${added.length} file(s) to VFS.`, 'ok');
		} catch (err) {
			showVfsFeedback(err?.message ?? String(err), 'err');
		}
		els.vfsFileInput.value = '';
	});
	els.vfsDropzone.addEventListener('dragover', (e) => {
		e.preventDefault();
		els.vfsDropzone.classList.add('dragover');
	});
	els.vfsDropzone.addEventListener('dragleave', () => {
		els.vfsDropzone.classList.remove('dragover');
	});
	els.vfsDropzone.addEventListener('drop', async (e) => {
		e.preventDefault();
		els.vfsDropzone.classList.remove('dragover');
		if (!e.dataTransfer?.files?.length) return;
		try {
			const added = await vfs.loadFromFiles(e.dataTransfer.files);
			showVfsFeedback(`Loaded ${added.length} dropped file(s).`, 'ok');
		} catch (err) {
			showVfsFeedback(err?.message ?? String(err), 'err');
		}
	});
	els.btnVfsFetch.addEventListener('click', async () => {
		const url = els.vfsUrlInput.value.trim();
		const target = els.vfsPathInput.value.trim();
		if (!url) {
			showVfsFeedback('Enter an image or .ktx2 URL first.', 'err');
			return;
		}
		try {
			showVfsFeedback(`Fetching ${url}…`, '');
			const entry = await vfs.loadFromUrl(url, target);
			showVfsFeedback(`Loaded ${entry.path} (${entry.format}, ${formatBytes(entry.size)}).`, 'ok');
		} catch (err) {
			showVfsFeedback(`${err?.message ?? err} (ensure the URL allows CORS)`, 'err');
		}
	});

	// MCP popover
	els.btnMcpToggle.addEventListener('click', (e) => {
		e.stopPropagation();
		els.mcpPopover.hidden = !els.mcpPopover.hidden;
	});
	els.mcpPopover.addEventListener('click', (e) => e.stopPropagation());
	window.addEventListener('click', () => {
		els.mcpPopover.hidden = true;
	});
	els.btnMcpConnect.addEventListener('click', () => {
		if (mcpClient.state === 'connected' || mcpClient.state === 'connecting') {
			mcpClient.disconnect();
		} else {
			mcpClient.connect(els.mcpUrl.value);
		}
	});
	els.btnMcpCopy.addEventListener('click', () => {
		copyTextWithFeedback(els.btnMcpCopy, els.mcpAgentUrl.value);
	});
	els.btnMcpCopyJson.addEventListener('click', () => {
		copyTextWithFeedback(els.btnMcpCopyJson, JSON.stringify({ url: els.mcpAgentUrl.value }));
	});
	els.btnMcpRotate.addEventListener('click', () => {
		connectHostedSession(rotateSessionToken());
	});
	els.btnMcpHostedToggle.addEventListener('click', () => {
		if (mcpClient.state === 'connected' || mcpClient.state === 'connecting') {
			mcpClient.disconnect();
		} else if (hostedRelayMode) {
			connectHostedSession(hostedToken || getOrCreateSessionToken());
		}
	});

	// Populate presets
	for (const p of PRESETS) {
		const opt = document.createElement('option');
		opt.value = p.id;
		opt.textContent = p.name;
		els.presetSelect.appendChild(opt);
	}
	els.editor.value = PRESETS[0].source;
	updateGutter();

	els.presetSelect.addEventListener('change', async () => {
		const preset = PRESETS.find((p) => p.id === els.presetSelect.value);
		if (!preset) return;
		if (preset.requiresSamples) {
			try {
				await vfs.ensureSamplePack();
			} catch (err) {
				showConsole(`Failed to load sample KTX2 pack: ${err?.message ?? err}`, false);
			}
		}
		els.editor.value = preset.source;
		errorLine = -1;
		updateGutter();
		setDirty(false);
		rebuild();
	});

	els.editor.addEventListener('input', () => {
		setDirty(true);
		updateGutter();
	});
	els.editor.addEventListener('scroll', () => {
		els.gutter.scrollTop = els.editor.scrollTop;
	});
	els.editor.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			rebuild();
			return;
		}
		if (e.key === 'Tab') {
			e.preventDefault();
			const start = els.editor.selectionStart;
			const end = els.editor.selectionEnd;
			const val = els.editor.value;
			if (!e.shiftKey) {
				els.editor.value = val.slice(0, start) + '  ' + val.slice(end);
				els.editor.selectionStart = els.editor.selectionEnd = start + 2;
			} else if (val.slice(Math.max(0, start - 2), start) === '  ') {
				els.editor.value = val.slice(0, start - 2) + val.slice(end);
				els.editor.selectionStart = els.editor.selectionEnd = start - 2;
			}
			setDirty(true);
			updateGutter();
		}
	});

	for (const ctrl of [els.optBake, els.optBakeRes, els.optFastBake, els.optAtlas, els.optQuantize]) {
		ctrl.addEventListener('change', () => setDirty(true));
	}
	els.btnRebuild.addEventListener('click', rebuild);
	els.btnDownload.addEventListener('click', () => {
		if (!lastGlb) return;
		const blob = new Blob([lastGlb], { type: 'model/gltf-binary' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${els.presetSelect.value || 'model'}.glb`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	});

	els.shadingSelect.addEventListener('change', () => {
		if (viewerReady) viewer.viewer_set_shading_mode(Number(els.shadingSelect.value));
		requestRender();
	});

	for (const chip of els.chips) {
		chip.addEventListener('click', () => {
			const key = chip.dataset.flag;
			flagState[key] = !flagState[key];
			chip.classList.toggle('active', flagState[key]);
			if (viewerReady) viewer.viewer_set_flags(computeViewerFlags());
			requestRender();
		});
	}

	els.btnPhysPlay.addEventListener('click', () => {
		if (!viewerReady) return;
		physPlaying = !physPlaying;
		viewer.viewer_set_physics_playing(physPlaying ? 1 : 0);
		els.btnPhysPlay.textContent = physPlaying ? 'Physics: Pause' : 'Physics: Play';
		els.btnPhysPlay.classList.toggle('active', physPlaying);
		requestRender();
	});
	els.btnPhysDrop.addEventListener('click', () => {
		if (!viewerReady) return;
		viewer.viewer_physics_drop_test();
		physPlaying = true;
		els.btnPhysPlay.textContent = 'Physics: Pause';
		els.btnPhysPlay.classList.add('active');
		requestRender();
	});
	els.btnPhysReset.addEventListener('click', () => {
		if (!viewerReady) return;
		viewer.viewer_physics_reset();
		physPlaying = false;
		els.btnPhysPlay.textContent = 'Physics: Play';
		els.btnPhysPlay.classList.remove('active');
		requestRender();
	});
	els.btnAnimPlay.addEventListener('click', () => {
		animPlaying = !animPlaying;
		els.btnAnimPlay.textContent = animPlaying ? 'Anim: On' : 'Anim: Off';
		els.btnAnimPlay.classList.toggle('active', animPlaying);
		if (viewerReady) viewer.viewer_set_flags(computeViewerFlags());
		requestRender();
	});
	els.btnResetCam.addEventListener('click', () => {
		if (viewerReady) viewer.viewer_reset_camera();
		requestRender();
	});

	window.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !els.texModal.hidden) {
			closeTexModal();
			return;
		}
		if (e.target === els.editor || e.target.tagName === 'INPUT') return;
		if (e.key === 'r' || e.key === 'R') {
			if (viewerReady) viewer.viewer_reset_camera();
			requestRender();
		}
	});

	// Camera pointer controls
	let dragging = false;
	let panMode = false;
	let lastX = 0;
	let lastY = 0;

	els.gpuCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
	els.gpuCanvas.addEventListener('pointerdown', (e) => {
		dragging = true;
		panMode = e.button === 2 || e.shiftKey;
		lastX = e.clientX;
		lastY = e.clientY;
		els.gpuCanvas.setPointerCapture(e.pointerId);
	});
	els.gpuCanvas.addEventListener('pointermove', (e) => {
		if (!dragging || !viewerReady) return;
		const dx = e.clientX - lastX;
		const dy = e.clientY - lastY;
		lastX = e.clientX;
		lastY = e.clientY;
		if (panMode || e.shiftKey) {
			viewer.viewer_pan(dx, dy);
		} else {
			viewer.viewer_orbit(dx, dy);
		}
		requestRender();
	});
	const endDrag = (e) => {
		dragging = false;
		if (els.gpuCanvas.hasPointerCapture?.(e.pointerId)) {
			els.gpuCanvas.releasePointerCapture(e.pointerId);
		}
	};
	els.gpuCanvas.addEventListener('pointerup', endDrag);
	els.gpuCanvas.addEventListener('pointercancel', endDrag);
	els.gpuCanvas.addEventListener('wheel', (e) => {
		e.preventDefault();
		if (viewerReady) viewer.viewer_zoom(e.deltaY);
		requestRender();
	}, { passive: false });
	els.gpuCanvas.addEventListener('dblclick', () => {
		if (viewerReady) viewer.viewer_reset_camera();
		requestRender();
	});

	// Resizable splitter
	let splitting = false;
	els.splitter.addEventListener('pointerdown', (e) => {
		splitting = true;
		els.splitter.classList.add('dragging');
		els.splitter.setPointerCapture(e.pointerId);
	});
	els.splitter.addEventListener('pointermove', (e) => {
		if (!splitting) return;
		const rect = els.splitRoot.getBoundingClientRect();
		const pct = Math.max(22, Math.min(75, ((e.clientX - rect.left) / rect.width) * 100));
		els.editorPane.style.width = `${pct}%`;
		syncCanvasSize();
	});
	els.splitter.addEventListener('pointerup', (e) => {
		splitting = false;
		els.splitter.classList.remove('dragging');
		if (els.splitter.hasPointerCapture?.(e.pointerId)) {
			els.splitter.releasePointerCapture(e.pointerId);
		}
	});

	new ResizeObserver(syncCanvasSize).observe(els.gpuCanvas.parentElement);
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden && viewerReady) requestRender();
	});
}

async function boot() {
	wireEvents();
	await vfs.init();

	try {
		const ok = await initWebGPU();
		if (!ok) {
			useFallback = true;
			els.gpuCanvas.hidden = true;
			els.fallbackCanvas.hidden = false;
			els.fallbackBanner.hidden = false;
		} else {
			requestRender();
		}
	} catch (err) {
		useFallback = true;
		els.gpuCanvas.hidden = true;
		els.fallbackCanvas.hidden = false;
		els.fallbackBanner.hidden = false;
		els.fallbackBanner.textContent = `WebGPU unavailable (${err?.message ?? err}) — showing Kiln CPU preview. Editing and .glb export still work.`;
		showConsole(`WebGPU init failed: ${err?.message ?? err}`, true);
	}

	if (PRESETS[0]?.requiresSamples) {
		els.loadingText.textContent = 'Loading sample KTX2 trim sheets…';
		try {
			await vfs.ensureSamplePack();
		} catch (err) {
			showConsole(`Failed to load sample KTX2 pack: ${err?.message ?? err}`, false);
		}
	}

	els.loadingText.textContent = 'Building initial scene…';
	await rebuild();

	// Optional auto-connect for local MCP bridge sessions (?mcp=ws://127.0.0.1:8080/ws)
	const params = new URLSearchParams(location.search);
	const mcpAuto = params.get('mcp');
	if (mcpAuto) {
		els.mcpLocalDetails.open = true;
		els.mcpUrl.value = mcpAuto;
		mcpClient.connect(mcpAuto);
	} else {
		// Detect hosted multi-session Go relay; auto-connect with a per-tab token URL if available.
		const ac = new AbortController();
		const timer = setTimeout(() => ac.abort(), 2000);
		try {
			const res = await fetch('./health', { cache: 'no-store', signal: ac.signal });
			if (res.ok) {
				const data = await res.json();
				if (data?.ok === true && data?.relay === true) {
					hostedRelayMode = true;
					els.mcpHostedSection.hidden = false;
					els.mcpLocalDetails.open = false;
					connectHostedSession(getOrCreateSessionToken());
				} else {
					els.mcpLocalDetails.open = true;
				}
			} else {
				els.mcpLocalDetails.open = true;
			}
		} catch {
			els.mcpLocalDetails.open = true;
		} finally {
			clearTimeout(timer);
		}
	}
}

boot();
