import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreAudio
import IOKit.pwr_mgt

private typealias ControlReply = [String: Any]

private func unavailable(_ code: String, _ message: String) -> ControlReply {
    ["ok": false, "code": code, "message": message]
}

private let accessibilityHelp = "맥의 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 MacDeck을 허용한 뒤 다시 눌러 주세요."

private enum SoundOutput {
    private static let system = AudioObjectID(kAudioObjectSystemObject)
    private static let output = kAudioDevicePropertyScopeOutput

    private static func property(_ selector: AudioObjectPropertySelector,
                                 _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal)
    -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    private static func read(_ id: AudioObjectID, _ key: AudioObjectPropertyAddress) -> UInt32? {
        var address = key, value: UInt32 = 0
        var size = UInt32(MemoryLayout.size(ofValue: value))
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }

    private static func writable(_ id: AudioObjectID, _ key: AudioObjectPropertyAddress) -> Bool {
        var address = key, flag: DarwinBoolean = false
        return AudioObjectHasProperty(id, &address)
            && AudioObjectIsPropertySettable(id, &address, &flag) == noErr && flag.boolValue
    }

    private static func write(_ value: UInt32, to id: AudioObjectID, _ key: AudioObjectPropertyAddress) -> Bool {
        var address = key, target = value
        let size = UInt32(MemoryLayout.size(ofValue: target))
        return writable(id, key) && AudioObjectSetPropertyData(id, &address, 0, nil, size, &target) == noErr
    }

    private static func name(_ id: AudioDeviceID) -> String? {
        var address = property(kAudioObjectPropertyName)
        var string: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout.size(ofValue: string))
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &string) == noErr,
              let value = string?.takeRetainedValue() else { return nil }
        return value as String
    }

    private static var current: AudioDeviceID? {
        guard let id = read(system, property(kAudioHardwarePropertyDefaultOutputDevice)),
              id != kAudioObjectUnknown else { return nil }
        return id
    }

    private static func devices() -> [(id: AudioDeviceID, name: String)] {
        var address = property(kAudioHardwarePropertyDevices)
        var bytes: UInt32 = 0
        let stride = MemoryLayout<AudioDeviceID>.stride
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &bytes) == noErr,
              bytes > 0, Int(bytes) % stride == 0 else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(bytes) / stride)
        guard ids.withUnsafeMutableBytes({ buffer in
            AudioObjectGetPropertyData(system, &address, 0, nil, &bytes, buffer.baseAddress!)
        }) == noErr else { return [] }

        return ids.prefix(Int(bytes) / stride).compactMap { id in
            guard id != kAudioObjectUnknown,
                  read(id, property(kAudioDevicePropertyDeviceIsAlive)) == 1,
                  read(id, property(kAudioDevicePropertyDeviceCanBeDefaultDevice, output)) == 1,
                  let transport = read(id, property(kAudioDevicePropertyTransportType)),
                  transport != kAudioDeviceTransportTypeVirtual, transport != kAudioDeviceTransportTypeAggregate,
                  let label = name(id), !label.isEmpty else { return nil }
            var streams = property(kAudioDevicePropertyStreams, output)
            var length: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &length) == noErr,
                  length >= MemoryLayout<AudioStreamID>.stride else { return nil }
            return (id, label)
        }
    }

    // Hardware mute preserves the user's volume and left/right balance. Do not
    // emulate it by setting volume to zero on devices with no writable mute.
    private static func muteState(_ id: AudioDeviceID) -> Bool? {
        let key = property(kAudioDevicePropertyMute, output)
        guard writable(id, key), let state = read(id, key) else { return nil }
        return state != 0
    }

    static func status() -> ControlReply {
        let active = current
        let list: [ControlReply] = devices().map { device in
            ["id": String(device.id), "name": device.name, "selected": device.id == active]
        }
        var result: ControlReply = ["ok": true, "muted": NSNull(), "outputs": list,
                                    "output": active.flatMap(name) ?? "",
                                    "accessibility": AXIsProcessTrusted() && CGPreflightPostEventAccess()]
        if let muted = active.flatMap(muteState) { result["muted"] = muted }
        return result
    }

    static func toggleMute() async -> ControlReply {
        guard let id = current, let before = muteState(id) else {
            return unavailable("fixed_mute", "현재 출력 기기에서는 맥 음소거를 조절할 수 없어요.")
        }
        if current == id && write(before ? 0 : 1, to: id, property(kAudioDevicePropertyMute, output)) {
            for _ in 0..<6 {
                if current == id && muteState(id) == !before {
                    return ["ok": true, "muted": !before, "message": before ? "음소거를 해제했어요." : "맥 소리를 껐어요."]
                }
                try? await Task.sleep(nanoseconds: 40_000_000)
            }
        }
        return unavailable("mute_failed", "음소거 상태를 확인할 수 없어요. 출력 기기를 확인해 주세요.")
    }

    static func select(_ id: AudioDeviceID) async -> ControlReply {
        // IDs can become stale when a headset is disconnected. Never use an ID
        // supplied by a client without checking the live output list again.
        guard let device = devices().first(where: { $0.id == id }) else {
            return unavailable("output_missing", "이 출력 기기를 찾을 수 없어요. 맥과의 연결을 확인해 주세요.")
        }
        if current == id || write(id, to: system, property(kAudioHardwarePropertyDefaultOutputDevice)) {
            for _ in 0..<12 {
                if current == id {
                    return ["ok": true, "output": device.name, "message": "현재 출력 기기는 \(device.name)입니다."]
                }
                try? await Task.sleep(nanoseconds: 80_000_000)
            }
        }
        return unavailable("output_failed", "출력 기기 전환을 확인할 수 없어요. 맥의 사운드 설정을 확인해 주세요.")
    }
}

private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

private func frameOfWindow(_ window: AXUIElement) -> CGRect? {
    guard let p = attribute(window, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
          let s = attribute(window, kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var position = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &position),
          AXValueGetValue(s as! AXValue, .cgSize, &size),
          position.x.isFinite, position.y.isFinite, size.width > 0, size.height > 0 else { return nil }
    return CGRect(origin: position, size: size)
}

@MainActor
private func alignWindow(right: Bool) async -> ControlReply {
    guard AXIsProcessTrusted() else { return unavailable("accessibility", accessibilityHelp) }
    let noWindow = unavailable("no_window", "맥에서 정렬할 앱의 창을 먼저 선택해 주세요.")
    let fixedWindow = unavailable("fixed_window", "이 창의 크기나 위치를 바꿀 수 없어요. 전체 화면을 해제하거나 다른 창을 선택해 주세요.")
    guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier > 0 else { return noWindow }
    let application = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(application, 0.6)
    guard let item = attribute(application, kAXFocusedWindowAttribute),
          CFGetTypeID(item) == AXUIElementGetTypeID() else { return noWindow }
    let window = item as! AXUIElement
    AXUIElementSetMessagingTimeout(window, 0.6)
    guard attribute(window, kAXRoleAttribute) as? String == kAXWindowRole,
          attribute(window, "AXFullScreen") as? Bool != true,
          attribute(window, kAXMinimizedAttribute) as? Bool != true else { return fixedWindow }
    for key in [kAXPositionAttribute, kAXSizeAttribute] {
        var writable: DarwinBoolean = false
        guard AXUIElementIsAttributeSettable(window, key as CFString, &writable) == .success,
              writable.boolValue else { return fixedWindow }
    }
    let screens = NSScreen.screens
    guard let primary = screens.first, let original = frameOfWindow(window) else { return noWindow }
    // AX's Y axis starts at the top of the primary screen. NSScreen uses its
    // bottom edge. Select the display containing most of the focused window.
    func convert(_ box: CGRect) -> CGRect {
        CGRect(x: box.minX, y: primary.frame.maxY - box.maxY, width: box.width, height: box.height)
    }
    func overlap(_ screen: NSScreen) -> CGFloat {
        let area = convert(screen.frame).intersection(original)
        return area.isNull ? 0 : area.width * area.height
    }
    guard let display = screens.max(by: { overlap($0) < overlap($1) }) else { return noWindow }
    let visible = convert(display.visibleFrame)
    let middle = floor(visible.width / 2)
    var point = CGPoint(x: visible.minX + (right ? middle : 0), y: visible.minY)
    var size = CGSize(width: right ? visible.width - middle : middle, height: visible.height)
    guard let position = AXValueCreate(.cgPoint, &point), let dimensions = AXValueCreate(.cgSize, &size),
          NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else { return noWindow }
    // Shrink before moving to avoid macOS clamping a wide window on the right.
    guard AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, dimensions) == .success,
          AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, position) == .success else {
        return fixedWindow
    }
    _ = AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, dimensions)
    for _ in 0..<4 {
        if let frame = frameOfWindow(window), abs(frame.minX - point.x) <= 3, abs(frame.minY - point.y) <= 3,
           abs(frame.width - size.width) <= 3, abs(frame.height - size.height) <= 3 {
            return ["ok": true, "message": right ? "창을 오른쪽에 정렬했어요." : "창을 왼쪽에 정렬했어요."]
        }
        try? await Task.sleep(nanoseconds: 70_000_000)
    }
    return unavailable("window_size", "앱의 창 크기 제한 등으로 정확히 절반 크기로 정렬되지 않았어요.")
}

private func shortcut(_ key: Int, _ flags: CGEventFlags, _ message: String) -> ControlReply {
    guard CGPreflightPostEventAccess() else { return unavailable("accessibility", accessibilityHelp) }
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: false) else {
        return unavailable("shortcut_failed", "맥에 단축키를 보낼 수 없어요.")
    }
    for event in [down, up] {
        event.flags = flags
        event.post(tap: .cghidEventTap)
    }
    return ["ok": true, "message": message]
}

private func sleepMac() -> ControlReply {
    let failure = unavailable("sleep_failed", "맥을 잠자기 상태로 전환할 수 없어요. 로그인한 맥에서 다시 시도해 주세요.")
    let root = IOPMFindPowerManagement(kIOMainPortDefault)
    guard root != 0 else { return failure }
    defer { IOServiceClose(root) }
    guard IOPMSleepSystem(root) == kIOReturnSuccess else { return failure }
    return ["ok": true, "message": "맥에 잠자기를 요청했어요."]
}

@MainActor
func systemControl(_ command: String) async -> [String: Any]? {
    switch command {
    case "sys-status": return SoundOutput.status()
    case "sys-mute": return await SoundOutput.toggleMute()
    case "sys-left", "sys-right": return await alignWindow(right: command == "sys-right")
    case "sys-screenshot":
        return shortcut(kVK_ANSI_3, [.maskCommand, .maskShift], "맥에 전체 화면 캡처 단축키를 보냈어요.")
    case "sys-record":
        return shortcut(kVK_ANSI_5, [.maskCommand, .maskShift], "맥에서 녹화 범위를 선택하고 ‘기록’을 눌러 주세요.")
    case "sys-stop-record":
        return shortcut(kVK_Escape, [.maskControl, .maskCommand], "맥에 화면 녹화 중단 단축키를 보냈어요.")
    case "sys-lock":
        return shortcut(kVK_ANSI_Q, [.maskControl, .maskCommand], "맥에 화면 잠금을 요청했어요.")
    case "sys-sleep": return sleepMac()
    default:
        let prefix = "sys-output:"
        guard command.hasPrefix(prefix), let id = UInt32(command.dropFirst(prefix.count)),
              id != 0, command == prefix + String(id) else { return nil }
        return await SoundOutput.select(id)
    }
}
