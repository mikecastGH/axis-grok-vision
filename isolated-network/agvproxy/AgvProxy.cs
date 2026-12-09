using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

// AgvProxy: minimal allowlisted HTTP CONNECT forward proxy.
// Listen address and port come from proxy.conf (listen_address, listen_port). Accepts only sources listed in sources.txt.
// Allows only CONNECT to host:port pairs listed in allow.txt. Resolves DNS itself.
namespace AgvProxy
{
    class Pump
    {
        public Socket From;
        public Socket To;
        public long Bytes;
        public void Run()
        {
            byte[] b = new byte[16384];
            try
            {
                while (true)
                {
                    int n = From.Receive(b);
                    if (n <= 0) break;
                    int off = 0;
                    while (off < n)
                    {
                        int w = To.Send(b, off, n - off, SocketFlags.None);
                        off += w;
                    }
                    Interlocked.Add(ref Bytes, n);
                }
            }
            catch (Exception) { }
            try { To.Shutdown(SocketShutdown.Send); } catch (Exception) { }
        }
    }

    static class Program
    {
        static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        static string ListenAddress = "";
        static int ListenPort = 3128;
        const int MaxConns = 64;
        const int HeaderTimeoutMs = 10000;
        const int ConnectTimeoutMs = 8000;
        const int IdleTimeoutMs = 15 * 60 * 1000;
        const long LogMaxBytes = 2 * 1024 * 1024;
        const int LogKeep = 5;
        static int active = 0;
        static readonly object logLock = new object();
        static readonly string LogPath = Path.Combine(Dir, "proxy.log");

        static void Main()
        {
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Log("FATAL " + Clean(Convert.ToString(e.ExceptionObject)));
                Environment.Exit(1);
            };
            Dictionary<string, string> settings = ReadSettings("proxy.conf");
            ListenAddress = Setting(settings, "listen_address", "");
            int cfgPort;
            if (int.TryParse(Setting(settings, "listen_port", "3128"), out cfgPort) && cfgPort > 0 && cfgPort < 65536) ListenPort = cfgPort;
            IPAddress ip;
            if (ListenAddress.Length == 0 || !IPAddress.TryParse(ListenAddress, out ip))
            {
                Log("CONFIG-ERROR proxy.conf needs listen_address=<IPv4 address of this PC on the camera network>");
                Environment.Exit(2);
                return;
            }
            while (true)
            {
                TcpListener listener = null;
                try
                {
                    listener = new TcpListener(ip, ListenPort);
                    listener.ExclusiveAddressUse = true;
                    listener.Start(64);
                    Log("START listen=" + ListenAddress + ":" + ListenPort);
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
            string src = "?";
            string target = "-";
            string decision = "denied";
            string reason = "error";
            long up = 0, down = 0;
            DateTime t0 = DateTime.UtcNow;
            Socket s = c.Client;
            Socket u = null;
            try
            {
                IPEndPoint rep = (IPEndPoint)s.RemoteEndPoint;
                src = rep.ToString();
                if (!SourceAllowed(rep.Address)) { reason = "source-not-allowed"; return; }
                s.ReceiveTimeout = HeaderTimeoutMs;
                s.SendTimeout = 30000;
                s.NoDelay = true;

                byte[] buf = new byte[8192];
                int len = 0;
                int headerEnd = -1;
                while (headerEnd < 0)
                {
                    if (len >= buf.Length) { Reply(s, "431 Request Header Fields Too Large"); reason = "header-too-large"; return; }
                    int n = s.Receive(buf, len, buf.Length - len, SocketFlags.None);
                    if (n <= 0) { reason = "client-closed-before-request"; return; }
                    len += n;
                    headerEnd = FindHeaderEnd(buf, len);
                }
                string head = Encoding.ASCII.GetString(buf, 0, headerEnd);
                string first = head.Split('\n')[0].Trim('\r', ' ');
                string[] parts = first.Split(' ');
                if (parts.Length >= 2) target = Clean(parts[1]);
                if (parts.Length != 3 || !parts[0].Equals("CONNECT", StringComparison.OrdinalIgnoreCase))
                {
                    Reply(s, "405 Method Not Allowed");
                    reason = "method-not-connect";
                    return;
                }
                string authority = parts[1];
                int colon = authority.LastIndexOf(':');
                int port;
                if (colon <= 0 || !int.TryParse(authority.Substring(colon + 1), NumberStyles.None, CultureInfo.InvariantCulture, out port))
                {
                    Reply(s, "400 Bad Request");
                    reason = "bad-authority";
                    return;
                }
                string host = authority.Substring(0, colon).ToLowerInvariant();
                string pair = host + ":" + port.ToString(CultureInfo.InvariantCulture);
                target = Clean(pair);
                if (!TargetAllowed(pair)) { Reply(s, "403 Forbidden"); reason = "target-not-allowlisted"; return; }

                List<IPAddress> addrs = new List<IPAddress>();
                try
                {
                    foreach (IPAddress a in Dns.GetHostAddresses(host))
                    {
                        if (a.AddressFamily == AddressFamily.InterNetwork) addrs.Add(a);
                    }
                }
                catch (Exception) { }
                if (addrs.Count == 0) { Reply(s, "502 Bad Gateway"); reason = "dns-failed"; return; }
                foreach (IPAddress a in addrs)
                {
                    if (IsNonPublic(a)) { Reply(s, "403 Forbidden"); reason = "resolved-to-non-public-address"; return; }
                }

                u = ConnectAny(addrs, port);
                if (u == null) { Reply(s, "502 Bad Gateway"); decision = "allowed"; reason = "upstream-connect-failed"; return; }
                decision = "allowed";
                reason = "ok";
                u.NoDelay = true;
                u.SendTimeout = 30000;
                u.ReceiveTimeout = IdleTimeoutMs;
                s.ReceiveTimeout = IdleTimeoutMs;

                s.Send(Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n"));
                int extra = len - (headerEnd + 4);
                if (extra > 0) { u.Send(buf, headerEnd + 4, extra, SocketFlags.None); up += extra; }

                Pump a2u = new Pump(); a2u.From = s; a2u.To = u;
                Pump u2a = new Pump(); u2a.From = u; u2a.To = s;
                Thread t = new Thread(a2u.Run);
                t.IsBackground = true;
                t.Start();
                u2a.Run();
                t.Join();
                up += a2u.Bytes;
                down += u2a.Bytes;
            }
            catch (Exception ex)
            {
                if (reason == "error") reason = "exception:" + Clean(ex.GetType().Name);
            }
            finally
            {
                try { s.Close(); } catch (Exception) { }
                try { if (u != null) u.Close(); } catch (Exception) { }
                try { c.Close(); } catch (Exception) { }
                Interlocked.Decrement(ref active);
                Log(string.Format("src={0} target={1} decision={2} reason={3} bytes_up={4} bytes_down={5} ms={6}",
                    src, target, decision, reason, up, down, (long)(DateTime.UtcNow - t0).TotalMilliseconds));
            }
        }

        static Socket ConnectAny(List<IPAddress> addrs, int port)
        {
            foreach (IPAddress a in addrs)
            {
                Socket u = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                try
                {
                    IAsyncResult ar = u.BeginConnect(new IPEndPoint(a, port), null, null);
                    if (ar.AsyncWaitHandle.WaitOne(ConnectTimeoutMs))
                    {
                        u.EndConnect(ar);
                        return u;
                    }
                }
                catch (Exception) { }
                try { u.Close(); } catch (Exception) { }
            }
            return null;
        }

        static int FindHeaderEnd(byte[] b, int len)
        {
            for (int i = 0; i + 3 < len; i++)
            {
                if (b[i] == 13 && b[i + 1] == 10 && b[i + 2] == 13 && b[i + 3] == 10) return i;
            }
            return -1;
        }

        static void Reply(Socket s, string status)
        {
            try
            {
                s.Send(Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
            }
            catch (Exception) { }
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
                    list.Add(line.ToLowerInvariant());
                }
            }
            catch (Exception) { }
            return list;
        }

        static bool SourceAllowed(IPAddress remote)
        {
            foreach (string line in ReadList("sources.txt"))
            {
                IPAddress ip;
                if (IPAddress.TryParse(line, out ip) && ip.Equals(remote)) return true;
            }
            return false;
        }

        static bool TargetAllowed(string pair)
        {
            foreach (string line in ReadList("allow.txt"))
            {
                if (line == pair) return true;
            }
            return false;
        }

        static bool IsNonPublic(IPAddress a)
        {
            byte[] b = a.GetAddressBytes();
            if (b.Length != 4) return true;
            if (b[0] == 0 || b[0] == 10 || b[0] == 127) return true;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            if (b[0] >= 224) return true;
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
