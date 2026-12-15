using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace WhaleChat
{
    public sealed class Message
    {
        public long id { get; set; }
        public string role { get; set; }
        public string text { get; set; }
        public string createdAt { get; set; }
        public string clientId { get; set; }
        public string source { get; set; }
        public string conversationType { get; set; }
        public string conversationId { get; set; }
        public string speakerName { get; set; }
        public long? whaleId { get; set; }
        public long? senderAccountId { get; set; }
        public Attachment[] attachments { get; set; }
        public DateTimeOffset Time
        {
            get
            {
                DateTimeOffset value;
                return DateTimeOffset.TryParse(createdAt, out value) ? value : DateTimeOffset.MinValue;
            }
        }
    }

    public sealed class Attachment
    {
        public long id { get; set; }
        public string kind { get; set; }
        public int? offset { get; set; }
        public string url { get; set; }
        public string mime { get; set; }
        public string status { get; set; }
        public int? durationMs { get; set; }
    }

    public sealed class MediaUpload
    {
        public string id { get; set; }
        public long received { get; set; }
        public int partSize { get; set; }
        public bool ready { get; set; }
    }

    public sealed class StickerLibrary
    {
        public Attachment[] stickers { get; set; }
    }

    public sealed class StickerSaved
    {
        public SaveDetails saved { get; set; }
    }

    public sealed class SaveDetails
    {
        public bool already { get; set; }
    }

    public sealed class PageResult
    {
        public string replyStatus { get; set; }
        public Message[] messages { get; set; }
        public ProfileSummary selfProfile { get; set; }
        public ProfileSummary[] profiles { get; set; }
        public bool hasMore { get; set; }
        public long cursor { get; set; }
    }

    public sealed class SendResult
    {
        public Message message { get; set; }
    }

    public sealed class ErrorResult
    {
        public string error { get; set; }
    }

    public sealed class SavedSession
    {
        public string origin { get; set; }
        public string cookie { get; set; }
        public string email { get; set; }
    }

    public sealed class LoginPreferences
    {
        public string origin { get; set; }
        public string email { get; set; }
        public string password { get; set; }
        public bool autoLogin { get; set; }
        public bool paused { get; set; }

        internal bool Matches(string server, string address)
        {
            return !String.IsNullOrEmpty(origin) && String.Equals(origin, ChatClient.NormalizeOrigin(server), StringComparison.Ordinal)
                && !String.IsNullOrEmpty(email) && String.Equals(email, (address ?? "").Trim(), StringComparison.OrdinalIgnoreCase);
        }
    }

    public class ProfileSummary
    {
        public long id { get; set; }
        public string displayName { get; set; }
        public string avatarUrl { get; set; }
    }

    public class Profile : ProfileSummary
    {
        public string gender { get; set; }
        public string birthday { get; set; }
        public string signature { get; set; }
        public string memberRole { get; set; }
    }

    public sealed class ProfileResult
    {
        public Profile profile { get; set; }
    }

    public sealed class Account : Profile
    {
        public string email { get; set; }
        public bool shareGender { get; set; }
        public bool shareBirthday { get; set; }
        public bool profilePending { get; set; }
        public string role { get; set; }
        public bool isOwner { get; set; }
    }

    public sealed class AuthStatus
    {
        public bool ownerConfigured { get; set; }
        public bool bootstrapRequired { get; set; }
        public bool registrationOpen { get; set; }
        public bool emailVerificationRequired { get; set; }
        public bool emailDeliveryConfigured { get; set; }
    }

    public sealed class AccountResult
    {
        public Account account { get; set; }
    }

    public sealed class AuthResult
    {
        public bool ok { get; set; }
        public bool verificationRequired { get; set; }
        public Account account { get; set; }
    }

    public sealed class GroupInfo
    {
        public long id { get; set; }
        public string name { get; set; }
        public string memberRole { get; set; }
        public string joinedAt { get; set; }
        public long lastMessageId { get; set; }
        public int memberCount { get; set; }
        public bool isOwner { get; set; }
    }

    public sealed class Invitation
    {
        public long id { get; set; }
        public long groupId { get; set; }
        public string groupName { get; set; }
        public string inviterName { get; set; }
        public string createdAt { get; set; }
    }

    public sealed class GroupsResult
    {
        public GroupInfo[] groups { get; set; }
        public ProfileSummary selfProfile { get; set; }
        public Invitation[] invitations { get; set; }
    }

    public sealed class GroupResult
    {
        public GroupInfo group { get; set; }
    }

    public sealed class MembersResult
    {
        public GroupMember[] members { get; set; }
    }

    public sealed class GroupMember
    {
        public long id { get; set; }
        public string email { get; set; }
        public string displayName { get; set; }
        public string memberRole { get; set; }
        public string joinedAt { get; set; }
    }

    public sealed class ChatException : Exception
    {
        public readonly HttpStatusCode Status;
        public ChatException(string message, HttpStatusCode status) : base(message) { Status = status; }
    }

    internal sealed class ChatClient : IDisposable
    {
        internal const string LocalOrigin = "http://127.0.0.1:3210";
        internal const string DefaultOrigin = LocalOrigin;
        internal static readonly string DataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WhaleChatCommunity");
        private static readonly string SessionFile = Path.Combine(DataDirectory, "session.dat");
        private static readonly string LoginPreferencesFile = Path.Combine(DataDirectory, "login-preferences.dat");
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
        private readonly CookieContainer cookies = new CookieContainer();
        private readonly HttpClient http;
        private readonly HttpClient modelTestHttp;
        private readonly Uri baseUri;
        internal string Origin { get; private set; }

        internal ChatClient(string origin, string cookie = null)
        {
            Origin = NormalizeOrigin(origin);
            if (Origin == null)
                throw new ArgumentException("请输入聊天服务器的 HTTPS 地址，本机可用 " + LocalOrigin + "。");
            baseUri = new Uri(Origin + "/");
            if (!String.IsNullOrWhiteSpace(cookie)) cookies.SetCookies(baseUri, cookie);
            HttpMessageHandler transport = baseUri.Scheme == "https"
                ? (HttpMessageHandler)new HttpsCompatibilityHandler(baseUri, cookies)
                : new HttpClientHandler { CookieContainer = cookies, AllowAutoRedirect = false };
            http = new HttpClient(transport)
            {
                BaseAddress = baseUri,
                Timeout = TimeSpan.FromSeconds(15)
            };
            modelTestHttp = new HttpClient(transport, disposeHandler: false)
            {
                BaseAddress = baseUri,
                Timeout = TimeSpan.FromSeconds(90)
            };
        }

        internal static string NormalizeOrigin(string origin)
        {
            Uri address;
            if (!Uri.TryCreate((origin ?? "").Trim(), UriKind.Absolute, out address)
                || (address.Scheme != "https" && !(address.Scheme == "http" && address.IsLoopback))
                || address.AbsolutePath != "/" || address.Query != "" || address.Fragment != "" || address.UserInfo != "")
                return null;
            return address.GetLeftPart(UriPartial.Authority);
        }

        internal static SavedSession LoadSession()
        {
            return ReadProtected<SavedSession>(SessionFile);
        }

        internal static LoginPreferences LoadLoginPreferences()
        {
            return ReadProtected<LoginPreferences>(LoginPreferencesFile);
        }

        private static T ReadProtected<T>(string file) where T : class
        {
            try
            {
                if (!File.Exists(file)) return null;
                byte[] decrypted = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
                return new JavaScriptSerializer().Deserialize<T>(Encoding.UTF8.GetString(decrypted));
            }
            catch (IOException) { return null; }
            catch (CryptographicException) { return null; }
            catch (ArgumentException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        internal void SaveSession(string email)
        {
            WriteProtected(SessionFile, new SavedSession { origin = Origin, cookie = cookies.GetCookieHeader(baseUri), email = email });
        }

        internal static void SaveLoginPreferences(LoginPreferences preferences)
        {
            WriteProtected(LoginPreferencesFile, preferences);
        }

        internal static void ClearLoginPreferences() { File.Delete(LoginPreferencesFile); }

        private static void WriteProtected<T>(string path, T value)
        {
            byte[] data = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(value));
            byte[] payload = ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser);
            Directory.CreateDirectory(DataDirectory);
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".new";
            try
            {
                File.WriteAllBytes(temporary, payload);
                if (File.Exists(path)) File.Replace(temporary, path, null);
                else
                {
                    try { File.Move(temporary, path); }
                    catch (IOException) { if (!File.Exists(path)) throw; File.Replace(temporary, path, null); }
                }
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }

        internal static void ClearSession()
        {
            try { File.Delete(SessionFile); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        internal Task<AuthStatus> StatusAsync()
        {
            return JsonAsync<AuthStatus>(HttpMethod.Get, "/api/status");
        }

        internal Task<AuthResult> LoginAsync(string email, string password)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/login", new { email, password });
        }

        internal Task<AuthResult> RegisterRequestAsync(string email, string password, string displayName, string bootstrapToken)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/register/request", new
            {
                email, password, displayName,
                bootstrapToken = String.IsNullOrWhiteSpace(bootstrapToken) ? null : bootstrapToken
            });
        }

        internal Task<AuthResult> RegisterAsync(string email, string password, string displayName, string bootstrapToken)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/register", new
            {
                email, password, displayName,
                bootstrapToken = String.IsNullOrWhiteSpace(bootstrapToken) ? null : bootstrapToken
            });
        }

        internal Task<AuthResult> RegisterVerifyAsync(string email, string code)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/register/verify", new { email, code });
        }

        internal Task<AuthResult> ResetRequestAsync(string email)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/reset/request", new { email });
        }

        internal Task<AuthResult> ResetVerifyAsync(string email, string code, string password)
        {
            return JsonAsync<AuthResult>(HttpMethod.Post, "/api/auth/reset/verify", new { email, code, password });
        }

        internal Task<AccountResult> MeAsync()
        {
            return JsonAsync<AccountResult>(HttpMethod.Get, "/api/me");
        }

        internal Task<AccountResult> SaveProfileAsync(object profile)
        {
            return JsonAsync<AccountResult>(HttpMethod.Put, "/api/me", profile);
        }

        internal Task<ProfileResult> MemberProfileAsync(long groupId, long id)
        {
            return JsonAsync<ProfileResult>(HttpMethod.Get, "/api/groups/" + groupId + "/members/" + id);
        }

        internal Task<object> LogoutAsync()
        {
            return JsonAsync<object>(HttpMethod.Post, "/api/logout", new { });
        }

        internal Task<NestResponse> SaveNestEventAsync(NestRequest item)
        {
            return JsonAsync<NestResponse>(HttpMethod.Post, "/api/private/messages?view=nest&v=2", item);
        }

        internal Task<NestResponse> NestEventAsync(string id)
        {
            return JsonAsync<NestResponse>(HttpMethod.Get, "/api/private/messages?view=nest&v=2&id=" + id);
        }

        internal Task<NestPresence> NestPresenceAsync()
        {
            return JsonAsync<NestPresence>(HttpMethod.Get, "/api/private/messages?view=nest&v=2&presence=1");
        }

        internal Task<PageResult> MessagesAsync(string cursor = "")
        {
            return JsonAsync<PageResult>(HttpMethod.Get, "/api/messages?limit=50" + cursor);
        }

        internal Task<SendResult> SendAsync(string clientId, string text, string image = null, long? stickerId = null)
        {
            return JsonAsync<SendResult>(HttpMethod.Post, "/api/messages", Outgoing(clientId, text, image, stickerId));
        }

        internal Task<GroupsResult> GroupsAsync()
        {
            return JsonAsync<GroupsResult>(HttpMethod.Get, "/api/groups");
        }

        internal Task<GroupResult> CreateGroupAsync(string name)
        {
            return JsonAsync<GroupResult>(HttpMethod.Post, "/api/groups", new { name });
        }

        internal Task<PageResult> GroupMessagesAsync(long groupId, string cursor = "")
        {
            return JsonAsync<PageResult>(HttpMethod.Get, "/api/groups/" + groupId + "/messages?limit=50" + cursor);
        }

        internal Task<SendResult> SendGroupAsync(long groupId, string clientId, string text, string image = null, long? stickerId = null)
        {
            return JsonAsync<SendResult>(HttpMethod.Post, "/api/groups/" + groupId + "/messages", Outgoing(clientId, text, image, stickerId));
        }

        private static object Outgoing(string clientId, string text, string image, long? stickerId)
        {
            if (image != null) return new { clientId, text, image };
            if (stickerId.HasValue) return new { clientId, text, stickerId };
            return new { clientId, text };
        }

        internal Task<SendResult> SendMediaAsync(long? groupId, string clientId, string text, object[] media)
        {
            var route = groupId.HasValue ? "/api/groups/" + groupId + "/messages" : "/api/messages";
            return JsonAsync<SendResult>(HttpMethod.Post, route, new { clientId, text, media });
        }

        internal Task<SendResult> SendVoiceAsync(long? groupId, string clientId, byte[] wave)
        {
            var route = groupId.HasValue ? "/api/groups/" + groupId + "/messages" : "/api/messages";
            return JsonAsync<SendResult>(HttpMethod.Post, route, new { clientId, text = "", audio = new { data = Convert.ToBase64String(wave) } });
        }

        internal Task<StickerSaved> SaveUploadedStickerAsync(string uploadId)
        {
            return JsonAsync<StickerSaved>(HttpMethod.Post, "/api/attachments/stickers", new { uploadId });
        }

        internal async Task<string> UploadAsync(Stream input, string kind, string existing, Action<string> remember)
        {
            const string route = "/api/attachments/uploads";
            MediaUpload upload;
            if (!String.IsNullOrEmpty(existing))
            {
                try { upload = await JsonAsync<MediaUpload>(HttpMethod.Get, route + "/" + existing); }
                catch (ChatException error)
                {
                    if (error.Status != HttpStatusCode.NotFound) throw;
                    upload = null;
                }
            }
            else upload = null;
            if (upload == null)
            {
                upload = await JsonAsync<MediaUpload>(HttpMethod.Post, route, new { kind, size = input.Length });
                Guid uploadId;
                if (!Guid.TryParse(upload.id, out uploadId)) throw new IOException("服务器返回了无效的上传编号。");
                remember(upload.id);
            }
            if (upload.ready) return upload.id;
            if (upload.partSize != 1024 * 1024 || upload.received < 0 || upload.received > input.Length)
                throw new IOException("服务器返回了无效的上传进度。");
            var endpoint = route + "/" + upload.id;
            var bytes = new byte[upload.partSize];
            input.Position = upload.received;
            while (input.Position < input.Length)
            {
                long offset = input.Position;
                int length = (int)Math.Min(bytes.Length, input.Length - offset);
                int read = 0;
                while (read < length)
                {
                    int amount = await input.ReadAsync(bytes, read, length - read);
                    if (amount == 0) throw new IOException("文件在上传时发生变化。");
                    read += amount;
                }
                using (var request = new HttpRequestMessage(HttpMethod.Put, endpoint + "?offset=" + offset))
                {
                    request.Headers.Add("Origin", Origin);
                    request.Content = new ByteArrayContent(bytes, 0, length);
                    request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");
                    using (var response = await http.SendAsync(request))
                    {
                        if (!response.IsSuccessStatusCode) throw new ChatException("上传中断，请重试。", response.StatusCode);
                    }
                }
            }
            await JsonAsync<object>(HttpMethod.Post, endpoint + "/finish", new { });
            return upload.id;
        }

        internal Task<StickerLibrary> StickersAsync()
        {
            return JsonAsync<StickerLibrary>(HttpMethod.Get, "/api/attachments/stickers");
        }

        internal Task<StickerSaved> SaveStickerAsync(long attachmentId)
        {
            return JsonAsync<StickerSaved>(HttpMethod.Post, "/api/attachments/stickers", new { attachmentId });
        }

        internal Task<object> DeleteStickerAsync(long id)
        {
            return JsonAsync<object>(HttpMethod.Delete, "/api/attachments/stickers/" + id, new { });
        }

        internal Task<MembersResult> MembersAsync(long groupId)
        {
            return JsonAsync<MembersResult>(HttpMethod.Get, "/api/groups/" + groupId + "/members");
        }

        internal Task<object> InviteAsync(long groupId, string email)
        {
            return JsonAsync<object>(HttpMethod.Post, "/api/groups/" + groupId + "/invitations", new { email });
        }

        internal Task<object> AcceptInvitationAsync(long invitationId)
        {
            return JsonAsync<object>(HttpMethod.Post, "/api/invitations/" + invitationId + "/accept", new { });
        }

        internal Task<object> DeclineInvitationAsync(long invitationId)
        {
            return JsonAsync<object>(HttpMethod.Post, "/api/invitations/" + invitationId + "/decline", new { });
        }

        internal Task<object> RemoveMemberAsync(long groupId, long accountId)
        {
            return JsonAsync<object>(HttpMethod.Delete, "/api/groups/" + groupId + "/members/" + accountId, new { });
        }

        internal async Task<T> JsonAsync<T>(HttpMethod method, string endpoint, object body = null)
        {
            using (var request = new HttpRequestMessage(method, endpoint))
            {
                if (method != HttpMethod.Get)
                {
                    request.Headers.Add("Origin", Origin);
                    request.Content = new StringContent(json.Serialize(body), Encoding.UTF8, "application/json");
                }

                var requestClient = endpoint == "/api/whales/model/test" ? modelTestHttp : http;
                using (var response = await requestClient.SendAsync(request))
                {
                    string payload = await response.Content.ReadAsStringAsync();
                    if (!response.IsSuccessStatusCode)
                    {
                        string detail = null;
                        try
                        {
                            var result = json.Deserialize<ErrorResult>(payload);
                            if (result != null) detail = result.error;
                        }
                        catch (ArgumentException) { }
                        catch (InvalidOperationException) { }
                        throw new ChatException(detail ?? "聊天服务暂时不可用。", response.StatusCode);
                    }
                    return json.Deserialize<T>(payload);
                }
            }
        }

        internal Task<byte[]> GetAvatarAsync(string path)
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(path ?? "", @"^/api/(?:(?:attachments/avatar/[1-9]\d*|groups/[1-9]\d*/members/[1-9]\d*/avatar)/[a-f0-9]{24}|whales/[1-9]\d*/avatar\?group=\d+)$"))
                throw new ArgumentException("无法读取头像地址。");
            return GetMediaAsync(new Uri(baseUri, path), 256 * 1024);
        }

        internal Task<byte[]> GetAttachmentAsync(string path)
        {
            return GetMediaAsync(AttachmentAddress(path), 24 * 1024 * 1024);
        }

        private Uri AttachmentAddress(string path)
        {
            Uri address;
            if (String.IsNullOrEmpty(path) || !path.StartsWith("/api/attachments/", StringComparison.Ordinal)
                || !Uri.TryCreate(baseUri, path, out address) || address.GetLeftPart(UriPartial.Authority) != Origin
                || !address.AbsolutePath.StartsWith("/api/attachments/", StringComparison.Ordinal)
                || !String.IsNullOrEmpty(address.Query) || !String.IsNullOrEmpty(address.Fragment))
                throw new ArgumentException("无法读取此附件地址。");

            return address;
        }

        internal async Task DownloadVideoAsync(string path, Stream destination)
        {
            const int limit = 200 * 1024 * 1024;
            using (var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(20)))
            using (var response = await http.GetAsync(AttachmentAddress(path), HttpCompletionOption.ResponseHeadersRead, deadline.Token))
            {
                if (!response.IsSuccessStatusCode) throw new ChatException("暂时无法下载视频。", response.StatusCode);
                if (response.Content.Headers.ContentLength > limit) throw new IOException("视频超过 200 MB。");
                using (var input = await response.Content.ReadAsStreamAsync())
                {
                    var buffer = new byte[65536];
                    int read;
                    while ((read = await input.ReadAsync(buffer, 0, buffer.Length, deadline.Token)) > 0)
                    {
                        if (destination.Length + read > limit) throw new IOException("视频超过 200 MB。");
                        await destination.WriteAsync(buffer, 0, read, deadline.Token);
                    }
                }
            }
        }

        private async Task<byte[]> GetMediaAsync(Uri address, int limit)
        {
            using (var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(35)))
            using (var response = await http.GetAsync(address, HttpCompletionOption.ResponseHeadersRead, deadline.Token))
            {
                if (!response.IsSuccessStatusCode)
                    throw new ChatException("附件暂时无法打开。", response.StatusCode);
                if (response.Content.Headers.ContentLength > limit)
                    throw new IOException("此附件过大，无法在聊天里预览。");
                using (Stream source = await response.Content.ReadAsStreamAsync())
                using (var result = new MemoryStream())
                {
                    byte[] buffer = new byte[32768];
                    int count;
                    while ((count = await source.ReadAsync(buffer, 0, buffer.Length, deadline.Token)) > 0)
                    {
                        if (result.Length + count > limit) throw new IOException("此附件过大，无法在聊天里预览。");
                        result.Write(buffer, 0, count);
                    }
                    return result.ToArray();
                }
            }
        }

        public void Dispose()
        {
            modelTestHttp.Dispose();
            http.Dispose();
        }
    }
}
