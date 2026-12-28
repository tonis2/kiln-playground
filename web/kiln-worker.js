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

self.onmessage = async ({ data }) => {
	const id = data?.id ?? 0;
	const t0 = performance.now();
	try {
		const w = await ensureInit();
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
					data.bakeRes ?? 256,
					data.flags ?? 0
				);
			} else {
				rc = w.kiln_eval_glb(ptr, srcBytes.length, data.bakeRes ?? 256, data.flags ?? 0);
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
