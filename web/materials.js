// Zero-WASM GLB material & embedded texture inspector.
// Parses the binary glTF header, JSON chunk, and BIN bufferViews directly in JS.

export function parseGlbMaterials(glbBytes) {
	if (!glbBytes || glbBytes.byteLength < 20) {
		return { materials: [], blobUrls: [] };
	}
	const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
	if (dv.getUint32(0, true) !== 0x46546C67) {
		return { materials: [], blobUrls: [] };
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
		return { materials: [], blobUrls: [] };
	}

	const blobUrls = [];
	const imageUrls = new Map();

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
				const url = URL.createObjectURL(new Blob([slice], { type: mime }));
				blobUrls.push(url);
				const info = { url, mime, bytes: slice.byteLength };
				imageUrls.set(imgIdx, info);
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
		const addTex = (slot, info) => {
			const img = getImageUrl(info);
			if (img) textures.push({ slot, ...img });
		};
		addTex('Base Color', pbr.baseColorTexture);
		addTex('Normal', m.normalTexture);
		addTex('Metal / Rough', pbr.metallicRoughnessTexture);
		addTex('AO', m.occlusionTexture);
		addTex('Emissive', m.emissiveTexture);
		addTex('Transmission', tr?.transmissionTexture);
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

	return { materials, blobUrls };
}

export function linearToHexColor(rgb) {
	const toHex = (v) => {
		const srgb = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055;
		const n = Math.max(0, Math.min(255, Math.round(srgb * 255)));
		return n.toString(16).padStart(2, '0');
	};
	return `#${toHex(rgb[0] ?? 1)}${toHex(rgb[1] ?? 1)}${toHex(rgb[2] ?? 1)}`;
}

function extractPreambleForMaterialPreview(source) {
	const lines = String(source || '').split('\n');
	const out = [];
	let i = 0;

	const skipBraces = (startIdx) => {
		let depth = 0;
		let started = false;
		let j = startIdx;
		while (j < lines.length) {
			const clean = lines[j].replace(/#.*$/, '');
			for (const ch of clean) {
				if (ch === '{') {
					depth++;
					started = true;
				} else if (ch === '}') {
					depth--;
				}
			}
			out.push(lines[j]);
			j++;
			if (started && depth <= 0) break;
		}
		return j;
	};

	const skipContinuation = (startIdx) => {
		out.push(lines[startIdx]);
		let j = startIdx + 1;
		while (j < lines.length) {
			const t = lines[j].trim();
			if (t.startsWith('|') || t.startsWith(')') || t.startsWith(']') || t.startsWith('for ')) {
				out.push(lines[j]);
				j++;
			} else {
				break;
			}
		}
		return j;
	};

	while (i < lines.length) {
		const raw = lines[i];
		const trimmed = raw.trim();
		if (!trimmed || trimmed.startsWith('#')) {
			i++;
			continue;
		}
		if (trimmed.startsWith('import ') || trimmed.startsWith('def ') || trimmed.startsWith('material ')) {
			if (trimmed.includes('{')) {
				i = skipBraces(i);
			} else {
				i = skipContinuation(i);
			}
			continue;
		}
		// Keep simple scalar/string/list constants (e.g. W = 0.90, band_x = [...]) so material expressions can reference them.
		if (/^[A-Za-z_][A-Za-z0-9_]*\s*=\s*("[^"]*"|'[^']*'|[-+]?\d|\(|\[|true|false|[A-Za-z_][A-Za-z0-9_]*\s*[-+/*])/.test(trimmed)
			&& !/\b(box|cyl|sphere|icosphere|capsule|cone|torus|lathe|loft|extrude|sweep|merge|group|dir_light|point_light|spot_light|humanoid_base|fitted_|sdf_|load_mat)\s*\(/.test(trimmed)) {
			out.push(raw);
			i++;
			continue;
		}
		i++;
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
  | mat(${safeName})

sun  = dir_light(color="#fff4e6", intensity=3.2, dir=(-0.55, -0.82, -0.45))
fill = point_light(color="#8cbaff", intensity=9.0, range=7.0, pos=(1.8, 1.6, 1.4))
`;
}
