// Browser WebSocket client connecting the live Kiln Playground tab to tools/mcp-bridge.mjs.

export class McpClient {
	constructor({ onStatus, handlers }) {
		this.ws = null;
		this.url = 'ws://127.0.0.1:8080/ws';
		this.state = 'off'; // 'off' | 'connecting' | 'connected' | 'error'
		this.error = '';
		this.onStatus = onStatus ?? (() => {});
		this.handlers = handlers ?? {};
	}

	_setState(state, error = '') {
		this.state = state;
		this.error = error;
		this.onStatus({ state, error, url: this.url });
	}

	connect(url) {
		if (url) this.url = String(url).trim();
		this.disconnect();
		this._setState('connecting');

		let ws;
		try {
			ws = new WebSocket(this.url);
		} catch (err) {
			this._setState('error', err?.message ?? String(err));
			return;
		}
		this.ws = ws;

		ws.onopen = () => {
			if (this.ws !== ws) return;
			this._setState('connected');
			ws.send(JSON.stringify({
				type: 'hello',
				app: 'kiln-playground',
				version: '1',
			}));
		};

		ws.onmessage = async (ev) => {
			if (this.ws !== ws) return;
			let msg;
			try {
				msg = JSON.parse(String(ev.data));
			} catch {
				return;
			}
			if (msg?.type !== 'call' || msg.id == null) return;
			const handler = this.handlers[msg.method];
			if (!handler) {
				ws.send(JSON.stringify({
					type: 'result',
					id: msg.id,
					ok: false,
					error: `Unknown bridge method: ${msg.method}`,
				}));
				return;
			}
			try {
				const result = await handler(msg.params ?? {});
				if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, result }));
				}
			} catch (err) {
				if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify({
						type: 'result',
						id: msg.id,
						ok: false,
						error: err?.message ?? String(err),
					}));
				}
			}
		};

		ws.onerror = () => {
			if (this.ws !== ws) return;
			this._setState('error', 'Connection failed — is mcp-bridge running?');
		};

		ws.onclose = () => {
			if (this.ws !== ws) return;
			this.ws = null;
			if (this.state !== 'error') {
				this._setState('off');
			}
		};
	}

	disconnect() {
		if (this.ws) {
			const old = this.ws;
			this.ws = null;
			try {
				old.close();
			} catch {
				// ignore
			}
		}
		this._setState('off');
	}
}
