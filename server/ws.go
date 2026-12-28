package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	wsMagic           = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxWSMessageBytes = 32 << 20 // 32 MiB
	wsReadTimeout     = 75 * time.Second
	wsWriteTimeout    = 15 * time.Second
	wsPingInterval    = 25 * time.Second
)

const (
	wsOpContinuation = 0x00
	wsOpText         = 0x01
	wsOpBinary       = 0x02
	wsOpClose        = 0x08
	wsOpPing         = 0x09
	wsOpPong         = 0x0A
)

var (
	errWSClosed      = errors.New("websocket closed")
	errWSMsgTooLarge = errors.New("websocket message exceeds limit")
	errWSProtocol    = errors.New("websocket protocol error")
)

type wsConn struct {
	conn    net.Conn
	r       *bufio.Reader
	writeMu sync.Mutex
	closed  atomic.Bool
	done    chan struct{}
}

func headerContainsToken(values []string, token string) bool {
	target := strings.ToLower(token)
	for _, v := range values {
		for _, part := range strings.Split(v, ",") {
			if strings.ToLower(strings.TrimSpace(part)) == target {
				return true
			}
		}
	}
	return false
}

func upgradeWebSocket(w http.ResponseWriter, r *http.Request) (*wsConn, error) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return nil, errors.New("websocket requires GET")
	}
	if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") ||
		!headerContainsToken(r.Header.Values("Connection"), "upgrade") {
		http.Error(w, "Expected WebSocket upgrade", http.StatusBadRequest)
		return nil, errors.New("missing websocket upgrade headers")
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	if key == "" {
		http.Error(w, "Missing Sec-WebSocket-Key", http.StatusBadRequest)
		return nil, errors.New("missing Sec-WebSocket-Key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "WebSocket hijacking unsupported", http.StatusInternalServerError)
		return nil, errors.New("http.Hijacker unsupported")
	}
	conn, bufrw, err := hj.Hijack()
	if err != nil {
		return nil, fmt.Errorf("hijack failed: %w", err)
	}
	_ = conn.SetDeadline(time.Time{})

	sum := sha1.Sum([]byte(key + wsMagic))
	accept := base64.StdEncoding.EncodeToString(sum[:])

	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := bufrw.WriteString(resp); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("write upgrade response: %w", err)
	}
	if err := bufrw.Flush(); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("flush upgrade response: %w", err)
	}

	return &wsConn{
		conn: conn,
		r:    bufrw.Reader,
		done: make(chan struct{}),
	}, nil
}

func (c *wsConn) writeFrame(opcode byte, payload []byte) error {
	if c.closed.Load() {
		return errWSClosed
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed.Load() {
		return errWSClosed
	}
	_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))

	var hdr [10]byte
	hdr[0] = 0x80 | opcode
	n := len(payload)
	var hdrLen int
	switch {
	case n < 126:
		hdr[1] = byte(n)
		hdrLen = 2
	case n < 65536:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		hdrLen = 4
	default:
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		hdrLen = 10
	}
	if err := writeAll(c.conn, hdr[:hdrLen]); err != nil {
		return err
	}
	if n > 0 {
		if err := writeAll(c.conn, payload); err != nil {
			return err
		}
	}
	return nil
}

func writeAll(w io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := w.Write(data)
		if err != nil {
			return err
		}
		data = data[n:]
	}
	return nil
}

func (c *wsConn) WriteText(data []byte) error {
	return c.writeFrame(wsOpText, data)
}

func (c *wsConn) WritePing(data []byte) error {
	if len(data) > 125 {
		data = data[:125]
	}
	return c.writeFrame(wsOpPing, data)
}

func (c *wsConn) WritePong(data []byte) error {
	if len(data) > 125 {
		data = data[:125]
	}
	return c.writeFrame(wsOpPong, data)
}

func (c *wsConn) Close() error {
	if !c.closed.CompareAndSwap(false, true) {
		return nil
	}
	close(c.done)
	c.writeMu.Lock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_, _ = c.conn.Write([]byte{0x80 | wsOpClose, 0x00})
	c.writeMu.Unlock()
	return c.conn.Close()
}

func (c *wsConn) StartPingLoop(interval time.Duration) {
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-c.done:
				return
			case <-ticker.C:
				if err := c.WritePing(nil); err != nil {
					_ = c.Close()
					return
				}
			}
		}
	}()
}

func (c *wsConn) readFrame() (fin bool, opcode byte, payload []byte, err error) {
	_ = c.conn.SetReadDeadline(time.Now().Add(wsReadTimeout))

	var hdr [2]byte
	if _, err := io.ReadFull(c.r, hdr[:]); err != nil {
		return false, 0, nil, err
	}
	fin = (hdr[0] & 0x80) != 0
	opcode = hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)

	// RFC 6455 requires all client-to-server frames to be masked.
	if !masked {
		return false, 0, nil, errWSProtocol
	}

	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(c.r, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(c.r, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}

	// Control frames must not be fragmented or exceed 125 bytes.
	if opcode&0x08 != 0 && (!fin || length > 125) {
		return false, 0, nil, errWSProtocol
	}
	if length > maxWSMessageBytes {
		return false, 0, nil, errWSMsgTooLarge
	}

	var maskKey [4]byte
	if _, err := io.ReadFull(c.r, maskKey[:]); err != nil {
		return false, 0, nil, err
	}

	payload = make([]byte, int(length))
	if length > 0 {
		if _, err := io.ReadFull(c.r, payload); err != nil {
			return false, 0, nil, err
		}
		for i := range payload {
			payload[i] ^= maskKey[i&3]
		}
	}
	return fin, opcode, payload, nil
}

func (c *wsConn) ReadLoop(onText func([]byte)) error {
	defer func() {
		_ = c.Close()
	}()

	var fragOpcode byte
	var fragBuf []byte

	for {
		fin, opcode, payload, err := c.readFrame()
		if err != nil {
			return err
		}

		switch opcode {
		case wsOpClose:
			return nil
		case wsOpPing:
			if err := c.WritePong(payload); err != nil {
				return err
			}
		case wsOpPong:
			// Read deadline already refreshed above.
		case wsOpText, wsOpBinary:
			if fragOpcode != 0 {
				return errWSProtocol
			}
			if fin {
				if opcode == wsOpText {
					onText(payload)
				}
			} else {
				fragOpcode = opcode
				fragBuf = append(fragBuf[:0], payload...)
			}
		case wsOpContinuation:
			if fragOpcode == 0 {
				return errWSProtocol
			}
			if len(fragBuf)+len(payload) > maxWSMessageBytes {
				return errWSMsgTooLarge
			}
			fragBuf = append(fragBuf, payload...)
			if fin {
				op := fragOpcode
				full := make([]byte, len(fragBuf))
				copy(full, fragBuf)
				fragOpcode = 0
				fragBuf = fragBuf[:0]
				if op == wsOpText {
					onText(full)
				}
			}
		default:
			return errWSProtocol
		}
	}
}
