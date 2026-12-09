using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;

// AgvRelay: narrow HTTPS reverse relay for Axis camera snapshot uploads.
// Listen address and port, and the upstream app URL, come from relay.conf. Accepts only source IPs in relay-sources.txt.
// Accepts only: POST /api/ingest/snapshot[?query]. Forwards it to the app over normally validated TLS.
// Everything else is refused and logged. It never stores or injects secrets.
namespace AgvRelay
{
    class HttpError : Exception
    {
        public int Status;
        public string Why;
        public HttpError(int status, string why) : base(why) { Status = status; Why = why; }
    }

    class Rd
    {
        Stream s;
        byte[] buf = new byte[8192];
        int pos = 0, len = 0;
        public DateTime Deadline = DateTime.MaxValue;
        public Rd(Stream stream) { s = stream; }

        int ReadByte()
        {
            if (pos >= len)
            {
                if (DateTime.UtcNow > Deadline) throw new HttpError(408, "request-timeout");
                len = s.Read(buf, 0, buf.Length);
                pos = 0;
                if (len <= 0) { len = 0; return -1; }
            }
            return buf[pos++];
        }

        public string ReadLine()
        {
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                int b = ReadByte();
                if (b < 0) return sb.Length == 0 ? null : sb.ToString();
                if (b == 10) { if (sb.Length > 0 && sb[sb.Length - 1] == '\r') sb.Length--; return sb.ToString(); }
                sb.Append((char)b);
                if (sb.Length > 8192) throw new HttpError(431, "line-too-long");
            }
        }

        public int Buffered() { return Math.Max(0, len - pos); }

        public void Drain(long n, long cap)
        {
            long left = Math.Min(n, cap);
            byte[] skip = new byte[8192];
            while (left > 0)
            {
                if (pos >= len)
                {
                    if (DateTime.UtcNow > Deadline) return;
                    int got;
                    try { got = s.Read(buf, 0, buf.Length); }
                    catch (Exception) { return; }
                    if (got <= 0) { len = 0; return; }
                    len = got; pos = 0;
                }
                int take = (int)Math.Min((long)(len - pos), left);
                pos += take;
                left -= take;
            }
        }

        public void ReadInto(MemoryStream ms, long n)
        {
            long left = n;
            while (left > 0)
            {
                if (pos >= len)
                {
                    if (DateTime.UtcNow > Deadline) throw new HttpError(408, "body-timeout");
                    int got;
                    try { got = s.Read(buf, 0, buf.Length); }
                    catch (Exception) { throw new HttpError(408, "body-timeout"); }
                    if (got <= 0) { len = 0; throw new HttpError(400, "body-truncated"); }
                    len = got; pos = 0;
                }
                int take = (int)Math.Min((long)(len - pos), left);
                ms.Write(buf, pos, take);
                pos += take;
                left -= take;
            }
        }

        public byte[] ReadExact(long n)
        {
            MemoryStream ms = new MemoryStream();
            ReadInto(ms, n);
            return ms.ToArray();
        }

        public byte[] ReadChunked(long cap)
        {
            MemoryStream ms = new MemoryStream();
            while (true)
            {
                string line = ReadLine();
                if (line == null) throw new HttpError(400, "chunk-truncated");
                int semi = line.IndexOf(';');
                string hex = (semi >= 0 ? line.Substring(0, semi) : line).Trim();
                long size;
                if (!long.TryParse(hex, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out size) || size < 0)
                    throw new HttpError(400, "bad-chunk-size");
                if (size == 0)
                {
                    while (true)
                    {
                        string t = ReadLine();
                        if (t == null) throw new HttpError(400, "chunk-truncated");
                        if (t.Length == 0) break;
                    }
                    break;
                }
                if (ms.Length + size > cap) throw new HttpError(413, "body-too-large");
                ReadInto(ms, size);
                string crlf = ReadLine();
                if (crlf == null || crlf.Length != 0) throw new HttpError(400, "bad-chunk-end");
            }
            return ms.ToArray();
        }
    }

    static class Program
    {
        static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        static string ListenAddress = "";
        static int ListenPort = 8443;
        const string AllowedPath = "/api/ingest/snapshot";
        static string UpstreamUrl = "";
        const long BodyCap = 5L * 1024 * 1024;
        const int MaxQuery = 512;
        const int MaxConns = 8;
        const long LogMaxBytes = 2 * 1024 * 1024;
        const int LogKeep = 5;
        static int active = 0;
        static readonly object logLock = new object();
        static readonly string LogPath = Path.Combine(Dir, "relay.log");
        static X509Certificate2 ServerCert = null;

        static void Main()
        {
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Log("FATAL " + Clean(Convert.ToString(e.ExceptionObject)));
                Environment.Exit(1);
            };
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            ServicePointManager.Expect100Continue = false;
            Dictionary<string, string> settings = ReadSettings("relay.conf");
            ListenAddress = Setting(settings, "listen_address", "");
            UpstreamUrl = Setting(settings, "upstream_url", "").TrimEnd('/');
            int cfgPort;
            if (int.TryParse(Setting(settings, "listen_port", "8443"), out cfgPort) && cfgPort > 0 && cfgPort < 65536) ListenPort = cfgPort;
            IPAddress ip;
            if (ListenAddress.Length == 0 || !IPAddress.TryParse(ListenAddress, out ip))
            {
                Log("CONFIG-ERROR relay.conf needs listen_address=<IPv4 address of this PC on the camera network>");
                Environment.Exit(2);
                return;
            }
            if (!UpstreamUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase) || !UpstreamUrl.EndsWith(AllowedPath, StringComparison.Ordinal))
            {
                Log("CONFIG-ERROR relay.conf needs upstream_url=https://YOUR_APP/api/ingest/snapshot");
                Environment.Exit(2);
                return;
            }
            while (true)
            {
                TcpListener listener = null;
                try
                {
                    string certDir = Path.Combine(Dir, "certs");
                    string pw = File.ReadAllText(Path.Combine(certDir, "relay.pfx.pass")).Trim();
                    ServerCert = new X509Certificate2(Path.Combine(certDir, "relay-server.pfx"), pw, X509KeyStorageFlags.MachineKeySet);
                    listener = new TcpListener(ip, ListenPort);
                    listener.ExclusiveAddressUse = true;
                    listener.Start(16);
                    Log("START listen=" + ListenAddress + ":" + ListenPort + " cert=" + ServerCert.Subject + " notAfter=" + ServerCert.NotAfter.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
                    while (true)
                    {
                        TcpClient c = listener.AcceptTcpClient();
                        if (Interlocked.Increment(ref active) > MaxConns)
                        {
                            Interlocked.Decrement(ref active);
                            try { c.Close(); } catch (Exception) { }
                            Log("DROP too-many-connections");
                            continue;
                        }
                        Thread t = new Thread(delegate() { Handle(c); });
                        t.IsBackground = true;
                        t.Start();
                    }
                }
                catch (Exception ex)
                {
                    Log("LISTENER-ERROR " + Clean(ex.Message) + " (retry in 5s)");
                }
                try { if (listener != null) listener.Stop(); } catch (Exception) { }
                Thread.Sleep(5000);
            }
        }

        static void Handle(TcpClient c)
        {
            string src = "?", method = "-", path = "-", qkeys = "-", expectLog = "no", authLog = "none";
            string decision = "denied", reason = "error";
            int status = 0;
            long reqBytes = 0, respBytes = 0;
            DateTime t0 = DateTime.UtcNow;
            SslStream ssl = null;
            try
            {
                IPEndPoint rep = (IPEndPoint)c.Client.RemoteEndPoint;
                src = rep.ToString();
                if (!SourceAllowed(rep.Address)) { reason = "source-not-allowed"; return; }
                c.ReceiveTimeout = 30000;
                c.SendTimeout = 30000;
                c.NoDelay = true;
                X509Certificate2 cert = ServerCert;
                if (cert == null) { reason = "no-server-cert"; return; }
                ssl = new SslStream(c.GetStream(), false);
                try
                {
                    ssl.AuthenticateAsServer(cert, false, SslProtocols.Tls12, false);
                }
                catch (Exception ex)
                {
                    reason = "tls-handshake-failed:" + Clean(Brief(ex));
                    return;
                }
                ssl.ReadTimeout = 30000;
                ssl.WriteTimeout = 30000;
                Rd rd = new Rd(ssl);
                rd.Deadline = DateTime.UtcNow.AddSeconds(90);
                try
                {
                    string line = rd.ReadLine();
                    if (line == null) { reason = "closed-before-request"; return; }
                    string[] p = line.Split(' ');
                    if (p.Length != 3 || !p[2].StartsWith("HTTP/1.", StringComparison.Ordinal)) throw new HttpError(400, "bad-request-line");
                    method = Clean(p[0]);
                    string target = p[1];
                    int q = target.IndexOf('?');
                    string rawPath = q >= 0 ? target.Substring(0, q) : target;
                    string query = q >= 0 ? target.Substring(q + 1) : "";
                    path = Clean(rawPath);
                    qkeys = QueryKeys(query);
                    if (p[0] != "POST") throw new HttpError(405, "method-not-post");
                    if (rawPath != AllowedPath) throw new HttpError(404, "path-not-allowed");
                    if (!QueryOk(query)) throw new HttpError(400, "bad-query");

                    Dictionary<string, string> h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    int count = 0;
                    while (true)
                    {
                        string hl = rd.ReadLine();
                        if (hl == null) throw new HttpError(400, "headers-truncated");
                        if (hl.Length == 0) break;
                        if (++count > 64) throw new HttpError(431, "too-many-headers");
                        int ci = hl.IndexOf(':');
                        if (ci <= 0) throw new HttpError(400, "bad-header");
                        string name = hl.Substring(0, ci).Trim();
                        string val = hl.Substring(ci + 1).Trim();
                        if (h.ContainsKey(name) && (name.Equals("content-length", StringComparison.OrdinalIgnoreCase) || name.Equals("transfer-encoding", StringComparison.OrdinalIgnoreCase) || name.Equals("authorization", StringComparison.OrdinalIgnoreCase)))
                            throw new HttpError(400, "duplicate-header");
                        h[name] = val;
                    }
                    string cl, te, auth, xsecret, ctype;
                    bool hasCl = h.TryGetValue("content-length", out cl);
                    bool hasTe = h.TryGetValue("transfer-encoding", out te);
                    h.TryGetValue("authorization", out auth);
                    h.TryGetValue("x-ingest-secret", out xsecret);
                    h.TryGetValue("content-type", out ctype);
                    bool expect = HasExpect100(h);
                    string authScheme = SchemeOf(auth, xsecret);
                    expectLog = expect ? "yes" : "no";
                    authLog = authScheme;
                    if (hasCl && hasTe) throw new HttpError(400, "content-length-and-transfer-encoding");

                    long declared = -1;
                    if (hasTe)
                    {
                        if (te.Trim().ToLowerInvariant() != "chunked") throw new HttpError(501, "unsupported-transfer-encoding");
                    }
                    else if (hasCl)
                    {
                        if (!long.TryParse(cl.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out declared) || declared < 0)
                            throw new HttpError(400, "bad-content-length");
                        if (declared > BodyCap) throw new HttpError(413, "body-too-large");
                    }
                    else throw new HttpError(411, "length-required");

                    // Unauthenticated: challenge immediately. Do not send 100 Continue, and do not
                    // forward the body to the app (a 900 KB snapshot would otherwise be uploaded twice).
                    if (authScheme == "none")
                    {
                        decision = "denied";
                        reason = "no-credentials";
                        status = 401;
                        Respond(ssl, 401, "Unauthorized", "application/json",
                            Encoding.UTF8.GetBytes("{\"error\":\"Unauthorized.\"}"),
                            "Basic realm=\"agv\"", null, false);
                        if (!expect && declared > 0)
                        {
                            rd.Deadline = DateTime.UtcNow.AddSeconds(15);
                            ssl.ReadTimeout = 15000;
                            try { rd.Drain(declared, BodyCap); } catch (Exception) { }
                        }
                        return;
                    }

                    // Authenticated: send 100 Continue before reading when no body bytes are already
                    // buffered, even if Expect is missing or oddly spelled. A late 100 is harmless.
                    if (rd.Buffered() == 0) Send100(ssl);
                    ssl.ReadTimeout = 15000;
                    rd.Deadline = DateTime.UtcNow.AddSeconds(15);
                    byte[] body;
                    if (hasTe) body = rd.ReadChunked(BodyCap);
                    else body = rd.ReadExact(declared);
                    reqBytes = body.Length;

                    decision = "allowed";
                    reason = "forwarded";
                    HttpWebResponse resp = null;
                    string upErr = null;
                    try
                    {
                        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(UpstreamUrl + (query.Length > 0 ? "?" + query : ""));
                        req.Method = "POST";
                        req.Proxy = null;
                        req.AllowAutoRedirect = false;
                        req.KeepAlive = false;
                        req.Timeout = 30000;
                        req.ReadWriteTimeout = 30000;
                        req.UserAgent = "AgvRelay/1.0";
                        if (!string.IsNullOrEmpty(ctype)) req.ContentType = ctype;
                        if (!string.IsNullOrEmpty(auth)) req.Headers[HttpRequestHeader.Authorization] = auth;
                        if (!string.IsNullOrEmpty(xsecret)) req.Headers["x-ingest-secret"] = xsecret;
                        req.ContentLength = body.Length;
                        using (Stream us = req.GetRequestStream()) { us.Write(body, 0, body.Length); }
                        resp = (HttpWebResponse)req.GetResponse();
                    }
                    catch (WebException wex)
                    {
                        resp = wex.Response as HttpWebResponse;
                        if (resp == null) upErr = wex.Status.ToString();
                    }
                    catch (Exception ex2)
                    {
                        upErr = Clean(ex2.GetType().Name);
                    }
                    if (resp == null)
                    {
                        status = 502;
                        reason = "upstream-unreachable:" + upErr;
                        Respond(ssl, 502, "Bad Gateway", null, new byte[0], null, null, false);
                        return;
                    }
                    using (resp)
                    {
                        MemoryStream rb = new MemoryStream();
                        using (Stream rs = resp.GetResponseStream())
                        {
                            byte[] tmp = new byte[8192];
                            int r;
                            while ((r = rs.Read(tmp, 0, tmp.Length)) > 0)
                            {
                                if (rb.Length + r > 1024 * 1024) break;
                                rb.Write(tmp, 0, r);
                            }
                        }
                        status = (int)resp.StatusCode;
                        string wwwAuth = resp.Headers["WWW-Authenticate"];
                        if (status == 401 && string.IsNullOrEmpty(wwwAuth)) wwwAuth = "Basic realm=\"agv\"";
                        byte[] rbody = rb.ToArray();
                        respBytes = rbody.Length;
                        Respond(ssl, status, resp.StatusDescription, resp.ContentType, rbody, wwwAuth, resp.Headers["Retry-After"], false);
                    }
                }
                catch (HttpError he)
                {
                    status = he.Status;
                    reason = he.Why;
                    try { Respond(ssl, he.Status, StatusText(he.Status), null, new byte[0], null, null, he.Status == 405); } catch (Exception) { }
                }
            }
            catch (Exception ex)
            {
                if (reason == "error") reason = "exception:" + Clean(ex.GetType().Name);
            }
            finally
            {
                try { if (ssl != null) ssl.Close(); } catch (Exception) { }
                try { c.Close(); } catch (Exception) { }
                Interlocked.Decrement(ref active);
                Log(string.Format("src={0} method={1} path={2} query_keys={3} expect={4} auth={5} decision={6} reason={7} status={8} req_bytes={9} resp_bytes={10} ms={11}",
                    src, method, path, qkeys, expectLog, authLog, decision, reason, status, reqBytes, respBytes, (long)(DateTime.UtcNow - t0).TotalMilliseconds));
            }
        }


        static bool HasExpect100(Dictionary<string, string> h)
        {
            string v;
            if (!h.TryGetValue("expect", out v) || v == null) return false;
            return v.ToLowerInvariant().Replace(" ", "-").IndexOf("100-continue") >= 0;
        }

        static string SchemeOf(string authorization, string xsecret)
        {
            if (!string.IsNullOrEmpty(authorization))
            {
                string s = authorization.Trim();
                int sp = s.IndexOfAny(new char[] { ' ', '	' });
                string scheme = ((sp > 0) ? s.Substring(0, sp) : s).Trim();
                if (scheme.Equals("Basic", StringComparison.OrdinalIgnoreCase)) return "Basic";
                if (scheme.Length == 0 || scheme.Length > 24) return "other";
                foreach (char ch in scheme)
                    if (!char.IsLetterOrDigit(ch) && ch != '-') return "other";
                return char.ToUpperInvariant(scheme[0]) + (scheme.Length > 1 ? scheme.Substring(1).ToLowerInvariant() : "");
            }
            if (!string.IsNullOrEmpty(xsecret)) return "x-ingest-secret";
            return "none";
        }

        static void Send100(Stream s)
        {
            byte[] b = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
            s.Write(b, 0, b.Length);
            s.Flush();
        }

        static void Respond(Stream s, int status, string text, string contentType, byte[] body, string wwwAuth, string retryAfter, bool allowPost)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(status).Append(' ').Append(HeaderSafe(string.IsNullOrEmpty(text) ? StatusText(status) : text)).Append("\r\n");
            if (!string.IsNullOrEmpty(contentType)) sb.Append("Content-Type: ").Append(HeaderSafe(contentType)).Append("\r\n");
            if (!string.IsNullOrEmpty(wwwAuth)) sb.Append("WWW-Authenticate: ").Append(HeaderSafe(wwwAuth)).Append("\r\n");
            if (!string.IsNullOrEmpty(retryAfter)) sb.Append("Retry-After: ").Append(HeaderSafe(retryAfter)).Append("\r\n");
            if (allowPost) sb.Append("Allow: POST\r\n");
            sb.Append("Content-Length: ").Append(body.Length).Append("\r\nConnection: close\r\n\r\n");
            byte[] hb = Encoding.ASCII.GetBytes(sb.ToString());
            s.Write(hb, 0, hb.Length);
            if (body.Length > 0) s.Write(body, 0, body.Length);
            s.Flush();
        }

        static string StatusText(int status)
        {
            switch (status)
            {
                case 400: return "Bad Request";
                case 404: return "Not Found";
                case 405: return "Method Not Allowed";
                case 408: return "Request Timeout";
                case 411: return "Length Required";
                case 413: return "Payload Too Large";
                case 431: return "Request Header Fields Too Large";
                case 501: return "Not Implemented";
                case 502: return "Bad Gateway";
                default: return "Error";
            }
        }

        static string HeaderSafe(string v)
        {
            StringBuilder sb = new StringBuilder();
            foreach (char ch in v) { if (ch >= 32 && ch < 127) sb.Append(ch); }
            return sb.ToString();
        }

        static bool QueryOk(string q)
        {
            if (q.Length > MaxQuery) return false;
            foreach (char ch in q)
            {
                if (ch < 33 || ch > 126) return false;
                if ("#\"<>\\^`{|}".IndexOf(ch) >= 0) return false;
            }
            return true;
        }

        static string QueryKeys(string q)
        {
            if (q.Length == 0) return "-";
            List<string> keys = new List<string>();
            foreach (string part in q.Split('&'))
            {
                if (part.Length == 0) continue;
                int e = part.IndexOf('=');
                keys.Add(Clean(e >= 0 ? part.Substring(0, e) : part));
                if (keys.Count >= 8) break;
            }
            return keys.Count == 0 ? "-" : string.Join(",", keys.ToArray());
        }

        static string Brief(Exception ex)
        {
            string m = ex.Message;
            if (ex.InnerException != null) m += " / " + ex.InnerException.Message;
            return m;
        }

        static Dictionary<string, string> ReadSettings(string name)
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                foreach (string raw in File.ReadAllLines(Path.Combine(Dir, name)))
                {
                    string line = raw.Trim();
                    if (line.Length == 0 || line.StartsWith("#")) continue;
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    map[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
                }
            }
            catch (Exception) { }
            return map;
        }

        static string Setting(Dictionary<string, string> map, string key, string fallback)
        {
            string v;
            return map.TryGetValue(key, out v) && v.Length > 0 ? v : fallback;
        }


        static List<string> ReadList(string name)
        {
            List<string> list = new List<string>();
            try
            {
                foreach (string raw in File.ReadAllLines(Path.Combine(Dir, name)))
                {
                    string line = raw.Trim();
                    if (line.Length == 0 || line.StartsWith("#")) continue;
                    list.Add(line);
                }
            }
            catch (Exception) { }
            return list;
        }

        static bool SourceAllowed(IPAddress remote)
        {
            foreach (string line in ReadList("relay-sources.txt"))
            {
                IPAddress ip;
                if (IPAddress.TryParse(line, out ip) && ip.Equals(remote)) return true;
            }
            return false;
        }

        static string Clean(string s)
        {
            if (s == null) return "-";
            StringBuilder sb = new StringBuilder();
            foreach (char ch in s)
            {
                if (ch < 33 || ch > 126) sb.Append('_'); else sb.Append(ch);
                if (sb.Length >= 120) break;
            }
            return sb.Length == 0 ? "-" : sb.ToString();
        }

        static void Log(string msg)
        {
            try
            {
                lock (logLock)
                {
                    FileInfo fi = new FileInfo(LogPath);
                    if (fi.Exists && fi.Length > LogMaxBytes)
                    {
                        string oldest = LogPath + "." + LogKeep;
                        if (File.Exists(oldest)) File.Delete(oldest);
                        for (int i = LogKeep - 1; i >= 1; i--)
                        {
                            string from = LogPath + "." + i;
                            if (File.Exists(from)) File.Move(from, LogPath + "." + (i + 1));
                        }
                        File.Move(LogPath, LogPath + ".1");
                    }
                    string line = DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:ss.fffzzz", CultureInfo.InvariantCulture) + " " + msg + Environment.NewLine;
                    File.AppendAllText(LogPath, line, new UTF8Encoding(false));
                }
            }
            catch (Exception) { }
        }
    }
}
