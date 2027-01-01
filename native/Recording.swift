import AVFoundation
import CoreGraphics
import ScreenCaptureKit

private typealias RecordingReply = [String: Any]
private let permissionHelp = "맥의 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 MacDeck 또는 DeckControls를 허용해 주세요. macOS가 요청하면 앱을 다시 열어 주세요."
private let saveHelp = "녹화 파일을 저장했는지 확인할 수 없어요. 맥의 동영상 폴더와 남은 저장 공간을 확인해 주세요."

// One delegate per recording. Keep the stream and writer alive until the output
// has finished flushing, even if the user stops it from the macOS menu bar.
@available(macOS 15, *)
@MainActor
private final class MovieRecording: NSObject, SCStreamDelegate, SCRecordingOutputDelegate {
    private static var current: MovieRecording?
    private static var transitioning = false
    private static var lastError: String?

    private let url: URL
    private var stream: SCStream?
    private var output: SCRecordingOutput?
    private var started = false
    private var streamEnded = false
    private var fileClosed = false
    private var waitingForFile = false
    private var stoppedByUser = false
    private var failure: String?

    private init(folder: URL) {
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let name = "MacDeck \(stamp.string(from: Date())) \(UUID().uuidString.prefix(8)).mp4"
        url = folder.appendingPathComponent(name)
    }

    private static func status() -> RecordingReply {
        // This is the entire polling path. Do not enumerate windows, request
        // permission, initialize a stream or touch the Movies folder here.
        var reply: RecordingReply = [
            "ok": true, "recording": current.map { !$0.streamEnded } ?? false,
            "captureReady": CGPreflightScreenCaptureAccess()
        ]
        if let message = current?.failure ?? lastError { reply["recordingError"] = message }
        return reply
    }

    static func handle(_ command: String) async -> RecordingReply {
        if command == "rec-status" { return status() }
        guard !transitioning else {
            return ["ok": false, "recording": current.map { !$0.streamEnded } ?? false,
                    "message": "녹화 상태를 변경하고 있어요. 잠시 후 다시 눌러 주세요."]
        }
        transitioning = true
        defer { transitioning = false }
        let ok: Bool
        let message: String
        switch command {
        case "rec-access":
            // This command is only routed from the Mac's loopback dashboard.
            if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
            ok = CGPreflightScreenCaptureAccess()
            message = ok ? "화면 녹화 권한이 준비됐어요." : permissionHelp
        case "rec-start":
            if let current {
                (ok, message) = (false, current.streamEnded ? "이전 녹화 파일을 저장하고 있어요." : "MacDeck이 이미 녹화 중이에요.")
            } else if !CGPreflightScreenCaptureAccess() {
                (ok, message) = (false, permissionHelp)
            } else {
                lastError = nil
                (ok, message) = await begin()
            }
        case "rec-stop":
            if let current {
                (ok, message) = await current.finish()
            } else {
                (ok, message) = (false, lastError ?? "MacDeck에서 진행 중인 녹화가 없어요.")
            }
        default: return ["ok": false, "message": "등록되지 않은 동작이에요."]
        }
        var reply = status()
        reply["ok"] = ok
        reply["message"] = message
        return reply
    }

    private static func begin() async -> (Bool, String) {
        guard let folder = try? FileManager.default.url(for: .moviesDirectory, in: .userDomainMask,
                                                       appropriateFor: nil, create: true) else {
            return (false, saveHelp)
        }
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            return (false, CGPreflightScreenCaptureAccess() ? "맥의 화면을 확인할 수 없어요. 잠금을 해제한 뒤 다시 눌러 주세요." : permissionHelp)
        }
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }),
              display.width > 0, display.height > 0 else {
            return (false, "맥의 주 디스플레이를 찾을 수 없어요.")
        }

        // Retry without sound only on an explicit audio initialization error.
        // Never restart after a denied request or a user-initiated stop.
        for audio in [true, false] {
            guard CGPreflightScreenCaptureAccess() else { return (false, permissionHelp) }
            var take = MovieRecording(folder: folder)
            while FileManager.default.fileExists(atPath: take.url.path) { take = MovieRecording(folder: folder) }
            current = take
            do {
                try await take.capture(display, audio: audio)
            } catch {
                take.releaseResources()
                let error = error as NSError
                if audio && !take.started && !take.stoppedByUser && error.domain == SCStreamErrorDomain &&
                    error.code == SCStreamError.Code.failedToStartAudioCapture.rawValue { continue }
                if error.domain == SCStreamErrorDomain && error.code == SCStreamError.Code.userDeclined.rawValue {
                    return (false, permissionHelp)
                }
                return (false, "녹화를 시작할 수 없어요. 맥의 화면 녹화 권한과 동영상 폴더를 확인해 주세요.")
            }
            // Successful stream activation can precede the file writer starting.
            for _ in 0..<60 {
                if take.streamEnded || take.fileClosed { break }
                if take.started {
                    return (true, audio ? "맥 주 화면과 시스템 소리를 녹화하고 있어요." : "시스템 소리를 사용할 수 없어 화면만 녹화하고 있어요.")
                }
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            let reason = take.failure ?? (take.streamEnded ? "맥에서 화면 녹화를 중지했어요." : "녹화를 시작하지 못했어요.")
            _ = await take.finish()
            return (false, take.failure ?? reason)
        }
        return (false, "화면 녹화를 시작할 수 없어요.")
    }

    private func capture(_ display: SCDisplay, audio: Bool) async throws {
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let settings = SCStreamConfiguration()
        // Preserve the whole display, cap the long side and use even dimensions
        // for H.264. The recording output writes directly to disk.
        let scale = min(max(1, Double(filter.pointPixelScale)), 1920.0 / Double(max(display.width, display.height)))
        settings.width = max(2, Int(Double(display.width) * scale / 2) * 2)
        settings.height = max(2, Int(Double(display.height) * scale / 2) * 2)
        settings.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        settings.queueDepth = 3
        settings.streamName = "MacDeck 화면 녹화"
        settings.showsCursor = true
        settings.capturesAudio = audio
        settings.captureMicrophone = false
        let stream = SCStream(filter: filter, configuration: settings, delegate: self)
        let destination = SCRecordingOutputConfiguration()
        destination.outputURL = url
        destination.videoCodecType = .h264
        destination.outputFileType = .mp4
        let output = SCRecordingOutput(configuration: destination, delegate: self)
        self.stream = stream
        self.output = output
        try stream.addRecordingOutput(output)
        do {
            try await stream.startCapture()
        } catch {
            // Also stop any partially initialized source before an audio retry.
            if !streamEnded { try? await stream.stopCapture() }
            throw error
        }
    }

    private func finish() async -> (Bool, String) {
        // stopCapture automatically finishes the attached SCRecordingOutput.
        // No global shortcut or system-wide search for recordings is used.
        if let stream, !streamEnded {
            do {
                try await stream.stopCapture()
                streamEnded = true
            } catch {
                let ns = error as NSError
                if ns.domain == SCStreamErrorDomain && [SCStreamError.Code.userStopped.rawValue,
                    SCStreamError.Code.systemStoppedStream.rawValue,
                    SCStreamError.Code.attemptToStopStreamState.rawValue].contains(ns.code) {
                    streamEnded = true
                } else if !streamEnded {
                    // Retain ownership so a second stop request can try again.
                    return (false, "녹화 중단을 확인할 수 없어요. 맥 메뉴 막대의 보라색 화면 공유 표시에서 중지해 주세요.")
                }
            }
        }
        for _ in 0..<100 {
            if fileClosed { break }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        guard fileClosed else {
            // A long recording may outlive the web request. The delegate can
            // still finish it. Bound retention in case the writer crashes.
            if !waitingForFile {
                waitingForFile = true
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 60_000_000_000)
                    guard let self, Self.current === self, !fileClosed else { return }
                    Self.lastError = failure ?? saveHelp
                    releaseResources()
                }
            }
            return (false, "화면 녹화를 중지했어요. 파일 저장이 끝나면 동영상 폴더를 확인해 주세요.")
        }
        let bytes = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if bytes == 0 { failure = failure ?? saveHelp }
        Self.lastError = failure
        releaseResources()
        if let failure { return (false, failure) }
        return (true, "동영상 폴더에 \(url.lastPathComponent) 파일을 저장했어요.")
    }

    private func releaseResources() {
        if Self.current === self { Self.current = nil }
        stream = nil
        output = nil
    }

    // ScreenCaptureKit can deliver these callbacks off the main thread and in
    // either order. Ignore callbacks from a previously released recording.
    private enum Signal: Sendable { case started, endedByUser, interrupted, saved, failed }

    nonisolated private func notify(_ signal: Signal) {
        Task { @MainActor [weak self] in
            guard let self, Self.current === self else { return }
            switch signal {
            case .started:
                started = true
                return
            case .endedByUser:
                streamEnded = true
                stoppedByUser = true
            case .interrupted:
                streamEnded = true
                failure = "맥에서 녹화가 중단됐어요. 동영상 폴더에서 파일을 확인해 주세요."
            case .saved:
                fileClosed = true
            case .failed:
                fileClosed = true
                failure = saveHelp
            }
            // While an explicit start/stop is in flight it handles teardown.
            // Otherwise this is a menu-bar stop, display change or writer failure.
            guard !Self.transitioning else { return }
            Self.transitioning = true
            defer { Self.transitioning = false }
            _ = await finish()
        }
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        let ns = error as NSError
        notify(ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userStopped.rawValue
               ? .endedByUser : .interrupted)
    }

    nonisolated func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) { notify(.started) }
    nonisolated func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) { notify(.saved) }
    nonisolated func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) { notify(.failed) }
}

@MainActor
func recordingControl(_ command: String) async -> [String: Any]? {
    guard ["rec-status", "rec-access", "rec-start", "rec-stop"].contains(command) else { return nil }
    if #available(macOS 15, *) { return await MovieRecording.handle(command) }
    let message = "MacDeck 직접 녹화는 macOS 15 이상에서 사용할 수 있어요. 녹화 도구를 열어 주세요."
    return ["ok": command == "rec-status", "recording": false, "captureReady": false,
            "recordingError": message, "message": message]
}
