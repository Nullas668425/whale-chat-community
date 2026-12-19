import SwiftUI
import WebKit
import UniformTypeIdentifiers
import AVFoundation

struct Community:NSViewRepresentable {
    let api:Transport
    let hub:Hub
    func makeCoordinator() -> Bridge { Bridge(api:api,hub:hub) }
    func makeNSView(context:Context) -> WKWebView {
        let config=WKWebViewConfiguration()
        let nestBridge = """
        if (window !== window.top && location.pathname.endsWith('/nest.html')) {
          window.WhaleNestHost = { emit: raw => parent.postMessage(raw, '*') };
          window.addEventListener('message', event => {
            if (event.source === parent) window.whaleNestReceive?.(event.data)
          })
        }
        """
        config.userContentController.addUserScript(WKUserScript(source:nestBridge,injectionTime:.atDocumentStart,forMainFrameOnly:false))
        config.userContentController.addScriptMessageHandler(context.coordinator,contentWorld:.page,name:"whale")
        config.mediaTypesRequiringUserActionForPlayback = []
        let w=WKWebView(frame:.zero,configuration:config)
        w.underPageBackgroundColor = .init(red:0.05,green:0.10,blue:0.2,alpha:1)
        w.navigationDelegate=context.coordinator
        w.uiDelegate=context.coordinator
        let root=Bundle.main.resourceURL!.appendingPathComponent("Web")
        w.loadFileURL(root.appendingPathComponent("index.html"),allowingReadAccessTo:root)
        return w
    }
    func updateNSView(_ view:WKWebView,context:Context) {}
    static func dismantleNSView(_ w:WKWebView,coordinator:Bridge) {
        w.stopLoading()
        w.configuration.userContentController.removeScriptMessageHandler(forName:"whale",contentWorld:.page)
        coordinator.api.cancel()
    }
}

@MainActor final class Bridge:NSObject,WKScriptMessageHandlerWithReply,WKNavigationDelegate,WKUIDelegate {
    let api:Transport
    let hub:Hub
    let testing=ProcessInfo.processInfo.arguments.contains("--check") && ProcessInfo.processInfo.environment["WHALE_CHECK_ROOT"] != nil
    var offered=false
    var recorder:AVAudioRecorder?
    init(api:Transport,hub:Hub) { self.api=api;self.hub=hub }

    func webView(_ webView:WKWebView,decidePolicyFor navigationAction:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        let url=navigationAction.request.url
        let local=url?.isFileURL==true && url?.deletingLastPathComponent().standardizedFileURL.path == Bundle.main.resourceURL!.appendingPathComponent("Web").standardizedFileURL.path
        decisionHandler(local && ["index.html","nest.html"].contains(url?.lastPathComponent ?? "") || url?.absoluteString=="about:blank" ? .allow:.cancel)
    }
    func webView(_ webView:WKWebView,runOpenPanelWith parameters:WKOpenPanelParameters,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping ([URL]?)->Void) {
        let panel=NSOpenPanel()
        panel.allowsMultipleSelection=parameters.allowsMultipleSelection
        panel.canChooseDirectories=false
        panel.begin { response in completionHandler(response == .OK ? panel.urls:nil) }
    }
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage,
                               replyHandler:@escaping (Any?,String?)->Void) {
        guard message.frameInfo.isMainFrame, let input=message.body as? JSON, let web=message.webView,
              web.url?.isFileURL==true, web.url?.lastPathComponent=="index.html" else {
            replyHandler(nil,"页面来源不正确"); return
        }
        Task { @MainActor in
            do { replyHandler(["result":try await handle(input,web)],nil) }
            catch { replyHandler(["failure":error.localizedDescription,"status":(error as? ChatError)?.status ?? 0],nil) }
        }
    }
    func handle(_ input:JSON,_ web:WKWebView) async throws -> Any {
        switch input["op"] as? String {
        case "api":
            return try await api.call(input["path"] as? String ?? "",input["method"] as? String ?? "GET",
                                      input["body"],raw:input["raw"] as? String,binary:input["binary"] as? Bool == true)
        case "init":
            var result:JSON=["origin":api.origin,"test":testing,"local":Instance.origin==api.origin]
            if testing && api.origin=="http://127.0.0.1:3210" && Instance.origin == api.origin {
                let key = Instance.text(".env")?.components(separatedBy:.newlines).first { $0.hasPrefix("WHALE_LOGIN_TOKEN=") }
                result["checkToken"]=key.map { String($0.dropFirst("WHALE_LOGIN_TOKEN=".count)) }
            }
            if !offered && !testing {
                result["saved"]=api.saved()
                result["auto"]=UserDefaults.standard.string(forKey:"automatic")==api.origin
            }
            offered=true
            return result
        case "remember":
            if !testing { try api.remember(input) }
        case "logout":
            UserDefaults.standard.removeObject(forKey:"automatic")
        case "switch":
            hub.disconnect()
        case "save":
            guard let raw=input["data"] as? String,let bytes=Data(base64Encoded:raw),
                  bytes.count>=22,bytes.starts(with:[80,75]) else { throw ChatError("导出数据无效") }
            let panel=NSSavePanel()
            panel.nameFieldStringValue="鲸语湾素材.zip"
            panel.allowedContentTypes=[.zip]
            guard panel.runModal() == .OK,let target=panel.url else { throw ChatError("已取消导出") }
            try bytes.write(to:target,options:.atomic)
        case "copy":
            guard let raw=input["data"] as? String,let bytes=Data(base64Encoded:raw),let img=NSImage(data:bytes) else {throw ChatError("图片无效")}
            NSPasteboard.general.clearContents()
            NSPasteboard.general.writeObjects([img])
        case "record":
            guard await AVCaptureDevice.requestAccess(for:.audio) else {throw ChatError("请在系统设置的隐私与安全性中允许使用麦克风。")}
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".wav")
            let r=try AVAudioRecorder(url:file,settings:[AVFormatIDKey:kAudioFormatLinearPCM, AVSampleRateKey:16000.0,
                AVNumberOfChannelsKey:1,AVLinearPCMBitDepthKey:16,AVLinearPCMIsFloatKey:false,AVLinearPCMIsBigEndianKey:false])
            guard r.record(forDuration:60) else {throw ChatError("无法开始录音，请检查麦克风。")}
            recorder=r
        case "endRecord":
            guard let r=recorder else { throw ChatError("录音未开始") }
            r.stop()
            recorder=nil
            defer { try? FileManager.default.removeItem(at:r.url) }
            return try Data(contentsOf:r.url).base64EncodedString()
        case "check" where testing:
            if let problem=input["error"] as? String { NSLog("Whale self-check: %@",problem);exit(2) }
            let image=try await web.takeSnapshot(configuration:nil)
            if let bytes=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:bytes),
               let png=bitmap.representation(using:.png,properties:[:]) {
                try png.write(to:Instance.file("client.png"))
            }
            try "verified".write(to:Instance.file("client.ok"),atomically:true,encoding:.utf8)
            exit(0)
        default: throw ChatError("未知操作")
        }
        return true
    }
}
