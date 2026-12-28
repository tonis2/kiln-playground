#!/usr/bin/env node
// Zero-dependency local MCP bridge for Kiln Playground.
// Speaks MCP Streamable HTTP on POST /mcp (or --stdio) and RFC 6455 WebSocket on GET /ws
// so local AI agents can edit code, upload textures/KTX2, control the camera/physics,
// and capture screenshots directly from an open browser tab.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../web');
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const args = process.argv.slice(2);
function getFlagValue(name, fallback) {
	const idx = args.indexOf(name);
	if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
	return fallback;
}
const HOST = getFlagValue('--host', '127.0.0.1');
const PORT = Number(getFlagValue('--port', '8080'));
const SERVE_WEB = args.includes('--serve');
const STDIO_MODE = args.includes('--stdio');

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.mjs': 'application/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.ktx2': 'application/octet-stream',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.kiln': 'text/plain; charset=utf-8',
};

const TOOLS = [
	{
		name: 'get_code',
		description: 'Read the active Kiln script, preset id, dirty state, and bake settings from the browser editor.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: 'set_code',
		description: 'Write Kiln code into the live browser editor and optionally rebuild the GLB right away.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Complete .kiln script source.' },
				rebuild: { type: 'boolean', description: 'Rebuild the GLB after updating the editor (default true).' },
				bake: { type: 'boolean', description: 'Optional override for Bake PBR checkbox.' },
				bake_res: { type: 'integer', description: 'Optional override for bake resolution (128, 256, 512, 1024).' },
				fast_bake: { type: 'boolean', description: 'Optional override for Fast bake checkbox.' },
			},
			required: ['code'],
		},
	},
	{
		name: 'rebuild',
		description: 'Trigger a GLB rebuild of the current browser editor code.',
		inputSchema: {
			type: 'object',
			properties: {
				bake: { type: 'boolean' },
				bake_res: { type: 'integer' },
				fast_bake: { type: 'boolean' },
			},
		},
	},
	{
		name: 'get_scene_info',
		description: 'Return build stats, glTF materials, VFS assets, camera pose, viewport flags, and shading mode.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: 'put_asset',
		description: 'Upload raw bytes (PNG, JPEG, KTX2, or .kiln module) into the browser VFS and sync to kiln_wasm.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Normalized virtual path, e.g. textures/brick.ktx2.' },
				base64: { type: 'string', description: 'Base64-encoded raw file bytes.' },
			},
			required: ['path', 'base64'],
		},
	},
	{
		name: 'remove_asset',
		description: 'Remove an uploaded file from the browser VFS.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string' },
			},
			required: ['path'],
		},
	},
	{
		name: 'set_view',
		description: 'Control the live WebGPU camera, shading mode, overlay toggles, or physics simulation.',
		inputSchema: {
			type: 'object',
			properties: {
				yaw: { type: 'number' },
				pitch: { type: 'number' },
				distance: { type: 'number' },
				target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
				reset_camera: { type: 'boolean' },
				shading_mode: { type: 'integer', description: '0=PBR, 1=Albedo, 2=Normal, 3=Roughness, 4=Metallic, 5=AO.' },
				grid: { type: 'boolean' },
				colliders: { type: 'boolean' },
				lights: { type: 'boolean' },
				wireframe: { type: 'boolean' },
				studio: { type: 'boolean' },
				anim_play: { type: 'boolean' },
				physics: { type: 'string', enum: ['play', 'pause', 'drop_test', 'reset'] },
			},
		},
	},
	{
		name: 'capture_screenshot',
		description: 'Capture a PNG screenshot of the live WebGPU viewport canvas immediately after rendering a frame.',
		inputSchema: { type: 'object', properties: {} },
	},
];

// Minimal RFC 6455 WebSocket helper (server side).
let browserSocket = null;
let callSeq = 1;
const pendingCalls = new Map();

function wsSendFrame(socket, opcode, payloadBuf) {
	if (!socket || socket.destroyed) return;
	const len = payloadBuf.length;
	let header;
	if (len < 126) {
		header = Buffer.allocUnsafe(2);
		header[0] = 0x80 | opcode;
		header[1] = len;
	} else if (len < 65536) {
		header = Buffer.allocUnsafe(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.allocUnsafe(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	socket.write(Buffer.concat([header, payloadBuf]));
}

function wsSendText(socket, text) {
	wsSendFrame(socket, 0x01, Buffer.from(text, 'utf8'));
}

function handleBrowserMessage(text) {
	let msg;
	try {
		msg = JSON.parse(text);
	} catch {
		return;
	}
	if (msg?.type === 'result' && msg.id != null) {
		const entry = pendingCalls.get(msg.id);
		if (!entry) return;
		pendingCalls.delete(msg.id);
		clearTimeout(entry.timer);
		if (msg.ok) entry.resolve(msg.result);
		else entry.reject(new Error(msg.error || 'Browser call failed'));
	}
}

function rejectAllPending(reason) {
	for (const [, entry] of pendingCalls) {
		clearTimeout(entry.timer);
		entry.reject(new Error(reason));
	}
	pendingCalls.clear();
}

function callBrowser(method, params = {}, timeoutMs = 60000) {
	if (!browserSocket || browserSocket.destroyed) {
		return Promise.reject(new Error('No browser tab connected. Open Kiln Playground and click MCP -> Connect.'));
	}
	const id = callSeq++;
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			pendingCalls.delete(id);
			reject(new Error(`Timed out waiting for browser response to '${method}'`));
		}, timeoutMs);
		pendingCalls.set(id, { resolve, reject, timer });
		wsSendText(browserSocket, JSON.stringify({ type: 'call', id, method, params }));
	});
}

function attachWebSocket(req, socket, head) {
	const key = req.headers['sec-websocket-key'];
	if (!key) {
		socket.destroy();
		return;
	}
	const accept = crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');
	socket.write(
		'HTTP/1.1 101 Switching Protocols\r\n' +
		'Upgrade: websocket\r\n' +
		'Connection: Upgrade\r\n' +
		`Sec-WebSocket-Accept: ${accept}\r\n\r\n`
	);

	if (browserSocket && browserSocket !== socket && !browserSocket.destroyed) {
		try {
			wsSendFrame(browserSocket, 0x08, Buffer.alloc(0));
			browserSocket.destroy();
		} catch {
			// ignore
		}
		rejectAllPending('Browser connection replaced by a new tab');
	}
	browserSocket = socket;
	if (!STDIO_MODE) {
		process.stderr.write('[mcp-bridge] Browser tab connected\n');
	}

	let rx = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
	let fragChunks = [];
	let fragOpcode = 0;

	const processFrames = () => {
		while (rx.length >= 2) {
			const b0 = rx[0];
			const b1 = rx[1];
			const fin = (b0 & 0x80) !== 0;
			const opcode = b0 & 0x0F;
			const masked = (b1 & 0x80) !== 0;
			let payloadLen = b1 & 0x7F;
			let off = 2;

			if (payloadLen === 126) {
				if (rx.length < 4) return;
				payloadLen = rx.readUInt16BE(2);
				off = 4;
			} else if (payloadLen === 127) {
				if (rx.length < 10) return;
				const big = rx.readBigUInt64BE(2);
				if (big > BigInt(64 * 1024 * 1024)) {
					socket.destroy();
					return;
				}
				payloadLen = Number(big);
				off = 10;
			}

			const maskLen = masked ? 4 : 0;
			if (rx.length < off + maskLen + payloadLen) return;

			let maskKey = null;
			if (masked) {
				maskKey = rx.subarray(off, off + 4);
				off += 4;
			}
			const payload = Buffer.from(rx.subarray(off, off + payloadLen));
			rx = rx.subarray(off + payloadLen);

			if (masked) {
				for (let i = 0; i < payload.length; i++) {
					payload[i] ^= maskKey[i & 3];
				}
			}

			if (opcode === 0x08) {
				wsSendFrame(socket, 0x08, Buffer.alloc(0));
				socket.end();
				return;
			}
			if (opcode === 0x09) {
				wsSendFrame(socket, 0x0A, payload);
				continue;
			}
			if (opcode === 0x0A) {
				continue;
			}
			if (opcode === 0x01 || opcode === 0x02) {
				if (fin) {
					if (opcode === 0x01) handleBrowserMessage(payload.toString('utf8'));
				} else {
					fragOpcode = opcode;
					fragChunks = [payload];
				}
			} else if (opcode === 0x00) {
				fragChunks.push(payload);
				if (fin) {
					const full = Buffer.concat(fragChunks);
					fragChunks = [];
					if (fragOpcode === 0x01) handleBrowserMessage(full.toString('utf8'));
					fragOpcode = 0;
				}
			}
		}
	};

	if (rx.length > 0) processFrames();
	socket.on('data', (chunk) => {
		rx = Buffer.concat([rx, chunk]);
		processFrames();
	});
	socket.on('close', () => {
		if (browserSocket === socket) {
			browserSocket = null;
			rejectAllPending('Browser tab disconnected');
			if (!STDIO_MODE) process.stderr.write('[mcp-bridge] Browser tab disconnected\n');
		}
	});
	socket.on('error', () => {
		if (browserSocket === socket) {
			browserSocket = null;
			rejectAllPending('Browser WebSocket error');
		}
	});
}

async function callTool(name, params) {
	if (name === 'capture_screenshot') {
		const res = await callBrowser('capture_screenshot', params, 30000);
		if (!res?.pngBase64) {
			throw new Error('Browser did not return PNG image data');
		}
		return {
			content: [
				{
					type: 'image',
					mimeType: 'image/png',
					data: res.pngBase64,
				},
				{
					type: 'text',
					text: `Captured ${res.width ?? '?'}x${res.height ?? '?'} (${res.mode ?? 'webgpu'}) viewport frame.`,
				},
			],
		};
	}

	const res = await callBrowser(name, params);
	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(res, null, 2),
			},
		],
	};
}

async function handleJsonRpc(msg) {
	if (!msg || typeof msg !== 'object') return null;
	const { id, method, params } = msg;

	if (method === 'notifications/initialized' || id === undefined) {
		return null;
	}

	try {
		switch (method) {
			case 'initialize':
				return {
					jsonrpc: '2.0',
					id,
					result: {
						protocolVersion: '2025-03-26',
						capabilities: { tools: {} },
						serverInfo: { name: 'kiln-playground-mcp-bridge', version: '1.0.0' },
					},
				};
			case 'ping':
				return { jsonrpc: '2.0', id, result: {} };
			case 'tools/list':
				return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
			case 'tools/call': {
				const toolName = params?.name;
				const toolArgs = params?.arguments ?? {};
				try {
					const result = await callTool(toolName, toolArgs);
					return { jsonrpc: '2.0', id, result };
				} catch (err) {
					return {
						jsonrpc: '2.0',
						id,
						result: {
							isError: true,
							content: [{ type: 'text', text: err?.message ?? String(err) }],
						},
					};
				}
			}
			default:
				return {
					jsonrpc: '2.0',
					id,
					error: { code: -32601, message: `Method not found: ${method}` },
				};
		}
	} catch (err) {
		return {
			jsonrpc: '2.0',
			id,
			error: { code: -32603, message: err?.message ?? String(err) },
		};
	}
}

function serveStatic(req, res) {
	const urlPath = (req.url || '/').split('?')[0];
	const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
	const target = path.resolve(WEB_DIR, rel);
	if (!target.startsWith(WEB_DIR)) {
		res.writeHead(403);
		res.end('Forbidden');
		return;
	}
	fs.stat(target, (err, st) => {
		if (err || !st.isFile()) {
			res.writeHead(404);
			res.end('Not found');
			return;
		}
		const ext = path.extname(target).toLowerCase();
		res.writeHead(200, {
			'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
			'Cache-Control': 'no-cache',
		});
		fs.createReadStream(target).pipe(res);
	});
}

function setCors(res) {
	res.setHeader('Access-Control-Allow-Origin', '*');
	res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
	res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
}

const server = http.createServer((req, res) => {
	setCors(res);
	if (req.method === 'OPTIONS') {
		res.writeHead(204);
		res.end();
		return;
	}

	const urlPath = (req.url || '/').split('?')[0];
	if (urlPath === '/health' && req.method === 'GET') {
		res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify({ ok: true, browserConnected: Boolean(browserSocket && !browserSocket.destroyed) }));
		return;
	}

	if (urlPath === '/mcp' && req.method === 'POST') {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', async () => {
			let payload;
			try {
				payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			} catch {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
				return;
			}
			const reply = await handleJsonRpc(payload);
			if (!reply) {
				res.writeHead(202);
				res.end();
				return;
			}
			res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify(reply));
		});
		return;
	}

	if (SERVE_WEB && req.method === 'GET') {
		serveStatic(req, res);
		return;
	}

	res.writeHead(404, { 'Content-Type': 'text/plain' });
	res.end('Kiln Playground MCP bridge. Endpoints: GET /health, GET /ws, POST /mcp');
});

server.on('upgrade', (req, socket, head) => {
	const urlPath = (req.url || '/').split('?')[0];
	if (urlPath === '/ws') {
		attachWebSocket(req, socket, head);
	} else {
		socket.destroy();
	}
});

server.listen(PORT, HOST, () => {
	const msg =
		`[mcp-bridge] Listening on http://${HOST}:${PORT}\n` +
		`  MCP endpoint : http://${HOST}:${PORT}/mcp\n` +
		`  WebSocket    : ws://${HOST}:${PORT}/ws\n` +
		(SERVE_WEB ? `  Web UI       : http://${HOST}:${PORT}/?mcp=ws://${HOST}:${PORT}/ws\n` : '');
	process.stderr.write(msg);
});

if (STDIO_MODE) {
	const rl = readline.createInterface({ input: process.stdin });
	rl.on('line', async (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let payload;
		try {
			payload = JSON.parse(trimmed);
		} catch {
			return;
		}
		const reply = await handleJsonRpc(payload);
		if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
	});
}
