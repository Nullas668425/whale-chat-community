import Foundation
import Security

struct ChatError: LocalizedError {
    let status:Int
    let message:String
    var errorDescription:String? { message }
    init(_ text:String,_ code:Int=0) { message=text;status=code }
}
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
typealias JSON = [String:Any]

final class Transport {
    let id = UUID()
    let origin:String
    private let session:URLSession
    init(_ input:String) throws {
        let text=input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard var c=URLComponents(string:text), let scheme=c.scheme?.lowercased(),
              let host=c.host?.lowercased(), !host.isEmpty,
              scheme=="https" || (scheme=="http" && ["127.0.0.1","localhost","[::1]"].contains(host)),
              (c.path.isEmpty || c.path=="/"), c.user==nil,c.password==nil,c.query==nil,c.fragment==nil,
              !text.contains("\\"), (1...65535).contains(c.port ?? 443) else {
            throw ChatError("请输入完整的 HTTPS 地址。本机服务可使用 http://127.0.0.1:3210。")
        }
        c.scheme=scheme;c.host=host;c.path=""
        if c.port == (scheme=="https" ? 443 : 80) { c.port=nil }
        guard let url=c.url else { throw ChatError("地址无效") }
        origin=url.absoluteString
        let config=URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest=100
        config.httpShouldSetCookies=true
        config.httpCookieAcceptPolicy = .always
        config.urlCache=nil
        session=URLSession(configuration:config,delegate:NoRedirect(),delegateQueue:nil)
    }
    func cancel() { session.invalidateAndCancel() }
    func call(_ path:String,_ method:String="GET",_ body:Any?=nil,raw:String?=nil,binary:Bool=false) async throws -> Any {
        guard path.hasPrefix("/api/"), !path.contains("\\"), !path.contains(".."),
              ["GET","POST","PUT","DELETE"].contains(method),let url=URL(string:origin+path) else { throw ChatError("接口无效") }
        var req=URLRequest(url:url)
        req.httpMethod=method
        req.setValue(origin,forHTTPHeaderField:"Origin")
        if let raw, let bytes=Data(base64Encoded:raw) {
            req.setValue("application/octet-stream",forHTTPHeaderField:"Content-Type")
            req.httpBody=bytes
        } else if let body, !(body is NSNull) {
            guard JSONSerialization.isValidJSONObject(body) else { throw ChatError("请求格式有误") }
            req.setValue("application/json",forHTTPHeaderField:"Content-Type")
            req.httpBody=try JSONSerialization.data(withJSONObject:body)
        }
        if path=="/api/status" {req.timeoutInterval=8}
        let (data,response)=try await session.data(for:req)
        guard let http=response as? HTTPURLResponse else {throw ChatError("服务响应无效")}
        if (200..<300).contains(http.statusCode) && binary {
            return ["mime":http.mimeType ?? "application/octet-stream","data":data.base64EncodedString()]
        }
        let result=try? JSONSerialization.jsonObject(with:data)
        guard (200..<300).contains(http.statusCode) else {
            throw ChatError((result as? JSON)?["error"] as? String ?? "请求失败（\(http.statusCode)）",http.statusCode)
        }
        guard let result else {throw ChatError("未收到鲸语湾服务数据，请检查地址。")}
        return result
    }

    private var key: JSON {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"cn.whalechat.community.login",kSecAttrAccount as String:origin]
    }
    func saved() -> JSON {
        var query=key
        query[kSecReturnData as String]=true
        var item:CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary,&item)==errSecSuccess,
              let data=item as? Data, let credentials=try? JSONSerialization.jsonObject(with:data) as? JSON else {return [:]}
        return credentials
    }
    func remember(_ data:JSON) throws {
        let defaults=UserDefaults.standard
        if let password=data["password"] as? String, !password.isEmpty, let email=data["email"] as? String {
            let value=try JSONSerialization.data(withJSONObject:["email":email,"password":password])
            let changes=[kSecValueData as String:value]
            var status=SecItemUpdate(key as CFDictionary,changes as CFDictionary)
            if status==errSecItemNotFound {
                var new=key;new[kSecValueData as String]=value
                status=SecItemAdd(new as CFDictionary,nil)
            }
            guard status==errSecSuccess else {throw ChatError("钥匙串保存失败，请检查权限。")}
        } else {
            let status=SecItemDelete(key as CFDictionary)
            guard status==errSecSuccess || status==errSecItemNotFound else {throw ChatError("未能清除钥匙串记录。")}
        }
        defaults.set(data["auto"] as? Bool == true ? origin : nil,forKey:"automatic")
    }
}
