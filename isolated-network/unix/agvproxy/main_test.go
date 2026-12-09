package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agvhelpers/internal/agv"
)

func startProxy(t *testing.T, allow, sources string) string {
	t.Helper()
	dir = t.TempDir()
	logger = &agv.Logger{Path: filepath.Join(dir, "proxy.log")}
	os.WriteFile(filepath.Join(dir, "allow.txt"), []byte(allow), 0o644)
	os.WriteFile(filepath.Join(dir, "sources.txt"), []byte(sources), 0o644)
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { serve(ln); close(done) }()
	t.Cleanup(func() { ln.Close(); <-done; quiesce() })
	return ln.Addr().String()
}

// quiesce waits until no handler is running (the atomic load orders their log writes and
// global reads before the next test changes globals).
func quiesce() {
	for i := 0; i < 300 && atomic.LoadInt32(&active) != 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
}

func ask(t *testing.T, addr, req string) string {
	t.Helper()
	c, err := net.Dial("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	c.Write([]byte(req))
	line, _ := bufio.NewReader(c).ReadString('\n')
	return strings.TrimSpace(line)
}

func fakeDNS(m map[string]string) func() {
	old := lookup
	lookup = func(h string) ([]net.IP, error) {
		if v, ok := m[h]; ok {
			return []net.IP{net.ParseIP(v)}, nil
		}
		return nil, errors.New("no such host")
	}
	return func() { lookup = old }
}

func TestRefusals(t *testing.T) {
	defer fakeDNS(map[string]string{"broker.test": "93.184.215.14", "inside.test": "192.168.1.20", "loop.test": "127.0.0.1"})()
	addr := startProxy(t, "# comment\nBroker.Test:8883\ninside.test:443\nloop.test:443\nnodns.test:443\n", "127.0.0.1\n")
	cases := []struct{ req, want string }{
		{"GET http://broker.test/ HTTP/1.1\r\nHost: broker.test\r\n\r\n", "HTTP/1.1 405 Method Not Allowed"},
		{"CONNECT other.test:8883 HTTP/1.1\r\n\r\n", "HTTP/1.1 403 Forbidden"},
		{"CONNECT broker.test:443 HTTP/1.1\r\n\r\n", "HTTP/1.1 403 Forbidden"},
		{"CONNECT broker.test HTTP/1.1\r\n\r\n", "HTTP/1.1 400 Bad Request"},
		{"CONNECT broker.test:-1 HTTP/1.1\r\n\r\n", "HTTP/1.1 400 Bad Request"},
		{"CONNECT inside.test:443 HTTP/1.1\r\n\r\n", "HTTP/1.1 403 Forbidden"},
		{"CONNECT loop.test:443 HTTP/1.1\r\n\r\n", "HTTP/1.1 403 Forbidden"},
		{"CONNECT nodns.test:443 HTTP/1.1\r\n\r\n", "HTTP/1.1 502 Bad Gateway"},
		{"CONNECT broker.test:8883\r\n\r\n", "HTTP/1.1 405 Method Not Allowed"},
		{"CONNECT x:1 HTTP/1.1\r\n" + strings.Repeat("X-Pad: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n", 300), "HTTP/1.1 431 Request Header Fields Too Large"},
	}
	for _, c := range cases {
		if got := ask(t, addr, c.req); got != c.want {
			t.Errorf("%q: got %q want %q", strings.SplitN(c.req, "\r\n", 2)[0], got, c.want)
		}
	}
	quiesce()
	log, _ := os.ReadFile(logger.Path)
	for _, want := range []string{"reason=method-not-connect", "reason=target-not-allowlisted", "reason=bad-authority", "reason=resolved-to-non-public-address", "reason=dns-failed", "reason=header-too-large"} {
		if !strings.Contains(string(log), want) {
			t.Errorf("log is missing %s", want)
		}
	}
}

func TestSourceNotAllowed(t *testing.T) {
	addr := startProxy(t, "broker.test:8883\n", "192.0.2.10\n")
	if got := ask(t, addr, "CONNECT broker.test:8883 HTTP/1.1\r\n\r\n"); got != "" {
		t.Fatalf("expected the connection to be closed without an answer, got %q", got)
	}
	quiesce()
	log, _ := os.ReadFile(logger.Path)
	if !strings.Contains(string(log), "reason=source-not-allowed") {
		t.Fatal("source refusal not logged")
	}
}

func TestTunnelAndLiveAllowList(t *testing.T) {
	echo, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echo.Close()
	go func() {
		for {
			c, err := echo.Accept()
			if err != nil {
				return
			}
			go func() { io.Copy(c, c); c.Close() }()
		}
	}()
	_, port, _ := net.SplitHostPort(echo.Addr().String())
	defer fakeDNS(map[string]string{"echo.test": "127.0.0.1"})()
	oldNP := nonPublic
	nonPublic = func(net.IP) bool { return false }
	defer func() { quiesce(); nonPublic = oldNP }()

	addr := startProxy(t, "", "127.0.0.1\n")
	if got := ask(t, addr, "CONNECT echo.test:"+port+" HTTP/1.1\r\n\r\n"); got != "HTTP/1.1 403 Forbidden" {
		t.Fatalf("before allow-listing: %q", got)
	}
	quiesce()
	// allow.txt is re-read on every connection.
	os.WriteFile(filepath.Join(dir, "allow.txt"), []byte("echo.test:"+port+"\n"), 0o644)
	c, err := net.Dial("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	// Bytes sent right after the request headers must reach the target too.
	c.Write([]byte("CONNECT ECHO.test:" + port + " HTTP/1.1\r\nHost: x\r\n\r\nearly-"))
	br := bufio.NewReader(c)
	status, _ := br.ReadString('\n')
	if strings.TrimSpace(status) != "HTTP/1.1 200 Connection Established" {
		t.Fatalf("status %q", status)
	}
	br.ReadString('\n')
	c.Write([]byte("bytes"))
	buf := make([]byte, 11)
	if _, err := io.ReadFull(br, buf); err != nil || string(buf) != "early-bytes" {
		t.Fatalf("echo got %q err %v", buf, err)
	}
	c.(*net.TCPConn).CloseWrite()
	io.ReadAll(br)
	quiesce()
	log, _ := os.ReadFile(logger.Path)
	if !strings.Contains(string(log), "decision=allowed reason=ok bytes_up=11 bytes_down=11") {
		t.Fatalf("tunnel log line wrong:\n%s", log)
	}
}

func TestIsNonPublic(t *testing.T) {
	for _, s := range []string{"0.1.2.3", "10.0.0.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "172.16.0.1", "172.31.255.255", "192.168.100.1", "224.0.0.1", "255.255.255.255", "::1"} {
		if !agv.IsNonPublic(net.ParseIP(s)) {
			t.Errorf("%s should be non-public", s)
		}
	}
	for _, s := range []string{"8.8.8.8", "93.184.215.14", "172.32.0.1", "100.128.0.1", "192.169.0.1"} {
		if agv.IsNonPublic(net.ParseIP(s)) {
			t.Errorf("%s should be public", s)
		}
	}
}
