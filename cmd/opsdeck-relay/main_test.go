// 作者：Lethe；创建日期：2026-12-18。
// 云舵中继节点单元测试：SNI 解析白名单、端到端密文透传、90% 流量排空与探活接口验证。
package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func buildTestClientHello(sni string) []byte {
	// 构造最小合法 TLS 1.2 ClientHello 记录
	var ext bytes.Buffer
	if sni != "" {
		sniBytes := []byte(sni)
		// server_name list: type(1)=0, len(2), name
		listLen := 1 + 2 + len(sniBytes)
		extLen := 2 + listLen
		_ = binary.Write(&ext, binary.BigEndian, uint16(0x0000))
		_ = binary.Write(&ext, binary.BigEndian, uint16(extLen))
		_ = binary.Write(&ext, binary.BigEndian, uint16(listLen))
		ext.WriteByte(0x00)
		_ = binary.Write(&ext, binary.BigEndian, uint16(len(sniBytes)))
		ext.Write(sniBytes)
	}
	var body bytes.Buffer
	body.Write([]byte{0x03, 0x03})      // TLS 1.2
	body.Write(make([]byte, 32))        // Random
	body.WriteByte(0x00)                // SessionID len=0
	body.Write([]byte{0x00, 0x02, 0x13, 0x01}) // 1 CipherSuite
	body.Write([]byte{0x01, 0x00})      // CompressionMethods
	_ = binary.Write(&body, binary.BigEndian, uint16(ext.Len()))
	body.Write(ext.Bytes())

	var hs bytes.Buffer
	hs.WriteByte(0x01) // ClientHello
	hsLen := body.Len()
	hs.Write([]byte{byte(hsLen >> 16), byte(hsLen >> 8), byte(hsLen)})
	hs.Write(body.Bytes())

	var rec bytes.Buffer
	rec.Write([]byte{0x16, 0x03, 0x01})
	_ = binary.Write(&rec, binary.BigEndian, uint16(hs.Len()))
	rec.Write(hs.Bytes())
	return rec.Bytes()
}

func TestExtractTLSClientHelloSNI(t *testing.T) {
	hello := buildTestClientHello("opsdeck.itzkb.cn")
	sni, err := extractTLSClientHelloSNI(hello)
	if err != nil || sni != "opsdeck.itzkb.cn" {
		t.Fatalf("解析合法 SNI 失败: sni=%q err=%v", sni, err)
	}
	noSNI := buildTestClientHello("")
	if _, err := extractTLSClientHelloSNI(noSNI); err == nil {
		t.Fatal("缺少 SNI 时必须报错")
	}
	if _, err := extractTLSClientHelloSNI([]byte("GET / HTTP/1.1\r\n\r\n")); err == nil {
		t.Fatal("非 TLS 流量必须报错")
	}
}

func TestRelayPassthroughAndSNIBlocking(t *testing.T) {
	// 启动模拟上游 echo 服务
	upLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("监听模拟上游失败: %v", err)
	}
	defer upLn.Close()
	go func() {
		for {
			c, err := upLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()

	rt := newRelayRuntime(relayConfig{
		TargetSNI:      "opsdeck.itzkb.cn",
		UpstreamAddr:   upLn.Addr().String(),
		MonthlyQuotaGB: 1,
		ResetDay:       1,
		StateFile:      filepath.Join(t.TempDir(), "state.json"),
		MaxConns:       16,
	}, time.Now())

	relayLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("监听中继测试端口失败: %v", err)
	}
	defer relayLn.Close()
	go func() {
		for {
			c, err := relayLn.Accept()
			if err != nil {
				return
			}
			go rt.handleConn(c)
		}
	}()

	// 1. 探活 GET /relay/ping 正常返回
	cPing, err := net.DialTimeout("tcp", relayLn.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatalf("连接中继探活失败: %v", err)
	}
	_, _ = cPing.Write([]byte("GET /relay/ping HTTP/1.1\r\nHost: x\r\n\r\n"))
	pingResp, _ := io.ReadAll(cPing)
	_ = cPing.Close()
	if !strings.Contains(string(pingResp), `"ok":true`) {
		t.Fatalf("探活响应异常: %s", pingResp)
	}

	// 2. 合法 SNI 流量被原样透传且计入流量统计
	hello := buildTestClientHello("opsdeck.itzkb.cn")
	payload := append(hello, []byte("encrypted-app-data-123")...)
	cOK, err := net.DialTimeout("tcp", relayLn.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatalf("连接中继失败: %v", err)
	}
	_, _ = cOK.Write(payload)
	if tc, ok := cOK.(*net.TCPConn); ok {
		_ = tc.CloseWrite()
	}
	echoed, _ := io.ReadAll(cOK)
	_ = cOK.Close()
	if !bytes.Equal(echoed, payload) {
		t.Fatalf("透传密文不一致: got %d bytes want %d bytes", len(echoed), len(payload))
	}
	if rt.usedBytes.Load() < int64(len(payload)*2) {
		t.Fatalf("流量统计未累加: used=%d", rt.usedBytes.Load())
	}

	// 3. 非白名单 SNI 必须直接断开，不得透传
	cBad, err := net.DialTimeout("tcp", relayLn.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatalf("连接中继失败: %v", err)
	}
	_, _ = cBad.Write(buildTestClientHello("evil.example.com"))
	badResp, _ := io.ReadAll(cBad)
	_ = cBad.Close()
	if len(badResp) != 0 {
		t.Fatalf("非法 SNI 不应收到上游回包，实际 %d bytes", len(badResp))
	}

	// 4. 达到 90% 流量上限后自动排空拒绝新连接
	rt.addBytes(950 * 1024 * 1024)
	if !rt.draining.Load() || rt.canAcceptForward() {
		t.Fatal("达到 90% 流量上限后必须进入排空状态并拒绝新转发")
	}
}
