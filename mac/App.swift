// 독(Dock)에서 여는 창 하나짜리 앱. 서버(server.mjs)를 켜고 채팅 화면을 창 안에 띄운다.
import AppKit
import WebKit
import UserNotifications

let APP_NAME = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "AI Code Terminal Chat"
// 서버 파일(server.mjs, index.html)은 앱 안 Resources에 들어 있다.
let SERVER = Bundle.main.resourceURL!.appendingPathComponent("server.mjs").path
let URL_STR = "http://localhost:4321"

// Finder에서 연 앱은 터미널의 PATH를 모른다. 로그인 셸에 물어서 node·claude 위치를 알아낸다(nvm·homebrew 포함).
func loginPath() -> String {
    let p = Process(), out = Pipe()
    p.executableURL = URL(fileURLWithPath: "/bin/zsh")
    p.arguments = ["-ilc", "echo __P__$PATH"]
    p.standardOutput = out; p.standardError = FileHandle.nullDevice
    try? p.run(); p.waitUntilExit()
    let s = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    let path = s.components(separatedBy: "__P__").last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return path.isEmpty ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" : path
}

func findNode(_ path: String) -> String? {
    path.split(separator: ":").map { "\($0)/node" }.first { FileManager.default.isExecutableFile(atPath: $0) }
}

// 작업 폴더: 이 안의 폴더들이 대화 폴더 목록. 처음엔 ~/dev가 있으면 그것, 없으면 홈 폴더.
var rootFolder: String {
    if let r = UserDefaults.standard.string(forKey: "root"), FileManager.default.fileExists(atPath: r) { return r }
    let dev = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("dev").path
    return FileManager.default.fileExists(atPath: dev) ? dev : FileManager.default.homeDirectoryForCurrentUser.path
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var web: WKWebView!
    var server: Process?

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "notify") // 화면의 notify() → 앱 자체 알림
        cfg.userContentController.add(self, name: "chooseRoot") // 설정 창의 개발 폴더 '바꾸기…' 
        web = WKWebView(frame: .zero, configuration: cfg)
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = APP_NAME
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("main") // 창 크기·위치 기억
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        ping { up in
            if !up && !self.startServer() { return }
            self.waitAndLoad(tries: 50)
        }
    }

    func ping(_ done: @escaping (Bool) -> Void) {
        var req = URLRequest(url: URL(string: URL_STR + "/folders")!)
        req.timeoutInterval = 0.5
        URLSession.shared.dataTask(with: req) { _, res, _ in
            DispatchQueue.main.async { done((res as? HTTPURLResponse)?.statusCode == 200) }
        }.resume()
    }

    @discardableResult func startServer() -> Bool {
        let path = loginPath()
        guard let node = findNode(path) else {
            showError("Node.js를 못 찾았어요. <a href='https://nodejs.org'>nodejs.org</a>에서 설치하거나 <code>brew install node</code> 후 앱을 다시 열어 주세요."); return false
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [SERVER]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = path
        env["CHAT_ROOT"] = rootFolder
        p.environment = env
        let log = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/claude-chat.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        if let h = try? FileHandle(forWritingTo: log) { p.standardOutput = h; p.standardError = h }
        do { try p.run(); server = p; return true } catch { showError("서버를 켜지 못했어요: \(error.localizedDescription)"); return false }
    }

    func waitAndLoad(tries: Int) {
        ping { up in
            if up { self.web.load(URLRequest(url: URL(string: URL_STR)!)) }
            else if tries > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.waitAndLoad(tries: tries - 1) } }
            else { self.showError("서버가 응답하지 않아요. ~/Library/Logs/claude-chat.log를 확인해 주세요.") }
        }
    }

    // 화면에서 보낸 알림을 맥 알림 센터에 띄운다 (앱 이름·아이콘으로 뜸)
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if m.name == "chooseRoot" { chooseRoot(nil); return }
        guard let d = m.body as? [String: Any] else { return }
        let n = UNMutableNotificationContent()
        n.title = String((d["title"] as? String ?? "Claude 터미널").prefix(100))
        n.body = String((d["body"] as? String ?? "").prefix(200))
        n.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil))
    }

    func showError(_ msg: String) {
        web.loadHTMLString("<body style='font:15px -apple-system;padding:40px'>\(msg)</body>", baseURL: nil)
    }

    // 채팅 화면 밖 링크는 기본 브라우저로 연다
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host != "localhost", u.scheme?.hasPrefix("http") == true {
            NSWorkspace.shared.open(u); decisionHandler(.cancel)
        } else { decisionHandler(.allow) }
    }

    // 창을 닫아도 앱은 남고, 독 아이콘을 누르면 다시 열린다
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil); return true
    }

    func applicationWillTerminate(_ n: Notification) { server?.terminate() }

    @objc func showTokens(_ s: Any?) { web.evaluateJavaScript("showTokens()") }
    @objc func stopRun(_ s: Any?) { web.evaluateJavaScript("runs.get(current)?.aborter.abort()") }
    @objc func showSettings(_ s: Any?) { web.evaluateJavaScript("showSettings()") }
    @objc func toggleNote(_ s: Any?) { web.evaluateJavaScript("toggleNote()") }
    // 화면의 버튼을 대신 누름. 숨겨졌거나 잠긴 버튼은 안 누름.
    @objc func press(_ s: NSMenuItem) {
        guard let id = s.representedObject as? String else { return }
        web.evaluateJavaScript("(b => b && !b.hidden && !b.disabled && b.click())(document.getElementById('\(id)'))")
    }

    // 작업 폴더를 고르면 서버를 새로 켠다
    @objc func chooseRoot(_ s: Any?) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true; panel.canChooseFiles = false
        panel.message = "대화 폴더 목록으로 쓸 작업 폴더를 고르세요 (예: 프로젝트들이 들어 있는 폴더)"
        panel.directoryURL = URL(fileURLWithPath: rootFolder)
        guard panel.runModal() == .OK, let u = panel.url else { return }
        UserDefaults.standard.set(u.path, forKey: "root")
        server?.terminate(); server?.waitUntilExit(); server = nil
        if startServer() { waitAndLoad(tries: 50) }
    }

    // 메뉴가 없으면 창 안에서 Cmd+C/V/A가 안 먹는다
    func buildMenu() {
        let main = NSMenu()
        func sub(_ title: String, _ items: [NSMenuItem]) {
            let m = NSMenu(title: title); items.forEach(m.addItem)
            let it = NSMenuItem(); it.submenu = m; main.addItem(it)
        }
        func item(_ t: String, _ s: Selector, _ k: String) -> NSMenuItem { NSMenuItem(title: t, action: s, keyEquivalent: k) }
        sub(APP_NAME, [item("설정…", #selector(showSettings(_:)), ","), item("작업 폴더 바꾸기…", #selector(chooseRoot(_:)), ""), .separator(),
                       item("\(APP_NAME) 종료", #selector(NSApplication.terminate(_:)), "q")])
        let redo = item("다시 실행", Selector(("redo:")), "z"); redo.keyEquivalentModifierMask = [.command, .shift]
        sub("편집", [item("실행 취소", Selector(("undo:")), "z"), redo, .separator(),
                    item("오려두기", #selector(NSText.cut(_:)), "x"), item("복사하기", #selector(NSText.copy(_:)), "c"),
                    item("붙여넣기", #selector(NSText.paste(_:)), "v"), item("전체 선택", #selector(NSText.selectAll(_:)), "a")])
        func btn(_ t: String, _ id: String, _ k: String, shift: Bool = false) -> NSMenuItem {
            let it = item(t, #selector(press(_:)), k); it.target = self; it.representedObject = id
            if shift { it.keyEquivalentModifierMask = [.command, .shift] }
            return it
        }
        sub("대화", [btn("새 대화", "newBtn", "n"), btn("가벼운 대화", "lightBtn", "n", shift: true), .separator(),
                    btn("정리하고 끝내기", "wrapBtn", "e"), item("멈춤", #selector(stopRun(_:)), "."), .separator(),
                    btn("닫은 대화 보기", "closedBtn", "d", shift: true)])
        sub("보기", [item("토큰 사용량", #selector(showTokens(_:)), "u"), btn("플러그인 보기", "pluginsBtn", "p", shift: true),
                    btn("사용 한도 새로고침", "usage", "l", shift: true),
                    item("노트", #selector(toggleNote(_:)), "j"), .separator(),
                    item("새로고침", #selector(WKWebView.reload(_:)), "r")])
        sub("윈도우", [item("닫기", #selector(NSWindow.performClose(_:)), "w"),
                     item("최소화", #selector(NSWindow.performMiniaturize(_:)), "m")])
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
