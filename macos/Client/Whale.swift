import SwiftUI
import WebKit
import ServiceManagement

@main
struct Whale: App {
    @NSApplicationDelegateAdaptor(WhaleDelegate.self) var delegate
    @StateObject private var hub = Hub()
    var body: some Scene {
        Window("鲸语湾", id:"main") {
            ZStack {
                Color(red:0.05,green:0.10,blue:0.20).ignoresSafeArea()
                if let api = hub.api {
                    Community(api:api, hub:hub).id(api.id)
                } else { Welcome(hub:hub) }
            }
            .frame(minWidth:760,minHeight:540)
            .preferredColorScheme(.dark)
        }
        .defaultSize(width:1120,height:760)
        .commands {
            CommandMenu("社区") {
                Button("在这台 Mac 开服") { hub.host() }.disabled(hub.api != nil || hub.busy)
                Button("打开服务数据目录") {
                    try? Instance.prepare()
                    NSWorkspace.shared.open(Instance.dir)
                }
                Button(hub.loginLabel) { hub.loginSetting() }
                Divider()
                Button("切换社区…") { hub.disconnect() }.disabled(hub.api == nil)
            }
        }
    }
}
final class WhaleDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
}

@MainActor final class Hub: ObservableObject {
    @Published var address = UserDefaults.standard.string(forKey:"address") ?? ""
    @Published var api: Transport?
    @Published var busy = false
    @Published var problem = ""
    @Published var loginLabel = Instance.loginLabel
    var tried = false
    func disconnect() {
        api?.cancel()
        api = nil
        problem = ""
        tried = true
    }
    func loginSetting() {
        if Instance.login.status != .enabled && Instance.login.status != .requiresApproval {
            let prompt=NSAlert()
            prompt.messageText="登录 Mac 后恢复上次运行的服务？"
            prompt.informativeText="手动停服后保持停止。服务恢复时可能处理排队的回复并产生模型费用。"
            prompt.addButton(withTitle:"开启")
            prompt.addButton(withTitle:"取消")
            if prompt.runModal() != .alertFirstButtonReturn { return }
        }
        do { try Instance.toggleLogin() }
        catch { NSAlert(error:error).runModal() }
        loginLabel=Instance.loginLabel
    }
    func host() { connect(local:true) }
    func connect(local:Bool=false) {
        guard !busy else { return }
        busy = true
        problem = ""
        Task {
            defer { busy=false }
            do {
                if local { address = try await Instance.start() }
                let connection = try Transport(address)
                _ = try await connection.call("/api/status")
                address = connection.origin
                UserDefaults.standard.set(address,forKey:"address")
                api = connection
            } catch { problem = error.localizedDescription }
        }
    }
}

struct Welcome: View {
    @ObservedObject var hub:Hub
    var body: some View {
        ZStack {
            RadialGradient(colors:[.cyan.opacity(0.25),.clear],center:.topLeading,startRadius:0,endRadius:570)
            RadialGradient(colors:[.indigo.opacity(0.32),.clear],center:.bottomTrailing,startRadius:0,endRadius:520)
            VStack(spacing:17) {
                Image(nsImage:NSApplication.shared.applicationIconImage).resizable().frame(width:80,height:80)
                Text("欢迎来到鲸语湾").font(.largeTitle.bold())
                Text("连接已有社区，或在这台 Mac 创建自己的社区。").foregroundStyle(.secondary)
                TextField("https://你的社区地址",text:$hub.address)
                    .textFieldStyle(.roundedBorder).onSubmit { hub.connect() }.accessibilityLabel("服务地址")
                Button { hub.connect() } label: {
                    Text("连接已有社区").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).tint(.blue).disabled(hub.address.isEmpty)
                Button { hub.host() } label: {
                    Label("在这台 Mac 开服",systemImage:"desktopcomputer").frame(maxWidth:.infinity)
                }
                if hub.busy { ProgressView().controlSize(.small) }
                if !hub.problem.isEmpty { Text(hub.problem).foregroundStyle(.orange).font(.callout).textSelection(.enabled) }
                Button(hub.loginLabel) { hub.loginSetting() }.buttonStyle(.link).font(.callout)
            }
            .disabled(hub.busy).controlSize(.large).frame(width:375).padding(33)
            .background(.ultraThinMaterial,in:RoundedRectangle(cornerRadius:26))
            .overlay(RoundedRectangle(cornerRadius:26).stroke(.white.opacity(0.13)))
        }
        .onAppear {
            hub.loginLabel = Instance.loginLabel
            guard !hub.tried else { return }
            hub.tried = true
            if let origin = ProcessInfo.processInfo.environment["WHALE_TEST_ORIGIN"], ProcessInfo.processInfo.arguments.contains("--check") {
                hub.address=origin
                hub.connect()
            } else if UserDefaults.standard.string(forKey:"automatic") == hub.address && !hub.address.isEmpty { hub.connect() }
        }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.didBecomeActiveNotification)) { _ in hub.loginLabel=Instance.loginLabel }
    }
}
