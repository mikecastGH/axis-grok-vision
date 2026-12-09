// AgvRelay: narrow HTTPS reverse relay for Axis camera snapshot uploads (macOS and Linux build).
//
// Same behavior as the Windows AgvRelay.cs. Listen address and port, and the upstream app
// URL, come from relay.conf. Only source IPs in relay-sources.txt are served. Only
// POST /api/ingest/snapshot[?query] is accepted; it is forwarded to the app over normally
// validated TLS. Everything else is refused and logged. It never stores or injects secrets.
//
// "agvrelay gen-certs" creates the private CA and server certificate (see certs.go).
package main

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"agvhelpers/internal/agv"
)

const (
	allowedPath = "/api/ingest/snapshot"
	bodyCap     = 5 * 1024 * 1024
	respCap     = 1024 * 1024
	maxQuery    = 512
	maxConns    = 8
	maxLine     = 8192
	maxHeaders  = 64
)

var (
	dir         string
	logger      *agv.Logger
	upstreamURL string
	active      int32
	serverCert  *tls.Certificate
	// upstreamRoots is nil in production (system roots). Tests set it to trust a local server.
	upstreamRoots *x509.CertPool
)

type httpError struct {
	status int
	why    string
}

func (e *httpError) Error() string { return e.why }

func main() {
	if len(os.Args) > 1 && os.Args[1] == "gen-certs" {
		os.Exit(genCertsMain(os.Args[2:]))
	}
	exe, _ := os.Executable()
	flag.StringVar(&dir, "dir", filepath.Dir(exe), "folder with relay.conf, relay-sources.txt and certs/")
	logDir := flag.String("log-dir", "", "folder for relay.log (default: -dir)")
	runAs := flag.String("run-as", "", "drop to this user after loading the key (macOS system install)")
	flag.Parse()
	if *logDir == "" {
		*logDir = dir
	}

	settings := agv.ReadSettings(dir, "relay.conf")
	listenAddress := agv.Setting(settings, "listen_address", "")
	upstreamURL = strings.TrimRight(agv.Setting(settings, "upstream_url", ""), "/")
	port := 8443
	if p, err := strconv.Atoi(agv.Setting(settings, "listen_port", "8443")); err == nil && p > 0 && p < 65536 {
		port = p
	}

	// Load the key before dropping privileges, so it can stay readable by root only.
	cert, certErr := loadServerCert()
	if err := agv.DropPrivileges(*runAs); err != nil {
		fmt.Fprintln(os.Stderr, "agvrelay: "+err.Error())
		os.Exit(3)
	}
	logger = &agv.Logger{Path: filepath.Join(*logDir, "relay.log")}

	ip := agv.IPv4(listenAddress)
	if ip == nil {
		logger.Printf("CONFIG-ERROR relay.conf needs listen_address=<IPv4 address of this computer on the camera network>")
		fmt.Fprintln(os.Stderr, "agvrelay: relay.conf needs listen_address=<IPv4 address>")
		os.Exit(2)
	}
	if !validUpstream(upstreamURL) {
		logger.Printf("CONFIG-ERROR relay.conf needs upstream_url=https://YOUR_APP/api/ingest/snapshot")
		fmt.Fprintln(os.Stderr, "agvrelay: relay.conf needs upstream_url=https://YOUR_APP/api/ingest/snapshot")
		os.Exit(2)
	}
	if certErr != nil {
		logger.Printf("CONFIG-ERROR server certificate: %s", agv.Clean(certErr.Error()))
		fmt.Fprintln(os.Stderr, "agvrelay: server certificate: "+certErr.Error())
		os.Exit(2)
	}
	serverCert = cert
	addr := net.JoinHostPort(ip.String(), strconv.Itoa(port))
	for {
		ln, err := net.Listen("tcp4", addr)
		if err != nil {
			logger.Printf("LISTENER-ERROR %s (retry in 5s)", agv.Clean(err.Error()))
			time.Sleep(5 * time.Second)
			continue
		}
		leaf := serverCert.Leaf
		logger.Printf("START listen=%s cert=CN=%s notAfter=%s", addr, agv.Clean(leaf.Subject.CommonName), leaf.NotAfter.Format("2006-01-02"))
		serve(ln)
		ln.Close()
		time.Sleep(5 * time.Second)
	}
}

func validUpstream(u string) bool {
	return strings.HasPrefix(strings.ToLower(u), "https://") && strings.HasSuffix(u, allowedPath)
}

func loadServerCert() (*tls.Certificate, error) {
	cd := filepath.Join(dir, "certs")
	c, err := tls.LoadX509KeyPair(filepath.Join(cd, "relay-server.crt"), filepath.Join(cd, "relay-server.key"))
	if err != nil {
		return nil, err
	}
	leaf, err := x509.ParseCertificate(c.Certificate[0])
	if err != nil {
		return nil, err
	}
	c.Leaf = leaf
	return &c, nil
}

func serve(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			logger.Printf("LISTENER-ERROR %s (retry in 5s)", agv.Clean(err.Error()))
			return
		}
		if atomic.AddInt32(&active, 1) > maxConns {
			atomic.AddInt32(&active, -1)
			c.Close()
			logger.Printf("DROP too-many-connections")
			continue
		}
		go handle(c)
	}
}

// reader wraps the TLS stream with a buffered reader and an overall deadline.
type reader struct {
	conn     net.Conn
	br       *bufio.Reader
	deadline time.Time
}

func (r *reader) arm(per time.Duration) {
	d := time.Now().Add(per)
	if !r.deadline.IsZero() && r.deadline.Before(d) {
		d = r.deadline
	}
	r.conn.SetReadDeadline(d)
}

func (r *reader) readLine() (string, bool, error) {
	var sb []byte
	for {
		r.arm(30 * time.Second)
		b, err := r.br.ReadByte()
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				return "", false, &httpError{408, "request-timeout"}
			}
			if len(sb) == 0 {
				return "", false, nil
			}
			return string(sb), true, nil
		}
		if b == '\n' {
			if n := len(sb); n > 0 && sb[n-1] == '\r' {
				sb = sb[:n-1]
			}
			return string(sb), true, nil
		}
		sb = append(sb, b)
		if len(sb) > maxLine {
			return "", false, &httpError{431, "line-too-long"}
		}
	}
}

func (r *reader) readExact(dst *bytes.Buffer, n int64) error {
	r.arm(15 * time.Second)
	got, err := io.CopyN(dst, r.br, n)
	if err != nil || got != n {
		if ne, ok := err.(net.Error); ok && ne.Timeout() {
			return &httpError{408, "body-timeout"}
		}
		return &httpError{400, "body-truncated"}
	}
	return nil
}

func (r *reader) drain(n int64) {
	if n > bodyCap {
		n = bodyCap
	}
	r.arm(15 * time.Second)
	io.CopyN(io.Discard, r.br, n)
}

func (r *reader) readChunked() ([]byte, error) {
	var body bytes.Buffer
	for {
		line, ok, err := r.readLine()
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, &httpError{400, "chunk-truncated"}
		}
		hex := line
		if semi := strings.IndexByte(line, ';'); semi >= 0 {
			hex = line[:semi]
		}
		size, perr := strconv.ParseInt(strings.TrimSpace(hex), 16, 64)
		if perr != nil || size < 0 {
			return nil, &httpError{400, "bad-chunk-size"}
		}
		if size == 0 {
			for {
				t, ok, err := r.readLine()
				if err != nil {
					return nil, err
				}
				if !ok {
					return nil, &httpError{400, "chunk-truncated"}
				}
				if t == "" {
					break
				}
			}
			return body.Bytes(), nil
		}
		if int64(body.Len())+size > bodyCap {
			return nil, &httpError{413, "body-too-large"}
		}
		if err := r.readExact(&body, size); err != nil {
			return nil, err
		}
		crlf, ok, err := r.readLine()
		if err != nil {
			return nil, err
		}
		if !ok || crlf != "" {
			return nil, &httpError{400, "bad-chunk-end"}
		}
	}
}

func handle(c net.Conn) {
	src, method, path, qkeys, expectLog, authLog := "?", "-", "-", "-", "no", "none"
	decision, reason := "denied", "error"
	status := 0
	var reqBytes, respBytes int
	t0 := time.Now()
	var tc *tls.Conn
	defer func() {
		if r := recover(); r != nil && reason == "error" {
			reason = "exception:" + agv.Clean(fmt.Sprint(r))
		}
		if tc != nil {
			tc.Close()
		}
		c.Close()
		logger.Printf("src=%s method=%s path=%s query_keys=%s expect=%s auth=%s decision=%s reason=%s status=%d req_bytes=%d resp_bytes=%d ms=%d",
			src, method, path, qkeys, expectLog, authLog, decision, reason, status, reqBytes, respBytes, time.Since(t0).Milliseconds())
		atomic.AddInt32(&active, -1)
	}()

	ra, _ := c.RemoteAddr().(*net.TCPAddr)
	if ra == nil {
		return
	}
	src = ra.String()
	if !agv.SourceAllowed(dir, "relay-sources.txt", ra.IP) {
		reason = "source-not-allowed"
		return
	}
	if t, ok := c.(*net.TCPConn); ok {
		t.SetNoDelay(true)
	}
	cert := serverCert
	if cert == nil {
		reason = "no-server-cert"
		return
	}
	tc = tls.Server(c, &tls.Config{
		Certificates: []tls.Certificate{*cert},
		MinVersion:   tls.VersionTLS12,
	})
	tc.SetDeadline(time.Now().Add(30 * time.Second))
	if err := tc.Handshake(); err != nil {
		reason = "tls-handshake-failed:" + agv.Clean(err.Error())
		return
	}
	tc.SetDeadline(time.Time{})
	rd := &reader{conn: tc, br: bufio.NewReaderSize(tc, 8192), deadline: time.Now().Add(90 * time.Second)}

	respond := func(st int, text, ctype string, body []byte, wwwAuth, retryAfter string, allowPost bool) {
		tc.SetWriteDeadline(time.Now().Add(30 * time.Second))
		writeResponse(tc, st, text, ctype, body, wwwAuth, retryAfter, allowPost)
	}

	err := func() error {
		line, ok, err := rd.readLine()
		if err != nil {
			return err
		}
		if !ok {
			reason = "closed-before-request"
			return nil
		}
		p := strings.Split(line, " ")
		if len(p) != 3 || !strings.HasPrefix(p[2], "HTTP/1.") {
			return &httpError{400, "bad-request-line"}
		}
		method = agv.Clean(p[0])
		target := p[1]
		rawPath, query := target, ""
		if q := strings.IndexByte(target, '?'); q >= 0 {
			rawPath, query = target[:q], target[q+1:]
		}
		path = agv.Clean(rawPath)
		qkeys = queryKeys(query)
		if p[0] != "POST" {
			return &httpError{405, "method-not-post"}
		}
		if rawPath != allowedPath {
			return &httpError{404, "path-not-allowed"}
		}
		if !queryOK(query) {
			return &httpError{400, "bad-query"}
		}

		h := map[string]string{}
		for count := 0; ; {
			hl, ok, err := rd.readLine()
			if err != nil {
				return err
			}
			if !ok {
				return &httpError{400, "headers-truncated"}
			}
			if hl == "" {
				break
			}
			count++
			if count > maxHeaders {
				return &httpError{431, "too-many-headers"}
			}
			ci := strings.IndexByte(hl, ':')
			if ci <= 0 {
				return &httpError{400, "bad-header"}
			}
			name := strings.ToLower(strings.TrimSpace(hl[:ci]))
			val := strings.TrimSpace(hl[ci+1:])
			if _, dup := h[name]; dup && (name == "content-length" || name == "transfer-encoding" || name == "authorization") {
				return &httpError{400, "duplicate-header"}
			}
			h[name] = val
		}
		cl, hasCl := h["content-length"]
		te, hasTe := h["transfer-encoding"]
		auth := h["authorization"]
		xsecret := h["x-ingest-secret"]
		ctype := h["content-type"]
		expect := strings.Contains(strings.ReplaceAll(strings.ToLower(h["expect"]), " ", "-"), "100-continue")
		scheme := schemeOf(auth, xsecret)
		if expect {
			expectLog = "yes"
		}
		authLog = scheme
		if hasCl && hasTe {
			return &httpError{400, "content-length-and-transfer-encoding"}
		}
		var declared int64 = -1
		if hasTe {
			if strings.ToLower(strings.TrimSpace(te)) != "chunked" {
				return &httpError{501, "unsupported-transfer-encoding"}
			}
		} else if hasCl {
			v := strings.TrimSpace(cl)
			n, perr := strconv.ParseInt(v, 10, 64)
			if perr != nil || n < 0 || strings.ContainsAny(v, "+-") {
				return &httpError{400, "bad-content-length"}
			}
			if n > bodyCap {
				return &httpError{413, "body-too-large"}
			}
			declared = n
		} else {
			return &httpError{411, "length-required"}
		}

		// Unauthenticated: challenge immediately. Do not send 100 Continue, and do not
		// forward the body to the app (a 900 KB snapshot would otherwise be uploaded twice).
		if scheme == "none" {
			reason, status = "no-credentials", 401
			respond(401, "Unauthorized", "application/json", []byte(`{"error":"Unauthorized."}`), `Basic realm="agv"`, "", false)
			if !expect && declared > 0 {
				rd.drain(declared)
			}
			return nil
		}

		// Authenticated: send 100 Continue before reading when no body bytes are already
		// buffered, even if Expect is missing or oddly spelled. A late 100 is harmless.
		if rd.br.Buffered() == 0 {
			tc.SetWriteDeadline(time.Now().Add(30 * time.Second))
			tc.Write([]byte("HTTP/1.1 100 Continue\r\n\r\n"))
		}
		rd.deadline = time.Now().Add(15 * time.Second)
		var body []byte
		if hasTe {
			b, err := rd.readChunked()
			if err != nil {
				return err
			}
			body = b
		} else {
			var buf bytes.Buffer
			if err := rd.readExact(&buf, declared); err != nil {
				return err
			}
			body = buf.Bytes()
		}
		reqBytes = len(body)
		decision, reason = "allowed", "forwarded"

		u := upstreamURL
		if query != "" {
			u += "?" + query
		}
		resp, upErr := forward(u, body, ctype, auth, xsecret)
		if resp == nil {
			status = 502
			reason = "upstream-unreachable:" + agv.Clean(upErr)
			respond(502, "Bad Gateway", "", nil, "", "", false)
			return nil
		}
		defer resp.Body.Close()
		rbody, _ := io.ReadAll(io.LimitReader(resp.Body, respCap))
		status = resp.StatusCode
		wwwAuth := resp.Header.Get("WWW-Authenticate")
		if status == 401 && wwwAuth == "" {
			wwwAuth = `Basic realm="agv"`
		}
		respBytes = len(rbody)
		respond(status, http.StatusText(status), resp.Header.Get("Content-Type"), rbody, wwwAuth, resp.Header.Get("Retry-After"), false)
		return nil
	}()
	var he *httpError
	if errors.As(err, &he) {
		status, reason = he.status, he.why
		respond(he.status, statusText(he.status), "", nil, "", "", he.status == 405)
	} else if err != nil && reason == "error" {
		reason = "exception:" + agv.Clean(err.Error())
	}
}

var upstreamClient *http.Client

func client() *http.Client {
	if upstreamClient == nil {
		upstreamClient = &http.Client{
			Timeout: 30 * time.Second,
			Transport: &http.Transport{
				Proxy:             nil,
				DisableKeepAlives: true,
				TLSClientConfig:   &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: upstreamRoots},
			},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	return upstreamClient
}

func forward(u string, body []byte, ctype, auth, xsecret string) (*http.Response, string) {
	req, err := http.NewRequest("POST", u, bytes.NewReader(body))
	if err != nil {
		return nil, "bad-request"
	}
	req.Header.Set("User-Agent", "AgvRelay/1.0")
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if xsecret != "" {
		req.Header.Set("x-ingest-secret", xsecret)
	}
	req.ContentLength = int64(len(body))
	resp, err := client().Do(req)
	if err != nil {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return nil, "Timeout"
		}
		var ue x509.UnknownAuthorityError
		var he x509.HostnameError
		var ie x509.CertificateInvalidError
		if errors.As(err, &ue) || errors.As(err, &he) || errors.As(err, &ie) {
			return nil, "TrustFailure"
		}
		return nil, "ConnectFailure"
	}
	return resp, ""
}

func writeResponse(w io.Writer, st int, text, ctype string, body []byte, wwwAuth, retryAfter string, allowPost bool) {
	if text == "" {
		text = statusText(st)
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "HTTP/1.1 %d %s\r\n", st, headerSafe(text))
	if ctype != "" {
		sb.WriteString("Content-Type: " + headerSafe(ctype) + "\r\n")
	}
	if wwwAuth != "" {
		sb.WriteString("WWW-Authenticate: " + headerSafe(wwwAuth) + "\r\n")
	}
	if retryAfter != "" {
		sb.WriteString("Retry-After: " + headerSafe(retryAfter) + "\r\n")
	}
	if allowPost {
		sb.WriteString("Allow: POST\r\n")
	}
	fmt.Fprintf(&sb, "Content-Length: %d\r\nConnection: close\r\n\r\n", len(body))
	w.Write([]byte(sb.String()))
	if len(body) > 0 {
		w.Write(body)
	}
}

func schemeOf(authorization, xsecret string) string {
	if authorization != "" {
		s := strings.TrimSpace(authorization)
		scheme := s
		if sp := strings.IndexAny(s, " \t"); sp > 0 {
			scheme = s[:sp]
		}
		scheme = strings.TrimSpace(scheme)
		if strings.EqualFold(scheme, "Basic") {
			return "Basic"
		}
		if scheme == "" || len(scheme) > 24 {
			return "other"
		}
		for _, ch := range scheme {
			if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '-') {
				return "other"
			}
		}
		return strings.ToUpper(scheme[:1]) + strings.ToLower(scheme[1:])
	}
	if xsecret != "" {
		return "x-ingest-secret"
	}
	return "none"
}

func statusText(st int) string {
	switch st {
	case 400:
		return "Bad Request"
	case 404:
		return "Not Found"
	case 405:
		return "Method Not Allowed"
	case 408:
		return "Request Timeout"
	case 411:
		return "Length Required"
	case 413:
		return "Payload Too Large"
	case 431:
		return "Request Header Fields Too Large"
	case 501:
		return "Not Implemented"
	case 502:
		return "Bad Gateway"
	}
	return "Error"
}

func headerSafe(v string) string {
	var sb strings.Builder
	for _, ch := range v {
		if ch >= 32 && ch < 127 {
			sb.WriteRune(ch)
		}
	}
	return sb.String()
}

func queryOK(q string) bool {
	if len(q) > maxQuery {
		return false
	}
	for _, ch := range q {
		if ch < 33 || ch > 126 || strings.ContainsRune("#\"<>\\^`{|}", ch) {
			return false
		}
	}
	return true
}

func queryKeys(q string) string {
	if q == "" {
		return "-"
	}
	var keys []string
	for _, part := range strings.Split(q, "&") {
		if part == "" {
			continue
		}
		if e := strings.IndexByte(part, '='); e >= 0 {
			part = part[:e]
		}
		keys = append(keys, agv.Clean(part))
		if len(keys) >= 8 {
			break
		}
	}
	if len(keys) == 0 {
		return "-"
	}
	return strings.Join(keys, ",")
}
