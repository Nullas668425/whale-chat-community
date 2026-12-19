import AppKit
import ServiceManagement

enum Instance {
    static let helperID = "cn.whalechat.community.harbor"
    static let fm = FileManager.default
    static var dir: URL {
        if let temp = ProcessInfo.processInfo.environment["WHALE_CHECK_ROOT"], !temp.isEmpty {
            return URL(fileURLWithPath: temp, isDirectory: true)
        }
        return fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("WhaleChatCommunity/Server", isDirectory: true)
    }
    static func file(_ name: String) -> URL { dir.appendingPathComponent(name) }
    static func prepare() throws {
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions:0o700])
    }
    static func has(_ name: String) -> Bool { fm.fileExists(atPath:file(name).path) }
    static func set(_ name: String, _ enabled: Bool) {
        if enabled { try? Data().write(to:file(name), options:.atomic) }
        else { try? fm.removeItem(at:file(name)) }
    }
    static func text(_ name: String) -> String? {
        try? String(contentsOf:file(name), encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)
    }
    static var origin: String? {
        guard let d = try? Data(contentsOf:file("ready.json")),
              let j = try? JSONSerialization.jsonObject(with:d) as? [String:Any],
              let pid = j["pid"] as? Int32, pid > 1, kill(pid,0) == 0 else { return nil }
        return j["origin"] as? String
    }
    static var version: String { Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "1" }
    static var login: SMAppService { .loginItem(identifier:helperID) }
    static func toggleLogin() throws {
        let login = Self.login
        if login.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems(); return }
        if login.status == .enabled {
            try login.unregister()
            set("auto",false)
        } else {
            try login.register()
            set("auto",true)
            if login.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        }
    }
    static var loginLabel: String {
        switch login.status {
        case .requiresApproval: return "登录后恢复服务（需系统批准）"
        case .enabled: return "登录后恢复服务（已开启）"
        default: return "登录后恢复服务（已关闭）"
        }
    }
    @MainActor static func start() async throws -> String {
        try prepare()
        let bundle = Bundle.main.bundleURL.appendingPathComponent("Contents/Library/LoginItems/WhaleHarbor.app")
        set("start.request",true)
        set("failure",false)
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = false
        do {
            _ = try await NSWorkspace.shared.openApplication(at:bundle,configuration:cfg)
            for _ in 0..<160 {
                try await Task.sleep(nanoseconds:100_000_000)
                if !has("start.request"), let url = origin { return url }
                if let reason = text("failure"), !reason.isEmpty {
                    throw NSError(domain:"Harbor",code:2,userInfo:[NSLocalizedDescriptionKey:reason])
                }
            }
            throw NSError(domain:"Harbor",code:1,userInfo:[NSLocalizedDescriptionKey:"本机服务未就绪，请查看菜单栏的鲸语湾服务。"])
        } catch { set("start.request",false); throw error }
    }
}
