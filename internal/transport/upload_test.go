// 作者：Lethe；创建日期：2026-10-21。
package transport

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// testSFTPClient 仅启动回环地址上的临时服务，传输文件全部位于测试临时目录。
func testSFTPClient(t *testing.T) *ssh.Client {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	config := &ssh.ServerConfig{NoClientAuth: true}
	config.AddHostKey(signer)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		server, channels, requests, err := ssh.NewServerConn(conn, config)
		if err != nil {
			_ = conn.Close()
			return
		}
		defer server.Close()
		go ssh.DiscardRequests(requests)
		for incoming := range channels {
			channel, requests, err := incoming.Accept()
			if err != nil {
				continue
			}
			go func() {
				defer channel.Close()
				for request := range requests {
					var subsystem struct{ Name string }
					if request.Type == "subsystem" && ssh.Unmarshal(request.Payload, &subsystem) == nil && subsystem.Name == "sftp" {
						_ = request.Reply(true, nil)
						s, err := sftp.NewServer(channel)
						if err != nil {
							return
						}
						defer s.Close()
						_ = s.Serve()
						return
					}
					_ = request.Reply(false, nil)
				}
			}()
		}
	}()
	client, err := ssh.Dial("tcp", listener.Addr().String(), &ssh.ClientConfig{User: "local-test", HostKeyCallback: ssh.FixedHostKey(signer.PublicKey()), Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func TestUploadAcknowledgedProgressAndExclusiveDestination(t *testing.T) {
	client := testSFTPClient(t)
	dir := t.TempDir()
	local, remote := filepath.Join(dir, "local.bin"), filepath.ToSlash(filepath.Join(dir, "remote.bin"))
	content := bytes.Repeat([]byte("安装包校验"), 100000)
	if err := os.WriteFile(local, content, 0600); err != nil {
		t.Fatal(err)
	}
	var previous int64
	complete, samples := false, 0
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := UploadWithProgress(ctx, client, local, remote, func(sent int64, done bool) {
		if sent < previous || sent > int64(len(content)) || complete {
			t.Errorf("传输进度越界或倒退：%d", sent)
		}
		previous, complete = sent, done
		samples++
	})
	if err != nil || !complete || previous != int64(len(content)) || samples < 2 {
		t.Fatal("传输未正确完成", previous, complete, samples, err)
	}
	got, err := os.ReadFile(filepath.FromSlash(remote))
	if err != nil || !bytes.Equal(got, content) {
		t.Fatal("远端文件校验失败", err)
	}
	if err := UploadWithProgress(ctx, client, local, remote, nil); err == nil {
		t.Fatal("覆盖了已存在的远端文件")
	}
	got, _ = os.ReadFile(filepath.FromSlash(remote))
	if !bytes.Equal(got, content) {
		t.Fatal("独占创建失败后修改了原文件")
	}
}

func TestUploadCancellationDoesNotReportCompletion(t *testing.T) {
	client := testSFTPClient(t)
	dir := t.TempDir()
	local := filepath.Join(dir, "source")
	if err := os.WriteFile(local, []byte("测试"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	complete := false
	err := UploadWithProgress(ctx, client, local, filepath.ToSlash(filepath.Join(dir, "remote")), func(_ int64, done bool) { complete = done })
	if err == nil || complete {
		t.Fatal("取消上传被当作成功", err)
	}
}
