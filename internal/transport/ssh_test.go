// 作者：Lethe；创建日期：2026-10-13。
package transport

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"io"
	"net"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestFingerprintBeforeAuthentication(t *testing.T) {
	_, key, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	signer, e := ssh.NewSignerFromKey(key)
	if e != nil {
		t.Fatal(e)
	}
	var authentications atomic.Int32
	config := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, _ []byte) (*ssh.Permissions, error) { authentications.Add(1); return nil, nil }}
	config.AddHostKey(signer)
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, e := listener.Accept()
			if e != nil {
				return
			}
			go func() {
				defer conn.Close()
				server, channels, requests, e := ssh.NewServerConn(conn, config)
				if e != nil {
					return
				}
				defer server.Close()
				go ssh.DiscardRequests(requests)
				for ch := range channels {
					c, r, e := ch.Accept()
					if e != nil {
						continue
					}
					go func() {
						defer c.Close()
						for req := range r {
							if req.Type == "exec" {
								req.Reply(true, nil)
								_, _ = io.WriteString(c, "只读会话测试\n")
								_, _ = io.WriteString(c.Stderr(), "中文错误流测试\n")
								c.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							}
							req.Reply(false, nil)
						}
					}()
				}
			}()
		}
	}()
	host, p, _ := net.SplitHostPort(listener.Addr().String())
	port, _ := strconv.Atoi(p)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	fingerprint, e := Probe(ctx, host, port)
	if e != nil || fingerprint != ssh.FingerprintSHA256(signer.PublicKey()) {
		t.Fatal(fingerprint, e)
	}
	if authentications.Load() != 0 {
		t.Fatal("探测不应发送认证信息")
	}
	if _, e = Connect(ctx, Config{Host: host, Port: port, Username: "test", Password: "test-only", Fingerprint: "SHA256:wrong"}); e == nil {
		t.Fatal("错误指纹未拒绝")
	}
	if authentications.Load() != 0 {
		t.Fatal("指纹不匹配时不应发送密码")
	}
	c, e := Connect(ctx, Config{Host: host, Port: port, Username: "test", Password: "test-only", Fingerprint: fingerprint})
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	text, e := Run(ctx, c, "read-only-test", "", nil)
	if e != nil || text != "只读会话测试\n" {
		t.Fatal(text, e)
	}
	if authentications.Load() != 1 {
		t.Fatal("正确指纹应允许一次认证")
	}
}
