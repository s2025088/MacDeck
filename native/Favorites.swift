import AppKit
import ApplicationServices
import Carbon.HIToolbox

private let finderID = "com.apple.finder"
private let helperID = "local.macdeck.actions"
private typealias FavoriteReply = [String: Any]

private func favoriteError(_ code: String, _ message: String) -> FavoriteReply {
    ["ok": false, "code": code, "message": message]
}

private struct FavoriteApp {
    let id: String
    let name: String
    let url: URL

    init?(_ url: URL) {
        guard url.pathExtension.lowercased() == "app",
              url.lastPathComponent.lowercased() != "macdeck.app",
              let bundle = Bundle(url: url), let id = bundle.bundleIdentifier,
              id.lowercased() != helperID, id != Bundle.main.bundleIdentifier,
              id.utf8.count <= 200, id.range(of: #"\A[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*\z"#,
                                               options: .regularExpression) != nil,
              let kind = bundle.object(forInfoDictionaryKey: "CFBundlePackageType") as? String,
              kind == "APPL" || (kind == "FNDR" && id == finderID),
              let executable = bundle.executableURL,
              FileManager.default.isExecutableFile(atPath: executable.path) else { return nil }
        for flag in ["LSUIElement", "LSBackgroundOnly"] {
            let value = bundle.object(forInfoDictionaryKey: flag)
            if (value as? NSNumber)?.boolValue == true || (value as? NSString)?.boolValue == true { return nil }
        }
        self.id = id
        self.name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? url.deletingPathExtension().lastPathComponent
        self.url = url.resolvingSymlinksInPath()
    }

    func matches(_ app: NSRunningApplication) -> Bool {
        guard !app.isTerminated, app.processIdentifier > 0,
              app.processIdentifier != getpid(), app.activationPolicy == .regular,
              app.bundleIdentifier == id, let location = app.bundleURL else { return false }
        return location.resolvingSymlinksInPath().path == url.path
    }
}

@MainActor
private enum Favorites {
    private static var index: [String: FavoriteApp] = [:]
    private static var refreshAt: TimeInterval = 0

    // Only standard application locations are inspected. Never resolve a path,
    // URL scheme or shell command supplied by a client.
    static func catalog() -> [String: FavoriteApp] {
        let now = ProcessInfo.processInfo.systemUptime
        if now < refreshAt { return index }
        let fm = FileManager.default
        var urls = [URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app"),
                    URL(fileURLWithPath: "/Applications/Safari.app")]
        let locations = ["/System/Applications", "/System/Applications/Utilities",
                         "/Applications", "/Applications/Utilities"].map { URL(fileURLWithPath: $0) }
            + [fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
        for folder in locations {
            let found = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil,
                                                   options: [.skipsHiddenFiles])
            urls += found ?? []
        }
        var next: [String: FavoriteApp] = [:]
        for url in urls {
            guard let app = FavoriteApp(url), next[app.id] == nil else { continue }
            next[app.id] = app
        }
        index = next
        refreshAt = now + 20
        return index
    }

    static func list() -> FavoriteReply {
        let indexed = catalog()
        let running = Set(NSWorkspace.shared.runningApplications.compactMap { instance -> String? in
            guard let id = instance.bundleIdentifier, indexed[id]?.matches(instance) == true else { return nil }
            return id
        })
        let apps: [FavoriteReply] = indexed.values.sorted {
            $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }.map { app in
            ["id": app.id, "name": app.name, "running": running.contains(app.id)]
        }
        return ["ok": true, "apps": apps]
    }

    static func open(_ app: FavoriteApp) async -> FavoriteReply {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        do {
            if app.id.lowercased() == finderID {
                // Address Command-N to Finder alone. Without keyboard access, ask
                // Finder to open the home folder instead of merely activating it.
                let instance = NSRunningApplication.runningApplications(withBundleIdentifier: finderID)
                    .first(where: app.matches)
                if let instance, CGPreflightPostEventAccess(),
                   let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_N), keyDown: true),
                   let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_N), keyDown: false) {
                    _ = instance.activate(options: [])
                    for event in [down, up] {
                        event.flags = .maskCommand
                        event.postToPid(instance.processIdentifier)
                    }
                } else {
                    _ = try await NSWorkspace.shared.open([FileManager.default.homeDirectoryForCurrentUser],
                                                          withApplicationAt: app.url, configuration: config)
                }
            } else {
                _ = try await NSWorkspace.shared.openApplication(at: app.url, configuration: config)
            }
            return ["ok": true, "message": app.name + " 열기를 요청했어요."]
        } catch {
            return favoriteError("app_open", "앱을 열 수 없어요. 맥에서 설치 상태를 확인해 주세요.")
        }
    }

    static func quit(_ app: FavoriteApp) -> FavoriteReply {
        guard app.id.lowercased() != finderID else {
            return favoriteError("protected_app", "Finder는 종료할 수 없어요.")
        }
        let instances = NSRunningApplication.runningApplications(withBundleIdentifier: app.id)
            .filter(app.matches)
        if instances.isEmpty { return ["ok": true, "message": "이미 닫힌 앱이에요."] }
        // Normal quit only. Save/cancel dialogs are left to the person at the Mac.
        var sent = true
        for instance in instances {
            if !instance.terminate() && !instance.isTerminated { sent = false }
        }
        guard sent else { return favoriteError("app_quit", "종료 요청을 보내지 못했어요. 맥에서 확인해 주세요.") }
        return ["ok": true, "message": app.name + " 종료를 요청했어요. 저장 여부는 맥에서 확인하세요."]
    }
}

private func axAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
    return result
}

private func focusedInput(_ app: AXUIElement) -> AXUIElement? {
    guard let item = axAttribute(app, kAXFocusedUIElementAttribute),
          CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
    return (item as! AXUIElement)
}

private func writable(_ field: AXUIElement, _ key: String) -> Bool {
    var allowed: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(field, key as CFString, &allowed) == .success && allowed.boolValue
}

private func phraseText(_ encoded: String) -> String? {
    guard !encoded.isEmpty, encoded.utf8.count <= 2668,
          let bytes = Data(base64Encoded: encoded), bytes.base64EncodedString() == encoded,
          let text = String(data: bytes, encoding: .utf8),
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          text.unicodeScalars.count <= 500,
          text.unicodeScalars.allSatisfy({ ![.control, .lineSeparator, .paragraphSeparator]
            .contains($0.properties.generalCategory) }) else { return nil }
    return text
}

@MainActor
private func pasteFavorite(_ text: String) -> FavoriteReply {
    let permission = favoriteError("accessibility", "맥의 개인정보 보호 및 보안 → 손쉬운 사용에서 MacDeck을 켜 주세요.")
    let focus = favoriteError("input_required", "맥에서 문구를 넣을 입력칸을 클릭한 뒤 다시 눌러 주세요.")
    let secure = favoriteError("protected_input", "암호 입력칸이나 터미널에는 문구를 넣을 수 없어요.")
    guard AXIsProcessTrusted() else { return permission }
    guard let front = NSWorkspace.shared.frontmostApplication, let id = front.bundleIdentifier?.lowercased(),
          front.processIdentifier > 0, front.processIdentifier != getpid() else { return focus }
    let blocked = ["com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "com.mitchellh.ghostty",
                   "net.kovidgoyal.kitty", "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "co.zeit.hyper",
                   "com.apple.passwords", "com.apple.keychainaccess", "com.apple.loginwindow", helperID]
    guard !blocked.contains(id), !id.contains("terminal"), !id.hasPrefix("dev.warp.warp"),
          !IsSecureEventInputEnabled() else { return secure }
    let pid = front.processIdentifier
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    guard let field = focusedInput(app),
          let role = axAttribute(field, kAXRoleAttribute) as? String,
          [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role),
          axAttribute(field, kAXEnabledAttribute) as? Bool != false,
          axAttribute(field, "AXEditable") as? Bool != false else { return focus }
    guard axAttribute(field, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole,
          axAttribute(field, "AXProtectedContent") as? Bool != true else { return secure }
    for key in [kAXIdentifierAttribute, "AXDOMIdentifier"] {
        let identifier = (axAttribute(field, key) as? String ?? "").lowercased()
        if identifier.contains("xterm") || identifier.contains("terminal") { return secure }
    }
    let direct = writable(field, kAXSelectedTextAttribute)
    guard direct || writable(field, kAXSelectedTextRangeAttribute) else { return focus }
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let stillFocused = focusedInput(app), CFEqual(stillFocused, field),
          !IsSecureEventInputEnabled() else { return focus }

    // Prefer native text replacement. Never inspect the selected text, read the
    // clipboard, press Return, or fall back to replacing the entire field value.
    if direct {
        guard AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success
            else { return focus }
    } else {
        guard CGPreflightPostEventAccess() else { return permission }
        // Keep each synthetic Unicode event short and never split a surrogate pair.
        var chunks = [[UniChar]()]
        for scalar in text.unicodeScalars {
            let units = scalar.utf16
            if chunks[chunks.count - 1].count + units.count > 20 { chunks.append([]) }
            chunks[chunks.count - 1].append(contentsOf: units)
        }
        for units in chunks {
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let current = focusedInput(app), CFEqual(field, current),
                  !IsSecureEventInputEnabled(),
                  let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else { return focus }
            for event in [down, up] {
                event.flags = []
                event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                event.postToPid(pid)
            }
        }
    }
    return ["ok": true, "message": "선택한 입력칸에 문구를 보냈어요."]
}

@MainActor
func favoriteControl(_ command: String) async -> [String: Any]? {
    if command == "fav-apps" { return Favorites.list() }
    let pair = command.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
    guard pair.count == 2 else { return nil }
    let value = String(pair[1])
    switch pair[0] {
    case "fav-open", "fav-quit":
        guard let app = Favorites.catalog()[value], FavoriteApp(app.url)?.id == value else {
            return favoriteError("app_missing", "등록한 앱을 찾을 수 없어요. 맥에서 앱 목록을 확인해 주세요.")
        }
        if pair[0] == "fav-quit" { return Favorites.quit(app) }
        return await Favorites.open(app)
    case "fav-paste":
        guard let text = phraseText(value) else { return favoriteError("invalid_text", "한 줄 문구만 사용할 수 있어요.") }
        return pasteFavorite(text)
    default: return nil
    }
}
