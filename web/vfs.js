// Raw-byte Virtual File System for browser-supplied textures (.png, .jpg, .ktx2) and .kiln modules.
// Persists raw Uint8Array blobs in IndexedDB with an automatic in-memory fallback.

const DB_NAME = 'kiln-playground-vfs';
const STORE_NAME = 'files';

export function normalizeVfsPath(raw) {
	if (!raw) return '';
	let s = String(raw).replace(/\\/g, '/').replace(/\/+/g, '/');
	while (s.startsWith('./')) s = s.slice(2);
	while (s.startsWith('/')) s = s.slice(1);
	while (s.endsWith('/')) s = s.slice(0, -1);
	return s;
}

export function detectAssetFormat(path, bytes) {
	if (bytes && bytes.length >= 12) {
		// KTX2 magic: 0xAB 4B 54 58 20 32 30 BB 0D 0A 1A 0A
		if (
			bytes[0] === 0xAB && bytes[1] === 0x4B && bytes[2] === 0x54 && bytes[3] === 0x58 &&
			bytes[4] === 0x20 && bytes[5] === 0x32 && bytes[6] === 0x30 && bytes[7] === 0xBB &&
			bytes[8] === 0x0D && bytes[9] === 0x0A && bytes[10] === 0x1A && bytes[11] === 0x0A
		) {
			return 'KTX2';
		}
		if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'PNG';
		if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'JPG';
	}
	const lower = String(path).toLowerCase();
	if (lower.endsWith('.ktx2')) return 'KTX2';
	if (lower.endsWith('.png')) return 'PNG';
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'JPG';
	if (lower.endsWith('.kiln')) return 'KILN';
	return 'BIN';
}

function openDb() {
	if (typeof indexedDB === 'undefined') return Promise.resolve(null);
	return new Promise((resolve) => {
		try {
			const req = indexedDB.open(DB_NAME, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME, { keyPath: 'path' });
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

export class BrowserVfs {
	constructor({ onChange, syncWorker } = {}) {
		this.entries = new Map(); // path -> { path, bytes: Uint8Array, format, size, source }
		this.dbPromise = null;
		this.onChange = onChange ?? (() => {});
		this.syncWorker = syncWorker ?? (async () => {});
	}

	async init() {
		this.dbPromise = openDb();
		const db = await this.dbPromise;
		if (!db) return;
		await new Promise((resolve) => {
			try {
				const tx = db.transaction(STORE_NAME, 'readonly');
				const store = tx.objectStore(STORE_NAME);
				const req = store.getAll();
				req.onsuccess = () => {
					for (const rec of req.result || []) {
						if (!rec?.path || !rec?.bytes) continue;
						const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
						this.entries.set(rec.path, {
							path: rec.path,
							bytes,
							format: rec.format ?? detectAssetFormat(rec.path, bytes),
							size: bytes.byteLength,
							source: rec.source ?? 'saved',
						});
					}
					resolve();
				};
				req.onerror = () => resolve();
			} catch {
				resolve();
			}
		});
		if (this.entries.size > 0) {
			await this.syncAllToWorker();
		}
		this.onChange();
	}

	async _dbPut(record) {
		const db = this.dbPromise ? await this.dbPromise : null;
		if (!db) return;
		await new Promise((resolve) => {
			try {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).put(record);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async _dbDelete(path) {
		const db = this.dbPromise ? await this.dbPromise : null;
		if (!db) return;
		await new Promise((resolve) => {
			try {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).delete(path);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async _dbClear() {
		const db = this.dbPromise ? await this.dbPromise : null;
		if (!db) return;
		await new Promise((resolve) => {
			try {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).clear();
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async put(rawPath, inputBytes, meta = {}) {
		const path = normalizeVfsPath(rawPath);
		if (!path) throw new Error('VFS path cannot be empty');
		const bytes = inputBytes instanceof Uint8Array
			? inputBytes.slice()
			: new Uint8Array(inputBytes);
		const format = meta.format ?? detectAssetFormat(path, bytes);
		const entry = {
			path,
			bytes,
			format,
			size: bytes.byteLength,
			source: meta.source ?? 'memory',
		};
		this.entries.set(path, entry);
		await this._dbPut(entry);
		await this.syncWorker({ type: 'vfs_put', path, bytes: bytes.slice() });
		this.onChange();
		return entry;
	}

	async remove(rawPath) {
		const path = normalizeVfsPath(rawPath);
		if (!path || !this.entries.has(path)) return false;
		this.entries.delete(path);
		await this._dbDelete(path);
		await this.syncWorker({ type: 'vfs_remove', path });
		this.onChange();
		return true;
	}

	async clear() {
		this.entries.clear();
		await this._dbClear();
		await this.syncWorker({ type: 'vfs_clear' });
		this.onChange();
	}

	get(rawPath) {
		return this.entries.get(normalizeVfsPath(rawPath)) ?? null;
	}

	has(rawPath) {
		return this.entries.has(normalizeVfsPath(rawPath));
	}

	list() {
		return Array.from(this.entries.values())
			.map(({ path, format, size, source }) => ({ path, format, size, source }))
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	async syncAllToWorker() {
		const files = Array.from(this.entries.values()).map((e) => ({
			path: e.path,
			bytes: e.bytes.slice(),
		}));
		await this.syncWorker({ type: 'vfs_sync', files });
	}

	async loadFromUrl(url, rawPath) {
		const cleanUrl = String(url).trim();
		if (!cleanUrl) throw new Error('URL is required');
		const resp = await fetch(cleanUrl);
		if (!resp.ok) {
			throw new Error(`Failed to fetch ${cleanUrl} (HTTP ${resp.status})`);
		}
		const buf = await resp.arrayBuffer();
		let targetPath = normalizeVfsPath(rawPath);
		if (!targetPath) {
			try {
				const u = new URL(cleanUrl, location.href);
				const seg = u.pathname.split('/').filter(Boolean).pop();
				targetPath = seg || 'asset.bin';
			} catch {
				targetPath = cleanUrl.split('/').filter(Boolean).pop() || 'asset.bin';
			}
		}
		return this.put(targetPath, new Uint8Array(buf), { source: 'url' });
	}

	async loadFromFiles(fileList, prefix = '') {
		const cleanPrefix = normalizeVfsPath(prefix);
		const added = [];
		for (const file of Array.from(fileList || [])) {
			const buf = await file.arrayBuffer();
			const rel = file.webkitRelativePath || file.name;
			const fullPath = cleanPrefix ? `${cleanPrefix}/${rel}` : rel;
			added.push(await this.put(fullPath, new Uint8Array(buf), { source: 'file' }));
		}
		return added;
	}

	async ensureSamplePack() {
		const samples = [
			{ url: './samples/cobble_pbr.ktx2', path: 'samples/cobble_pbr.ktx2' },
			{ url: './samples/terracotta_tile.ktx2', path: 'samples/terracotta_tile.ktx2' },
			{ url: './samples/wood_trim.ktx2', path: 'samples/wood_trim.ktx2' },
			{ url: './samples/iron_trim.ktx2', path: 'samples/iron_trim.ktx2' },
		];
		const loaded = [];
		for (const s of samples) {
			if (this.has(s.path)) {
				loaded.push(this.get(s.path));
				continue;
			}
			const resp = await fetch(s.url);
			if (!resp.ok) throw new Error(`Failed to load sample ${s.url} (HTTP ${resp.status})`);
			const bytes = new Uint8Array(await resp.arrayBuffer());
			loaded.push(await this.put(s.path, bytes, { source: 'sample' }));
		}
		return loaded;
	}
}
