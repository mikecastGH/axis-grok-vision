package main

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agvhelpers/internal/agv"
)

// Certificate layout under <dir>/certs (the installer sets owners and modes):
//
//	ca/ca.key           private CA key, readable by root only; used only to re-issue the server certificate
//	ca-public.crt       CA public certificate (also copied to <dir>/AGV-Local-CA.crt for the camera)
//	relay-server.crt    server certificate for the listen address, signed by the CA
//	relay-server.key    server key, readable by the service account only
//
// No certificates ship with the kit. A new CA (10 years) and server certificate (5 years)
// are generated on first run. An existing CA is reused, so the camera keeps trusting it; the
// server certificate is re-issued only when the listen address changes or it is close to expiry.
func genCertsMain(args []string) int {
	fs := flag.NewFlagSet("gen-certs", flag.ContinueOnError)
	d := fs.String("dir", "", "install folder (certs are written to <dir>/certs)")
	ipArg := fs.String("ip", "", "listen IPv4 address the server certificate is for")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	ip := agv.IPv4(*ipArg)
	if *d == "" || ip == nil {
		fmt.Fprintln(os.Stderr, "usage: agvrelay gen-certs -dir <install folder> -ip <listen IPv4 address>")
		return 2
	}
	msg, fp, err := ensureCerts(*d, ip, time.Now())
	if err != nil {
		fmt.Fprintln(os.Stderr, "agvrelay gen-certs: "+err.Error())
		return 1
	}
	fmt.Println(msg)
	fmt.Println("CA public certificate: " + filepath.Join(*d, "AGV-Local-CA.crt"))
	fmt.Println("CA SHA-256 fingerprint: " + fp)
	return 0
}

func ensureCerts(dir string, ip net.IP, now time.Time) (string, string, error) {
	cd := filepath.Join(dir, "certs")
	caDir := filepath.Join(cd, "ca")
	if err := os.MkdirAll(caDir, 0o700); err != nil {
		return "", "", err
	}
	caKeyPath := filepath.Join(caDir, "ca.key")
	caCrtPath := filepath.Join(cd, "ca-public.crt")
	srvCrtPath := filepath.Join(cd, "relay-server.crt")
	srvKeyPath := filepath.Join(cd, "relay-server.key")

	caCert, caKey, err := loadCA(caCrtPath, caKeyPath)
	msg := ""
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return "", "", fmt.Errorf("existing CA unreadable (%v); remove %s to start over", err, cd)
		}
		caCert, caKey, err = newCA(now)
		if err != nil {
			return "", "", err
		}
		if err := writePEM(caKeyPath, "RSA PRIVATE KEY", x509.MarshalPKCS1PrivateKey(caKey), 0o600); err != nil {
			return "", "", err
		}
		if err := writePEM(caCrtPath, "CERTIFICATE", caCert.Raw, 0o644); err != nil {
			return "", "", err
		}
		os.Remove(srvCrtPath)
		os.Remove(srvKeyPath)
		msg = "Generated a new private CA and relay server certificate."
	}

	if !serverOK(srvCrtPath, srvKeyPath, caCert, ip, now) {
		if err := newServer(srvCrtPath, srvKeyPath, caCert, caKey, ip, now); err != nil {
			return "", "", err
		}
		if msg == "" {
			msg = "Existing CA reused; issued a new relay server certificate for " + ip.String() + "."
		}
	} else if msg == "" {
		msg = "Existing relay certificates reused."
	}

	pub, err := os.ReadFile(caCrtPath)
	if err != nil {
		return "", "", err
	}
	if err := os.WriteFile(filepath.Join(dir, "AGV-Local-CA.crt"), pub, 0o644); err != nil {
		return "", "", err
	}
	return msg, fingerprint(caCert.Raw), nil
}

func fingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	parts := make([]string, len(sum))
	for i, b := range sum {
		parts[i] = fmt.Sprintf("%02X", b)
	}
	return strings.Join(parts, ":")
}

func serial() (*big.Int, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	b[0] &= 0x7F
	if b[0] == 0 {
		b[0] = 1
	}
	return new(big.Int).SetBytes(b), nil
}

func ski(pub *rsa.PublicKey) []byte {
	sum := sha1.Sum(x509.MarshalPKCS1PublicKey(pub))
	return sum[:]
}

func newCA(now time.Time) (*x509.Certificate, *rsa.PrivateKey, error) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, nil, err
	}
	sn, err := serial()
	if err != nil {
		return nil, nil, err
	}
	nb := now.Add(-24 * time.Hour)
	tmpl := &x509.Certificate{
		SerialNumber:          sn,
		Subject:               pkix.Name{CommonName: "AGV Local CA"},
		NotBefore:             nb,
		NotAfter:              nb.AddDate(10, 0, 0),
		IsCA:                  true,
		BasicConstraintsValid: true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		SubjectKeyId:          ski(&key.PublicKey),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	c, err := x509.ParseCertificate(der)
	return c, key, err
}

func newServer(crtPath, keyPath string, ca *x509.Certificate, caKey *rsa.PrivateKey, ip net.IP, now time.Time) error {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return err
	}
	sn, err := serial()
	if err != nil {
		return err
	}
	nb := now.Add(-24 * time.Hour)
	tmpl := &x509.Certificate{
		SerialNumber:          sn,
		Subject:               pkix.Name{CommonName: ip.String()},
		NotBefore:             nb,
		NotAfter:              nb.AddDate(5, 0, 0),
		BasicConstraintsValid: true,
		IsCA:                  false,
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		SubjectKeyId:          ski(&key.PublicKey),
		IPAddresses:           []net.IP{ip},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca, &key.PublicKey, caKey)
	if err != nil {
		return err
	}
	if err := writePEM(keyPath, "RSA PRIVATE KEY", x509.MarshalPKCS1PrivateKey(key), 0o600); err != nil {
		return err
	}
	return writePEM(crtPath, "CERTIFICATE", der, 0o644)
}

func serverOK(crtPath, keyPath string, ca *x509.Certificate, ip net.IP, now time.Time) bool {
	if _, err := os.Stat(keyPath); err != nil {
		return false
	}
	c, err := readCert(crtPath)
	if err != nil {
		return false
	}
	if now.Add(30 * 24 * time.Hour).After(c.NotAfter) {
		return false
	}
	if c.CheckSignatureFrom(ca) != nil {
		return false
	}
	for _, a := range c.IPAddresses {
		if a.Equal(ip) {
			return true
		}
	}
	return false
}

func loadCA(crtPath, keyPath string) (*x509.Certificate, *rsa.PrivateKey, error) {
	c, err := readCert(crtPath)
	if err != nil {
		return nil, nil, err
	}
	kb, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, nil, err
	}
	blk, _ := pem.Decode(kb)
	if blk == nil {
		return nil, nil, errors.New("ca.key is not PEM")
	}
	k, err := x509.ParsePKCS1PrivateKey(blk.Bytes)
	if err != nil {
		return nil, nil, err
	}
	if !bytes.Equal(x509.MarshalPKCS1PublicKey(&k.PublicKey), x509.MarshalPKCS1PublicKey(c.PublicKey.(*rsa.PublicKey))) {
		return nil, nil, errors.New("ca.key does not match ca-public.crt")
	}
	return c, k, nil
}

func readCert(p string) (*x509.Certificate, error) {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	blk, _ := pem.Decode(b)
	if blk == nil || blk.Type != "CERTIFICATE" {
		return nil, errors.New(filepath.Base(p) + " is not a PEM certificate")
	}
	return x509.ParseCertificate(blk.Bytes)
}

// writePEM writes atomically: a temp file with the final mode, then a rename.
func writePEM(p, typ string, der []byte, mode os.FileMode) error {
	tmp := p + ".tmp"
	os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	if err := pem.Encode(f, &pem.Block{Type: typ, Bytes: der}); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, p)
}
