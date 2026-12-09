// Package agv holds the small pieces AgvProxy and AgvRelay share on macOS and Linux:
// config files, allow lists, the rotating log and the optional privilege drop.
package agv

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	logMaxBytes = 2 * 1024 * 1024
	logKeep     = 5
)

// ReadSettings reads key=value lines from dir/name. Blank lines and # comments are skipped.
func ReadSettings(dir, name string) map[string]string {
	m := map[string]string{}
	f, err := os.Open(filepath.Join(dir, name))
	if err != nil {
		return m
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			continue
		}
		m[strings.ToLower(strings.TrimSpace(line[:eq]))] = strings.TrimSpace(line[eq+1:])
	}
	return m
}

// Setting returns m[key] or fallback when it is missing or empty.
func Setting(m map[string]string, key, fallback string) string {
	if v, ok := m[key]; ok && v != "" {
		return v
	}
	return fallback
}

// ReadList reads non-empty, non-comment lines from dir/name. It is called on every
// connection, so edits take effect without a restart.
func ReadList(dir, name string, lower bool) []string {
	var out []string
	f, err := os.Open(filepath.Join(dir, name))
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if lower {
			line = strings.ToLower(line)
		}
		out = append(out, line)
	}
	return out
}

// SourceAllowed reports whether remote is one of the IP addresses listed in dir/name.
func SourceAllowed(dir, name string, remote net.IP) bool {
	for _, line := range ReadList(dir, name, false) {
		ip := net.ParseIP(line)
		if ip != nil && ip.Equal(remote) {
			return true
		}
	}
	return false
}

// IPv4 parses s and returns it only if it is an IPv4 address.
func IPv4(s string) net.IP {
	ip := net.ParseIP(strings.TrimSpace(s))
	if ip == nil {
		return nil
	}
	return ip.To4()
}

// IsNonPublic reports whether a is not a public unicast IPv4 address (loopback, private,
// carrier-grade NAT, link-local, multicast, reserved, or not IPv4 at all).
func IsNonPublic(a net.IP) bool {
	b := a.To4()
	if b == nil {
		return true
	}
	switch {
	case b[0] == 0 || b[0] == 10 || b[0] == 127:
		return true
	case b[0] == 100 && b[1] >= 64 && b[1] <= 127:
		return true
	case b[0] == 169 && b[1] == 254:
		return true
	case b[0] == 172 && b[1] >= 16 && b[1] <= 31:
		return true
	case b[0] == 192 && b[1] == 168:
		return true
	case b[0] >= 224:
		return true
	}
	return false
}

// Clean makes a value safe for one log line: printable ASCII only, at most 120 characters.
func Clean(s string) string {
	var sb strings.Builder
	for _, ch := range s {
		if ch < 33 || ch > 126 {
			sb.WriteByte('_')
		} else {
			sb.WriteRune(ch)
		}
		if sb.Len() >= 120 {
			break
		}
	}
	if sb.Len() == 0 {
		return "-"
	}
	return sb.String()
}

// Logger appends timestamped lines to a file and rotates it at 2 MB, keeping 5 old files.
type Logger struct {
	mu   sync.Mutex
	Path string
}

// Printf writes one log line. Errors are ignored: logging must never stop the service.
func (l *Logger) Printf(format string, args ...interface{}) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if fi, err := os.Stat(l.Path); err == nil && fi.Size() > logMaxBytes {
		os.Remove(fmt.Sprintf("%s.%d", l.Path, logKeep))
		for i := logKeep - 1; i >= 1; i-- {
			os.Rename(fmt.Sprintf("%s.%d", l.Path, i), fmt.Sprintf("%s.%d", l.Path, i+1))
		}
		os.Rename(l.Path, l.Path+".1")
	}
	f, err := os.OpenFile(l.Path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o640)
	if err != nil {
		return
	}
	defer f.Close()
	ts := time.Now().Format("2006-01-02T15:04:05.000-07:00")
	fmt.Fprintf(f, "%s %s\n", ts, fmt.Sprintf(format, args...))
}
