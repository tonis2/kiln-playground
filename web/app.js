import { createBridge } from './webgpu.js';
import { PRESETS } from './presets.js';
import { BrowserVfs, normalizeVfsPath } from './vfs.js';
import { parseGlbMaterials, linearToHexColor, buildMaterialPreviewSource, resolveMaterialNameInSource } from './materials.js';
import { McpClient } from './mcp-client.js';
import {
	encodeKilnScript,
	decodeKilnScript,
	buildShareUrl,
	readShareParam,
	scriptUsesSamples,
	findUnsharedAssetRefs,
	LONG_URL_WARN_CHARS,
} from './share.js';

const SHARED_PRESET_ID = '__shared__';

// Kiln WASM flags (kiln/src/wasm/api.c3)
const KILN_FLAG_BAKE = 1 << 0;
const KILN_FLAG_SKIP_FLAT = 1 << 1;
const KILN_FLAG_MERGE_ALL = 1 << 2;
const KILN_FLAG_QUANTIZE = 1 << 3;
const KILN_FLAG_CULL_HIDDEN = 1 << 4;
const KILN_FLAG_SINGLE_ATLAS = 1 << 5;
const KILN_FLAG_FAST_BAKE = 1 << 8;
const KILN_FLAG_BATCH_FLAT = 1 << 9;
const KILN_FLAG_NO_AO = 1 << 10;

// Kiln WASM inspect flags (kiln/src/wasm/api.c3)
const KILN_INSPECT_LINT = 1 << 0;
const KILN_INSPECT_CROSS_GROUP = 1 << 1;
const KILN_INSPECT_NO_CONTACTS = 1 << 2;

const SPEC_TOPICS = [
	{ topic: 'core', summary: 'Quickstart syntax, coordinates (Y-up, meters), transforms, pipes, parts/groups, imports, lighting' },
	{ topic: 'modeling', summary: 'Primitives (box, cyl, cone, sphere, torus, lathe, sweep, loft, extrude2d, heightfield), bevels, arrays' },
	{ topic: 'booleans', summary: 'CSG ops (add/+, cut/-, intersect, bisect) and architectural/hardware macros' },
	{ topic: 'sculpt', summary: 'Analytic SDF primitives, smooth blend (smin/ssub), displace, sdf_mesh, remesh, decimate' },
	{ topic: 'selectors', summary: 'Face/edge/vertex selectors (all, sharp, top, bottom, top_rim, by_tag, normal filters)' },
	{ topic: 'curves', summary: '2D/3D splines, bezier, arc2d, offset2d, curve sampling, tubes' },
	{ topic: 'geo', summary: 'Geometry pipes: surface scattering, curve sampling, point filtering, jitter, GPU instancing (place)' },
	{ topic: 'rig', summary: 'Skeleton bones, joints, IK/skinning, weights, character rigging' },
	{ topic: 'deform', summary: 'Bend, twist, taper, bulge, noise, lattice/FFD deformations' },
	{ topic: 'materials', summary: 'Procedural PBR materials, layers/coats, clearcoat, sheen, transmission, emissive, load_mat' },
	{ topic: 'tex_nodes', summary: 'Texture node graphs: noises, patterns, wood_grain, uneven_bricks, cell_uv, filters, height_ao' },
	{ topic: 'presets', summary: 'Built-in material presets via preset("name", ...)' },
	{ topic: 'uv', summary: 'UV projection modes, unwrapping, weighting, transforms, jitter' },
	{ topic: 'trim', summary: 'Trim sheets (trim_sheet, strip, trim), vertex colors (vcolor_ao, vcolor_jitter, paint_vcolor)' },
	{ topic: 'vfx', summary: 'Declarative animations (anim, spin, clip), VFX helpers, flipbooks' },
	{ topic: 'expressions', summary: 'Language expressions, math functions, lists, comprehensions, def macros, conditionals' },
	{ topic: 'mcp', summary: 'CLI/MCP concepts, lint codes, colliders, glTF export options' },
];

const STD_MODULES = [
	{ path: 'std/anatomy.kiln', name: 'anatomy', summary: 'Organic humanoid/creature base anatomy builders' },
	{ path: 'std/anim.kiln', name: 'anim', summary: 'Animation presets (spin, bob, pendulum, windmill, door_swing, breathe, beacon_glow, water_scroll)' },
	{ path: 'std/arch.kiln', name: 'arch', summary: 'Architectural helpers (arc_wall, arc_roof, place_on_arc, cobble_path, fence_along, beams)' },
	{ path: 'std/characters.kiln', name: 'characters', summary: 'Character builders and painted skin/cloth/leather/hair/eye materials' },
	{ path: 'std/hardware.kiln', name: 'hardware', summary: 'Mechanical/prop hardware (bolts, handle_bar, flanges, brackets, rivets)' },
	{ path: 'std/masks.kiln', name: 'masks', summary: 'Weathering mask helpers (mask_edge_wear, mask_dirt, mask_dust, mask_rust, mask_ground, mask_drips)' },
	{ path: 'std/materials.kiln', name: 'materials', summary: 'Smart PBR materials (smart_moss, smart_rust, smart_edge_chip, smart_grime, smart_stone_wall, smart_aged_bronze, smart_oak_planks, smart_woven_cloth)' },
	{ path: 'std/organic.kiln', name: 'organic', summary: 'Organic assets (rock_boulder, rock_crag, mushroom, tree_trunk, canopy_cluster, crystal_cluster, ivy_vine, moss_scatter)' },
	{ path: 'std/vfx.kiln', name: 'vfx', summary: 'VFX geometry & emissive/particle material helpers' },
];

const BUILTIN_SAMPLES = [
	{
		path: 'samples/wood_trim.ktx2',
		format: 'KTX2',
		size: '512x512',
		auto_load: true,
		description: '4 horizontal wood trim strips: oak_plank (v=0.00..0.25), chestnut_plank (0.25..0.50), dark_beam (0.50..0.75), pale_pine (0.75..1.00).',
	},
	{
		path: 'samples/iron_trim.ktx2',
		format: 'KTX2',
		size: '512x512',
		auto_load: true,
		description: '4 horizontal metal trim strips: iron_hoop (v=0.00..0.25), wrought_iron (0.25..0.50), rusted_iron (0.50..0.75), aged_brass (0.75..1.00).',
	},
	{
		path: 'samples/cobble_pbr.ktx2',
		format: 'KTX2',
		size: 'UASTC+Zstd',
		auto_load: true,
		description: '3-layer tileable cobblestone PBR pack (basecolor/height, normal, roughness).',
	},
	{
		path: 'samples/terracotta_tile.ktx2',
		format: 'KTX2',
		size: 'ETC1S',
		auto_load: true,
		description: 'Tileable glazed terracotta tile texture.',
	},
];

const TEX_FORMAT_ORD = {
	png: 0,
	ktx2: 1,
	uastc: 2,
	etc1s: 3,
};

const TEX_FORMAT_LABEL = {
	png: 'PNG',
	ktx2: 'KTX2 Smart',
	uastc: 'KTX2 UASTC',
	etc1s: 'KTX2 ETC1S',
};

const TEX_FORMAT_SHORT = {
	png: '',
	ktx2: 'KTX2',
	uastc: 'UASTC',
	etc1s: 'ETC1S',
};

const DEFAULT_EXPORT_SETTINGS = {
	bake: true,
	bakeRes: 512,
	texFormat: 'png',
	ktxQuality: 75,
	aoMode: 'fast',
	skipFlat: true,
	atlas: false,
	quantize: false,
	cullHidden: false,
	mergeAll: false,
	batchFlat: false,
	lods: 1,
	lodRatio: 0.5,
};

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
	matTexSummary: document.getElementById('mat-tex-summary'),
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
	btnShareLink: document.getElementById('btn-share-link'),
	shareBtnLabel: document.getElementById('share-btn-label'),
	sharePopover: document.getElementById('share-popover'),
	shareLinkUrl: document.getElementById('share-link-url'),
	btnShareCopy: document.getElementById('btn-share-copy'),
	shareStatus: document.getElementById('share-status'),
	shareNote: document.getElementById('share-note'),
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
	btnGlbSettings: document.getElementById('btn-glb-settings'),
	settingsBadge: document.getElementById('settings-badge'),
	glbSettingsModal: document.getElementById('glb-settings-modal'),
	glbSettingsBackdrop: document.getElementById('glb-settings-backdrop'),
	btnSettingsClose: document.getElementById('btn-settings-close'),
	btnSettingsDone: document.getElementById('btn-settings-done'),
	btnSettingsReset: document.getElementById('btn-settings-reset'),
	btnSettingsRebuild: document.getElementById('btn-settings-rebuild'),
	optTexFormat: document.getElementById('opt-tex-format'),
	optKtxQuality: document.getElementById('opt-ktx-quality'),
	optKtxQualityVal: document.getElementById('opt-ktx-quality-val'),
	optKtxQualityHint: document.getElementById('opt-ktx-quality-hint'),
	optBakeModal: document.getElementById('opt-bake-modal'),
	optBakeResModal: document.getElementById('opt-bake-res-modal'),
	optAoMode: document.getElementById('opt-ao-mode'),
	optSkipFlat: document.getElementById('opt-skip-flat'),
	optAtlas: document.getElementById('opt-atlas'),
	optQuantize: document.getElementById('opt-quantize'),
	optCullHidden: document.getElementById('opt-cull-hidden'),
	optMergeAll: document.getElementById('opt-merge-all'),
	optBatchFlat: document.getElementById('opt-batch-flat'),
	optLods: document.getElementById('opt-lods'),
	optLodRatio: document.getElementById('opt-lod-ratio'),
	optLodRatioVal: document.getElementById('opt-lod-ratio-val'),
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
let lastImageSummary = { count: 0, totalBytes: 0, formats: [] };
let lastBuiltTexFormat = 'png';
let matBlobUrls = [];
let matInspectSeq = 0;
let inMaterialPreview = false;
const exportSettings = { ...DEFAULT_EXPORT_SETTINGS };
let dirty = false;
let building = false;
let physPlaying = false;
let animPlaying = true;
let errorLine = -1;
let lastFrameTime = performance.now();
const pendingScreenshots = [];

const flagState = {
	grid: true,
	colliders: false,
	lights: false,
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
	if (lastBuiltTexFormat !== 'png' && lastImageSummary.count > 0) {
		parts.push(TEX_FORMAT_LABEL[lastBuiltTexFormat] || lastBuiltTexFormat.toUpperCase());
	}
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

function openSettingsModal() {
	syncSettingsToUi();
	els.glbSettingsModal.hidden = false;
}

function closeSettingsModal() {
	els.glbSettingsModal.hidden = true;
}

function syncSettingsToUi() {
	const s = exportSettings;
	els.optBake.checked = s.bake;
	els.optBakeModal.checked = s.bake;
	els.optBakeRes.value = String(s.bakeRes);
	els.optBakeResModal.value = String(s.bakeRes);
	els.optTexFormat.value = s.texFormat;
	els.optKtxQuality.value = String(s.ktxQuality);
	els.optKtxQualityVal.textContent = String(s.ktxQuality);
	els.optAoMode.value = s.aoMode;
	els.optSkipFlat.checked = s.skipFlat;
	els.optAtlas.checked = s.atlas;
	els.optQuantize.checked = s.quantize;
	els.optCullHidden.checked = s.cullHidden;
	els.optMergeAll.checked = s.mergeAll;
	els.optBatchFlat.checked = s.batchFlat;
	els.optLods.value = String(s.lods);
	els.optLodRatio.value = s.lodRatio.toFixed(2);
	els.optLodRatioVal.textContent = s.lodRatio.toFixed(2);

	// Disable baking sub-options when Bake PBR is off.
	els.optBakeRes.disabled = !s.bake;
	els.optBakeResModal.disabled = !s.bake;
	els.optTexFormat.disabled = !s.bake;
	els.optAoMode.disabled = !s.bake;
	els.optSkipFlat.disabled = !s.bake;
	els.optAtlas.disabled = !s.bake;

	const usesKtxQuality = s.bake && (s.texFormat === 'ktx2' || s.texFormat === 'etc1s');
	els.optKtxQuality.disabled = !usesKtxQuality;
	if (!s.bake) {
		els.optKtxQualityHint.textContent = 'Enable Bake PBR Textures to configure embedded PNG or KTX2 compression.';
	} else if (s.texFormat === 'png') {
		els.optKtxQualityHint.textContent = 'Lossless PNG textures work in every glTF 2.0 viewer. Switch to KTX2 to compress textures with Basis Universal.';
	} else if (s.texFormat === 'uastc') {
		els.optKtxQualityHint.textContent = 'UASTC uses fixed 4×4 blocks + Zstd supercompression (fast encode, highest fidelity; quality slider applies to ETC1S).';
	} else if (s.texFormat === 'ktx2') {
		els.optKtxQualityHint.textContent = 'Smart KTX2 compresses color/emissive maps with ETC1S and normal/ORM/data maps with UASTC+Zstd. Quality 85–100 takes longer in browser WASM.';
	} else {
		els.optKtxQualityHint.textContent = 'ETC1S + BasisLZ gives the smallest .glb download size for every map. Quality 85–100 increases codebook size and WASM encode time.';
	}

	els.optLodRatio.disabled = s.lods <= 1;

	const tags = [];
	if (s.bake && s.texFormat !== 'png') tags.push(TEX_FORMAT_SHORT[s.texFormat]);
	if (s.bake && s.atlas) tags.push('Atlas');
	if (s.quantize) tags.push('Quant');
	if (s.cullHidden) tags.push('Cull');
	if (s.mergeAll) tags.push('Merge');
	if (s.batchFlat) tags.push('Batch');
	if (s.lods > 1) tags.push(`LOD×${s.lods}`);
	if (tags.length > 0) {
		els.settingsBadge.hidden = false;
		els.settingsBadge.textContent = tags.length <= 2 ? tags.join(' · ') : `${tags[0]} +${tags.length - 1}`;
		els.btnGlbSettings.classList.add('has-overrides');
	} else {
		els.settingsBadge.hidden = true;
		els.settingsBadge.textContent = '';
		els.btnGlbSettings.classList.remove('has-overrides');
	}

	const dlFormat = s.bake ? (TEX_FORMAT_LABEL[s.texFormat] || 'PNG') : 'Unbaked';
	els.btnDownload.title = `Download .glb (${dlFormat}${s.bake && s.atlas ? ' · Single Atlas' : ''}${s.quantize ? ' · Quantized' : ''}${s.lods > 1 ? ` · ${s.lods} LODs` : ''})`;
}

async function rgbaToPngBlobUrl(rgbaBytes, width, height) {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	const imgData = new ImageData(new Uint8ClampedArray(rgbaBytes.buffer, rgbaBytes.byteOffset, width * height * 4), width, height);
	ctx.putImageData(imgData, 0, 0);
	const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
	if (!blob) throw new Error('PNG thumbnail conversion failed');
	return URL.createObjectURL(blob);
}

function refreshMaterialInspector(glbBytes) {
	const seq = ++matInspectSeq;
	for (const url of matBlobUrls) URL.revokeObjectURL(url);
	matBlobUrls = [];

	const parsed = parseGlbMaterials(glbBytes);
	lastMaterials = parsed.materials;
	lastImageSummary = parsed.imageSummary;
	matBlobUrls = parsed.blobUrls;
	els.matCountBadge.textContent = String(lastMaterials.length);

	if (els.matTexSummary) {
		if (lastImageSummary.count > 0) {
			const fmtStr = lastImageSummary.formats.join(', ');
			els.matTexSummary.textContent = `${lastImageSummary.count} image${lastImageSummary.count === 1 ? '' : 's'} · ${formatBytes(lastImageSummary.totalBytes)} · ${fmtStr}`;
		} else {
			els.matTexSummary.textContent = 'Click any texture thumbnail to zoom, or Shaderball to inspect in 3D';
		}
	}

	els.materialsList.innerHTML = '';
	if (lastMaterials.length === 0) {
		els.materialsList.innerHTML = '<div class="empty-state">No materials found in the built GLB.</div>';
		return;
	}

	const ktxTargets = new Map(); // imgIdx -> { rawBytes, targets: [] }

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
				const fmtSuffix = t.isKtx2 ? ` · ${t.formatLabel}` : '';
				btn.title = t.tooltip || `${mat.name} — ${t.slot} (${formatBytes(t.bytes)}${fmtSuffix})`;

				const box = document.createElement('div');
				box.className = 'tex-thumb-box';
				const img = document.createElement('img');
				img.alt = `${mat.name} ${t.slot}`;
				const lbl = document.createElement('span');
				lbl.textContent = t.slot;

				if (t.isKtx2 && !t.url) {
					img.hidden = true;
					const ph = document.createElement('div');
					ph.className = 'tex-thumb-placeholder';
					ph.textContent = t.ktx2?.codec || 'KTX2';
					const fmtBadge = document.createElement('span');
					fmtBadge.className = 'tex-thumb-fmt';
					fmtBadge.textContent = t.ktx2?.codec || 'KTX2';
					box.append(ph, img, fmtBadge);
					const dimsLabel = t.ktx2 ? `${t.ktx2.width}px · ${t.ktx2.codec}` : 'KTX2';
					lbl.textContent = `${t.slot} (${dimsLabel})`;

					let resolvedUrl = '';
					btn.addEventListener('click', () => {
						if (!resolvedUrl) return;
						openTexModal(`${mat.name} — ${t.slot} (${formatBytes(t.bytes)}${fmtSuffix})`, resolvedUrl);
					});

					if (t.rawBytes) {
						let entry = ktxTargets.get(t.imgIdx);
						if (!entry) {
							entry = { rawBytes: t.rawBytes, targets: [] };
							ktxTargets.set(t.imgIdx, entry);
						}
						entry.targets.push({
							img,
							ph,
							lbl,
							slot: t.slot,
							codec: t.ktx2?.codec || 'KTX2',
							setUrl: (u) => { resolvedUrl = u; },
						});
					}
				} else {
					img.src = t.url;
					img.addEventListener('load', () => {
						lbl.textContent = `${t.slot} (${img.naturalWidth}px)`;
					});
					box.appendChild(img);
					btn.addEventListener('click', () => openTexModal(`${mat.name} — ${t.slot} (${formatBytes(t.bytes)})`, t.url));
				}

				btn.append(box, lbl);
				thumbs.appendChild(btn);
			}
			card.appendChild(thumbs);
		}

		els.materialsList.appendChild(card);
	}

	if (ktxTargets.size > 0) {
		(async () => {
			for (const [, entry] of ktxTargets) {
				if (seq !== matInspectSeq) return;
				const rawCopy = entry.rawBytes.slice();
				const res = await callWorker({ type: 'decode_ktx2', bytes: rawCopy }, [rawCopy.buffer]);
				if (seq !== matInspectSeq) return;
				if (!res.ok) {
					for (const tgt of entry.targets) {
						tgt.ph.textContent = 'ERR';
					}
					continue;
				}
				try {
					const w = res.info?.width ?? 0;
					const h = res.info?.height ?? 0;
					if (w <= 0 || h <= 0) throw new Error('Invalid KTX2 dimensions');
					const url = await rgbaToPngBlobUrl(res.bytes, w, h);
					if (seq !== matInspectSeq) {
						URL.revokeObjectURL(url);
						return;
					}
					matBlobUrls.push(url);
					for (const tgt of entry.targets) {
						tgt.setUrl(url);
						tgt.img.src = url;
						tgt.img.hidden = false;
						tgt.ph.hidden = true;
						tgt.lbl.textContent = `${tgt.slot} (${w}px · ${tgt.codec})`;
					}
				} catch {
					for (const tgt of entry.targets) {
						tgt.ph.textContent = 'ERR';
					}
				}
			}
		})();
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

function computeBuildRequest(overrides = {}) {
	const s = { ...exportSettings, ...overrides };
	let flags = 0;
	let aoSamples = 0;
	if (s.bake) {
		flags |= KILN_FLAG_BAKE;
		if (s.skipFlat) flags |= KILN_FLAG_SKIP_FLAT;
		if (s.atlas) flags |= KILN_FLAG_SINGLE_ATLAS;
		if (s.aoMode === 'fast') {
			flags |= KILN_FLAG_FAST_BAKE;
			aoSamples = 8;
		} else if (s.aoMode === 'off') {
			flags |= KILN_FLAG_FAST_BAKE | KILN_FLAG_NO_AO;
			aoSamples = 0;
		} else if (s.aoMode === 'high') {
			aoSamples = 64;
		} else {
			aoSamples = 32;
		}
	}
	if (s.quantize) flags |= KILN_FLAG_QUANTIZE;
	if (s.cullHidden) flags |= KILN_FLAG_CULL_HIDDEN;
	if (s.mergeAll) flags |= KILN_FLAG_MERGE_ALL;
	if (s.batchFlat) flags |= KILN_FLAG_BATCH_FLAT;

	const texFormatOrd = s.bake ? (TEX_FORMAT_ORD[s.texFormat] ?? 0) : 0;
	const ktxQuality = texFormatOrd > 0 ? Math.max(1, Math.min(100, Math.round(s.ktxQuality))) : 0;
	const lods = Math.max(1, Math.min(8, Math.round(s.lods)));
	const lodRatio = lods > 1 ? Math.max(0.05, Math.min(0.95, Number(s.lodRatio))) : 0;

	return {
		bakeRes: s.bake ? Number(s.bakeRes) : 0,
		flags,
		texFormatOrd,
		ktxQuality,
		aoSamples,
		lods,
		lodRatio,
	};
}

function computeKilnFlags() {
	return computeBuildRequest().flags;
}

async function previewMaterialOnShaderball(label, vfsPath) {
	if (building) return;
	const src = buildMaterialPreviewSource(label, els.editor.value, vfsPath);
	building = true;
	els.btnRebuild.disabled = true;
	els.buildSpinner.hidden = false;
	setStatus(`Previewing ${label}…`, 'busy');

	const req = computeBuildRequest({ texFormat: 'png', atlas: false, mergeAll: false, lods: 1, lodRatio: 0 });
	const res = await callWorker({
		type: 'build_glb',
		source: src,
		...req,
		bakeRes: Number(exportSettings.bakeRes),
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
		await renderFallbackPreview(src, Number(exportSettings.bakeRes), req.flags);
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

function normalizeMaxWidth(raw, defaultWidth) {
	if (raw === 0 || raw === '0') return 0;
	if (raw == null || !Number.isFinite(Number(raw))) return defaultWidth;
	return Math.max(256, Math.min(2048, Math.round(Number(raw))));
}

function encodeCanvasPng(sourceCanvas, maxWidth = 0) {
	let target = sourceCanvas;
	let outW = sourceCanvas.width;
	let outH = sourceCanvas.height;
	if (maxWidth > 0 && outW > maxWidth) {
		const scale = maxWidth / outW;
		outW = Math.max(1, Math.round(outW * scale));
		outH = Math.max(1, Math.round(outH * scale));
		const off = document.createElement('canvas');
		off.width = outW;
		off.height = outH;
		const ctx = off.getContext('2d');
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(sourceCanvas, 0, 0, outW, outH);
		target = off;
	}
	const dataUrl = target.toDataURL('image/png');
	const prefix = 'data:image/png;base64,';
	return {
		pngBase64: dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl,
		width: outW,
		height: outH,
	};
}

function captureCanvasNow(maxWidth = 1024) {
	const canvas = viewerReady ? els.gpuCanvas : els.fallbackCanvas;
	const encoded = encodeCanvasPng(canvas, maxWidth);
	return {
		...encoded,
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
		const cb = pendingScreenshots.shift();
		try {
			cb();
		} catch (err) {
			console.error('Screenshot callback error:', err);
		}
	}

	if (needsRender || isContinuousRenderNeeded() || pendingScreenshots.length > 0) {
		rafId = requestAnimationFrame(renderTick);
	}
}

function runAfterRenderFrame(fn) {
	if (!viewerReady) {
		return Promise.resolve().then(fn);
	}
	if (document.hidden) {
		try {
			viewer.viewer_render_frame(0);
			return Promise.resolve(fn());
		} catch (err) {
			return Promise.reject(err);
		}
	}
	return new Promise((resolve, reject) => {
		pendingScreenshots.push(() => {
			try {
				resolve(fn());
			} catch (err) {
				reject(err);
			}
		});
		requestRender();
	});
}

function requestScreenshot(opts = {}) {
	const maxWidth = normalizeMaxWidth(opts?.maxWidth, 1024);
	return runAfterRenderFrame(() => captureCanvasNow(maxWidth));
}

const QUAD_PANELS = [
	{ view: 'iso', label: 'ISO' },
	{ view: 'front', label: 'FRONT (+Z)' },
	{ view: 'left', label: 'LEFT (-X)' },
	{ view: 'back', label: 'BACK (-Z)' },
];

async function captureQuadScreenshot(opts = {}) {
	const zoom = opts?.zoom != null ? Number(opts.zoom) : 1.0;
	const maxWidth = normalizeMaxWidth(opts?.maxWidth, 1280);
	if (!viewerReady) {
		const side = Math.max(256, Math.min(1024, maxWidth > 0 ? maxWidth : 1024));
		const req = computeBuildRequest();
		const res = await callWorker({
			type: 'preview_rgba',
			source: els.editor.value,
			width: side,
			height: side,
			viewOrd: 0,
			channelOrd: 0,
			bakeRes: req.bakeRes,
			flags: req.flags,
		});
		if (!res.ok) throw new Error(res.error || 'CPU quad preview failed');
		const rw = res.info.width ?? side;
		const rh = res.info.height ?? side;
		const off = document.createElement('canvas');
		off.width = rw;
		off.height = rh;
		const ctx = off.getContext('2d');
		ctx.putImageData(new ImageData(new Uint8ClampedArray(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength), rw, rh), 0, 0);
		return { ...encodeCanvasPng(off, maxWidth), mode: 'cpu-fallback-quad', views: QUAD_PANELS.map((p) => p.view) };
	}

	const savedCam = getCameraState();
	const srcW = Math.max(1, els.gpuCanvas.width);
	const srcH = Math.max(1, els.gpuCanvas.height);
	const targetOutW = maxWidth > 0 ? Math.min(maxWidth, srcW * 2) : srcW * 2;
	const tileW = Math.max(128, Math.floor(targetOutW / 2));
	const tileH = Math.max(96, Math.round(tileW * (srcH / srcW)));

	const sheet = document.createElement('canvas');
	sheet.width = tileW * 2;
	sheet.height = tileH * 2;
	const ctx = sheet.getContext('2d');
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';
	ctx.fillStyle = '#0e1015';
	ctx.fillRect(0, 0, sheet.width, sheet.height);

	try {
		for (let i = 0; i < QUAD_PANELS.length; i++) {
			const panel = QUAD_PANELS[i];
			const preset = computeCameraForView(panel.view, zoom);
			viewer.viewer_set_camera(preset.yaw, preset.pitch, preset.distance, preset.target[0], preset.target[1], preset.target[2]);
			const ox = (i % 2) * tileW;
			const oy = Math.floor(i / 2) * tileH;
			await runAfterRenderFrame(() => {
				ctx.drawImage(els.gpuCanvas, ox, oy, tileW, tileH);
			});
			ctx.fillStyle = 'rgba(14, 16, 21, 0.72)';
			ctx.fillRect(ox + 8, oy + 8, panel.label.length * 7.2 + 14, 22);
			ctx.fillStyle = '#e5e9f0';
			ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
			ctx.textBaseline = 'middle';
			ctx.fillText(panel.label, ox + 15, oy + 19);
		}
		ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(tileW + 0.5, 0);
		ctx.lineTo(tileW + 0.5, sheet.height);
		ctx.moveTo(0, tileH + 0.5);
		ctx.lineTo(sheet.width, tileH + 0.5);
		ctx.stroke();
	} finally {
		if (savedCam) {
			viewer.viewer_set_camera(savedCam.yaw, savedCam.pitch, savedCam.distance, savedCam.target[0], savedCam.target[1], savedCam.target[2]);
			requestRender();
		}
	}

	return {
		...encodeCanvasPng(sheet, 0),
		mode: 'webgpu-quad',
		views: QUAD_PANELS.map((p) => p.view),
	};
}

async function captureRequestedScreenshot(params = {}) {
	const viewStr = typeof params?.view === 'string' ? params.view.trim().toLowerCase() : '';
	const zoom = params?.zoom != null ? Number(params.zoom) : 1.0;
	if (viewStr === 'quad') {
		return captureQuadScreenshot({ zoom, maxWidth: params?.max_width });
	}
	if (viewerReady && viewStr) {
		const preset = computeCameraForView(viewStr, zoom);
		viewer.viewer_set_camera(preset.yaw, preset.pitch, preset.distance, preset.target[0], preset.target[1], preset.target[2]);
		requestRender();
	}
	return requestScreenshot({ maxWidth: params?.max_width });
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

function getSceneBounds() {
	if (!viewerReady || !viewer.viewer_get_bounds) return null;
	const ptr = viewer.viewer_alloc(24);
	try {
		viewer.viewer_get_bounds(ptr);
		const f = new Float32Array(viewer.memory.buffer, ptr, 6);
		for (let i = 0; i < 6; i++) {
			if (!Number.isFinite(f[i])) return null;
		}
		const min = [f[0], f[1], f[2]];
		const max = [f[3], f[4], f[5]];
		const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
		const center = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
		return { min, max, size, center };
	} finally {
		viewer.viewer_free(ptr);
	}
}

const CAMERA_VIEW_ANGLES = {
	iso: { yaw: 0.62, pitch: 0.38 },
	front: { yaw: 0.0, pitch: 0.08 },
	back: { yaw: Math.PI, pitch: 0.08 },
	right: { yaw: Math.PI * 0.5, pitch: 0.08 },
	left: { yaw: -Math.PI * 0.5, pitch: 0.08 },
	top: { yaw: 0.0, pitch: 1.42 },
	bottom: { yaw: 0.0, pitch: -1.42 },
};

function computeCameraForView(viewName, zoom = 1.0) {
	const key = String(viewName || '').trim().toLowerCase();
	const angles = CAMERA_VIEW_ANGLES[key];
	if (!angles) {
		throw new Error(`Unknown view '${viewName}'. Valid views: ${Object.keys(CAMERA_VIEW_ANGLES).join(', ')}`);
	}
	const bounds = getSceneBounds() ?? {
		min: [-0.5, 0.0, -0.5],
		max: [0.5, 1.0, 0.5],
		size: [1.0, 1.0, 1.0],
		center: [0.0, 0.5, 0.0],
	};
	const extX = bounds.size[0] * 0.5;
	const extY = bounds.size[1] * 0.5;
	const extZ = bounds.size[2] * 0.5;
	let radius = Math.hypot(extX, extY, extZ);
	if (!Number.isFinite(radius) || radius < 0.2) radius = 1.0;
	const z = Number.isFinite(zoom) ? Math.max(0.2, Math.min(5.0, zoom)) : 1.0;
	const distance = Math.max(0.25, Math.min(60.0, radius * 2.45 * z));
	return {
		yaw: angles.yaw,
		pitch: angles.pitch,
		distance,
		target: bounds.center,
	};
}

async function maybeEnsureSamplesForSource(source) {
	if (!scriptUsesSamples(source)) return;
	try {
		await vfs.ensureSamplePack();
	} catch (err) {
		showConsole(`Failed to load sample KTX2 pack: ${err?.message ?? err}`, false);
	}
}

function countOccurrences(haystack, needle) {
	let count = 0;
	let pos = 0;
	while (true) {
		const idx = haystack.indexOf(needle, pos);
		if (idx === -1) break;
		count++;
		pos = idx + needle.length;
	}
	return count;
}

function applyEditsToSource(source, params = {}) {
	let edits;
	if (Array.isArray(params.edits)) {
		edits = params.edits;
	} else if (params.old_text !== undefined || params.new_text !== undefined) {
		edits = [{ old_text: params.old_text, new_text: params.new_text, replace_all: params.replace_all }];
	} else {
		return { ok: false, error: 'Provide either edits[] or old_text + new_text' };
	}
	if (edits.length === 0) {
		return { ok: false, error: 'edits list cannot be empty' };
	}
	let next = source;
	for (let i = 0; i < edits.length; i++) {
		const edit = edits[i];
		const oldText = edit?.old_text;
		const newText = edit?.new_text;
		const replaceAll = Boolean(edit?.replace_all ?? params.replace_all);
		if (typeof oldText !== 'string' || oldText.length === 0) {
			return { ok: false, error: `Edit #${i + 1}: old_text must be a non-empty string` };
		}
		if (typeof newText !== 'string') {
			return { ok: false, error: `Edit #${i + 1}: new_text must be a string` };
		}
		const count = countOccurrences(next, oldText);
		if (count === 0) {
			return { ok: false, error: `Edit #${i + 1}: old_text not found in editor` };
		}
		if (count > 1 && !replaceAll) {
			return { ok: false, error: `Edit #${i + 1}: old_text matched ${count} times; include more surrounding context or set replace_all=true` };
		}
		next = replaceAll ? next.split(oldText).join(newText) : (() => {
			const idx = next.indexOf(oldText);
			return next.slice(0, idx) + newText + next.slice(idx + oldText.length);
		})();
	}
	return { ok: true, next, editsApplied: edits.length };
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
	const req = computeBuildRequest();
	const activeTexFormat = exportSettings.bake ? exportSettings.texFormat : 'png';
	if (activeTexFormat !== 'png') {
		setStatus('Baking & compressing KTX2 GLB…', 'busy');
	}

	const res = await callWorker({
		type: 'build_glb',
		source,
		...req,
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
	lastBuiltTexFormat = activeTexFormat;
	setDirty(false);
	els.btnDownload.disabled = false;
	setStatus('Built successfully', 'ok');
	refreshMaterialInspector(res.bytes);
	updateStatsLine(res.info, res.elapsedMs);

	if (res.info?.warnings?.length > 0) {
		showConsole(res.info.warnings.join('\n'), true);
	}

	if (viewerReady) {
		loadGlbIntoViewer(res.bytes);
	} else if (useFallback) {
		await renderFallbackPreview(source, req.bakeRes, req.flags);
	}

	return { ok: true, info: res.info, elapsedMs: res.elapsedMs };
}

function applyBuildOverrides(params = {}) {
	if (typeof params.bake === 'boolean') exportSettings.bake = params.bake;
	if (params.bake_res != null) {
		const r = Number(params.bake_res);
		if ([128, 256, 512, 1024, 2048].includes(r)) exportSettings.bakeRes = r;
	}
	if (typeof params.fast_bake === 'boolean') {
		exportSettings.aoMode = params.fast_bake ? 'fast' : 'standard';
	}
	if (params.ao_samples != null) {
		const ao = Number(params.ao_samples);
		if (ao <= 0) exportSettings.aoMode = 'off';
		else if (ao <= 12) exportSettings.aoMode = 'fast';
		else if (ao <= 48) exportSettings.aoMode = 'standard';
		else exportSettings.aoMode = 'high';
	}
	if (typeof params.skip_flat === 'boolean') exportSettings.skipFlat = params.skip_flat;
	if (typeof params.atlas === 'boolean') exportSettings.atlas = params.atlas;
	if (typeof params.quantize === 'boolean') exportSettings.quantize = params.quantize;
	if (typeof params.cull_hidden === 'boolean') exportSettings.cullHidden = params.cull_hidden;
	if (typeof params.merge_all === 'boolean') exportSettings.mergeAll = params.merge_all;
	if (typeof params.batch_flat === 'boolean') exportSettings.batchFlat = params.batch_flat;
	if (typeof params.tex_format === 'string' && Object.prototype.hasOwnProperty.call(TEX_FORMAT_ORD, params.tex_format)) {
		exportSettings.texFormat = params.tex_format;
	}
	if (params.ktx_quality != null && Number.isFinite(Number(params.ktx_quality))) {
		exportSettings.ktxQuality = Math.max(1, Math.min(100, Math.round(Number(params.ktx_quality))));
	}
	if (params.lods != null && Number.isFinite(Number(params.lods))) {
		exportSettings.lods = Math.max(1, Math.min(4, Math.round(Number(params.lods))));
	}
	if (params.lod_ratio != null && Number.isFinite(Number(params.lod_ratio))) {
		exportSettings.lodRatio = Math.max(0.25, Math.min(0.85, Number(params.lod_ratio)));
	}
	syncSettingsToUi();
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

let shareCopiedTimer = 0;

async function copyToClipboard(text, fallbackInput) {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		if (fallbackInput) {
			fallbackInput.focus();
			fallbackInput.select();
			try {
				if (document.execCommand?.('copy')) return true;
			} catch {
				// ignore execCommand failures
			}
		}
		return false;
	}
}

async function copyTextWithFeedback(btn, text, copiedLabel = 'Copied!', fallbackInput = els.mcpAgentUrl) {
	const prev = btn.textContent;
	const ok = await copyToClipboard(text, fallbackInput);
	btn.textContent = ok ? copiedLabel : 'Select & Copy';
	setTimeout(() => {
		btn.textContent = prev;
	}, 1500);
}

function setSharedPresetSelected() {
	let opt = els.presetSelect.querySelector(`option[value="${SHARED_PRESET_ID}"]`);
	if (!opt) {
		opt = document.createElement('option');
		opt.value = SHARED_PRESET_ID;
		opt.textContent = 'Shared script';
		els.presetSelect.prepend(opt);
	}
	els.presetSelect.value = SHARED_PRESET_ID;
}

function clearSharedPresetOption() {
	const opt = els.presetSelect.querySelector(`option[value="${SHARED_PRESET_ID}"]`);
	if (opt) opt.remove();
}

function clearShareUrlParam() {
	const url = new URL(location.href);
	let changed = false;
	if (url.searchParams.has('kiln')) {
		url.searchParams.delete('kiln');
		changed = true;
	}
	if (url.hash && url.hash.startsWith('#kiln=')) {
		url.hash = '';
		changed = true;
	}
	if (changed) {
		history.replaceState(null, '', url.toString());
	}
}

function flashShareButtonCopied() {
	if (shareCopiedTimer) clearTimeout(shareCopiedTimer);
	els.btnShareLink.classList.add('copied');
	els.shareBtnLabel.textContent = 'Copied!';
	shareCopiedTimer = setTimeout(() => {
		shareCopiedTimer = 0;
		els.btnShareLink.classList.remove('copied');
		els.shareBtnLabel.textContent = 'Get link';
	}, 1600);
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
			bake: exportSettings.bake,
			bake_res: exportSettings.bakeRes,
			fast_bake: exportSettings.aoMode === 'fast',
			ao_samples: exportSettings.aoMode === 'off' ? 0 : (exportSettings.aoMode === 'fast' ? 8 : (exportSettings.aoMode === 'high' ? 64 : 32)),
			skip_flat: exportSettings.skipFlat,
			atlas: exportSettings.atlas,
			quantize: exportSettings.quantize,
			tex_format: exportSettings.texFormat,
			ktx_quality: exportSettings.ktxQuality,
			cull_hidden: exportSettings.cullHidden,
			merge_all: exportSettings.mergeAll,
			batch_flat: exportSettings.batchFlat,
			lods: exportSettings.lods,
			lod_ratio: exportSettings.lodRatio,
		}),
		set_code: async (params) => {
			if (typeof params.code !== 'string') throw new Error('code must be a string');
			els.editor.value = params.code;
			setDirty(true);
			updateGutter();
			applyBuildOverrides(params);
			await maybeEnsureSamplesForSource(params.code);
			if (params.rebuild === false) {
				return { ok: true, rebuilt: false };
			}
			const r = await rebuild();
			if (params.screenshot === true && r.ok) {
				return { ...r, rebuilt: true, screenshot: await captureRequestedScreenshot(params) };
			}
			return { ...r, rebuilt: true };
		},
		patch_code: async (params) => {
			const patched = applyEditsToSource(els.editor.value, params);
			if (!patched.ok) {
				return { ok: false, error: patched.error, rebuilt: false };
			}
			els.editor.value = patched.next;
			setDirty(true);
			updateGutter();
			applyBuildOverrides(params);
			await maybeEnsureSamplesForSource(patched.next);
			if (params.rebuild === false) {
				return { ok: true, edits_applied: patched.editsApplied, rebuilt: false };
			}
			const r = await rebuild();
			if (params.screenshot === true && r.ok) {
				return { ...r, edits_applied: patched.editsApplied, rebuilt: true, screenshot: await captureRequestedScreenshot(params) };
			}
			return { ...r, edits_applied: patched.editsApplied, rebuilt: true };
		},
		rebuild: async (params) => {
			applyBuildOverrides(params);
			await maybeEnsureSamplesForSource(els.editor.value);
			const r = await rebuild();
			if (params?.screenshot === true && r.ok) {
				return { ...r, screenshot: await captureRequestedScreenshot(params) };
			}
			return r;
		},
		get_scene_info: async () => ({
			stats: lastInfo,
			bounds: getSceneBounds(),
			image_summary: lastImageSummary,
			export_settings: { ...exportSettings },
			materials: lastMaterials.map(({ index, name, metallic, roughness, clearcoat, transmission, ior, badges, textures }) => ({
				index, name, metallic, roughness, clearcoat, transmission, ior, badges,
				textures: textures.map((t) => t.slot),
			})),
			assets: vfs.list(),
			builtin_samples: BUILTIN_SAMPLES,
			camera: getCameraState(),
			flags: { ...flagState, anim_play: animPlaying, physics_playing: physPlaying },
			shading_mode: Number(els.shadingSelect.value),
			in_material_preview: inMaterialPreview,
		}),
		inspect_scene: async (params) => {
			const source = typeof params?.code === 'string' ? params.code : els.editor.value;
			await maybeEnsureSamplesForSource(source);
			let flags = 0;
			if (params?.lint !== false) flags |= KILN_INSPECT_LINT;
			const contactsMode = String(params?.contacts ?? 'all').toLowerCase();
			if (contactsMode === 'cross-group' || contactsMode === 'cross_group') flags |= KILN_INSPECT_CROSS_GROUP;
			if (contactsMode === 'none') flags |= KILN_INSPECT_NO_CONTACTS;
			const res = await callWorker({
				type: 'inspect',
				source,
				part: String(params?.part ?? ''),
				flags,
			});
			if (!res.ok) return { ok: false, error: res.error, elapsedMs: res.elapsedMs };
			return { ok: true, elapsedMs: res.elapsedMs, ...res.report };
		},
		get_docs: async (params) => {
			let stdArg = typeof params?.std === 'string' ? params.std.trim() : '';
			const topicArg = typeof params?.topic === 'string' ? params.topic.trim() : '';
			if (!stdArg && topicArg.toLowerCase().startsWith('std/')) {
				stdArg = topicArg;
			}
			if (stdArg) {
				if (stdArg.toLowerCase() === 'list') {
					return { ok: true, std_modules: STD_MODULES };
				}
				const res = await callWorker({ type: 'get_std', name: stdArg });
				if (!res.ok) return { ok: false, error: res.error };
				return { ok: true, module: stdArg, source: res.text };
			}
			if (topicArg.toLowerCase() === 'topics') {
				return {
					ok: true,
					topics: SPEC_TOPICS,
					std_modules: STD_MODULES,
					builtin_samples: BUILTIN_SAMPLES,
					examples: PRESETS.map((p) => ({
						id: p.id,
						name: p.name,
						requires_samples: Boolean(p.requiresSamples),
					})),
				};
			}
			const topic = topicArg || 'core';
			const res = await callWorker({ type: 'get_spec', topic });
			if (!res.ok) return { ok: false, error: res.error };
			return { ok: true, topic, text: res.text };
		},
		get_examples: async (params) => {
			const idArg = typeof params?.id === 'string' ? params.id.trim() : '';
			if (!idArg) {
				return {
					ok: true,
					examples: PRESETS.map((p) => ({
						id: p.id,
						name: p.name,
						requires_samples: Boolean(p.requiresSamples),
						lines: p.source.split('\n').length,
					})),
				};
			}
			const preset = PRESETS.find((p) => p.id.toLowerCase() === idArg.toLowerCase());
			if (!preset) {
				return {
					ok: false,
					error: `Unknown example id '${idArg}'. Available: ${PRESETS.map((p) => p.id).join(', ')}`,
				};
			}
			return {
				ok: true,
				id: preset.id,
				name: preset.name,
				requires_samples: Boolean(preset.requiresSamples),
				code: preset.source,
			};
		},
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
			const viewStr = typeof params.view === 'string' ? params.view.trim().toLowerCase() : '';
			const isQuad = viewStr === 'quad';
			if (params.reset_camera && viewerReady) {
				viewer.viewer_reset_camera();
			}
			if (viewerReady && viewStr) {
				const preset = computeCameraForView(isQuad ? 'iso' : viewStr, params.zoom != null ? Number(params.zoom) : 1.0);
				const t = Array.isArray(params.target) && params.target.length === 3 ? params.target : preset.target;
				viewer.viewer_set_camera(
					params.yaw ?? preset.yaw,
					params.pitch ?? preset.pitch,
					params.distance ?? preset.distance,
					t[0], t[1], t[2]
				);
			} else if (viewerReady && (params.yaw != null || params.pitch != null || params.distance != null || Array.isArray(params.target) || params.zoom != null)) {
				const cur = getCameraState() ?? { yaw: 0.62, pitch: 0.38, distance: 3.2, target: [0, 0.5, 0] };
				const t = Array.isArray(params.target) && params.target.length === 3 ? params.target : cur.target;
				const scaledDist = params.zoom != null && Number.isFinite(Number(params.zoom))
					? Math.max(0.25, Math.min(60.0, cur.distance * Math.max(0.2, Math.min(5.0, Number(params.zoom)))))
					: cur.distance;
				viewer.viewer_set_camera(
					params.yaw ?? cur.yaw,
					params.pitch ?? cur.pitch,
					params.distance ?? scaledDist,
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
			if (params.screenshot === true) {
				const screenshot = isQuad
					? await captureQuadScreenshot({ zoom: params.zoom != null ? Number(params.zoom) : 1.0, maxWidth: params.max_width })
					: await requestScreenshot({ maxWidth: params.max_width });
				return { ok: true, camera: getCameraState(), bounds: getSceneBounds(), screenshot };
			}
			return { ok: true, camera: getCameraState(), bounds: getSceneBounds() };
		},
		capture_screenshot: async (params) => {
			const shot = await captureRequestedScreenshot(params);
			return { ...shot, camera: getCameraState() };
		},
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

	// GLB Settings modal
	els.btnGlbSettings.addEventListener('click', openSettingsModal);
	els.btnSettingsClose.addEventListener('click', closeSettingsModal);
	els.btnSettingsDone.addEventListener('click', closeSettingsModal);
	els.glbSettingsBackdrop.addEventListener('click', closeSettingsModal);
	els.btnSettingsReset.addEventListener('click', () => {
		Object.assign(exportSettings, DEFAULT_EXPORT_SETTINGS);
		syncSettingsToUi();
		setDirty(true);
	});
	els.btnSettingsRebuild.addEventListener('click', () => {
		closeSettingsModal();
		rebuild();
	});
	els.glbSettingsModal.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			closeSettingsModal();
			rebuild();
		}
	});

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

	// MCP & Share popovers
	els.btnMcpToggle.addEventListener('click', (e) => {
		e.stopPropagation();
		els.sharePopover.hidden = true;
		els.mcpPopover.hidden = !els.mcpPopover.hidden;
	});
	els.mcpPopover.addEventListener('click', (e) => e.stopPropagation());
	els.btnShareLink.addEventListener('click', async (e) => {
		e.stopPropagation();
		els.mcpPopover.hidden = true;
		if (!els.sharePopover.hidden) {
			els.sharePopover.hidden = true;
			return;
		}
		try {
			const src = els.editor.value;
			const encoded = await encodeKilnScript(src);
			const url = buildShareUrl(encoded, location);
			els.shareLinkUrl.value = url;
			els.sharePopover.hidden = false;

			const copied = await copyToClipboard(url, els.shareLinkUrl);
			const rawBytes = new TextEncoder().encode(src).byteLength;
			if (copied) {
				els.shareStatus.className = 'popover-status ok';
				els.shareStatus.textContent = `Copied link (${url.length.toLocaleString()} chars · ${formatBytes(rawBytes)} script)`;
				flashShareButtonCopied();
			} else {
				els.shareStatus.className = 'popover-status';
				els.shareStatus.textContent = `Select and press Ctrl/Cmd+C to copy (${url.length.toLocaleString()} chars)`;
			}

			const notes = [];
			const localRefs = findUnsharedAssetRefs(src);
			if (localRefs.length > 0) {
				notes.push(`Local VFS asset(s) not included in link: ${localRefs.join(', ')}`);
			}
			if (url.length > LONG_URL_WARN_CHARS) {
				notes.push(`This URL is ${url.length.toLocaleString()} characters long — some apps or proxies may truncate very long links.`);
			}
			if (notes.length > 0) {
				els.shareNote.textContent = notes.join(' ');
				els.shareNote.hidden = false;
			} else {
				els.shareNote.textContent = '';
				els.shareNote.hidden = true;
			}
		} catch (err) {
			els.sharePopover.hidden = false;
			els.shareStatus.className = 'popover-status err';
			els.shareStatus.textContent = err?.message ?? String(err);
			els.shareNote.hidden = true;
		}
	});
	els.btnShareCopy.addEventListener('click', () => {
		copyTextWithFeedback(els.btnShareCopy, els.shareLinkUrl.value, 'Copied!', els.shareLinkUrl);
	});
	els.shareLinkUrl.addEventListener('click', () => {
		els.shareLinkUrl.select();
	});
	els.sharePopover.addEventListener('click', (e) => e.stopPropagation());
	window.addEventListener('click', () => {
		els.mcpPopover.hidden = true;
		els.sharePopover.hidden = true;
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
		clearSharedPresetOption();
		clearShareUrlParam();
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

	const markSettingDirty = () => {
		syncSettingsToUi();
		setDirty(true);
	};
	els.optBake.addEventListener('change', () => {
		exportSettings.bake = els.optBake.checked;
		markSettingDirty();
	});
	els.optBakeModal.addEventListener('change', () => {
		exportSettings.bake = els.optBakeModal.checked;
		markSettingDirty();
	});
	els.optBakeRes.addEventListener('change', () => {
		exportSettings.bakeRes = Number(els.optBakeRes.value);
		markSettingDirty();
	});
	els.optBakeResModal.addEventListener('change', () => {
		exportSettings.bakeRes = Number(els.optBakeResModal.value);
		markSettingDirty();
	});
	els.optTexFormat.addEventListener('change', () => {
		exportSettings.texFormat = els.optTexFormat.value;
		markSettingDirty();
	});
	els.optKtxQuality.addEventListener('input', () => {
		exportSettings.ktxQuality = Number(els.optKtxQuality.value);
		els.optKtxQualityVal.textContent = String(exportSettings.ktxQuality);
		setDirty(true);
	});
	els.optAoMode.addEventListener('change', () => {
		exportSettings.aoMode = els.optAoMode.value;
		markSettingDirty();
	});
	els.optSkipFlat.addEventListener('change', () => {
		exportSettings.skipFlat = els.optSkipFlat.checked;
		markSettingDirty();
	});
	els.optAtlas.addEventListener('change', () => {
		exportSettings.atlas = els.optAtlas.checked;
		markSettingDirty();
	});
	els.optQuantize.addEventListener('change', () => {
		exportSettings.quantize = els.optQuantize.checked;
		markSettingDirty();
	});
	els.optCullHidden.addEventListener('change', () => {
		exportSettings.cullHidden = els.optCullHidden.checked;
		markSettingDirty();
	});
	els.optMergeAll.addEventListener('change', () => {
		exportSettings.mergeAll = els.optMergeAll.checked;
		markSettingDirty();
	});
	els.optBatchFlat.addEventListener('change', () => {
		exportSettings.batchFlat = els.optBatchFlat.checked;
		markSettingDirty();
	});
	els.optLods.addEventListener('change', () => {
		exportSettings.lods = Number(els.optLods.value);
		markSettingDirty();
	});
	els.optLodRatio.addEventListener('input', () => {
		exportSettings.lodRatio = Number(els.optLodRatio.value);
		els.optLodRatioVal.textContent = exportSettings.lodRatio.toFixed(2);
		setDirty(true);
	});
	syncSettingsToUi();
	els.btnRebuild.addEventListener('click', rebuild);
	els.btnDownload.addEventListener('click', () => {
		if (!lastGlb) return;
		const blob = new Blob([lastGlb], { type: 'model/gltf-binary' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		const dlName = (els.presetSelect.value && els.presetSelect.value !== SHARED_PRESET_ID)
			? els.presetSelect.value
			: 'kiln-scene';
		a.download = `${dlName}.glb`;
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
		if (e.key === 'Escape') {
			if (!els.texModal.hidden) {
				closeTexModal();
				return;
			}
			if (!els.glbSettingsModal.hidden) {
				closeSettingsModal();
				return;
			}
			if (!els.sharePopover.hidden) {
				els.sharePopover.hidden = true;
				return;
			}
			if (!els.mcpPopover.hidden) {
				els.mcpPopover.hidden = true;
				return;
			}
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

	const shareParam = readShareParam(location);
	let loadedShared = false;
	let shareDecodeError = '';
	let needsSamples = Boolean(PRESETS[0]?.requiresSamples);

	if (shareParam !== null) {
		try {
			const sharedSource = await decodeKilnScript(shareParam);
			els.editor.value = sharedSource;
			errorLine = -1;
			updateGutter();
			setDirty(false);
			const matchedPreset = PRESETS.find((p) => p.source === sharedSource);
			if (matchedPreset) {
				clearSharedPresetOption();
				els.presetSelect.value = matchedPreset.id;
			} else {
				setSharedPresetSelected();
			}
			needsSamples = scriptUsesSamples(sharedSource);
			loadedShared = true;
		} catch {
			shareDecodeError = 'Could not decode shared ?kiln= link (the URL may be truncated or corrupted). Loaded the default preset instead.';
			needsSamples = Boolean(PRESETS[0]?.requiresSamples);
		}
	}

	if (needsSamples) {
		els.loadingText.textContent = 'Loading sample KTX2 trim sheets…';
		try {
			await vfs.ensureSamplePack();
		} catch (err) {
			showConsole(`Failed to load sample KTX2 pack: ${err?.message ?? err}`, false);
		}
	}

	els.loadingText.textContent = loadedShared ? 'Building shared scene…' : 'Building initial scene…';
	const buildRes = await rebuild();
	if (shareDecodeError) {
		showConsole(shareDecodeError, true);
	} else if (loadedShared && buildRes?.ok) {
		setStatus('Loaded shared script', 'ok');
	}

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
