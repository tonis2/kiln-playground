import { createBridge } from './webgpu.js';
import { PRESETS } from './presets.js';

// Kiln WASM flags (kiln/src/wasm/api.c3)
const KILN_FLAG_BAKE = 1 << 0;
const KILN_FLAG_SKIP_FLAT = 1 << 1;
const KILN_FLAG_QUANTIZE = 1 << 3;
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
	presetSelect: document.getElementById('preset-select'),
	optBake: document.getElementById('opt-bake'),
	optBakeRes: document.getElementById('opt-bake-res'),
	optFastBake: document.getElementById('opt-fast-bake'),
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

function callWorker(payload) {
	const id = reqSeq++;
	return new Promise((resolve) => {
		pending.set(id, { resolve });
		worker.postMessage({ ...payload, id });
	});
}

let viewer = null;
let viewerReady = false;
let useFallback = false;
let lastGlb = null;
let lastInfo = null;
let dirty = false;
let building = false;
let physPlaying = false;
let animPlaying = true;
let errorLine = -1;
let lastFrameTime = performance.now();

const flagState = {
	grid: true,
	colliders: true,
	lights: true,
	wireframe: false,
	studio: true,
};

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

function syncCanvasSize() {
	const rect = els.gpuCanvas.parentElement.getBoundingClientRect();
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = Math.max(1, Math.floor(rect.width * dpr));
	const h = Math.max(1, Math.floor(rect.height * dpr));
	if (els.gpuCanvas.width !== w || els.gpuCanvas.height !== h) {
		els.gpuCanvas.width = w;
		els.gpuCanvas.height = h;
		if (viewerReady) viewer.viewer_resize(w, h);
	}
}

async function initWebGPU() {
	if (!navigator.gpu) return false;
	const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
	if (!adapter) return false;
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

function startRenderLoop() {
	const tick = (now) => {
		const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
		lastFrameTime = now;
		if (viewerReady) {
			viewer.viewer_render_frame(dt);
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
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
	physPlaying = false;
	els.btnPhysPlay.textContent = 'Physics: Play';
	els.btnPhysPlay.classList.remove('active');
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
	if (building) return;
	building = true;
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
	let kilnFlags = 0;
	if (bake) {
		kilnFlags |= KILN_FLAG_BAKE;
		if (els.optFastBake?.checked) kilnFlags |= KILN_FLAG_FAST_BAKE | KILN_FLAG_SKIP_FLAT;
	}
	if (els.optQuantize.checked) kilnFlags |= KILN_FLAG_QUANTIZE;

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
		return;
	}

	lastGlb = res.bytes;
	lastInfo = res.info;
	setDirty(false);
	els.btnDownload.disabled = false;
	setStatus('Built successfully', 'ok');
	updateStatsLine(res.info, res.elapsedMs);

	if (res.info?.warnings?.length > 0) {
		showConsole(res.info.warnings.join('\n'), true);
	}

	if (viewerReady) {
		loadGlbIntoViewer(res.bytes);
	} else if (useFallback) {
		await renderFallbackPreview(source, bake ? bakeRes : 0, kilnFlags);
	}
}

function wireEvents() {
	// Populate presets
	for (const p of PRESETS) {
		const opt = document.createElement('option');
		opt.value = p.id;
		opt.textContent = p.name;
		els.presetSelect.appendChild(opt);
	}
	els.editor.value = PRESETS[0].source;
	updateGutter();

	els.presetSelect.addEventListener('change', () => {
		const preset = PRESETS.find((p) => p.id === els.presetSelect.value);
		if (!preset) return;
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
	});

	for (const chip of els.chips) {
		chip.addEventListener('click', () => {
			const key = chip.dataset.flag;
			flagState[key] = !flagState[key];
			chip.classList.toggle('active', flagState[key]);
			if (viewerReady) viewer.viewer_set_flags(computeViewerFlags());
		});
	}

	els.btnPhysPlay.addEventListener('click', () => {
		if (!viewerReady) return;
		physPlaying = !physPlaying;
		viewer.viewer_set_physics_playing(physPlaying ? 1 : 0);
		els.btnPhysPlay.textContent = physPlaying ? 'Physics: Pause' : 'Physics: Play';
		els.btnPhysPlay.classList.toggle('active', physPlaying);
	});

	els.btnPhysDrop.addEventListener('click', () => {
		if (!viewerReady) return;
		viewer.viewer_physics_drop_test();
		physPlaying = true;
		els.btnPhysPlay.textContent = 'Physics: Pause';
		els.btnPhysPlay.classList.add('active');
	});

	els.btnPhysReset.addEventListener('click', () => {
		if (!viewerReady) return;
		viewer.viewer_physics_reset();
		physPlaying = false;
		els.btnPhysPlay.textContent = 'Physics: Play';
		els.btnPhysPlay.classList.remove('active');
	});

	els.btnAnimPlay.addEventListener('click', () => {
		animPlaying = !animPlaying;
		els.btnAnimPlay.textContent = animPlaying ? 'Anim: On' : 'Anim: Off';
		els.btnAnimPlay.classList.toggle('active', animPlaying);
		if (viewerReady) viewer.viewer_set_flags(computeViewerFlags());
	});

	els.btnResetCam.addEventListener('click', () => {
		if (viewerReady) viewer.viewer_reset_camera();
	});

	window.addEventListener('keydown', (e) => {
		if (e.target === els.editor) return;
		if (e.key === 'r' || e.key === 'R') {
			if (viewerReady) viewer.viewer_reset_camera();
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
	}, { passive: false });
	els.gpuCanvas.addEventListener('dblclick', () => {
		if (viewerReady) viewer.viewer_reset_camera();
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
}

async function boot() {
	wireEvents();
	try {
		const ok = await initWebGPU();
		if (!ok) {
			useFallback = true;
			els.gpuCanvas.hidden = true;
			els.fallbackCanvas.hidden = false;
			els.fallbackBanner.hidden = false;
		} else {
			startRenderLoop();
		}
	} catch (err) {
		useFallback = true;
		els.gpuCanvas.hidden = true;
		els.fallbackCanvas.hidden = false;
		els.fallbackBanner.hidden = false;
		els.fallbackBanner.textContent = `WebGPU unavailable (${err?.message ?? err}) — showing Kiln CPU preview. Editing and .glb export still work.`;
		showConsole(`WebGPU init failed: ${err?.message ?? err}`, true);
	}
	els.loadingText.textContent = 'Building initial scene…';
	await rebuild();
}

boot();
