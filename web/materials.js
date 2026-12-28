// Zero-WASM GLB material & embedded texture inspector.
// Parses the binary glTF header, JSON chunk, and BIN bufferViews directly in JS.

const KTX2_MAGIC = [0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A];

function hasKtx2Magic(bytes) {
	if (!bytes || bytes.byteLength < 12) return false;
	for (let i = 0; i < 12; i++) {
		if (bytes[i] !== KTX2_MAGIC[i]) return false;
	}
	return true;
}

export function parseKtx2Header(bytes) {
	if (!bytes || bytes.byteLength < 80 || !hasKtx2Magic(bytes)) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = dv.getUint32(20, true);
	const height = dv.getUint32(24, true);
	const levels = dv.getUint32(40, true);
	const supercompression = dv.getUint32(44, true);
	const dfdOff = dv.getUint32(48, true);
	let codec = '';
	if (dfdOff > 0 && dfdOff + 16 <= bytes.byteLength) {
		const model = bytes[dfdOff + 12];
		if (model === 163) codec = 'ETC1S';
		else if (model === 166) codec = 'UASTC';
		else if (model === 134) codec = 'BC7';
		else if (model === 161) codec = 'ETC2';
		else if (model === 162) codec = 'ASTC';
	}
	if (!codec) {
		if (supercompression === 1) codec = 'ETC1S';
		else if (supercompression === 2) codec = 'UASTC';
		else codec = 'RAW';
	}
	return { width, height, levels, codec, label: `KTX2 ${codec}` };
}

export function parseGlbMaterials(glbBytes) {
	const emptySummary = { count: 0, totalBytes: 0, formats: [] };
	if (!glbBytes || glbBytes.byteLength < 20) {
		return { materials: [], blobUrls: [], imageSummary: emptySummary };
	}
	const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
	if (dv.getUint32(0, true) !== 0x46546C67) {
		return { materials: [], blobUrls: [], imageSummary: emptySummary };
	}

	let offset = 12;
	let json = null;
	let binOffset = -1;
	let binLen = 0;

	while (offset + 8 <= glbBytes.byteLength) {
		const chunkLen = dv.getUint32(offset, true);
		const chunkType = dv.getUint32(offset + 4, true);
		offset += 8;
		if (offset + chunkLen > glbBytes.byteLength) break;
		if (chunkType === 0x4E4F534A) {
			const txt = new TextDecoder().decode(glbBytes.subarray(offset, offset + chunkLen));
			json = JSON.parse(txt);
		} else if (chunkType === 0x004E4942) {
			binOffset = offset;
			binLen = chunkLen;
		}
		offset += chunkLen;
	}

	if (!json || !Array.isArray(json.materials)) {
		return { materials: [], blobUrls: [], imageSummary: emptySummary };
	}

	const blobUrls = [];
	const imageUrls = new Map();
	const uniqueFormats = new Set();
	let totalImageBytes = 0;

	const getImageUrl = (texInfo) => {
		if (!texInfo || texInfo.index == null) return null;
		const tex = json.textures?.[texInfo.index];
		if (!tex) return null;
		const imgIdx = tex.source ?? tex.extensions?.KHR_texture_basisu?.source;
		if (imgIdx == null) return null;
		if (imageUrls.has(imgIdx)) return imageUrls.get(imgIdx);
		const img = json.images?.[imgIdx];
		if (!img) return null;
		if (img.bufferView != null && binOffset >= 0) {
			const bv = json.bufferViews?.[img.bufferView];
			if (!bv) return null;
			const start = binOffset + (bv.byteOffset ?? 0);
			const end = start + (bv.byteLength ?? 0);
			if (end <= binOffset + binLen) {
				const slice = glbBytes.slice(start, end);
				const mime = img.mimeType || 'image/png';
				const isKtx2 = mime === 'image/ktx2' || hasKtx2Magic(slice);
				let info;
				if (isKtx2) {
					const ktx2 = parseKtx2Header(slice);
					info = {
						imgIdx,
						url: null,
						mime: 'image/ktx2',
						bytes: slice.byteLength,
						isKtx2: true,
						rawBytes: slice,
						ktx2,
						formatLabel: ktx2 ? ktx2.label : 'KTX2',
					};
				} else {
					const url = URL.createObjectURL(new Blob([slice], { type: mime }));
					blobUrls.push(url);
					info = {
						imgIdx,
						url,
						mime,
						bytes: slice.byteLength,
						isKtx2: false,
						rawBytes: null,
						ktx2: null,
						formatLabel: mime === 'image/jpeg' ? 'JPEG' : 'PNG',
					};
				}
				imageUrls.set(imgIdx, info);
				totalImageBytes += info.bytes;
				uniqueFormats.add(info.formatLabel);
				return info;
			}
		}
		return null;
	};

	const materials = json.materials.map((m, idx) => {
		const pbr = m.pbrMetallicRoughness ?? {};
		const ext = m.extensions ?? {};
		const bc = pbr.baseColorFactor ?? [1, 1, 1, 1];
		const em = m.emissiveFactor ?? [0, 0, 0];
		const emStr = ext.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
		const cc = ext.KHR_materials_clearcoat;
		const tr = ext.KHR_materials_transmission;
		const vol = ext.KHR_materials_volume;
		const sh = ext.KHR_materials_sheen;
		const ior = ext.KHR_materials_ior?.ior ?? 1.5;

		const textures = [];
		const addTex = (slot, info, tooltip = '') => {
			const img = getImageUrl(info);
			if (img) textures.push({ slot, tooltip, ...img });
		};
		addTex('Base Color', pbr.baseColorTexture);
		addTex('Normal', m.normalTexture);
		const mrImg = getImageUrl(pbr.metallicRoughnessTexture);
		const aoImg = getImageUrl(m.occlusionTexture);
		if (mrImg && aoImg && mrImg.imgIdx === aoImg.imgIdx) {
			textures.push({
				slot: 'ORM (AO/R/M)',
				tooltip: 'Shared packed ORM texture (R=AO, G=Roughness, B=Metallic) — 1 image in .glb',
				...mrImg,
			});
		} else {
			if (mrImg) textures.push({ slot: 'Metal / Rough', tooltip: '', ...mrImg });
			if (aoImg) textures.push({ slot: 'AO', tooltip: '', ...aoImg });
		}
		addTex('Emissive', m.emissiveTexture);
		const trImg = getImageUrl(tr?.transmissionTexture);
		const thImg = getImageUrl(vol?.thicknessTexture);
		if (trImg && thImg && trImg.imgIdx === thImg.imgIdx) {
			textures.push({
				slot: 'Trans / Thick',
				tooltip: 'Shared packed R=Transmission, G=Thickness — 1 image in .glb',
				...trImg,
			});
		} else if (trImg) {
			textures.push({ slot: 'Transmission', tooltip: '', ...trImg });
		}
		addTex('Clearcoat', cc?.clearcoatTexture);

		const badges = [];
		if (m.alphaMode && m.alphaMode !== 'OPAQUE') badges.push(m.alphaMode);
		if (m.doubleSided) badges.push('Double-Sided');
		if (cc?.clearcoatFactor > 0.001) badges.push(`Clearcoat ${cc.clearcoatFactor.toFixed(2)}`);
		if (tr?.transmissionFactor > 0.001) badges.push(`Trans ${tr.transmissionFactor.toFixed(2)} (IOR ${ior.toFixed(2)})`);
		if (vol?.attenuationColor) badges.push('Volume');
		if (sh?.sheenColorFactor) badges.push('Sheen');
		if (em[0] > 0.001 || em[1] > 0.001 || em[2] > 0.001) badges.push(`Emissive ${emStr.toFixed(1)}x`);
		if (ext.KHR_materials_unlit) badges.push('Unlit');

		return {
			index: idx,
			name: m.name || `Material ${idx + 1}`,
			baseColor: bc,
			metallic: pbr.metallicFactor ?? 1,
			roughness: pbr.roughnessFactor ?? 1,
			emissive: em,
			emissiveStrength: emStr,
			alphaMode: m.alphaMode ?? 'OPAQUE',
			doubleSided: Boolean(m.doubleSided),
			clearcoat: cc?.clearcoatFactor ?? 0,
			transmission: tr?.transmissionFactor ?? 0,
			ior,
			volumeColor: vol?.attenuationColor ?? null,
			badges,
			textures,
		};
	});

	return {
		materials,
		blobUrls,
		imageSummary: {
			count: imageUrls.size,
			totalBytes: totalImageBytes,
			formats: Array.from(uniqueFormats),
		},
	};
}

export function linearToHexColor(rgb) {
	const toHex = (v) => {
		const srgb = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055;
		const n = Math.max(0, Math.min(255, Math.round(srgb * 255)));
		return n.toString(16).padStart(2, '0');
	};
	return `#${toHex(rgb[0] ?? 1)}${toHex(rgb[1] ?? 1)}${toHex(rgb[2] ?? 1)}`;
}

export function resolveMaterialNameInSource(matName, currentSource = '') {
	const name = String(matName || '').trim();
	if (!name) return null;
	const declared = [];
	const re = /^\s*material\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm;
	let m;
	while ((m = re.exec(String(currentSource || ''))) !== null) {
		declared.push(m[1]);
	}
	if (declared.includes(name)) return name;
	let best = null;
	for (const d of declared) {
		if (name.endsWith('_' + d)) {
			if (!best || d.length > best.length) best = d;
		}
	}
	return best;
}

function splitTopLevelStatements(source) {
	const lines = String(source || '').split('\n');
	const statements = [];
	let cur = [];
	let paren = 0;
	let bracket = 0;
	let brace = 0;

	const updateDepth = (line) => {
		let inStr = null;
		let esc = false;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i];
			if (inStr) {
				if (esc) {
					esc = false;
				} else if (ch === '\\') {
					esc = true;
				} else if (ch === inStr) {
					inStr = null;
				}
				continue;
			}
			if (ch === '#') break;
			if (ch === '"' || ch === "'") {
				inStr = ch;
				continue;
			}
			if (ch === '(') paren++;
			else if (ch === ')') paren = Math.max(0, paren - 1);
			else if (ch === '[') bracket++;
			else if (ch === ']') bracket = Math.max(0, bracket - 1);
			else if (ch === '{') brace++;
			else if (ch === '}') brace = Math.max(0, brace - 1);
		}
	};

	const flush = () => {
		if (cur.length > 0) {
			statements.push(cur.join('\n'));
			cur = [];
		}
	};

	for (const line of lines) {
		const trimmed = line.trim();
		const atTop = paren === 0 && bracket === 0 && brace === 0;
		if (atTop) {
			if (!trimmed || trimmed.startsWith('#')) {
				flush();
				continue;
			}
			const isContinuation = trimmed.startsWith('|') || trimmed.startsWith('else') || trimmed.startsWith(')') || trimmed.startsWith(']') || trimmed.startsWith('}');
			if (!isContinuation && cur.length > 0) {
				flush();
			}
		}
		cur.push(line);
		updateDepth(line);
	}
	flush();
	return statements;
}

function extractPreambleForMaterialPreview(source) {
	const stmts = splitTopLevelStatements(source);
	const out = [];
	const geomCallRe = /\b(box|cyl|sphere|icosphere|capsule|cone|torus|lathe|loft|extrude2d|extrude|sweep|merge|group|dir_light|point_light|spot_light|humanoid_base|fitted_|sdf_|trim_sheet|load_mat|crystal_cluster|handle_bar|beam_between|wooden_crate|wooden_barrel|mini_crate|domino_tile|gear|porthole_bezel_z|grille_bar_z|corselet_ring|anim)\s*\(/;
	const meshPipeRe = /\|\s*(mat|trim|collider|extras)\s*\(/;
	const partPropRe = /\.(min|max|center|size)\b/;

	for (const stmt of stmts) {
		const trimmed = stmt.trim();
		if (trimmed.startsWith('import ') || trimmed.startsWith('def ') || trimmed.startsWith('material ')) {
			out.push(stmt);
			continue;
		}
		if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)
			&& !geomCallRe.test(trimmed)
			&& !meshPipeRe.test(trimmed)
			&& !partPropRe.test(trimmed)) {
			out.push(stmt);
		}
	}
	return out.join('\n');
}

export function buildMaterialPreviewSource(matName, currentSource = '', vfsPath = null) {
	if (vfsPath) {
		const safePath = String(vfsPath).replace(/\\/g, '/').replace(/"/g, '\\"');
		return `# Material Shaderball Preview: ${safePath}
import "std/materials.kiln"

material preview_mat = load_mat("${safePath}", tileable=true, uv_scale=(2.0, 2.0))
material plinth_mat = pbr(color="#1d222c", rough=0.55, metal=0.25)

plinth = cyl(0.72, 0.14, segs=36, anchor=bottom)
  | bevel(top_rim, 0.025, segs=3)
  | mat(plinth_mat)

ball = sphere(0.56, segs=40, rings=24)
  | move(y=0.70)
  | smooth(65)
  | mat(preview_mat)

sun  = dir_light(color="#fff4e6", intensity=3.2, dir=(-0.55, -0.82, -0.45))
fill = point_light(color="#8cbaff", intensity=9.0, range=7.0, pos=(1.8, 1.6, 1.4))
`;
	}

	const safeName = String(matName || '').trim();
	const targetMat = resolveMaterialNameInSource(safeName, currentSource) ?? safeName;
	const preamble = extractPreambleForMaterialPreview(currentSource);
	return `# Material Shaderball Preview: ${safeName}
${preamble}

material _preview_plinth = pbr(color="#1d222c", rough=0.55, metal=0.25)

plinth = cyl(0.72, 0.14, segs=36, anchor=bottom)
  | bevel(top_rim, 0.025, segs=3)
  | mat(_preview_plinth)

ball = sphere(0.56, segs=40, rings=24)
  | move(y=0.70)
  | smooth(65)
  | mat(${targetMat})

sun  = dir_light(color="#fff4e6", intensity=3.2, dir=(-0.55, -0.82, -0.45))
fill = point_light(color="#8cbaff", intensity=9.0, range=7.0, pos=(1.8, 1.6, 1.4))
`;
}
