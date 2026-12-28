const enc = new TextEncoder();
const dec = new TextDecoder();

let wasm = null;
let initPromise = null;

async function ensureInit() {
	if (wasm) return wasm;
	if (!initPromise) {
		initPromise = (async () => {
			const response = await fetch('./kiln_wasm.wasm');
			if (!response.ok) {
				throw new Error(`Failed to load kiln_wasm.wasm (HTTP ${response.status})`);
			}
			const { instance } = await WebAssembly.instantiateStreaming(response, {});
			if (instance.exports._initialize) {
				instance.exports._initialize();
			}
			wasm = instance.exports;
			return wasm;
		})();
	}
	return initPromise;
}

function readBytes(ptrFn, lenFn) {
	const len = lenFn();
	if (!len) return new Uint8Array(0);
	return new Uint8Array(wasm.memory.buffer, ptrFn(), len).slice();
}

function vfsPutOne(w, path, bytes) {
	const pathBytes = enc.encode(path ?? '');
	const dataBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
	const pPtr = w.kiln_alloc(pathBytes.length);
	const dPtr = dataBytes.length > 0 ? w.kiln_alloc(dataBytes.length) : 0;
	try {
		if (pathBytes.length > 0) new Uint8Array(w.memory.buffer, pPtr, pathBytes.length).set(pathBytes);
		if (dataBytes.length > 0) new Uint8Array(w.memory.buffer, dPtr, dataBytes.length).set(dataBytes);
		return w.kiln_vfs_put(pPtr, pathBytes.length, dPtr, dataBytes.length);
	} finally {
		if (pPtr) w.kiln_free(pPtr);
		if (dPtr) w.kiln_free(dPtr);
	}
}

function vfsRemoveOne(w, path) {
	const pathBytes = enc.encode(path ?? '');
	const pPtr = w.kiln_alloc(pathBytes.length);
	try {
		if (pathBytes.length > 0) new Uint8Array(w.memory.buffer, pPtr, pathBytes.length).set(pathBytes);
		return w.kiln_vfs_remove(pPtr, pathBytes.length);
	} finally {
		if (pPtr) w.kiln_free(pPtr);
	}
}

self.onmessage = async ({ data }) => {
	const id = data?.id ?? 0;
	const t0 = performance.now();
	try {
		const w = await ensureInit();

		if (data.type === 'vfs_put') {
			const rc = vfsPutOne(w, data.path, data.bytes);
			w.kiln_clear_cache?.();
			self.postMessage({ id, ok: rc === 0, count: w.kiln_vfs_count?.() ?? 0 });
			return;
		}
		if (data.type === 'vfs_remove') {
			const rc = vfsRemoveOne(w, data.path);
			w.kiln_clear_cache?.();
			self.postMessage({ id, ok: rc === 0, count: w.kiln_vfs_count?.() ?? 0 });
			return;
		}
		if (data.type === 'vfs_clear') {
			w.kiln_vfs_clear?.();
			w.kiln_clear_cache?.();
			self.postMessage({ id, ok: true, count: 0 });
			return;
		}
		if (data.type === 'vfs_sync') {
			w.kiln_vfs_clear?.();
			for (const f of data.files || []) {
				vfsPutOne(w, f.path, f.bytes);
			}
			w.kiln_clear_cache?.();
			self.postMessage({ id, ok: true, count: w.kiln_vfs_count?.() ?? 0 });
			return;
		}
		if (data.type === 'decode_ktx2') {
			if (!w.kiln_decode_ktx2_rgba) {
				self.postMessage({ id, ok: false, error: 'kiln_decode_ktx2_rgba not exported', elapsedMs: performance.now() - t0 });
				return;
			}
			const raw = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes ?? []);
			const dPtr = raw.byteLength > 0 ? w.kiln_alloc(raw.byteLength) : 0;
			if (raw.byteLength > 0 && dPtr === 0) {
				self.postMessage({ id, ok: false, error: 'WASM allocation failed', elapsedMs: performance.now() - t0 });
				return;
			}
			try {
				if (raw.byteLength > 0) {
					new Uint8Array(w.memory.buffer, dPtr, raw.byteLength).set(raw);
				}
				const rc = w.kiln_decode_ktx2_rgba(dPtr, raw.byteLength);
				const elapsedMs = performance.now() - t0;
				if (rc !== 0) {
					const err = dec.decode(readBytes(w.kiln_error_ptr, w.kiln_error_len)) || `KTX2 decode error code ${rc}`;
					self.postMessage({ id, ok: false, code: rc, error: err, elapsedMs });
					return;
				}
				const bytes = readBytes(w.kiln_result_ptr, w.kiln_result_len);
				const infoRaw = dec.decode(readBytes(w.kiln_info_ptr, w.kiln_info_len));
				const info = infoRaw ? JSON.parse(infoRaw) : {};
				self.postMessage({ id, ok: true, type: 'decode_ktx2', bytes, info, elapsedMs }, [bytes.buffer]);
			} finally {
				if (dPtr) w.kiln_free(dPtr);
				w.kiln_reset();
			}
			return;
		}
		if (data.type === 'get_spec') {
			if (!w.kiln_get_spec) {
				self.postMessage({ id, ok: false, error: 'kiln_get_spec not exported', elapsedMs: performance.now() - t0 });
				return;
			}
			const tBytes = enc.encode(data.topic ?? '');
			const tPtr = tBytes.length > 0 ? w.kiln_alloc(tBytes.length) : 0;
			try {
				if (tBytes.length > 0) new Uint8Array(w.memory.buffer, tPtr, tBytes.length).set(tBytes);
				const rc = w.kiln_get_spec(tPtr, tBytes.length);
				const elapsedMs = performance.now() - t0;
				if (rc !== 0) {
					const err = dec.decode(readBytes(w.kiln_error_ptr, w.kiln_error_len)) || `Spec lookup failed (code ${rc})`;
					self.postMessage({ id, ok: false, code: rc, error: err, elapsedMs });
					return;
				}
				const text = dec.decode(readBytes(w.kiln_result_ptr, w.kiln_result_len));
				self.postMessage({ id, ok: true, type: 'get_spec', text, elapsedMs });
			} finally {
				if (tPtr) w.kiln_free(tPtr);
				w.kiln_reset();
			}
			return;
		}
		if (data.type === 'get_std') {
			if (!w.kiln_get_std) {
				self.postMessage({ id, ok: false, error: 'kiln_get_std not exported', elapsedMs: performance.now() - t0 });
				return;
			}
			const nBytes = enc.encode(data.name ?? '');
			const nPtr = nBytes.length > 0 ? w.kiln_alloc(nBytes.length) : 0;
			try {
				if (nBytes.length > 0) new Uint8Array(w.memory.buffer, nPtr, nBytes.length).set(nBytes);
				const rc = w.kiln_get_std(nPtr, nBytes.length);
				const elapsedMs = performance.now() - t0;
				if (rc !== 0) {
					const err = dec.decode(readBytes(w.kiln_error_ptr, w.kiln_error_len)) || `Std lookup failed (code ${rc})`;
					self.postMessage({ id, ok: false, code: rc, error: err, elapsedMs });
					return;
				}
				const text = dec.decode(readBytes(w.kiln_result_ptr, w.kiln_result_len));
				self.postMessage({ id, ok: true, type: 'get_std', text, elapsedMs });
			} finally {
				if (nPtr) w.kiln_free(nPtr);
				w.kiln_reset();
			}
			return;
		}
		if (data.type === 'inspect') {
			if (!w.kiln_inspect_json) {
				self.postMessage({ id, ok: false, error: 'kiln_inspect_json not exported', elapsedMs: performance.now() - t0 });
				return;
			}
			const sBytes = enc.encode(data.source ?? '');
			const pBytes = enc.encode(data.part ?? '');
			const sPtr = sBytes.length > 0 ? w.kiln_alloc(sBytes.length) : 0;
			const pPtr = pBytes.length > 0 ? w.kiln_alloc(pBytes.length) : 0;
			try {
				if (sBytes.length > 0 && sPtr === 0) {
					self.postMessage({ id, ok: false, error: 'WASM allocation failed', elapsedMs: performance.now() - t0 });
					return;
				}
				if (pBytes.length > 0 && pPtr === 0) {
					self.postMessage({ id, ok: false, error: 'WASM allocation failed', elapsedMs: performance.now() - t0 });
					return;
				}
				if (sBytes.length > 0) new Uint8Array(w.memory.buffer, sPtr, sBytes.length).set(sBytes);
				if (pBytes.length > 0) new Uint8Array(w.memory.buffer, pPtr, pBytes.length).set(pBytes);
				const rc = w.kiln_inspect_json(sPtr, sBytes.length, pPtr, pBytes.length, data.flags ?? 1);
				const elapsedMs = performance.now() - t0;
				if (rc !== 0) {
					const err = dec.decode(readBytes(w.kiln_error_ptr, w.kiln_error_len)) || `Inspect failed (code ${rc})`;
					self.postMessage({ id, ok: false, code: rc, error: err, elapsedMs });
					return;
				}
				const raw = dec.decode(readBytes(w.kiln_result_ptr, w.kiln_result_len));
				const report = raw ? JSON.parse(raw) : {};
				self.postMessage({ id, ok: true, type: 'inspect', report, elapsedMs });
			} finally {
				if (sPtr) w.kiln_free(sPtr);
				if (pPtr) w.kiln_free(pPtr);
				w.kiln_reset();
			}
			return;
		}

		const srcBytes = enc.encode(data.source ?? '');
		const ptr = w.kiln_alloc(srcBytes.length);
		if (srcBytes.length > 0 && ptr === 0) {
			self.postMessage({ id, ok: false, error: 'WASM allocation failed', elapsedMs: performance.now() - t0 });
			return;
		}
		try {
			if (srcBytes.length > 0) {
				new Uint8Array(w.memory.buffer, ptr, srcBytes.length).set(srcBytes);
			}
			let rc = 1;
			if (data.type === 'preview_rgba') {
				rc = w.kiln_eval_preview_rgba(
					ptr,
					srcBytes.length,
					data.width ?? 512,
					data.height ?? 512,
					data.viewOrd ?? 1,
					data.channelOrd ?? 0,
					data.bakeRes ?? 512,
					data.flags ?? 0
				);
			} else if (w.kiln_eval_glb_ex) {
				rc = w.kiln_eval_glb_ex(
					ptr,
					srcBytes.length,
					data.bakeRes ?? 512,
					data.flags ?? 0,
					data.texFormatOrd ?? 0,
					data.ktxQuality ?? 0,
					data.aoSamples ?? 0,
					data.lods ?? 0,
					data.lodRatio ?? 0
				);
			} else {
				rc = w.kiln_eval_glb(ptr, srcBytes.length, data.bakeRes ?? 512, data.flags ?? 0);
			}

			const elapsedMs = performance.now() - t0;
			if (rc !== 0) {
				const err = dec.decode(readBytes(w.kiln_error_ptr, w.kiln_error_len)) || `Kiln error code ${rc}`;
				self.postMessage({ id, ok: false, code: rc, error: err, elapsedMs });
				return;
			}

			const bytes = readBytes(w.kiln_result_ptr, w.kiln_result_len);
			const infoRaw = dec.decode(readBytes(w.kiln_info_ptr, w.kiln_info_len));
			const info = infoRaw ? JSON.parse(infoRaw) : {};
			self.postMessage({ id, ok: true, type: data.type, bytes, info, elapsedMs }, [bytes.buffer]);
		} finally {
			if (ptr) w.kiln_free(ptr);
			w.kiln_reset();
		}
	} catch (err) {
		self.postMessage({
			id,
			ok: false,
			error: err?.message ? String(err.message) : String(err),
			elapsedMs: performance.now() - t0,
		});
	}
};
