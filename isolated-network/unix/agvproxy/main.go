// AgvProxy: minimal allowlisted HTTP CONNECT forward proxy (macOS and Linux build).
//
// Same behavior as the Windows AgvProxy.cs. Listen address and port come from proxy.conf
// (listen_address, listen_port). Only source IPs listed in sources.txt are served. Only
// CONNECT to host:port pairs listed in allow.txt is allowed. DNS is resolved here, and
// names that resolve to loopback, private or other non-public addresses are refused.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"agvhelpers/internal/agv"
)

const (
	maxConns         = 64
	headerTimeout    = 10 * time.Second
	connectTimeout   = 8 * time.Second
	idleTimeout      = 15 * time.Minute
	maxHeaderBytes   = 8192
	defaultProxyPort = 3128
)

var (
	dir    string
	logger *agv.Logger
	active int32
	// lookup is replaced in tests.
	lookup = func(host string) ([]net.IP, error) { return net.LookupIP(host) }
	// nonPublic is replaced in one test that tunnels to a local echo server.
	nonPublic = agv.IsNonPublic
)

func main() {
	exe, _ := os.Executable()
	flag.StringVar(&dir, "dir", filepath.Dir(exe), "folder with proxy.conf, allow.txt and sources.txt")
	logDir := flag.String("log-dir", "", "folder for proxy.log (default: -dir)")
	runAs := flag.String("run-as", "", "drop to this user after start (macOS system install)")
	flag.Parse()
	if *logDir == "" {
		*logDir = dir
	}
	if err := agv.DropPrivileges(*runAs); err != nil {
		fmt.Fprintln(os.Stderr, "agvproxy: "+err.Error())
		os.Exit(3)
	}
	logger = &agv.Logger{Path: filepath.Join(*logDir, "proxy.log")}

	settings := agv.ReadSettings(dir, "proxy.conf")
	listenAddress := agv.Setting(settings, "listen_address", "")
	port := defaultProxyPort
	if p, err := strconv.Atoi(agv.Setting(settings, "listen_port", "3128")); err == nil && p > 0 && p < 65536 {
		port = p
	}
	ip := agv.IPv4(listenAddress)
	if ip == nil {
		logger.Printf("CONFIG-ERROR proxy.conf needs listen_address=<IPv4 address of this computer on the camera network>")
		fmt.Fprintln(os.Stderr, "agvproxy: proxy.conf needs listen_address=<IPv4 address>")
		os.Exit(2)
	}
	addr := net.JoinHostPort(ip.String(), strconv.Itoa(port))
	for {
		ln, err := net.Listen("tcp4", addr)
		if err != nil {
			logger.Printf("LISTENER-ERROR %s (retry in 5s)", agv.Clean(err.Error()))
			time.Sleep(5 * time.Second)
			continue
		}
		logger.Printf("START listen=%s", addr)
		serve(ln)
		ln.Close()
		time.Sleep(5 * time.Second)
	}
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

func reply(c net.Conn, status string) {
	c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	c.Write([]byte("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"))
}

func handle(c net.Conn) {
	src, target, decision, reason := "?", "-", "denied", "error"
	var up, down int64
	t0 := time.Now()
	var u net.Conn
	defer func() {
		if r := recover(); r != nil && reason == "error" {
			reason = "exception:" + agv.Clean(fmt.Sprint(r))
		}
		c.Close()
		if u != nil {
			u.Close()
		}
		logger.Printf("src=%s target=%s decision=%s reason=%s bytes_up=%d bytes_down=%d ms=%d",
			src, target, decision, reason, up, down, time.Since(t0).Milliseconds())
		atomic.AddInt32(&active, -1)
	}()

	ra, _ := c.RemoteAddr().(*net.TCPAddr)
	if ra == nil {
		return
	}
	src = ra.String()
	if !agv.SourceAllowed(dir, "sources.txt", ra.IP) {
		reason = "source-not-allowed"
		return
	}
	if tc, ok := c.(*net.TCPConn); ok {
		tc.SetNoDelay(true)
	}

	buf := make([]byte, maxHeaderBytes)
	n, headerEnd := 0, -1
	c.SetReadDeadline(time.Now().Add(headerTimeout))
	for headerEnd < 0 {
		if n >= len(buf) {
			reply(c, "431 Request Header Fields Too Large")
			reason = "header-too-large"
			return
		}
		k, err := c.Read(buf[n:])
		if k > 0 {
			n += k
			headerEnd = bytes.Index(buf[:n], []byte("\r\n\r\n"))
		}
		if headerEnd < 0 && err != nil {
			reason = "client-closed-before-request"
			return
		}
	}
	head := string(buf[:headerEnd])
	first := strings.Trim(strings.SplitN(head, "\n", 2)[0], "\r ")
	parts := strings.Split(first, " ")
	if len(parts) >= 2 {
		target = agv.Clean(parts[1])
	}
	if len(parts) != 3 || !strings.EqualFold(parts[0], "CONNECT") {
		reply(c, "405 Method Not Allowed")
		reason = "method-not-connect"
		return
	}
	authority := parts[1]
	colon := strings.LastIndexByte(authority, ':')
	if colon <= 0 {
		reply(c, "400 Bad Request")
		reason = "bad-authority"
		return
	}
	port, err := strconv.ParseUint(authority[colon+1:], 10, 31)
	if err != nil {
		reply(c, "400 Bad Request")
		reason = "bad-authority"
		return
	}
	host := strings.ToLower(authority[:colon])
	pair := host + ":" + strconv.FormatUint(port, 10)
	target = agv.Clean(pair)
	if !targetAllowed(pair) {
		reply(c, "403 Forbidden")
		reason = "target-not-allowlisted"
		return
	}

	var addrs []net.IP
	if ips, err := lookup(host); err == nil {
		for _, a := range ips {
			if a4 := a.To4(); a4 != nil {
				addrs = append(addrs, a4)
			}
		}
	}
	if len(addrs) == 0 {
		reply(c, "502 Bad Gateway")
		reason = "dns-failed"
		return
	}
	for _, a := range addrs {
		if nonPublic(a) {
			reply(c, "403 Forbidden")
			reason = "resolved-to-non-public-address"
			return
		}
	}
	for _, a := range addrs {
		uc, err := net.DialTimeout("tcp4", net.JoinHostPort(a.String(), strconv.FormatUint(port, 10)), connectTimeout)
		if err == nil {
			u = uc
			break
		}
	}
	if u == nil {
		reply(c, "502 Bad Gateway")
		decision = "allowed"
		reason = "upstream-connect-failed"
		return
	}
	decision, reason = "allowed", "ok"
	if tc, ok := u.(*net.TCPConn); ok {
		tc.SetNoDelay(true)
	}
	c.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if _, err := c.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		return
	}
	if extra := n - (headerEnd + 4); extra > 0 {
		u.SetWriteDeadline(time.Now().Add(30 * time.Second))
		if _, err := u.Write(buf[headerEnd+4 : n]); err != nil {
			return
		}
		up += int64(extra)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	var a2u int64
	go func() {
		defer wg.Done()
		a2u = pump(c, u)
	}()
	down += pump(u, c)
	wg.Wait()
	up += a2u
}

// pump copies from -> to until EOF, error or 15 minutes without data, then half-closes to.
func pump(from, to net.Conn) int64 {
	var total int64
	b := make([]byte, 16384)
	for {
		from.SetReadDeadline(time.Now().Add(idleTimeout))
		k, err := from.Read(b)
		if k > 0 {
			to.SetWriteDeadline(time.Now().Add(30 * time.Second))
			if _, werr := to.Write(b[:k]); werr != nil {
				break
			}
			total += int64(k)
		}
		if err != nil {
			break
		}
	}
	if tc, ok := to.(*net.TCPConn); ok {
		tc.CloseWrite()
	} else {
		to.Close()
	}
	return total
}

func targetAllowed(pair string) bool {
	for _, line := range agv.ReadList(dir, "allow.txt", true) {
		if line == pair {
			return true
		}
	}
	return false
}
