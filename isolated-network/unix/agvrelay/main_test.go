package main

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agvhelpers/internal/agv"
)

type seen struct {
	mu    sync.Mutex
	count int
	last  *http.Request
	body  string
}

func setup(t *testing.T, upstream http.HandlerFunc) (relayAddr string, caPool *x509.CertPool, s *seen) {
	t.Helper()
	s = &seen{}
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		s.count++
		s.last = r
		s.body = string(b)
		s.mu.Unlock()
		upstream(w, r)
	}))
	t.Cleanup(up.Close)
	upstreamRoots = x509.NewCertPool()
	upstreamRoots.AddCert(up.Certificate())
	upstreamClient = nil

	dir = t.TempDir()
	logger = &agv.Logger{Path: filepath.Join(dir, "relay.log")}
	if _, _, err := ensureCerts(dir, net.ParseIP("127.0.0.1").To4(), time.Now()); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "relay-sources.txt"), []byte("# cam\n127.0.0.1\n"), 0o644)
	upstreamURL = up.URL + allowedPath
	c, err := loadServerCert()
	if err != nil {
		t.Fatal(err)
	}
	serverCert = c
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { serve(ln); close(done) }()
	// Stop the listener and let in-flight handlers finish before the next test changes globals
	// or the temp folder is removed.
	t.Cleanup(func() { ln.Close(); <-done; quiesce() })
	caPool = x509.NewCertPool()
	pem, _ := os.ReadFile(filepath.Join(dir, "AGV-Local-CA.crt"))
	caPool.AppendCertsFromPEM(pem)
	return ln.Addr().String(), caPool, s
}

func dialTLS(t *testing.T, addr string, pool *x509.CertPool) *tls.Conn {
	t.Helper()
	c, err := tls.Dial("tcp4", addr, &tls.Config{RootCAs: pool, ServerName: "127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(10 * time.Second))
	return c
}

// raw sends req and returns all status lines and headers of the response(s) plus the body.
func raw(t *testing.T, addr string, pool *x509.CertPool, req string) string {
	t.Helper()
	c := dialTLS(t, addr, pool)
	defer c.Close()
	c.Write([]byte(req))
	b, _ := io.ReadAll(c)
	return string(b)
}

// quiesce waits until no handler is running. The atomic load also orders the handlers'
// reads of package globals before a test changes them.
func quiesce() {
	for i := 0; i < 300 && atomic.LoadInt32(&active) != 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
}

func first(resp string) string { return strings.SplitN(resp, "\r\n", 2)[0] }

func ok200(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"ok":true}`))
}

func TestTLSOnlyWithCA(t *testing.T) {
	addr, pool, _ := setup(t, ok200)
	c := dialTLS(t, addr, pool)
	st := c.ConnectionState()
	c.Close()
	leaf := st.PeerCertificates[0]
	if leaf.Subject.CommonName != "127.0.0.1" || len(leaf.IPAddresses) != 1 || !leaf.IPAddresses[0].Equal(net.ParseIP("127.0.0.1")) {
		t.Fatalf("leaf %v %v", leaf.Subject, leaf.IPAddresses)
	}
	if st.VerifiedChains[0][len(st.VerifiedChains[0])-1].Subject.CommonName != "AGV Local CA" {
		t.Fatal("chain does not end at AGV Local CA")
	}
	if _, err := tls.Dial("tcp4", addr, &tls.Config{ServerName: "127.0.0.1"}); err == nil {
		t.Fatal("a client without the CA should refuse the certificate")
	}
	if _, err := tls.Dial("tcp4", addr, &tls.Config{RootCAs: pool, ServerName: "127.0.0.1", MaxVersion: tls.VersionTLS11}); err == nil {
		t.Fatal("TLS 1.1 should be refused")
	}
}

func TestRefusals(t *testing.T) {
	addr, pool, s := setup(t, ok200)
	p := allowedPath
	cases := []struct{ req, want string }{
		{"GET " + p + " HTTP/1.1\r\nHost: x\r\n\r\n", "HTTP/1.1 405 Method Not Allowed"},
		{"POST /api/events HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: 1\r\n\r\nx", "HTTP/1.1 404 Not Found"},
		{"POST " + p + "/../x HTTP/1.1\r\nContent-Length: 0\r\n\r\n", "HTTP/1.1 404 Not Found"},
		{"POST " + p + "?a=<b> HTTP/1.1\r\nContent-Length: 0\r\n\r\n", "HTTP/1.1 400 Bad Request"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\n\r\n", "HTTP/1.1 411 Length Required"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: 6000000\r\n\r\n", "HTTP/1.1 413 Payload Too Large"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n", "HTTP/1.1 400 Bad Request"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: 1\r\ncontent-length: 1\r\n\r\nx", "HTTP/1.1 400 Bad Request"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: +1\r\n\r\nx", "HTTP/1.1 400 Bad Request"},
		{"POST " + p + " HTTP/1.1\r\nAuthorization: Basic eDp5\r\nTransfer-Encoding: gzip\r\n\r\n", "HTTP/1.1 501 Not Implemented"},
		{"POST " + p + " HTTP/2\r\n\r\n", "HTTP/1.1 400 Bad Request"},
		{"POST " + p + " HTTP/1.1\r\nbad header\r\n\r\n", "HTTP/1.1 400 Bad Request"},
	}
	for _, c := range cases {
		got := raw(t, addr, pool, c.req)
		if first(got) != c.want {
			t.Errorf("%q: got %q want %q", first(c.req), first(got), c.want)
		}
	}
	if got := raw(t, addr, pool, cases[0].req); !strings.Contains(got, "\r\nAllow: POST\r\n") {
		t.Error("405 should carry Allow: POST")
	}
	if s.count != 0 {
		t.Fatalf("refused requests reached the app %d times", s.count)
	}
}

func TestUnauthenticatedIsChallengedLocally(t *testing.T) {
	addr, pool, s := setup(t, ok200)
	got := raw(t, addr, pool, "POST "+allowedPath+"?kind=snap HTTP/1.1\r\nContent-Type: image/jpeg\r\nContent-Length: 3\r\n\r\nabc")
	if first(got) != "HTTP/1.1 401 Unauthorized" || !strings.Contains(got, "WWW-Authenticate: Basic realm=\"agv\"") {
		t.Fatalf("got %q", got)
	}
	// With Expect: 100-continue, no 100 is sent and the body is never requested.
	got = raw(t, addr, pool, "POST "+allowedPath+" HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: 900000\r\n\r\n")
	if strings.Contains(got, "100 Continue") || first(got) != "HTTP/1.1 401 Unauthorized" {
		t.Fatalf("got %q", got)
	}
	if s.count != 0 {
		t.Fatal("unauthenticated upload was forwarded")
	}
}

func TestAuthenticatedUploadIsForwarded(t *testing.T) {
	addr, pool, s := setup(t, ok200)
	// Like the camera: send headers with Expect: 100-continue, wait for 100, then the body.
	c := dialTLS(t, addr, pool)
	c.Write([]byte("POST " + allowedPath + "?kind=event&device=front-cam HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Basic aW5nZXN0OnRlc3Q=\r\nContent-Type: image/jpeg\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n"))
	cont := make([]byte, len("HTTP/1.1 100 Continue\r\n\r\n"))
	if _, err := io.ReadFull(c, cont); err != nil || string(cont) != "HTTP/1.1 100 Continue\r\n\r\n" {
		t.Fatalf("expected 100 Continue, got %q %v", cont, err)
	}
	c.Write([]byte("JPEG!"))
	rest, _ := io.ReadAll(c)
	c.Close()
	got := string(rest)
	if !strings.HasPrefix(got, "HTTP/1.1 200 OK\r\n") || !strings.HasSuffix(got, `{"ok":true}`) {
		t.Fatalf("got %q", got)
	}
	r := s.last
	if s.count != 1 || r.URL.RawQuery != "kind=event&device=front-cam" || r.Header.Get("Authorization") != "Basic aW5nZXN0OnRlc3Q=" ||
		r.Header.Get("Content-Type") != "image/jpeg" || r.Header.Get("User-Agent") != "AgvRelay/1.0" || s.body != "JPEG!" {
		t.Fatalf("upstream saw %d %q %v %q", s.count, r.URL.RawQuery, r.Header, s.body)
	}
	// x-ingest-secret and chunked bodies work too.
	got = raw(t, addr, pool, "POST "+allowedPath+" HTTP/1.1\r\nx-ingest-secret: s3\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2;ext=1\r\nde\r\n0\r\n\r\n")
	if !strings.Contains(got, "HTTP/1.1 200 OK") || s.body != "abcde" || s.last.Header.Get("x-ingest-secret") != "s3" {
		t.Fatalf("chunked: %q body %q", got, s.body)
	}
	quiesce()
	log, _ := os.ReadFile(logger.Path)
	if strings.Contains(string(log), "aW5nZXN0OnRlc3Q") || strings.Contains(string(log), "s3 ") {
		t.Fatal("credentials leaked into the log")
	}
	if !strings.Contains(string(log), "query_keys=kind,device expect=yes auth=Basic decision=allowed reason=forwarded status=200 req_bytes=5") {
		t.Fatalf("log line:\n%s", log)
	}
}

func TestUpstreamAnswersArePassedThrough(t *testing.T) {
	addr, pool, _ := setup(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(401)
	})
	got := raw(t, addr, pool, "POST "+allowedPath+" HTTP/1.1\r\nAuthorization: Basic d3Jvbmc=\r\nContent-Length: 1\r\n\r\nx")
	if first(got) != "HTTP/1.1 401 Unauthorized" || !strings.Contains(got, "WWW-Authenticate: Basic realm=\"agv\"") || !strings.Contains(got, "Retry-After: 30") {
		t.Fatalf("got %q", got)
	}
	quiesce()
	upstreamURL = "https://127.0.0.1:1" + allowedPath
	got = raw(t, addr, pool, "POST "+allowedPath+" HTTP/1.1\r\nAuthorization: Basic d3Jvbmc=\r\nContent-Length: 1\r\n\r\nx")
	if !strings.Contains(got, "HTTP/1.1 502 Bad Gateway") {
		t.Fatalf("unreachable upstream: %q", got)
	}
}

func TestUntrustedUpstreamIsRefused(t *testing.T) {
	addr, pool, s := setup(t, ok200)
	quiesce()
	upstreamRoots = x509.NewCertPool() // the app's certificate is no longer trusted
	upstreamClient = nil
	got := raw(t, addr, pool, "POST "+allowedPath+" HTTP/1.1\r\nAuthorization: Basic eDp5\r\nContent-Length: 1\r\n\r\nx")
	if !strings.Contains(got, "HTTP/1.1 502 Bad Gateway") || s.count != 0 {
		t.Fatalf("got %q", got)
	}
	quiesce()
	log, _ := os.ReadFile(logger.Path)
	if !strings.Contains(string(log), "reason=upstream-unreachable:TrustFailure") {
		t.Fatalf("log:\n%s", log)
	}
}

func TestSourceNotAllowed(t *testing.T) {
	addr, _, _ := setup(t, ok200)
	os.WriteFile(filepath.Join(dir, "relay-sources.txt"), []byte("192.0.2.9\n"), 0o644)
	c, err := net.Dial("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(3 * time.Second))
	n, _ := bufio.NewReader(c).Read(make([]byte, 1))
	if n != 0 {
		t.Fatal("expected the connection to be closed")
	}
}

func TestCertLifecycle(t *testing.T) {
	d := t.TempDir()
	now := time.Now()
	msg, fp1, err := ensureCerts(d, net.ParseIP("192.0.2.5").To4(), now)
	if err != nil || !strings.HasPrefix(msg, "Generated") || len(fp1) != 95 {
		t.Fatalf("%q %q %v", msg, fp1, err)
	}
	ca, _ := readCert(filepath.Join(d, "certs", "ca-public.crt"))
	if !ca.IsCA || !ca.MaxPathLenZero || ca.KeyUsage != x509.KeyUsageCertSign|x509.KeyUsageCRLSign || ca.NotAfter.Sub(ca.NotBefore) < 3650*24*time.Hour {
		t.Fatal("CA properties wrong")
	}
	srv, _ := readCert(filepath.Join(d, "certs", "relay-server.crt"))
	if srv.IsCA || len(srv.ExtKeyUsage) != 1 || srv.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth || srv.NotAfter.Sub(srv.NotBefore) > 5*366*24*time.Hour {
		t.Fatal("server properties wrong")
	}
	for name, mode := range map[string]os.FileMode{"certs/ca/ca.key": 0o600, "certs/relay-server.key": 0o600, "certs/ca": 0o700} {
		fi, _ := os.Stat(filepath.Join(d, name))
		if fi.Mode().Perm() != mode {
			t.Errorf("%s mode %v", name, fi.Mode().Perm())
		}
	}
	msg, fp2, _ := ensureCerts(d, net.ParseIP("192.0.2.5").To4(), now)
	if msg != "Existing relay certificates reused." || fp2 != fp1 {
		t.Fatalf("rerun: %q", msg)
	}
	msg, fp3, _ := ensureCerts(d, net.ParseIP("192.0.2.6").To4(), now)
	srv2, _ := readCert(filepath.Join(d, "certs", "relay-server.crt"))
	if !strings.HasPrefix(msg, "Existing CA reused; issued a new") || fp3 != fp1 || !srv2.IPAddresses[0].Equal(net.ParseIP("192.0.2.6")) {
		t.Fatalf("new address: %q", msg)
	}
	msg, _, _ = ensureCerts(d, net.ParseIP("192.0.2.6").To4(), now.AddDate(4, 11, 15))
	if !strings.HasPrefix(msg, "Existing CA reused; issued a new") {
		t.Fatalf("near expiry: %q", msg)
	}
}
