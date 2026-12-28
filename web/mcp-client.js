// Browser WebSocket client connecting the live Kiln Playground tab to an MCP bridge/relay.

export class McpClient {
	constructor({ onStatus, onCall, handlers }) {
		this.ws = null;
		this.url = 'ws://127.0.0.1:8080/ws';
		this.state = 'off'; // 'off' | 'connecting' | 'connected' | 'error'
		this.error = '';
		this.onStatus = onStatus ?? (() => {});
		this.onCall = onCall ?? (() => {});
		this.handlers = handlers ?? {};
		this._autoReconnect = false;
		this._manualDisconnect = false;
		this._reconnectTimer = null;
		this._retryDelay = 1000;
	}

	_setState(state, error = '') {
		this.state = state;
		this.error = error;
		this.onStatus({ state, error, url: this.url });
	}

	_clearReconnect() {
		if (this._reconnectTimer != null) {
			clearTimeout(this._reconnectTimer);
			this._reconnectTimer = null;
		}
	}

	_closeSocket() {
		if (this.ws) {
			const old = this.ws;
			this.ws = null;
			try {
				old.close();
			} catch {
				// ignore
			}
		}
	}

	_scheduleReconnect() {
		this._clearReconnect();
		const delay = this._retryDelay;
		this._retryDelay = Math.min(this._retryDelay * 2, 5000);
		this._setState('connecting', `Reconnecting in ${Math.round(delay / 1000)}s…`);
		this._reconnectTimer = setTimeout(() => {
			this._reconnectTimer = null;
			if (!this._manualDisconnect && this._autoReconnect) {
				this._openSocket();
			}
		}, delay);
	}

	_openSocket() {
		this._closeSocket();
		this._setState('connecting');

		let ws;
		try {
			ws = new WebSocket(this.url);
		} catch (err) {
			const msg = err?.message ?? String(err);
			if (this._autoReconnect && !this._manualDisconnect) {
				this._scheduleReconnect();
			} else {
				this._setState('error', msg);
			}
			return;
		}
		this.ws = ws;

		ws.onopen = () => {
			if (this.ws !== ws) return;
			this._retryDelay = 1000;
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
				const errMsg = `Unknown bridge method: ${msg.method}`;
				ws.send(JSON.stringify({
					type: 'result',
					id: msg.id,
					ok: false,
					error: errMsg,
				}));
				this.onCall({ method: msg.method, ok: false, error: errMsg });
				return;
			}
			try {
				const result = await handler(msg.params ?? {});
				if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, result }));
				}
				this.onCall({ method: msg.method, ok: true, error: '' });
			} catch (err) {
				const errMsg = err?.message ?? String(err);
				if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify({
						type: 'result',
						id: msg.id,
						ok: false,
						error: errMsg,
					}));
				}
				this.onCall({ method: msg.method, ok: false, error: errMsg });
			}
		};

		ws.onerror = () => {
			if (this.ws !== ws) return;
			if (!this._autoReconnect) {
				this._setState('error', 'Connection failed — is the MCP relay running?');
			}
		};

		ws.onclose = () => {
			if (this.ws !== ws) return;
			this.ws = null;
			if (this._autoReconnect && !this._manualDisconnect) {
				this._scheduleReconnect();
			} else if (this.state !== 'error') {
				this._setState('off');
			}
		};
	}

	connect(url, opts = {}) {
		if (url) this.url = String(url).trim();
		this._clearReconnect();
		this._manualDisconnect = false;
		this._autoReconnect = Boolean(opts.autoReconnect);
		this._retryDelay = 1000;
		this._openSocket();
	}

	disconnect() {
		this._manualDisconnect = true;
		this._autoReconnect = false;
		this._clearReconnect();
		this._closeSocket();
		this._setState('off');
	}
}
