import AppKit

@main
final class Harbor: NSObject, NSApplicationDelegate {
    var item: NSStatusItem!
    var child: Process?
    var lock: Int32 = -1
    var timer: Timer?
    var last = ""
    var stopping = false
    var quitting = false

    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = Harbor()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        do { try Instance.prepare() } catch { NSApp.terminate(nil); return }
        lock = open(Instance.file("service.lock").path, O_CREAT | O_RDWR, 0o600)
        guard lock >= 0, flock(lock,LOCK_EX|LOCK_NB)==0 else { exit(1) }
        item = NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        item.button?.image = NSImage(systemSymbolName:"fish.fill",accessibilityDescription:"鲸语湾服务")
        item.button?.toolTip = "鲸语湾服务"
        if Instance.has("start.request") || (Instance.has("auto") && Instance.has("running") && !Instance.has("manual.stop")) {
            start()
        }
        tick()
        timer = Timer.scheduledTimer(withTimeInterval:0.4,repeats:true) { [weak self] _ in self?.tick() }
    }
    func tick() {
        if Instance.has("start.request") && !stopping { start() }
        let title = stopping ? "正在停止…" : child == nil ? (Instance.text("failure") ?? "服务已停止") : (Instance.origin ?? "正在启动…")
        if last == title { return }
        last = title
        let menu = NSMenu()
        func add(_ text:String,_ action:Selector?=nil) {
            let option = menu.addItem(withTitle:text,action:action,keyEquivalent:"")
            option.target = self
        }
        add("鲸语湾 · " + title)
        add("打开聊天",#selector(chat))
        if !stopping {
            if child == nil { add("启动服务",#selector(start)) }
            else {
                add("复制服务地址",#selector(copyAddress))
                add("复制管理员初始化密钥",#selector(copyKey))
                add("停止服务…",#selector(stop))
            }
        }
        menu.addItem(.separator())
        add("打开服务数据目录",#selector(folder))
        add("停止服务并退出…",#selector(quit))
        item.menu = menu
    }

    var mainApp:URL { Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() }
    @objc func chat() { NSWorkspace.shared.open(mainApp) }
    @objc func folder() { NSWorkspace.shared.open(Instance.dir) }
    func copy(_ text:String?) {
        guard let text else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text,forType:.string)
    }
    @objc func copyAddress() { copy(Instance.origin) }
    @objc func copyKey() {
        let line = Instance.text(".env")?.components(separatedBy:.newlines).first { $0.hasPrefix("WHALE_LOGIN_TOKEN=") }
        copy(line.map { String($0.dropFirst("WHALE_LOGIN_TOKEN=".count)) })
    }
    @objc func start() {
        Instance.set("start.request",false)
        guard child == nil && !stopping else { return }
        Instance.set("failure",false)
        Instance.set("ready.json",false)
        Instance.set("manual.stop",false)
        let process = Process()
        let resources = mainApp.appendingPathComponent("Contents/Resources")
        process.executableURL = resources.appendingPathComponent("Runtime/node")
        process.arguments = [resources.appendingPathComponent("macos/local.mjs").path, Instance.version]
        process.currentDirectoryURL = Instance.dir
        process.environment = ["HOME":NSHomeDirectory(),"PATH":"/usr/bin:/bin"]
        let pipe = Pipe()
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            if ProcessInfo.processInfo.environment["WHALE_CHECK_ROOT"] != nil { FileHandle.standardError.write(data) }
            let line = String(decoding:data,as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
            if ["端口已被","本地数据","模型密钥","升级前","启动失败"].contains(where:line.hasPrefix) {
                try? line.write(to:Instance.file("failure"),atomically:true,encoding:.utf8)
            }
        }
        process.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async {
                guard let self, self.child === finished else { return }
                self.child = nil
                Instance.set("ready.json",false)
                if !self.quitting { Instance.set("running",false) }
                if !self.stopping && !Instance.has("failure") { self.fail() }
                self.stopping = false
                self.tick()
                if self.quitting { NSApp.reply(toApplicationShouldTerminate:true) }
            }
        }
        do {
            try process.run()
            child = process
            Instance.set("running",true)
        } catch { NSLog("本机服务启动失败 %@",error.localizedDescription); fail() }
    }
    func fail() { try? "服务未能启动，请检查端口、配置和数据。".write(to:Instance.file("failure"),atomically:true,encoding:.utf8) }
    func confirm() -> Bool {
        guard child != nil else { return true }
        let alert = NSAlert()
        alert.messageText = "停止本机服务？"
        alert.informativeText = "其他设备将断开连接，生成中的回复可能中断。下次登录 Mac 时不会自动恢复。"
        alert.addButton(withTitle:"取消")
        alert.addButton(withTitle:"停止")
        return alert.runModal() == .alertSecondButtonReturn
    }
    func markStopped() { Instance.set("manual.stop",true); Instance.set("running",false) }
    @objc func stop() {
        guard confirm() else { return }
        markStopped()
        stopping = true
        child?.terminate()
    }
    @objc func quit() {
        guard confirm() else { return }
        markStopped()
        NSApp.terminate(nil)
    }
    func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
        guard let process = child else { return .terminateNow }
        quitting = true
        stopping = true
        if process.isRunning { process.terminate() }
        return .terminateLater
    }
}
