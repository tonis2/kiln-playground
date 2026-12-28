// Shareable compressed Kiln script links using native deflate-raw + base64url.
// Format: "z1.<base64url(deflate-raw)>" or "u1.<base64url(raw-utf8)>".

export const MAX_DECOMPRESSED_BYTES = 1024 * 1024;
export const LONG_URL_WARN_CHARS = 8000;

export const BUILTIN_SAMPLE_PATHS = new Set([
	'samples/cobble_pbr.ktx2',
	'samples/terracotta_tile.ktx2',
	'samples/wood_trim.ktx2',
	'samples/iron_trim.ktx2',
]);

const BASE64_CHUNK_SIZE = 8192;
const ASSET_EXT_RE = /\.(?:ktx2|png|jpe?g|kiln)$/i;

function normalizeRefPath(raw) {
	let s = String(raw ?? '').trim().replace(/\\/g, '/').replace(/\/+/g, '/');
	while (s.startsWith('./')) s = s.slice(2);
	while (s.startsWith('/')) s = s.slice(1);
	return s;
}

function bytesToBase64Url(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_SIZE) {
		const slice = bytes.subarray(i, Math.min(i + BASE64_CHUNK_SIZE, bytes.byteLength));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input) {
	const clean = String(input ?? '').replace(/\s+/g, '');
	if (clean.length === 0) return new Uint8Array(0);
	if (!/^[A-Za-z0-9\-_]+={0,2}$/.test(clean)) {
		throw new Error('Invalid base64url characters');
	}
	let b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
	const rem = b64.length % 4;
	if (rem === 1) throw new Error('Invalid base64url length');
	if (rem > 0) b64 += '='.repeat(4 - rem);
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function transformBytes(bytes, stream, maxOutBytes = Infinity) {
	const writer = stream.writable.getWriter();
	const reader = stream.readable.getReader();

	const writePromise = (async () => {
		try {
			await writer.write(bytes);
			await writer.close();
		} catch {
			// Stream may be cancelled early by reader (e.g. size cap exceeded).
		}
	})();

	const chunks = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxOutBytes) {
				await reader.cancel().catch(() => {});
				throw new Error('Shared script exceeds maximum allowed size.');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	await writePromise;

	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

export async function encodeKilnScript(source) {
	const raw = new TextEncoder().encode(String(source ?? ''));
	if (typeof CompressionStream === 'function' && raw.byteLength > 0) {
		const compressed = await transformBytes(raw, new CompressionStream('deflate-raw'));
		if (compressed.byteLength < raw.byteLength) {
			return `z1.${bytesToBase64Url(compressed)}`;
		}
	}
	return `u1.${bytesToBase64Url(raw)}`;
}

export async function decodeKilnScript(encoded) {
	let s = String(encoded ?? '').trim();
	if (
		s.length >= 2 &&
		((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
	) {
		s = s.slice(1, -1).trim();
	}

	if (s.startsWith('z1.')) {
		if (typeof DecompressionStream !== 'function') {
			throw new Error('Browser does not support DecompressionStream.');
		}
		try {
			const compressed = base64UrlToBytes(s.slice(3));
			if (compressed.byteLength === 0) {
				throw new Error('Empty compressed payload');
			}
			const raw = await transformBytes(
				compressed,
				new DecompressionStream('deflate-raw'),
				MAX_DECOMPRESSED_BYTES,
			);
			return new TextDecoder('utf-8', { fatal: true }).decode(raw);
		} catch (err) {
			if (err?.message === 'Shared script exceeds maximum allowed size.') {
				throw err;
			}
			throw new Error('Could not decode shared Kiln script.');
		}
	}

	if (s.startsWith('u1.')) {
		try {
			const raw = base64UrlToBytes(s.slice(3));
			if (raw.byteLength > MAX_DECOMPRESSED_BYTES) {
				throw new Error('Shared script exceeds maximum allowed size.');
			}
			return new TextDecoder('utf-8', { fatal: true }).decode(raw);
		} catch (err) {
			if (err?.message === 'Shared script exceeds maximum allowed size.') {
				throw err;
			}
			throw new Error('Could not decode shared Kiln script.');
		}
	}

	throw new Error('Unsupported or invalid shared Kiln link format.');
}

export function buildShareUrl(encoded, currentLocation = location) {
	const url = new URL(`${currentLocation.origin}${currentLocation.pathname}`);
	url.searchParams.set('kiln', encoded);
	return url.toString();
}

export function readShareParam(currentLocation = location) {
	const q = new URLSearchParams(currentLocation.search).get('kiln');
	if (q && q.trim()) return q.trim();
	if (currentLocation.hash && currentLocation.hash.startsWith('#kiln=')) {
		const h = new URLSearchParams(currentLocation.hash.slice(1)).get('kiln');
		if (h && h.trim()) return h.trim();
	}
	return null;
}

function stripLineComments(source) {
	const lines = String(source ?? '').split('\n');
	const out = [];
	for (const line of lines) {
		let quote = null;
		let escaped = false;
		let cut = line.length;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i];
			if (quote) {
				if (escaped) {
					escaped = false;
				} else if (ch === '\\') {
					escaped = true;
				} else if (ch === quote) {
					quote = null;
				}
			} else if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === '#') {
				cut = i;
				break;
			}
		}
		out.push(line.slice(0, cut));
	}
	return out.join('\n');
}

function extractQuotedStrings(code) {
	const matches = [];
	const re = /(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
	let m;
	while ((m = re.exec(code)) !== null) {
		matches.push(m[2]);
	}
	return matches;
}

export function scriptUsesSamples(source) {
	const code = stripLineComments(source);
	for (const lit of extractQuotedStrings(code)) {
		const norm = normalizeRefPath(lit);
		if (BUILTIN_SAMPLE_PATHS.has(norm)) return true;
	}
	return false;
}

export function findUnsharedAssetRefs(source) {
	const code = stripLineComments(source);
	const found = new Set();

	const addIfLocal = (raw, { allowStd = false } = {}) => {
		const norm = normalizeRefPath(raw);
		if (!norm) return;
		if (allowStd && norm.startsWith('std/')) return;
		if (BUILTIN_SAMPLE_PATHS.has(norm)) return;
		found.add(norm);
	};

	const importRe = /\bimport\s+(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
	let m;
	while ((m = importRe.exec(code)) !== null) {
		addIfLocal(m[2], { allowStd: true });
	}

	const loadMatRe = /\bload_mat\s*\(\s*(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
	while ((m = loadMatRe.exec(code)) !== null) {
		addIfLocal(m[2], { allowStd: false });
	}

	for (const lit of extractQuotedStrings(code)) {
		const norm = normalizeRefPath(lit);
		if (!norm || norm.startsWith('std/')) continue;
		if (ASSET_EXT_RE.test(norm)) {
			addIfLocal(norm, { allowStd: true });
		}
	}

	return Array.from(found);
}
