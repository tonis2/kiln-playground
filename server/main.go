package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	serverName    = "kiln-playground-mcp"
	serverVersion = "1.1.0"
	legacyToken   = "default"
)

const serverInstructions = "Connected to a live Kiln Playground browser tab. Typical workflow: call get_code and get_scene_info to inspect the current script/materials/camera, call set_code (with rebuild=true) or put_asset to modify the scene, call set_view to frame the camera/shading/physics, and call capture_screenshot to visually verify the rendered WebGPU frame."

type toolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

var mcpTools = []toolDef{
	{
		Name:        "get_code",
		Description: "Read the active Kiln script, preset id, dirty state, and bake settings from the browser editor.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	},
	{
		Name:        "set_code",
		Description: "Write Kiln code into the live browser editor and optionally rebuild the GLB right away.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"code":      map[string]any{"type": "string", "description": "Complete .kiln script source."},
				"rebuild":   map[string]any{"type": "boolean", "description": "Rebuild the GLB after updating the editor (default true)."},
				"bake":      map[string]any{"type": "boolean", "description": "Optional override for Bake PBR checkbox."},
				"bake_res":    map[string]any{"type": "integer", "description": "Optional override for bake resolution (128, 256, 512, 1024, 2048)."},
				"fast_bake":   map[string]any{"type": "boolean", "description": "Optional override for Fast bake (8 AO samples)."},
				"atlas":       map[string]any{"type": "boolean", "description": "Pack all materials and parts into one shared UV texture atlas (smaller .glb)."},
				"tex_format":  map[string]any{"type": "string", "enum": []string{"png", "ktx2", "uastc", "etc1s"}, "description": "Embedded GLB texture format (png, ktx2 smart hybrid, uastc, or etc1s)."},
				"ktx_quality": map[string]any{"type": "integer", "description": "KTX2 ETC1S encoding quality in 1..100 (default 75)."},
				"quantize":    map[string]any{"type": "boolean", "description": "Enable KHR_mesh_quantization."},
				"cull_hidden": map[string]any{"type": "boolean", "description": "Cull fully covered internal faces before baking."},
				"merge_all":   map[string]any{"type": "boolean", "description": "Merge non-instanced parts into one mesh."},
				"batch_flat":  map[string]any{"type": "boolean", "description": "Merge matte opaque flat primitives via COLOR_0."},
				"lods":        map[string]any{"type": "integer", "description": "LOD level count (1=LOD0 only, 2..4)."},
				"lod_ratio":   map[string]any{"type": "number", "description": "Per-step LOD triangle retention ratio (0.25..0.85)."},
			},
			"required": []string{"code"},
		},
	},
	{
		Name:        "rebuild",
		Description: "Trigger a GLB rebuild of the current browser editor code.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"bake":        map[string]any{"type": "boolean"},
				"bake_res":    map[string]any{"type": "integer"},
				"fast_bake":   map[string]any{"type": "boolean"},
				"atlas":       map[string]any{"type": "boolean", "description": "Pack all materials and parts into one shared UV texture atlas (smaller .glb)."},
				"tex_format":  map[string]any{"type": "string", "enum": []string{"png", "ktx2", "uastc", "etc1s"}, "description": "Embedded GLB texture format (png, ktx2 smart hybrid, uastc, or etc1s)."},
				"ktx_quality": map[string]any{"type": "integer", "description": "KTX2 ETC1S encoding quality in 1..100 (default 75)."},
				"quantize":    map[string]any{"type": "boolean", "description": "Enable KHR_mesh_quantization."},
				"cull_hidden": map[string]any{"type": "boolean", "description": "Cull fully covered internal faces before baking."},
				"merge_all":   map[string]any{"type": "boolean", "description": "Merge non-instanced parts into one mesh."},
				"batch_flat":  map[string]any{"type": "boolean", "description": "Merge matte opaque flat primitives via COLOR_0."},
				"lods":        map[string]any{"type": "integer", "description": "LOD level count (1=LOD0 only, 2..4)."},
				"lod_ratio":   map[string]any{"type": "number", "description": "Per-step LOD triangle retention ratio (0.25..0.85)."},
			},
		},
	},
	{
		Name:        "get_scene_info",
		Description: "Return build stats, glTF materials, VFS assets, camera pose, viewport flags, and shading mode.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	},
	{
		Name:        "put_asset",
		Description: "Upload raw bytes (PNG, JPEG, KTX2, or .kiln module) into the browser VFS and sync to kiln_wasm.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"path":   map[string]any{"type": "string", "description": "Normalized virtual path, e.g. textures/brick.ktx2."},
				"base64": map[string]any{"type": "string", "description": "Base64-encoded raw file bytes."},
			},
			"required": []string{"path", "base64"},
		},
	},
	{
		Name:        "remove_asset",
		Description: "Remove an uploaded file from the browser VFS.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"path": map[string]any{"type": "string"},
			},
			"required": []string{"path"},
		},
	},
	{
		Name:        "set_view",
		Description: "Control the live WebGPU camera, shading mode, overlay toggles, or physics simulation.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"yaw":          map[string]any{"type": "number"},
				"pitch":        map[string]any{"type": "number"},
				"distance":     map[string]any{"type": "number"},
				"target":       map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "minItems": 3, "maxItems": 3},
				"reset_camera": map[string]any{"type": "boolean"},
				"shading_mode": map[string]any{"type": "integer", "description": "0=PBR, 1=Albedo, 2=Normal, 3=Roughness, 4=Metallic, 5=AO."},
				"grid":         map[string]any{"type": "boolean"},
				"colliders":    map[string]any{"type": "boolean"},
				"lights":       map[string]any{"type": "boolean"},
				"wireframe":    map[string]any{"type": "boolean"},
				"studio":       map[string]any{"type": "boolean"},
				"anim_play":    map[string]any{"type": "boolean"},
				"physics":      map[string]any{"type": "string", "enum": []string{"play", "pause", "drop_test", "reset"}},
			},
		},
	},
	{
		Name:        "capture_screenshot",
		Description: "Capture a PNG screenshot of the live WebGPU viewport canvas immediately after rendering a frame.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	},
}

var knownTools = func() map[string]bool {
	m := make(map[string]bool, len(mcpTools))
	for _, t := range mcpTools {
		m[t.Name] = true
	}
	return m
}()

var mimeTypes = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "application/javascript; charset=utf-8",
	".mjs":  "application/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".wasm": "application/wasm",
	".ktx2": "application/octet-stream",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".svg":  "image/svg+xml",
	".kiln": "text/plain; charset=utf-8",
}

var errTooManySessions = errors.New("maximum active sessions reached")

func validToken(tok string) bool {
	if len(tok) < 12 || len(tok) > 64 {
		return false
	}
	for i := 0; i < len(tok); i++ {
		c := tok[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_'
		if !ok {
			return false
		}
	}
	return true
}

type browserResult struct {
	ok     bool
	result json.RawMessage
	errMsg string
}

type browserInbound struct {
	Type   string          `json:"type"`
	ID     *int64          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

type browserOutbound struct {
	Type   string          `json:"type"`
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type session struct {
	token     string
	ws        *wsConn
	callSeq   atomic.Int64
	pendingMu sync.Mutex
	pending   map[int64]chan browserResult
	lastSeen  atomic.Int64
}

func newSession(token string, ws *wsConn) *session {
	s := &session{
		token:   token,
		ws:      ws,
		pending: make(map[int64]chan browserResult),
	}
	s.lastSeen.Store(time.Now().UnixNano())
	return s
}

func (s *session) touch() {
	s.lastSeen.Store(time.Now().UnixNano())
}

func (s *session) failAll(reason string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	for id, ch := range s.pending {
		select {
		case ch <- browserResult{ok: false, errMsg: reason}:
		default:
		}
		delete(s.pending, id)
	}
}

func (s *session) handleMessage(data []byte) {
	s.touch()
	var msg browserInbound
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}
	if msg.Type != "result" || msg.ID == nil {
		return
	}
	s.pendingMu.Lock()
	ch, ok := s.pending[*msg.ID]
	if ok {
		delete(s.pending, *msg.ID)
	}
	s.pendingMu.Unlock()
	if !ok {
		return
	}
	res := browserResult{ok: msg.OK, result: msg.Result, errMsg: msg.Error}
	if !res.ok && res.errMsg == "" {
		res.errMsg = "Browser call failed"
	}
	select {
	case ch <- res:
	default:
	}
}

func (s *session) call(ctx context.Context, method string, params json.RawMessage, timeout time.Duration) (json.RawMessage, error) {
	id := s.callSeq.Add(1)
	if len(params) == 0 {
		params = json.RawMessage(`{}`)
	}
	payload, err := json.Marshal(browserOutbound{
		Type:   "call",
		ID:     id,
		Method: method,
		Params: params,
	})
	if err != nil {
		return nil, err
	}

	respCh := make(chan browserResult, 1)
	s.pendingMu.Lock()
	s.pending[id] = respCh
	s.pendingMu.Unlock()

	cleanup := func() {
		s.pendingMu.Lock()
		delete(s.pending, id)
		s.pendingMu.Unlock()
	}

	if err := s.ws.WriteText(payload); err != nil {
		cleanup()
		return nil, fmt.Errorf("browser write failed: %w", err)
	}
	s.touch()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case res := <-respCh:
		if !res.ok {
			return nil, errors.New(res.errMsg)
		}
		return res.result, nil
	case <-timer.C:
		cleanup()
		return nil, fmt.Errorf("timed out waiting for browser response to '%s'", method)
	case <-ctx.Done():
		cleanup()
		return nil, ctx.Err()
	}
}

type hub struct {
	mu          sync.Mutex
	maxSessions int
	sessions    map[string]*session
}

func newHub(maxSessions int) *hub {
	if maxSessions <= 0 {
		maxSessions = 512
	}
	return &hub{
		maxSessions: maxSessions,
		sessions:    make(map[string]*session),
	}
}

func (h *hub) Register(token string, ws *wsConn) (*session, error) {
	sess := newSession(token, ws)
	h.mu.Lock()
	old, exists := h.sessions[token]
	if !exists && len(h.sessions) >= h.maxSessions {
		h.mu.Unlock()
		return nil, errTooManySessions
	}
	h.sessions[token] = sess
	h.mu.Unlock()

	if old != nil {
		old.failAll("Browser connection replaced")
		_ = old.ws.Close()
	}
	return sess, nil
}

func (h *hub) Unregister(token string, sess *session) {
	h.mu.Lock()
	if h.sessions[token] == sess {
		delete(h.sessions, token)
	}
	h.mu.Unlock()
	sess.failAll("Browser tab disconnected")
}

func (h *hub) HasSession(token string) bool {
	h.mu.Lock()
	_, ok := h.sessions[token]
	h.mu.Unlock()
	return ok
}

func (h *hub) Count() int {
	h.mu.Lock()
	n := len(h.sessions)
	h.mu.Unlock()
	return n
}

func (h *hub) CloseAll() {
	h.mu.Lock()
	all := make([]*session, 0, len(h.sessions))
	for tok, sess := range h.sessions {
		all = append(all, sess)
		delete(h.sessions, tok)
	}
	h.mu.Unlock()
	for _, sess := range all {
		sess.failAll("Server shutting down")
		_ = sess.ws.Close()
	}
}

func (h *hub) Call(ctx context.Context, token, method string, params json.RawMessage, timeout time.Duration) (json.RawMessage, error) {
	h.mu.Lock()
	sess := h.sessions[token]
	h.mu.Unlock()
	if sess == nil {
		return nil, errors.New("No browser tab connected for this session. Keep the Kiln Playground tab open with MCP Live.")
	}
	return sess.call(ctx, method, params, timeout)
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type relayServer struct {
	hub         *hub
	webDir      string
	allowLegacy bool
}

func setCORS(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version")
	h.Set("Access-Control-Expose-Headers", "Mcp-Session-Id")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func isNullOrEmptyID(id json.RawMessage) bool {
	trimmed := bytes.TrimSpace(id)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func (s *relayServer) handleRPCMessage(ctx context.Context, token string, req rpcRequest) *rpcResponse {
	if isNullOrEmptyID(req.ID) || strings.HasPrefix(req.Method, "notifications/") {
		return nil
	}

	switch req.Method {
	case "initialize":
		var initParams struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &initParams)
		proto := "2025-03-26"
		if initParams.ProtocolVersion == "2025-06-18" {
			proto = "2025-06-18"
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": proto,
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo": map[string]string{
					"name":    serverName,
					"version": serverVersion,
				},
				"instructions": serverInstructions,
			},
		}

	case "ping":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{},
		}

	case "tools/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": mcpTools},
		}

	case "tools/call":
		var callParams struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &callParams); err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "Invalid params"},
			}
		}
		if !knownTools[callParams.Name] {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{
						{"type": "text", "text": fmt.Sprintf("Unknown tool: %s", callParams.Name)},
					},
				},
			}
		}
		timeout := 30 * time.Second
		if callParams.Name == "set_code" || callParams.Name == "rebuild" {
			timeout = 90 * time.Second
		}
		rawRes, err := s.hub.Call(ctx, token, callParams.Name, callParams.Arguments, timeout)
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{
						{"type": "text", "text": err.Error()},
					},
				},
			}
		}

		if callParams.Name == "capture_screenshot" {
			var shot struct {
				PNGBase64 string `json:"pngBase64"`
				Width     any    `json:"width"`
				Height    any    `json:"height"`
				Mode      string `json:"mode"`
			}
			if err := json.Unmarshal(rawRes, &shot); err != nil || shot.PNGBase64 == "" {
				return &rpcResponse{
					JSONRPC: "2.0",
					ID:      req.ID,
					Result: map[string]any{
						"isError": true,
						"content": []map[string]any{
							{"type": "text", "text": "Browser did not return PNG image data"},
						},
					},
				}
			}
			wVal := any("?")
			if shot.Width != nil {
				wVal = shot.Width
			}
			hVal := any("?")
			if shot.Height != nil {
				hVal = shot.Height
			}
			mode := shot.Mode
			if mode == "" {
				mode = "webgpu"
			}
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"content": []map[string]any{
						{
							"type":     "image",
							"mimeType": "image/png",
							"data":     shot.PNGBase64,
						},
						{
							"type": "text",
							"text": fmt.Sprintf("Captured %vx%v (%s) viewport frame.", wVal, hVal, mode),
						},
					},
				},
			}
		}

		var pretty bytes.Buffer
		text := string(rawRes)
		if len(bytes.TrimSpace(rawRes)) == 0 {
			text = "null"
		} else if err := json.Indent(&pretty, rawRes, "", "  "); err == nil {
			text = pretty.String()
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{
					{"type": "text", "text": text},
				},
			},
		}

	default:
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "Method not found: " + req.Method},
		}
	}
}

func (s *relayServer) handleWS(w http.ResponseWriter, r *http.Request, token string) {
	ws, err := upgradeWebSocket(w, r)
	if err != nil {
		return
	}
	sess, err := s.hub.Register(token, ws)
	if err != nil {
		_ = ws.Close()
		log.Printf("ws rejected: %v", err)
		return
	}
	defer s.hub.Unregister(token, sess)

	ws.StartPingLoop(wsPingInterval)
	_ = ws.ReadLoop(sess.handleMessage)
}

func (s *relayServer) handleMCPPost(w http.ResponseWriter, r *http.Request, token string) {
	w.Header().Set("Mcp-Session-Id", token)

	r.Body = http.MaxBytesReader(w, r.Body, maxWSMessageBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "Request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Failed to read request body"},
		})
		return
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Parse error"},
		})
		return
	}

	if trimmed[0] == '[' {
		var batch []rpcRequest
		if err := json.Unmarshal(trimmed, &batch); err != nil {
			writeJSON(w, http.StatusBadRequest, rpcResponse{
				JSONRPC: "2.0",
				ID:      json.RawMessage("null"),
				Error:   &rpcError{Code: -32700, Message: "Parse error"},
			})
			return
		}
		responses := make([]*rpcResponse, 0, len(batch))
		for _, req := range batch {
			if resp := s.handleRPCMessage(r.Context(), token, req); resp != nil {
				responses = append(responses, resp)
			}
		}
		if len(responses) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		writeJSON(w, http.StatusOK, responses)
		return
	}

	var req rpcRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Parse error"},
		})
		return
	}
	resp := s.handleRPCMessage(r.Context(), token, req)
	if resp == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func requestScheme(r *http.Request) string {
	if proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); proto != "" {
		if i := strings.IndexByte(proto, ','); i >= 0 {
			proto = strings.TrimSpace(proto[:i])
		}
		if proto == "https" || proto == "http" {
			return proto
		}
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

func (s *relayServer) handleMCPGet(w http.ResponseWriter, r *http.Request, token string) {
	accept := strings.ToLower(r.Header.Get("Accept"))
	if strings.Contains(accept, "text/event-stream") {
		w.Header().Set("Allow", "POST, DELETE, OPTIONS")
		http.Error(w, "SSE stream not supported; use POST for MCP Streamable HTTP", http.StatusMethodNotAllowed)
		return
	}

	status := "waiting for browser tab"
	if s.hub.HasSession(token) {
		status = "connected"
	}
	postURL := fmt.Sprintf("%s://%s%s", requestScheme(r), r.Host, r.URL.Path)

	var b strings.Builder
	fmt.Fprintf(&b, "Kiln Playground MCP Endpoint\n")
	fmt.Fprintf(&b, "Status: %s\n", status)
	fmt.Fprintf(&b, "POST URL: %s\n", postURL)
	fmt.Fprintf(&b, "Protocol: MCP Streamable HTTP (JSON-RPC 2.0 over POST)\n\n")
	fmt.Fprintf(&b, "Available tools:\n")
	for _, t := range mcpTools {
		fmt.Fprintf(&b, "- %s: %s\n", t.Name, t.Description)
	}
	fmt.Fprintf(&b, "\nQuick curl example (list tools):\n")
	fmt.Fprintf(&b, "curl -sS -X POST %q \\\n", postURL)
	fmt.Fprintf(&b, "  -H 'Content-Type: application/json' \\\n")
	fmt.Fprintf(&b, "  -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\",\"params\":{}}'\n")
	fmt.Fprintf(&b, "\nQuick curl example (read current code):\n")
	fmt.Fprintf(&b, "curl -sS -X POST %q \\\n", postURL)
	fmt.Fprintf(&b, "  -H 'Content-Type: application/json' \\\n")
	fmt.Fprintf(&b, "  -d '{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_code\",\"arguments\":{}}}'\n")

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, b.String())
}

func (s *relayServer) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rawPath := r.URL.Path
	for _, seg := range strings.Split(rawPath, "/") {
		if seg == ".." {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
	}
	if strings.Contains(r.URL.RawPath, "..") || strings.Contains(strings.ToLower(r.URL.RawPath), "%2e%2e") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	cleaned := path.Clean("/" + rawPath)
	if cleaned == "/" {
		cleaned = "/index.html"
	}
	rel := strings.TrimPrefix(cleaned, "/")
	target := filepath.Join(s.webDir, filepath.FromSlash(rel))
	if target != s.webDir && !strings.HasPrefix(target, s.webDir+string(filepath.Separator)) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	info, err := os.Stat(target)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(target)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()

	ext := strings.ToLower(filepath.Ext(target))
	ct := mimeTypes[ext]
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (s *relayServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	p := r.URL.Path

	if p == "/health" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"relay":    true,
			"sessions": s.hub.Count(),
		})
		return
	}

	if s.allowLegacy && p == "/ws" {
		s.handleWS(w, r, legacyToken)
		return
	}
	if strings.HasPrefix(p, "/ws/") {
		tok := strings.TrimPrefix(p, "/ws/")
		if !validToken(tok) {
			http.Error(w, "Invalid session token", http.StatusBadRequest)
			return
		}
		s.handleWS(w, r, tok)
		return
	}

	if s.allowLegacy && p == "/mcp" {
		switch r.Method {
		case http.MethodPost:
			s.handleMCPPost(w, r, legacyToken)
		case http.MethodGet:
			s.handleMCPGet(w, r, legacyToken)
		case http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Allow", "GET, POST, DELETE, OPTIONS")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}
	if strings.HasPrefix(p, "/mcp/") {
		tok := strings.TrimPrefix(p, "/mcp/")
		if !validToken(tok) {
			http.Error(w, "Invalid session token", http.StatusBadRequest)
			return
		}
		switch r.Method {
		case http.MethodPost:
			s.handleMCPPost(w, r, tok)
		case http.MethodGet:
			s.handleMCPGet(w, r, tok)
		case http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Allow", "GET, POST, DELETE, OPTIONS")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}

	if s.webDir != "" {
		s.handleStatic(w, r)
		return
	}

	http.NotFound(w, r)
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func main() {
	addr := flag.String("addr", envOrDefault("KILN_MCP_ADDR", "127.0.0.1:8080"), "listen address")
	webDir := flag.String("web", envOrDefault("KILN_MCP_WEB", ""), "optional directory of static web files to serve")
	allowLegacy := flag.Bool("allow-legacy", false, "allow unauthenticated /ws and /mcp mapped to the default session")
	maxSessions := flag.Int("max-sessions", 512, "maximum concurrent WebSocket browser sessions")
	flag.Parse()

	var absWeb string
	if *webDir != "" {
		var err error
		absWeb, err = filepath.Abs(*webDir)
		if err != nil {
			log.Fatalf("invalid -web directory: %v", err)
		}
	}

	h := newHub(*maxSessions)
	relay := &relayServer{
		hub:         h,
		webDir:      absWeb,
		allowLegacy: *allowLegacy,
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           relay,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		log.Printf("shutting down...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		h.CloseAll()
		_ = srv.Shutdown(ctx)
	}()

	log.Printf("kiln-mcp-server listening on http://%s (web=%q, allow-legacy=%v, max-sessions=%d)",
		*addr, absWeb, *allowLegacy, *maxSessions)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}
