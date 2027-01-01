import AppKit
import ApplicationServices

private typealias Reply = [String:Any]

private func problem(_ code: String, _ message: String) -> Reply {
    ["ok":false,"code":code,"message":message]
}

private func isDark() -> Bool {
    UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)?["AppleInterfaceStyle"] as? String == "Dark"
}

// Only this literal script is passed to System Events. Only a button action
// can ask for Automation permission. Polling simply reads the appearance.
@MainActor private func toggleDark() -> Reply {
    let script = NSAppleScript(source: """
        tell application id "com.apple.systemevents"
          tell appearance preferences
            set dark mode to not dark mode
            return dark mode
          end tell
        end tell
        """)
    var error: NSDictionary?
    let value = script?.executeAndReturnError(&error)
    guard error == nil, let enabled = value?.booleanValue else {
        return problem("dark", "맥의 시스템 설정 → 개인정보 보호 및 보안 → 자동화에서 MacDeck의 System Events 제어를 허용해 주세요.")
    }
    return ["ok":true, "dark":enabled,"message":enabled ? "다크 모드를 켰어요." : "라이트 모드로 바꿨어요."]
}

private func attr(_ obj: AXUIElement, _ key: String) -> CFTypeRef? {
    var out: CFTypeRef?
    guard AXUIElementCopyAttributeValue(obj, key as CFString, &out) == .success else { return nil }
    return out
}

// The clock is the macOS Option-click shortcut for Do Not Disturb.
// Never fall back to a guessed point if the menu bar is hidden or covered.
@MainActor private func focus() -> Reply {
    guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
        return problem("accessibility", "맥의 손쉬운 사용에서 MacDeck을 허용해 주세요.")
    }
    let failed = problem("clock", "메뉴 막대의 시계를 찾지 못했어요. 전체화면을 닫고 메뉴 막대를 표시해 주세요.")
    guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.controlcenter").first?.processIdentifier,
          pid > 0 else { return failed }
    let center = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(center, 0.7)
    guard let raw = attr(center, kAXExtrasMenuBarAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID(),
          let items = attr(raw as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement] else { return failed }
    for item in items {
        let id = (attr(item, kAXIdentifierAttribute) as? String ?? "").lowercased()
        guard ["com.apple.menuextra.clock","com.apple.controlcenter.clock","clock"].contains(id),
              let coords = attr(item, kAXPositionAttribute), CFGetTypeID(coords) == AXValueGetTypeID(),
              let extent = attr(item, kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID() else { continue }
        var p = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(coords as! AXValue, .cgPoint, &p),
              AXValueGetValue(extent as! AXValue, .cgSize, &size), size.width > 4, size.height > 4 else { continue }
        p.x += size.width * 0.5
        p.y += size.height * 0.5
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success,
              let hit, CFEqual(hit,item) || (attr(hit,kAXParentAttribute).map { CFEqual($0,item) } == true),
              !CGEventSource.buttonState(.combinedSessionState,button:.left),
              let down = CGEvent(mouseEventSource:nil,mouseType:.leftMouseDown,mouseCursorPosition:p,mouseButton:.left),
              let up = CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:p,mouseButton:.left) else { continue }
        for event in [down,up] {
            event.flags = .maskAlternate
            event.setIntegerValueField(.mouseEventClickState,value:1)
            event.postToPid(pid)
        }
        return ["ok":true,"message":"방해금지 모드 전환을 요청했어요."]
    }
    return failed
}

// Use the front window only. Never send a URL, document title or window
// contents down the pipe. Do not request permissions while polling.
@MainActor private func frontApp(checkVideo: Bool) -> Reply {
    guard let front = NSWorkspace.shared.frontmostApplication,
          let id = front.bundleIdentifier, !front.isTerminated else { return ["ok":false] }
    var youtube = false
    if checkVideo && id == "com.apple.Safari" && AXIsProcessTrusted() {
        let application = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(application,0.4)
        if let window = attr(application,kAXFocusedWindowAttribute),
           CFGetTypeID(window) == AXUIElementGetTypeID() {
            let win = window as! AXUIElement
            AXUIElementSetMessagingTimeout(win,0.4)
            let document = attr(win,kAXDocumentAttribute)
            let raw = (document as? String) ?? (document as? URL)?.absoluteString ?? ""
            if let url = URLComponents(string:raw), url.scheme == "https",
               url.user == nil, url.password == nil, url.port == nil || url.port == 443 {
                youtube = url.host == "www.youtube.com" || url.host == "youtube.com"
            }
        }
    }
    return ["ok":true,"app":id,"youtube":youtube]
}

@main
private struct ControlService {
    @MainActor static func handle(_ command: String) async -> Reply {
        switch command {
        case "sys-front", "sys-front-video": return frontApp(checkVideo:command == "sys-front-video")
        case "sys-dark": return toggleDark()
        case "sys-focus": return focus()
        case "sys-status":
            var data = await systemControl(command) ?? ["ok":false]
            data["dark"] = isDark()
            if let recording = await recordingControl("rec-status") { data.merge(recording) { first, _ in first } }
            return data
        default:
            if let result = await recordingControl(command) { return result }
            if let result = await systemControl(command) { return result }
            if let result = await favoriteControl(command) { return result }
            return problem("unknown","등록되지 않은 동작이에요.")
        }
    }

    // A separate child uses stdin/stdout only. This keeps MacDeck.app's
    // signature and existing Safari and Spotify authorizations intact.
    @MainActor static func main() async throws {
        _ = NSApplication.shared.setActivationPolicy(.prohibited)
        for try await line in FileHandle.standardInput.bytes.lines {
            let fields = line.split(separator: " ", maxSplits: 2)
            guard fields.count == 3, let id = Int(fields[0]), let expiry = Double(fields[1]) else { continue }
            // Discard stale input after a permission sheet, slow target or sleep.
            let command = String(fields[2])
            let response = Date().timeIntervalSince1970 * 1000 <= expiry
                ? await handle(command) : problem("expired", "요청 시간이 지났어요. 다시 눌러 주세요.")
            var data = try JSONSerialization.data(withJSONObject: ["id":id,"result":response])
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf:data)
        }
        _ = await recordingControl("rec-stop")
    }
}
