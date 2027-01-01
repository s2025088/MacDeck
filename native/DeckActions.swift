import AppKit
import AudioToolbox
import Carbon.HIToolbox
import CoreGraphics

private let safari = "com.apple.Safari"
private let spotify = "com.spotify.client"
private typealias ResultJSON = [String: Any]
private typealias Descriptor = NSAppleEventDescriptor

private func failure(_ code: String, _ message: String) -> ResultJSON {
    ["ok": false, "code": code, "message": message]
}

private func running(_ bundleID: String) -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        .filter { !$0.isTerminated && $0.processIdentifier > 0 }
}

private func applicationURL(_ bundleID: String) -> URL? {
    if bundleID == spotify {
        // A fresh install may not yet be indexed, or the installer's mounted
        // copy might still be registered. Prefer an installed application.
        for domain in [FileManager.SearchPathDomainMask.localDomainMask, .userDomainMask] {
            if let directory = FileManager.default.urls(for: .applicationDirectory, in: domain).first {
                let url = directory.appendingPathComponent("Spotify.app")
                if Bundle(url: url)?.bundleIdentifier == spotify { return url }
            }
        }
    }
    return NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID)
}

private func automationError(_ code: Int) -> ResultJSON {
    if code == errAEEventWouldRequireUserConsent {
        return failure("automation", "스포티파이 버튼을 누르고 맥에서 제어를 허용해 주세요.")
    }
    if code == errAEEventNotPermitted {
        return failure("automation", "맥의 개인정보 보호 및 보안 → 자동화에서 Spotify 제어를 허용해 주세요.")
    }
    return failure("spotify_busy", "Spotify가 응답하지 않아요. 잠시 후 다시 시도해 주세요.")
}

// The permission sheet is only triggered by a deliberate Spotify action.
private func spotifyPermission(_ pid: pid_t) async -> OSStatus {
    await Task.detached {
        let target = Descriptor(processIdentifier: pid)
        return AEDeterminePermissionToAutomateTarget(
            target.aeDesc, typeWildCard, typeWildCard, true)
    }.value
}

@MainActor
private func open(_ bundleID: String, site: URL? = nil) async -> ResultJSON {
    guard let url = applicationURL(bundleID) else {
        return bundleID == spotify
            ? failure("spotify_missing", "맥에 Spotify 앱을 설치해 주세요.")
            : failure("safari_missing", "맥에서 Safari를 찾을 수 없어요.")
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    do {
        if let site {
            _ = try await NSWorkspace.shared.open([site], withApplicationAt: url,
                                                  configuration: configuration)
        } else {
            let app = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
            if bundleID == spotify {
                let permission = await spotifyPermission(app.processIdentifier)
                if permission != noErr { return automationError(Int(permission)) }
            }
        }
        return ["ok": true]
    } catch {
        return failure("open_failed", "맥에서 앱을 열 수 없어요. 맥 화면을 확인해 주세요.")
    }
}

private func volumeValue(_ text: Substring) -> Int? {
    guard let n = Int(text), (0...100).contains(n), String(n) == text else { return nil }
    return n
}

private enum SpotifyCommand {
    case toggle, pause, previous, next, shuffle, repeatMode, back, forward
    case volume(Int)
    case playlist(String, String?)

    init?(_ raw: String) {
        switch raw {
        case "sp-toggle": self = .toggle
        case "sp-pause": self = .pause
        case "sp-prev": self = .previous
        case "sp-next": self = .next
        case "sp-shuffle": self = .shuffle
        case "sp-repeat": self = .repeatMode
        case "sp-back": self = .back
        case "sp-forward": self = .forward
        default:
            let parts = raw.split(separator: ":", omittingEmptySubsequences: false)
            if parts.count == 2, parts[0] == "sp-volume", let n = volumeValue(parts[1]) {
                self = .volume(n)
                return
            }
            guard (2...3).contains(parts.count), parts[0] == "sp-playlist" else { return nil }
            for id in parts.dropFirst() {
                guard id.utf8.count == 22,
                      id.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) ||
                                           (97...122).contains($0) }) else { return nil }
            }
            self = .playlist(String(parts[1]), parts.count == 3 ? String(parts[2]) : nil)
        }
    }
}

// The four-character Apple event codes correspond to Spotify.sdef.
// Address the existing PID so polling can never launch a closed app.
private func fourCC(_ name: String) -> OSType {
    name.utf8.reduce(0) { ($0 << 8) | OSType($1) }
}

private struct Player {
    let pid: pid_t

    private func send(_ suite: UInt32, _ command: UInt32,
                      object: Descriptor? = nil,
                      parameter: (AEKeyword, Descriptor)? = nil) throws -> Descriptor? {
        let event = Descriptor(eventClass: suite, eventID: command,
                               targetDescriptor: Descriptor(processIdentifier: pid),
                               returnID: AEReturnID(kAutoGenerateReturnID),
                               transactionID: AETransactionID(kAnyTransactionID))
        if let object { event.setParam(object, forKeyword: keyDirectObject) }
        if let (key, value) = parameter { event.setParam(value, forKeyword: key) }
        let silent = NSAppleEventDescriptor.SendOptions(rawValue: UInt(kAEDoNotPromptForUserConsent))
        let reply = try event.sendEvent(options: [.waitForReply, .neverInteract, silent], timeout: 1.0)
        if let error = reply.paramDescriptor(forKeyword: keyErrorNumber)?.int32Value, error != 0 {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(error))
        }
        return reply.paramDescriptor(forKeyword: keyDirectObject)
    }

    private func property(_ code: String, of container: Descriptor = .null()) throws -> Descriptor {
        let spec = Descriptor.record()
        spec.setDescriptor(Descriptor(typeCode: typeProperty), forKeyword: AEKeyword(keyAEDesiredClass))
        spec.setDescriptor(Descriptor(enumCode: OSType(formPropertyID)), forKeyword: AEKeyword(keyAEKeyForm))
        spec.setDescriptor(Descriptor(typeCode: fourCC(code)), forKeyword: AEKeyword(keyAEKeyData))
        spec.setDescriptor(container, forKeyword: AEKeyword(keyAEContainer))
        guard let object = spec.coerce(toDescriptorType: typeObjectSpecifier) else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errAECoercionFail))
        }
        return object
    }

    private func read(_ object: Descriptor) throws -> Descriptor? {
        try send(kAECoreSuite, kAEGetData, object: object)
    }

    private func set(_ code: String, _ value: Descriptor) throws {
        _ = try send(kAECoreSuite, kAESetData, object: property(code), parameter: (keyAEData, value))
    }

    private func position() throws -> Double {
        let seconds = try read(property("pPos"))?.doubleValue ?? 0
        return seconds.isFinite ? max(0, seconds) : 0
    }

    private func duration() throws -> Double {
        // The macOS app returns milliseconds for pDur and seconds for pPos.
        let ms = try read(property("pDur", of: property("pTrk")))?.int32Value ?? 0
        return max(0, Double(ms) / 1000)
    }

    func isPlaying() throws -> Bool {
        try read(property("pPlS"))?.enumCodeValue == fourCC("kPSP")
    }

    func update(_ status: inout ResultJSON) throws {
        let state = try read(property("pPlS"))?.enumCodeValue
        status["volume"] = min(100, max(0, Int(try read(property("pVol"))?.int32Value ?? 0)))
        status["shuffle"] = try read(property("pShu"))?.booleanValue ?? false
        status["repeat"] = try read(property("pRep"))?.booleanValue ?? false
        guard state == fourCC("kPSP") || state == fourCC("kPSp") else { return }
        status["playing"] = state == fourCC("kPSP")
        let track = try property("pTrk")
        func metadata(_ field: String) throws -> String {
            try read(property(field, of: track))?.stringValue ?? ""
        }
        let title = try metadata("pnam")
        guard !title.isEmpty else { return }
        let artist = try metadata("pArt")
        let artwork = (try? metadata("aUrl")) ?? ""
        let safe = artwork.range(of: #"^https://i\.scdn\.co/image/[a-zA-Z0-9]+$"#,
                                 options: .regularExpression) != nil
        status["track"] = ["title": title, "artist": artist, "artwork": safe ? artwork : "",
                           "album": (try? metadata("pAlb")) ?? ""]
        status["duration"] = try duration()
        status["position"] = try position()
    }

    func pause() throws {
        _ = try send(fourCC("spfy"), fourCC("Paus"))
    }

    func perform(_ command: SpotifyCommand) throws -> ResultJSON {
        switch command {
        case .toggle: _ = try send(fourCC("spfy"), fourCC("PlPs"))
        case .pause: try pause()
        case .previous: _ = try send(fourCC("spfy"), fourCC("Prev"))
        case .next: _ = try send(fourCC("spfy"), fourCC("Next"))
        case .shuffle, .repeatMode:
            let key: String
            if case .shuffle = command { key = "pShu" } else { key = "pRep" }
            guard let old = try read(property(key))?.booleanValue else {
                return failure("spotify_mode", "이 곡에서는 설정을 바꿀 수 없어요.")
            }
            try set(key, Descriptor(boolean: !old))
        case .back, .forward:
            let end = try duration()
            guard end > 0 else { return failure("no_track", "Spotify에서 곡을 먼저 재생해 주세요.") }
            let seconds = try position()
            let target: Double
            if case .back = command { target = seconds - 15 } else { target = seconds + 15 }
            try set("pPos", Descriptor(double: min(end, max(0, target))))
        case .volume(let n):
            try set("pVol", Descriptor(int32: Int32(n)))
            return ["ok": true, "volume": n]
        case .playlist(let id, let track):
            let list = "spotify:playlist:" + id
            let item = track.map { "spotify:track:" + $0 } ?? list
            _ = try send(fourCC("spfy"), fourCC("PCtx"), object: Descriptor(string: item),
                         parameter: track == nil ? nil : (fourCC("cotx"), Descriptor(string: list)))
        }
        return ["ok": true]
    }
}

@MainActor
private func controlSpotify(_ command: SpotifyCommand) async -> ResultJSON {
    let app: NSRunningApplication
    if case .pause = command {
        // Mutual exclusion should never prompt, launch, or foreground an app.
        guard let current = running(spotify).first else { return ["ok": true] }
        app = current
    } else if let current = running(spotify).first {
        app = current
        let permission = await spotifyPermission(app.processIdentifier)
        if permission != noErr { return automationError(Int(permission)) }
    } else {
        let launched = await open(spotify)
        guard launched["ok"] as? Bool == true else { return launched }
        guard let current = running(spotify).first else {
            return failure("spotify_busy", "Spotify가 열리면 다시 시도해 주세요.")
        }
        app = current
    }
    do {
        return try Player(pid: app.processIdentifier).perform(command)
    } catch let error as NSError {
        if error.code == errAENoSuchObject {
            return failure("no_track", "Spotify에서 곡을 먼저 재생해 주세요.")
        }
        return automationError(error.code)
    }
}

private func status() -> ResultJSON {
    let app = running(spotify).first
    var result: ResultJSON = ["ok": true, "playing": false, "track": NSNull(),
                              "running": app != nil, "position": 0, "duration": 0,
                              "volume": 0, "shuffle": false, "repeat": false,
                              "installed": app != nil || applicationURL(spotify) != nil]
    guard let app, app.isFinishedLaunching else { return result }
    do {
        try Player(pid: app.processIdentifier).update(&result)
    } catch let error as NSError {
        if error.code != procNotFound && error.code != errAENoSuchObject {
            result.merge(automationError(error.code)) { _, new in new }
        }
    }
    return result
}

// Read the selected output each time so connecting headphones cannot change
// the volume of a previously selected device. Preserve mute and channel balance.
private func macVolume(_ target: Int? = nil) -> ResultJSON {
    let unavailable = failure("fixed_output", "현재 맥 출력 기기에서는 음량을 조절할 수 없어요.")
    var output = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var device = AudioDeviceID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout.size(ofValue: device))
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &output, 0,
                                     nil, &size, &device) == noErr,
          device != kAudioObjectUnknown else { return unavailable }
    for selector in [kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyVolumeScalar] {
        var volume = AudioObjectPropertyAddress(
            mSelector: selector, mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain)
        var writable: DarwinBoolean = false
        guard AudioObjectHasProperty(device, &volume),
              AudioObjectIsPropertySettable(device, &volume, &writable) == noErr,
              writable.boolValue else { continue }
        var scalar: Float32 = 0
        size = UInt32(MemoryLayout.size(ofValue: scalar))
        if let target {
            scalar = Float32(target) / 100
            guard AudioObjectSetPropertyData(device, &volume, 0, nil, size, &scalar) == noErr else {
                return unavailable
            }
            return ["ok": true, "volume": target]
        }
        if AudioObjectGetPropertyData(device, &volume, 0, nil, &size, &scalar) == noErr,
           scalar.isFinite {
            return ["ok": true, "volume": Int((min(1, max(0, scalar)) * 100).rounded())]
        }
    }
    return unavailable
}

private func requestAccess() -> ResultJSON {
    if CGPreflightPostEventAccess() || CGRequestPostEventAccess() {
        return ["ok": true, "accessibility": true, "message": "화면 잠금 권한이 준비됐어요."]
    }
    return ["ok": false, "code": "accessibility", "accessibility": false,
            "message": "맥의 개인정보 보호 및 보안 → 손쉬운 사용에서 MacDeck을 허용해 주세요."]
}

private func finish() -> ResultJSON {
    // A permission prompt must never leave a delayed quit or lock pending.
    guard CGPreflightPostEventAccess() else {
        _ = requestAccess()
        return failure("accessibility", "맥에서 손쉬운 사용 권한을 허용한 뒤 다시 눌러 주세요. 앱은 그대로 열려 있어요.")
    }
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_Q), keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_Q), keyDown: false) else {
        return failure("lock_failed", "화면을 잠글 수 없어 앱을 닫지 않았어요.")
    }
    let players = running(spotify)
    for app in players {
        // Quitting normally still stops local playback if automation was denied.
        try? Player(pid: app.processIdentifier).pause()
    }
    // A normal quit may be refused or delayed, including by a save dialog.
    // Never dismiss those dialogs or wait for them before requesting the lock.
    var sent = true
    for app in players + running(safari) {
        if !app.terminate() && !app.isTerminated { sent = false }
    }
    for key in [down, up] {
        key.flags = [.maskControl, .maskCommand]
        key.post(tap: .cghidEventTap)
    }
    return ["ok": true, "message": sent ? "앱 종료와 화면 잠금을 요청했어요." : "일부 앱은 열어 두고 화면 잠금을 요청했어요."]
}

@main
private struct MacDeck {
    @MainActor private static func action(_ command: String) async -> ResultJSON {
        let result: ResultJSON
        switch command {
        case "school": result = await open(safari, site: URL(string: "https://changchun.sen.ms.kr"))
        case "youtube": result = await open(safari, site: URL(string: "https://www.youtube.com/"))
        case "yt-subs": result = await open(safari, site: URL(string: "https://www.youtube.com/feed/subscriptions"))
        case "yt-later": result = await open(safari, site: URL(string: "https://www.youtube.com/playlist?list=WL"))
        case "safari": result = await open(safari)
        case "spotify": result = await open(spotify)
        case "status": result = status()
        case "sp-playing":
            // Background check after opting in: only inspect tab playback if needed.
            let player = running(spotify).first
            let playing = player.flatMap { try? Player(pid: $0.processIdentifier).isPlaying() }
            result = ["ok": true, "playing": playing == true, "safari": !running(safari).isEmpty]
        case "yt-status", "yt-toggle", "yt-pause", "yt-access", "yt-cleanup",
             "yt-back", "yt-forward", "yt-next", "yt-caption", "yt-fullscreen",
             "yt-loop-a", "yt-loop-b", "yt-loop-off",
             "yt-speed:0.5", "yt-speed:0.75", "yt-speed:1", "yt-speed:1.5", "yt-speed:2":
            result = await youtubeAction(command)
        case "mac-volume": result = macVolume()
        case "finish": result = finish()
        case "request-access": result = requestAccess()
        case "check":
            result = ["ok": true, "installed": applicationURL(spotify) != nil,
                      "accessibility": CGPreflightPostEventAccess()]
        default:
            if let control = SpotifyCommand(command) {
                result = await controlSpotify(control)
            } else if command.hasPrefix("mac-volume:"),
                      let n = volumeValue(command.dropFirst("mac-volume:".count)) {
                result = macVolume(n)
            } else {
                result = failure("unknown_action", "등록되지 않은 동작이에요.")
            }
        }
        return result
    }

    // LaunchAgent owns this app. The server is its child and communicates over
    // anonymous pipes. macOS permission requests belong to MacDeck, and polling
    // the music state does not launch a new copy of the helper every few seconds.
    @MainActor private static func serve() async throws {
        let root = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        let node = Process()
        node.executableURL = root.appendingPathComponent("runtime/node")
        node.arguments = [root.appendingPathComponent("server.mjs").path, "--bridge", "--show"]
        node.currentDirectoryURL = root
        let commands = Pipe(), replies = Pipe()
        node.standardOutput = commands
        node.standardInput = replies
        node.standardError = FileHandle.standardError
        try node.run()
        try commands.fileHandleForWriting.close()
        try replies.fileHandleForReading.close()
        for try await line in commands.fileHandleForReading.bytes.lines {
            let fields = line.split(separator: " ", maxSplits: 1)
            guard fields.count == 2, let id = Int(fields[0]) else { continue }
            let command = String(fields[1])
            Task { @MainActor in
                let result = await action(command)
                if var data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]) {
                    data.append(10)
                    try? replies.fileHandleForWriting.write(contentsOf: data)
                }
            }
        }
        node.waitUntilExit()
        exit(node.terminationStatus)
    }

    @MainActor static func main() async throws {
        let args = CommandLine.arguments
        let command = args.count == 2 ? args[1] : ""
        if command == "serve" { try await serve(); return }
        let data = try JSONSerialization.data(withJSONObject: await action(command))
        print(String(decoding: data, as: UTF8.self))
    }
}
