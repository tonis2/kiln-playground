package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type testWSClient struct {
	conn net.Conn
	r    *bufio.Reader
}

func dialTestWS(t *testing.T, wsURL string) *testWSClient {
	t.Helper()
	u, err := url.Parse(wsURL)
	if err != nil {
		t.Fatalf("parse ws url: %v", err)
	}
	conn, err := net.DialTimeout("tcp", u.Host, 3*time.Second)
	if err != nil {
		t.Fatalf("dial %s: %v", u.Host, err)
	}
	var keyBytes [16]byte
	if _, err := rand.Read(keyBytes[:]); err != nil {
		_ = conn.Close()
		t.Fatalf("rand key: %v", err)
	}
	key := base64.StdEncoding.EncodeToString(keyBytes[:])
	req := "GET " + u.RequestURI() + " HTTP/1.1\r\n" +
		"Host: " + u.Host + "\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Key: " + key + "\r\n" +
		"Sec-WebSocket-Version: 13\r\n\r\n"
	if _, err := conn.Write([]byte(req)); err != nil {
		_ = conn.Close()
		t.Fatalf("write handshake: %v", err)
	}
	r := bufio.NewReader(conn)
	resp, err := http.ReadResponse(r, &http.Request{Method: http.MethodGet})
	if err != nil {
		_ = conn.Close()
		t.Fatalf("read handshake response: %v", err)
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		_ = conn.Close()
		t.Fatalf("expected 101, got %d", resp.StatusCode)
	}
	return &testWSClient{conn: conn, r: r}
}

func (c *testWSClient) close() {
	_ = c.conn.Close()
}

func (c *testWSClient) writeMaskedFrame(t *testing.T, fin bool, opcode byte, payload []byte) {
	t.Helper()
	b0 := opcode
	if fin {
		b0 |= 0x80
	}
	var hdr []byte
	n := len(payload)
	switch {
	case n < 126:
		hdr = []byte{b0, 0x80 | byte(n)}
	case n < 65536:
		hdr = make([]byte, 4)
		hdr[0] = b0
		hdr[1] = 0x80 | 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
	default:
		hdr = make([]byte, 10)
		hdr[0] = b0
		hdr[1] = 0x80 | 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
	}
	var mask [4]byte
	_, _ = rand.Read(mask[:])
	masked := make([]byte, len(payload))
	for i := range payload {
		masked[i] = payload[i] ^ mask[i&3]
	}
	buf := make([]byte, 0, len(hdr)+4+len(masked))
	buf = append(buf, hdr...)
	buf = append(buf, mask[:]...)
	buf = append(buf, masked...)
	if _, err := c.conn.Write(buf); err != nil {
		t.Fatalf("write ws frame: %v", err)
	}
}

func (c *testWSClient) sendText(t *testing.T, payload []byte) {
	t.Helper()
	c.writeMaskedFrame(t, true, wsOpText, payload)
}

func (c *testWSClient) readText(t *testing.T) []byte {
	t.Helper()
	_ = c.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		var hdr [2]byte
		if _, err := io.ReadFull(c.r, hdr[:]); err != nil {
			t.Fatalf("read ws header: %v", err)
		}
		opcode := hdr[0] & 0x0F
		length := uint64(hdr[1] & 0x7F)
		switch length {
		case 126:
			var ext [2]byte
			if _, err := io.ReadFull(c.r, ext[:]); err != nil {
				t.Fatalf("read ws len16: %v", err)
			}
			length = uint64(binary.BigEndian.Uint16(ext[:]))
		case 127:
			var ext [8]byte
			if _, err := io.ReadFull(c.r, ext[:]); err != nil {
				t.Fatalf("read ws len64: %v", err)
			}
			length = binary.BigEndian.Uint64(ext[:])
		}
		payload := make([]byte, int(length))
		if length > 0 {
			if _, err := io.ReadFull(c.r, payload); err != nil {
				t.Fatalf("read ws payload: %v", err)
			}
		}
		if opcode == wsOpPing {
			c.writeMaskedFrame(t, true, wsOpPong, payload)
			continue
		}
		if opcode == wsOpText {
			return payload
		}
		t.Fatalf("unexpected opcode %d", opcode)
	}
}

func startTestServer(t *testing.T, webDir string) (*httptest.Server, *relayServer) {
	t.Helper()
	relay := &relayServer{
		hub:    newHub(16),
		webDir: webDir,
	}
	srv := httptest.NewServer(relay)
	t.Cleanup(func() {
		relay.hub.CloseAll()
		srv.Close()
	})
	return srv, relay
}

func postMCP(t *testing.T, url string, body any) (*http.Response, []byte) {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal body: %v", err)
	}
	resp, err := http.Post(url, "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("POST %s: %v", url, err)
	}
	data, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return resp, data
}

func getHealth(t *testing.T, baseURL string) map[string]any {
	t.Helper()
	resp, err := http.Get(baseURL + "/health")
	if err != nil {
		t.Fatalf("GET /health: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	return out
}

func TestHealthAndTokenValidation(t *testing.T) {
	srv, _ := startTestServer(t, "")
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")

	h := getHealth(t, srv.URL)
	if h["ok"] != true || h["relay"] != true || h["sessions"] != float64(0) {
		t.Fatalf("unexpected health: %#v", h)
	}

	// Short/invalid tokens rejected with 400.
	for _, bad := range []string{"short", "bad$token!12345", "has/slash/123456"} {
		resp, _ := postMCP(t, srv.URL+"/mcp/"+bad, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("token %q: expected 400, got %d", bad, resp.StatusCode)
		}
		resp2, err := http.Get(srv.URL + "/ws/" + bad)
		if err != nil {
			t.Fatalf("GET /ws/%s: %v", bad, err)
		}
		_ = resp2.Body.Close()
		if resp2.StatusCode != http.StatusBadRequest {
			t.Fatalf("ws token %q: expected 400, got %d", bad, resp2.StatusCode)
		}
	}

	tok := "valid_token-12345"
	ws := dialTestWS(t, wsBase+"/ws/"+tok)
	defer ws.close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if getHealth(t, srv.URL)["sessions"] == float64(1) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := getHealth(t, srv.URL)["sessions"]; got != float64(1) {
		t.Fatalf("expected 1 session, got %v", got)
	}
	ws.close()
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if getHealth(t, srv.URL)["sessions"] == float64(0) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := getHealth(t, srv.URL)["sessions"]; got != float64(0) {
		t.Fatalf("expected 0 sessions after disconnect, got %v", got)
	}
}

func TestMCPLifecycleAndIsolation(t *testing.T) {
	srv, _ := startTestServer(t, "")
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")

	tokA := "session-alpha-1234"
	tokB := "session-bravo-5678"

	wsA := dialTestWS(t, wsBase+"/ws/"+tokA)
	defer wsA.close()
	wsB := dialTestWS(t, wsBase+"/ws/"+tokB)
	defer wsB.close()

	// Respond to calls on both tabs with distinct scripts.
	go func() {
		for i := 0; i < 2; i++ {
			raw := wsA.readText(t)
			var call struct {
				ID     int64  `json:"id"`
				Method string `json:"method"`
			}
			_ = json.Unmarshal(raw, &call)
			if call.Method == "get_code" {
				res, _ := json.Marshal(map[string]any{
					"type":   "result",
					"id":     call.ID,
					"ok":     true,
					"result": map[string]any{"code": "// alpha"},
				})
				wsA.sendText(t, res)
			} else if call.Method == "capture_screenshot" {
				res, _ := json.Marshal(map[string]any{
					"type":   "result",
					"id":     call.ID,
					"ok":     true,
					"result": map[string]any{"pngBase64": "YWJj", "width": 640, "height": 480, "mode": "webgpu"},
				})
				wsA.sendText(t, res)
			}
		}
	}()
	go func() {
		raw := wsB.readText(t)
		var call struct {
			ID     int64  `json:"id"`
			Method string `json:"method"`
		}
		_ = json.Unmarshal(raw, &call)
		res, _ := json.Marshal(map[string]any{
			"type":   "result",
			"id":     call.ID,
			"ok":     true,
			"result": map[string]any{"code": "// bravo"},
		})
		wsB.sendText(t, res)
	}()

	// Initialize
	resp, data := postMCP(t, srv.URL+"/mcp/"+tokA, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": "2025-06-18"},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("initialize status: %d (%s)", resp.StatusCode, data)
	}
	if resp.Header.Get("Mcp-Session-Id") != tokA {
		t.Fatalf("expected Mcp-Session-Id=%s, got %q", tokA, resp.Header.Get("Mcp-Session-Id"))
	}
	var initResp struct {
		Result struct {
			ProtocolVersion string         `json:"protocolVersion"`
			Capabilities    map[string]any `json:"capabilities"`
			Instructions    string         `json:"instructions"`
		} `json:"result"`
	}
	if err := json.Unmarshal(data, &initResp); err != nil {
		t.Fatalf("unmarshal initialize: %v", err)
	}
	if initResp.Result.ProtocolVersion != "2025-06-18" || !strings.Contains(initResp.Result.Instructions, "get_docs") || !strings.Contains(initResp.Result.Instructions, "tileable=true") || !strings.Contains(initResp.Result.Instructions, "quad") {
		t.Fatalf("unexpected initialize result: %+v", initResp.Result)
	}
	if _, ok := initResp.Result.Capabilities["resources"]; !ok {
		t.Fatalf("expected resources capability, got %+v", initResp.Result.Capabilities)
	}

	// notifications/initialized -> 202
	resp, _ = postMCP(t, srv.URL+"/mcp/"+tokA, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("expected 202 for notification, got %d", resp.StatusCode)
	}

	// tools/list -> 12 tools
	resp, data = postMCP(t, srv.URL+"/mcp/"+tokA, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list status: %d", resp.StatusCode)
	}
	var listResp struct {
		Result struct {
			Tools []toolDef `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(data, &listResp); err != nil {
		t.Fatalf("unmarshal tools/list: %v", err)
	}
	if len(listResp.Result.Tools) != 12 {
		t.Fatalf("expected 12 tools, got %d", len(listResp.Result.Tools))
	}
	foundShot := false
	for _, tool := range listResp.Result.Tools {
		if tool.Name != "capture_screenshot" {
			continue
		}
		foundShot = true
		rawSchema, _ := json.Marshal(tool.InputSchema)
		if !strings.Contains(string(rawSchema), `"quad"`) || !strings.Contains(string(rawSchema), `"max_width"`) {
			t.Fatalf("capture_screenshot schema missing quad/max_width: %s", rawSchema)
		}
	}
	if !foundShot {
		t.Fatalf("capture_screenshot tool missing")
	}

	// tools/call get_code on A and B (isolation)
	_, dataA := postMCP(t, srv.URL+"/mcp/"+tokA, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params":  map[string]any{"name": "get_code", "arguments": map[string]any{}},
	})
	if !strings.Contains(string(dataA), "// alpha") {
		t.Fatalf("expected alpha response, got %s", dataA)
	}
	_, dataB := postMCP(t, srv.URL+"/mcp/"+tokB, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params":  map[string]any{"name": "get_code", "arguments": map[string]any{}},
	})
	if !strings.Contains(string(dataB), "// bravo") {
		t.Fatalf("expected bravo response, got %s", dataB)
	}

	// tools/call capture_screenshot returns image/png + text
	_, shotData := postMCP(t, srv.URL+"/mcp/"+tokA, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params":  map[string]any{"name": "capture_screenshot", "arguments": map[string]any{}},
	})
	var shotResp struct {
		Result struct {
			Content []map[string]any `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(shotData, &shotResp); err != nil {
		t.Fatalf("unmarshal shot: %v", err)
	}
	if len(shotResp.Result.Content) != 2 || shotResp.Result.Content[0]["type"] != "image" || shotResp.Result.Content[0]["mimeType"] != "image/png" || shotResp.Result.Content[0]["data"] != "YWJj" {
		t.Fatalf("unexpected screenshot content: %#v", shotResp.Result.Content)
	}
}

func TestLargeFragmentedMessageAndReconnect(t *testing.T) {
	srv, relay := startTestServer(t, "")
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")
	tok := "reconnect-token-9999"

	wsOld := dialTestWS(t, wsBase+"/ws/"+tok)
	wsNew := dialTestWS(t, wsBase+"/ws/"+tok)
	defer wsNew.close()

	// Closing the old replaced socket must NOT remove the new session.
	wsOld.close()
	time.Sleep(50 * time.Millisecond)
	if !relay.hub.HasSession(tok) {
		t.Fatalf("expected new session to stay registered after old socket closed")
	}

	bigB64 := strings.Repeat("A", 128*1024)
	go func() {
		raw := wsNew.readText(t)
		var call struct {
			ID int64 `json:"id"`
		}
		_ = json.Unmarshal(raw, &call)
		msg, _ := json.Marshal(map[string]any{
			"type":   "result",
			"id":     call.ID,
			"ok":     true,
			"result": map[string]any{"pngBase64": bigB64, "width": 1024, "height": 768, "mode": "webgpu"},
		})
		// Split across 3 fragmented frames.
		mid1 := len(msg) / 3
		mid2 := (2 * len(msg)) / 3
		wsNew.writeMaskedFrame(t, false, wsOpText, msg[:mid1])
		wsNew.writeMaskedFrame(t, false, wsOpContinuation, msg[mid1:mid2])
		wsNew.writeMaskedFrame(t, true, wsOpContinuation, msg[mid2:])
	}()

	resp, data := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  map[string]any{"name": "capture_screenshot", "arguments": map[string]any{}},
	})
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(data), bigB64) {
		t.Fatalf("expected large fragmented screenshot reply (status=%d, len=%d)", resp.StatusCode, len(data))
	}
}

func TestGetDeleteAndStatic(t *testing.T) {
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<h1>ok</h1>"), 0o644); err != nil {
		t.Fatalf("write index: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "app.wasm"), []byte{0x00, 0x61, 0x73, 0x6d}, 0o644); err != nil {
		t.Fatalf("write wasm: %v", err)
	}

	srv, _ := startTestServer(t, webDir)
	tok := "guide-token-123456"

	// GET with Accept: text/event-stream -> 405
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/mcp/"+tok, nil)
	req.Header.Set("Accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET sse: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for SSE GET, got %d", resp.StatusCode)
	}

	// Plain GET -> 200 text guide
	resp, err = http.Get(srv.URL + "/mcp/" + tok)
	if err != nil {
		t.Fatalf("GET guide: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "/mcp/"+tok) {
		t.Fatalf("unexpected guide response (%d): %s", resp.StatusCode, body)
	}

	// DELETE -> 204
	delReq, _ := http.NewRequest(http.MethodDelete, srv.URL+"/mcp/"+tok, nil)
	resp, err = http.DefaultClient.Do(delReq)
	if err != nil {
		t.Fatalf("DELETE: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 for DELETE, got %d", resp.StatusCode)
	}

	// Static .wasm MIME
	resp, err = http.Get(srv.URL + "/app.wasm")
	if err != nil {
		t.Fatalf("GET app.wasm: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "application/wasm" {
		t.Fatalf("expected 200 application/wasm, got %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}

	// Path traversal blocked
	trReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/../etc/passwd", nil)
	// Bypass client URL cleaning using raw TCP check.
	u, _ := url.Parse(srv.URL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatalf("dial raw: %v", err)
	}
	defer conn.Close()
	_, _ = conn.Write([]byte("GET /../etc/passwd HTTP/1.1\r\nHost: " + u.Host + "\r\nConnection: close\r\n\r\n"))
	trResp, err := http.ReadResponse(bufio.NewReader(conn), trReq)
	if err != nil {
		t.Fatalf("read raw traversal resp: %v", err)
	}
	_ = trResp.Body.Close()
	if trResp.StatusCode != http.StatusForbidden && trResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 403/400 for traversal, got %d", trResp.StatusCode)
	}
}

func TestResourcesAndEnhancedToolResults(t *testing.T) {
	srv, _ := startTestServer(t, "")
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")
	tok := "enhanced-mcp-12345"

	ws := dialTestWS(t, wsBase+"/ws/"+tok)
	defer ws.close()

	go func() {
		for i := 0; i < 7; i++ {
			raw := ws.readText(t)
			var call struct {
				ID     int64          `json:"id"`
				Method string         `json:"method"`
				Params map[string]any `json:"params"`
			}
			_ = json.Unmarshal(raw, &call)
			var payload map[string]any
			switch call.Method {
			case "get_docs":
				if stdName, ok := call.Params["std"].(string); ok && stdName != "" {
					payload = map[string]any{"ok": true, "module": stdName, "source": "def rock() = box(1)\n"}
				} else {
					payload = map[string]any{"ok": true, "topic": call.Params["topic"], "text": "# Kiln Core\nY-up meters"}
				}
			case "get_examples":
				payload = map[string]any{"ok": true, "id": "gear_anim", "name": "Clockwork Gears", "code": "cyl(1,1)"}
			case "set_code":
				if code, _ := call.Params["code"].(string); strings.Contains(code, "bad syntax") {
					payload = map[string]any{"ok": false, "error": "1:5: syntax error", "rebuilt": true}
				} else {
					payload = map[string]any{
						"ok":      true,
						"rebuilt": true,
						"screenshot": map[string]any{
							"pngBase64": "aW1n",
							"width":     320,
							"height":    240,
							"mode":      "webgpu",
						},
					}
				}
			}
			msg, _ := json.Marshal(map[string]any{"type": "result", "id": call.ID, "ok": true, "result": payload})
			ws.sendText(t, msg)
		}
	}()

	// resources/list -> 34 resources
	resp, data := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "resources/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("resources/list status: %d", resp.StatusCode)
	}
	var resList struct {
		Result struct {
			Resources []resourceDef `json:"resources"`
		} `json:"result"`
	}
	if err := json.Unmarshal(data, &resList); err != nil {
		t.Fatalf("unmarshal resources/list: %v", err)
	}
	if len(resList.Result.Resources) != 34 {
		t.Fatalf("expected 34 resources, got %d", len(resList.Result.Resources))
	}

	// Invalid resource URI -> -32602
	_, badData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "resources/read",
		"params":  map[string]any{"uri": "kiln://spec/nonexistent"},
	})
	if !strings.Contains(string(badData), "-32602") {
		t.Fatalf("expected -32602 for unknown uri, got %s", badData)
	}

	// resources/read spec, std, example
	for _, tc := range []struct {
		uri  string
		want string
	}{
		{"kiln://spec/core", "# Kiln Core"},
		{"kiln://std/organic.kiln", "def rock() = box(1)"},
		{"kiln://examples/gear_anim", "cyl(1,1)"},
	} {
		_, rData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
			"jsonrpc": "2.0",
			"id":      3,
			"method":  "resources/read",
			"params":  map[string]any{"uri": tc.uri},
		})
		var rr struct {
			Result struct {
				Contents []map[string]any `json:"contents"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rData, &rr); err != nil {
			t.Fatalf("unmarshal resources/read %s: %v", tc.uri, err)
		}
		if len(rr.Result.Contents) != 1 || !strings.Contains(rr.Result.Contents[0]["text"].(string), tc.want) {
			t.Fatalf("unexpected resources/read %s: %s", tc.uri, rData)
		}
	}

	// get_docs returns raw unescaped text for spec and std
	_, specToolData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params":  map[string]any{"name": "get_docs", "arguments": map[string]any{"topic": "core"}},
	})
	var toolResp struct {
		Result struct {
			IsError bool             `json:"isError"`
			Content []map[string]any `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(specToolData, &toolResp); err != nil {
		t.Fatalf("unmarshal get_docs spec: %v", err)
	}
	if toolResp.Result.IsError || toolResp.Result.Content[0]["text"] != "# Kiln Core\nY-up meters" {
		t.Fatalf("expected raw spec text, got %s", specToolData)
	}

	_, stdToolData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/call",
		"params":  map[string]any{"name": "get_docs", "arguments": map[string]any{"std": "organic"}},
	})
	toolResp = struct {
		Result struct {
			IsError bool             `json:"isError"`
			Content []map[string]any `json:"content"`
		} `json:"result"`
	}{}
	if err := json.Unmarshal(stdToolData, &toolResp); err != nil {
		t.Fatalf("unmarshal get_docs std: %v", err)
	}
	if toolResp.Result.IsError || toolResp.Result.Content[0]["text"] != "def rock() = box(1)\n" {
		t.Fatalf("expected raw std source, got %s", stdToolData)
	}

	// ok:false propagates as isError:true
	_, errToolData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "tools/call",
		"params":  map[string]any{"name": "set_code", "arguments": map[string]any{"code": "bad syntax"}},
	})
	if err := json.Unmarshal(errToolData, &toolResp); err != nil {
		t.Fatalf("unmarshal set_code err: %v", err)
	}
	if !toolResp.Result.IsError {
		t.Fatalf("expected isError:true for ok:false payload, got %s", errToolData)
	}

	// Inline screenshot extracted into [image/png, text] without pngBase64 in JSON
	_, imgToolData := postMCP(t, srv.URL+"/mcp/"+tok, map[string]any{
		"jsonrpc": "2.0",
		"id":      7,
		"method":  "tools/call",
		"params":  map[string]any{"name": "set_code", "arguments": map[string]any{"code": "box(1)", "screenshot": true}},
	})
	toolResp = struct {
		Result struct {
			IsError bool             `json:"isError"`
			Content []map[string]any `json:"content"`
		} `json:"result"`
	}{}
	if err := json.Unmarshal(imgToolData, &toolResp); err != nil {
		t.Fatalf("unmarshal set_code screenshot: %v", err)
	}
	if toolResp.Result.IsError || len(toolResp.Result.Content) != 2 {
		t.Fatalf("expected 2 content items (image + text), got %s", imgToolData)
	}
	if toolResp.Result.Content[0]["type"] != "image" || toolResp.Result.Content[0]["data"] != "aW1n" {
		t.Fatalf("unexpected image content item: %#v", toolResp.Result.Content[0])
	}
	txtJSON, _ := toolResp.Result.Content[1]["text"].(string)
	if strings.Contains(txtJSON, "pngBase64") || strings.Contains(txtJSON, "screenshot") {
		t.Fatalf("expected screenshot stripped from text JSON, got %s", txtJSON)
	}
}
