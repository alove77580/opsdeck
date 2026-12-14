// 作者：Lethe；创建日期：2026-10-12。
package transport

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type Config struct {
	Host        string
	Port        int
	Username    string
	Password    string
	PrivateKey  string
	Passphrase  string
	Fingerprint string
}

// Probe 在身份校验阶段结束握手，不发送用户密码或私钥认证信息。
func Probe(ctx context.Context, host string, port int) (string, error) {
	conn, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(host, fmt.Sprint(port)))
	if err != nil {
		return "", err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	var fingerprint string
	_, _, _, err = ssh.NewClientConn(conn, conn.RemoteAddr().String(), &ssh.ClientConfig{User: "autoship-probe", HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		fingerprint = ssh.FingerprintSHA256(key)
		return errors.New("身份探测完成")
	}, Timeout: 15 * time.Second})
	if fingerprint != "" {
		return fingerprint, nil
	}
	return "", err
}

func Connect(ctx context.Context, cfg Config) (*ssh.Client, error) {
	if cfg.Fingerprint == "" {
		return nil, errors.New("请先核对并保存 SSH 主机指纹")
	}
	var methods []ssh.AuthMethod
	if cfg.Password != "" {
		methods = append(methods, ssh.Password(cfg.Password))
	}
	if cfg.PrivateKey != "" {
		var signer ssh.Signer
		var err error
		if cfg.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(cfg.PrivateKey), []byte(cfg.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey([]byte(cfg.PrivateKey))
		}
		if err != nil {
			return nil, errors.New("SSH 私钥或私钥口令无效")
		}
		methods = append(methods, ssh.PublicKeys(signer))
	}
	if len(methods) == 0 {
		return nil, errors.New("缺少 SSH 密码或私钥")
	}
	conn, err := (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(cfg.Host, fmt.Sprint(cfg.Port)))
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	nc, ch, req, err := ssh.NewClientConn(conn, conn.RemoteAddr().String(), &ssh.ClientConfig{User: cfg.Username, Auth: methods, Timeout: 20 * time.Second, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		if ssh.FingerprintSHA256(key) != cfg.Fingerprint {
			return errors.New("SSH 主机指纹发生变化，拒绝连接")
		}
		return nil
	}})
	if err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	client := ssh.NewClient(nc, ch, req)
	done := make(chan struct{})
	go func() { _ = client.Wait(); close(done) }()
	go func() {
		select {
		case <-ctx.Done():
			_ = client.Close()
		case <-done:
		}
	}()
	return client, nil
}

// Run 使用独立会话执行任务；请求超时后关闭会话，调用者不得据此推断远端没有执行。
func Run(ctx context.Context, c *ssh.Client, command, input string, output io.Writer) (string, error) {
	s, err := c.NewSession()
	if err != nil {
		return "", err
	}
	defer s.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	buf := lockedBuffer{cancel: cancel}
	if output == nil {
		s.Stdout = &buf
		// 机器可读结果只取标准输出，首次连接的提示和警告不能混入 JSON。
		s.Stderr = io.Discard
	} else {
		s.Stdout = output
		s.Stderr = output
	}
	s.Stdin = bytes.NewBufferString(input)
	done := make(chan error, 1)
	go func() { done <- s.Run(command) }()
	select {
	case err = <-done:
		if buf.exceeded() {
			return "", errors.New("远端输出超过 32 MiB 限制，请缩小查询范围")
		}
		return buf.String(), err
	case <-ctx.Done():
		_ = s.Close()
		if buf.exceeded() {
			return "", errors.New("远端输出超过 32 MiB 限制，请缩小查询范围")
		}
		return buf.String(), ctx.Err()
	}
}

// lockedBuffer 防止 SSH 标准输出和错误输出同时写入时发生数据竞争。
type lockedBuffer struct {
	mu       sync.Mutex
	buffer   bytes.Buffer       // 不嵌入 Buffer，防止 io.Copy 调用提升的 ReadFrom 绕过限流与互斥
	overflow bool               // 是否超出机器可读结果的内存上限
	cancel   context.CancelFunc // 超限时取消当前会话，避免远端继续阻塞输出
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(p) > (32<<20)-b.buffer.Len() {
		b.overflow = true
		if b.cancel != nil {
			b.cancel()
		}
		return 0, errors.New("远端输出超过允许上限")
	}
	return b.buffer.Write(p)
}
func (b *lockedBuffer) exceeded() bool { b.mu.Lock(); defer b.mu.Unlock(); return b.overflow }
func (b *lockedBuffer) String() string { b.mu.Lock(); defer b.mu.Unlock(); return b.buffer.String() }

func Upload(c *ssh.Client, local, remote string) error {
	return UploadWithProgress(context.Background(), c, local, remote, nil)
}

// uploadCounter 只统计远端 Write 返回的成功字节，不把本地预读误认为上传完成。
type uploadCounter struct {
	destination io.Writer
	sent        int64
	progress    func(int64, bool)
}

func (w *uploadCounter) Write(p []byte) (int, error) {
	n, err := w.destination.Write(p)
	w.sent += int64(n)
	if w.progress != nil {
		w.progress(w.sent, false)
	}
	return n, err
}

// UploadWithProgress 保留独占创建及权限约束，取消任务时关闭专用 SSH 连接以解除阻塞。
func UploadWithProgress(ctx context.Context, c *ssh.Client, local, remote string, progress func(int64, bool)) error {
	stop := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer stop()
	s, err := sftp.NewClient(c)
	if err != nil {
		return err
	}
	defer s.Close()
	f, err := os.Open(local)
	if err != nil {
		return err
	}
	defer f.Close()
	r, err := s.OpenFile(remote, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return err
	}
	_ = r.Chmod(0600)
	counter := &uploadCounter{destination: r, progress: progress}
	_, err = io.CopyBuffer(counter, f, make([]byte, 128<<10))
	closeErr := r.Close()
	if err != nil {
		return err
	}
	if closeErr == nil && progress != nil {
		progress(counter.sent, true)
	}
	return closeErr
}
