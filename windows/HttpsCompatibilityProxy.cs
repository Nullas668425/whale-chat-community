using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace WhaleChat
{
    internal sealed class HttpsCompatibilityHandler : HttpMessageHandler
    {
        private readonly Uri destination;
        private readonly CookieContainer cookies;
        private readonly HttpMessageInvoker direct;
        private readonly Lazy<Task<HttpMessageInvoker>> transport;
        private readonly object gate = new object();
        private HttpsCompatibilityProxy tunnel;
        private HttpMessageInvoker compatible;
        private bool disposed;

        internal HttpsCompatibilityHandler(Uri destination, CookieContainer cookies)
        {
            this.destination = destination;
            this.cookies = cookies;
            direct = CreateInvoker(null);
            transport = new Lazy<Task<HttpMessageInvoker>>(SelectTransportAsync);
        }

        private HttpMessageInvoker CreateInvoker(IWebProxy proxy)
        {
            var handler = new HttpClientHandler { CookieContainer = cookies, AllowAutoRedirect = false };
            if (proxy != null) handler.Proxy = proxy;
            return new HttpMessageInvoker(handler);
        }

        private async Task<HttpMessageInvoker> SelectTransportAsync()
        {
            // Probe with a read-only request before sending any credentials or messages.
            if (WebRequest.DefaultWebProxy != null && !WebRequest.DefaultWebProxy.IsBypassed(destination))
                return direct;

            using (var probe = new HttpRequestMessage(HttpMethod.Get, new Uri(destination, "/api/status")))
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(6)))
            {
                try
                {
                    using (await direct.SendAsync(probe, timeout.Token).ConfigureAwait(false)) { }
                    return direct;
                }
                catch (HttpRequestException error)
                {
                    if (!IsHandshakeFailure(error)) return direct;
                    lock (gate)
                    {
                        if (disposed) throw new ObjectDisposedException("HttpsCompatibilityHandler");
                        tunnel = new HttpsCompatibilityProxy(destination);
                        compatible = CreateInvoker(tunnel.Proxy);
                        return compatible;
                    }
                }
                catch (OperationCanceledException) { return direct; }
            }
        }

        internal static bool IsHandshakeFailure(Exception error)
        {
            for (var inner = error; inner != null; inner = inner.InnerException)
            {
                var webError = inner as WebException;
                // .NET Framework can report a closed TLS stream as SendFailure.
                if (inner is AuthenticationException || (webError != null
                    && (webError.Status == WebExceptionStatus.SecureChannelFailure
                        || (webError.Status == WebExceptionStatus.SendFailure && webError.InnerException is IOException))))
                    return true;
            }
            return false;
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var active = await transport.Value.ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            return await active.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                lock (gate)
                {
                    if (!disposed)
                    {
                        disposed = true;
                        direct.Dispose();
                        if (compatible != null) compatible.Dispose();
                        if (tunnel != null) tunnel.Dispose();
                    }
                }
            }
            base.Dispose(disposing);
        }
    }

    // HttpClient on .NET Framework does not let callers wrap the TLS transport stream.
    // A private CONNECT tunnel can split the initial record while leaving all TLS
    // authentication, certificate checks and HTTP handling with HttpClient.
    internal sealed class HttpsCompatibilityProxy : IDisposable
    {
        private readonly Uri destination;
        private readonly TcpListener listener;
        private readonly CancellationTokenSource shutdown = new CancellationTokenSource();
        internal IWebProxy Proxy { get; private set; }

        internal HttpsCompatibilityProxy(Uri destination)
        {
            this.destination = destination;
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Server.ExclusiveAddressUse = true;
            listener.Start();
            Proxy = new WebProxy(new UriBuilder("http", "127.0.0.1", ((IPEndPoint)listener.LocalEndpoint).Port).Uri);
            RunListener(shutdown.Token);
        }

        private async void RunListener(CancellationToken stopping)
        {
            try
            {
                while (!stopping.IsCancellationRequested)
                {
                    TcpClient incoming = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                    Relay(incoming, stopping);
                }
            }
            catch (ObjectDisposedException) { }
            catch (SocketException) { }
            catch (InvalidOperationException) { }
        }

        private async void Relay(TcpClient incoming, CancellationToken stopping)
        {
            try
            {
                using (incoming)
                using (var outgoing = new TcpClient())
                using (stopping.Register(() => { incoming.Close(); outgoing.Close(); }))
                {
                    outgoing.NoDelay = true;
                    using (NetworkStream local = incoming.GetStream())
                    {
                        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stopping))
                        {
                            timeout.CancelAfter(TimeSpan.FromSeconds(15));
                            using (timeout.Token.Register(() => { incoming.Close(); outgoing.Close(); }))
                            {
                                string authority = destination.IdnHost;
                                if (destination.HostNameType == UriHostNameType.IPv6) authority = "[" + authority.Trim('[', ']') + "]";
                                authority += ":" + destination.Port;
                                string line = await ReadConnectLineAsync(local).ConfigureAwait(false);
                                if (!line.Equals("CONNECT " + authority + " HTTP/1.1", StringComparison.OrdinalIgnoreCase)
                                    && !line.Equals("CONNECT " + authority + " HTTP/1.0", StringComparison.OrdinalIgnoreCase))
                                    return;
                                await outgoing.ConnectAsync(destination.IdnHost.Trim('[', ']'), destination.Port).ConfigureAwait(false);
                                byte[] ready = Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n");
                                await local.WriteAsync(ready, 0, ready.Length).ConfigureAwait(false);
                                await ForwardFirstRecordAsync(local, outgoing.GetStream(), timeout.Token).ConfigureAwait(false);
                            }
                        }
                        using (NetworkStream remote = outgoing.GetStream())
                        {
                            Task send = local.CopyToAsync(remote);
                            Task receive = remote.CopyToAsync(local);
                            await Task.WhenAny(send, receive).ConfigureAwait(false);
                            incoming.Close();
                            outgoing.Close();
                            await Task.WhenAll(send, receive).ConfigureAwait(false);
                        }
                    }
                }
            }
            catch (IOException) { }
            catch (SocketException) { }
            catch (InvalidOperationException) { }
            catch (OperationCanceledException) { }
        }

        private static async Task<string> ReadConnectLineAsync(Stream stream)
        {
            var header = new byte[8192];
            for (int i = 0; i < header.Length; i++)
            {
                if (await stream.ReadAsync(header, i, 1).ConfigureAwait(false) == 0) break;
                if (i >= 3 && header[i - 3] == 13 && header[i - 2] == 10 && header[i - 1] == 13 && header[i] == 10)
                {
                    string request = Encoding.ASCII.GetString(header, 0, i + 1);
                    return request.Substring(0, request.IndexOf("\r\n", StringComparison.Ordinal));
                }
            }
            return "";
        }

        private static async Task ForwardFirstRecordAsync(Stream local, Stream remote, CancellationToken cancellation)
        {
            var header = new byte[5];
            await ReadExactlyAsync(local, header, cancellation).ConfigureAwait(false);
            int length = (header[3] << 8) | header[4];
            var body = new byte[length];
            await ReadExactlyAsync(local, body, cancellation).ConfigureAwait(false);
            const int firstPart = 15;
            if (header[0] == 22 && length > firstPart && body[0] == 1)
            {
                await WriteRecordAsync(remote, header, body, 0, firstPart, cancellation).ConfigureAwait(false);
                await Task.Delay(40, cancellation).ConfigureAwait(false);
                await WriteRecordAsync(remote, header, body, firstPart, length - firstPart, cancellation).ConfigureAwait(false);
            }
            else
            {
                await WriteRecordAsync(remote, header, body, 0, length, cancellation).ConfigureAwait(false);
            }
        }

        private static async Task ReadExactlyAsync(Stream stream, byte[] buffer, CancellationToken cancellation)
        {
            int offset = 0;
            while (offset < buffer.Length)
            {
                int read = await stream.ReadAsync(buffer, offset, buffer.Length - offset, cancellation).ConfigureAwait(false);
                if (read == 0) throw new EndOfStreamException();
                offset += read;
            }
        }

        private static Task WriteRecordAsync(Stream stream, byte[] header, byte[] body, int offset, int count, CancellationToken cancellation)
        {
            var record = new byte[header.Length + count];
            Buffer.BlockCopy(header, 0, record, 0, header.Length);
            record[3] = (byte)(count >> 8);
            record[4] = (byte)count;
            Buffer.BlockCopy(body, offset, record, header.Length, count);
            return stream.WriteAsync(record, 0, record.Length, cancellation);
        }

        public void Dispose()
        {
            shutdown.Cancel();
            listener.Stop();
            shutdown.Dispose();
        }
    }
}
