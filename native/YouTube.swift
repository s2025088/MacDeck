import AppKit
import Carbon.HIToolbox
import CoreGraphics

private enum YouTubeProblem: String, Error {
    case automation, javascript, noVideo, busy, playBlocked, noSafari
    case noNext, noCaption, noSeek, noSpeed, needA, invalidB, noLoop, focus, fullscreen, keyboard

    var detail: (String, String) {
        switch self {
        case .automation:
            return ("yt_automation", "맥에서 Safari 제어를 허용해 주세요. 시스템 설정 → 개인정보 보호 및 보안 → 자동화 → MacDeck에서 Safari를 켜세요.")
        case .javascript:
            return ("yt_javascript", "Safari 설정 → 개발자에서 ‘Apple 이벤트에서 JavaScript 허용’을 켜 주세요.")
        case .noVideo:
            return ("yt_no_video", "맥의 Safari에서 유튜브 영상을 먼저 열어 주세요.")
        case .busy:
            return ("yt_busy", "Safari가 응답하지 않아요. 잠시 후 다시 시도해 주세요.")
        case .playBlocked:
            return ("yt_play_blocked", "맥의 Safari에서 영상을 한 번 직접 재생해 주세요.")
        case .noNext:
            return ("yt_no_next", "이 영상에는 다음 영상 버튼이 없어요.")
        case .noCaption:
            return ("yt_caption", "이 영상에서는 자막을 전환할 수 없어요.")
        case .noSeek:
            return ("yt_seek", "이 영상에서는 재생 위치를 옮길 수 없어요.")
        case .noSpeed:
            return ("yt_speed", "이 영상에서는 재생 속도를 바꿀 수 없어요.")
        case .needA:
            return ("yt_need_a", "반복할 구간의 시작점 A를 먼저 지정해 주세요.")
        case .invalidB:
            return ("yt_invalid_b", "끝점 B는 시작점 A보다 0.25초 이상 뒤에 지정해 주세요.")
        case .noLoop:
            return ("yt_loop", "길이가 정해진 영상에서 반복할 구간을 지정해 주세요.")
        case .focus:
            return ("yt_focus", "맥에서 Safari의 유튜브 영상을 한 번 클릭한 뒤 다시 눌러 주세요.")
        case .fullscreen:
            return ("yt_fullscreen", "전체 화면 전환을 확인할 수 없어요. 맥에서 영상의 전체 화면 버튼을 눌러 주세요.")
        case .keyboard:
            return ("yt_keyboard", "Safari가 전체 화면 전환을 막았어요. 맥의 개인정보 보호 및 보안 → 손쉬운 사용에서 MacDeck을 허용하면 F 키로 전환을 시도할 수 있어요.")
        case .noSafari:
            return ("yt_no_safari", "맥에서 Safari를 열고 다시 시도해 주세요.")
        }
    }
}

private struct Video: Decodable {
    let id, title, artist: String
    let playing, visible, captions, captionAvailable, fullscreen: Bool
    let loopA, loopB: Double?
    let position, duration, rate, opened: Double

    func score(recent: String?) -> Int {
        (playing ? 4 : 0) + (id == recent ? 2 : 0) + (visible ? 1 : 0)
    }

    var track: [String: String] {
        let valid = id.utf8.count == 11 && id.range(of: #"^[A-Za-z0-9_-]{11}$"#, options: .regularExpression) != nil
        return ["title": String(title.prefix(300)), "artist": String(artist.prefix(200)),
                "artwork": valid ? "https://i.ytimg.com/vi/\(id)/hqdefault.jpg" : ""]
    }
}

private func isYouTube(_ raw: String) -> Bool {
    guard let url = URLComponents(string: raw),
          url.scheme == "https", url.user == nil, url.password == nil,
          url.port == nil || url.port == 443 else { return false }
    return url.host == "www.youtube.com" || url.host == "youtube.com"
}

// No URL, metadata or command input is inserted into the script. Recheck the
// origin inside Safari as a tab could have navigated since the URL query.
private enum VideoOperation: String {
    case read = "yt-status", pause = "yt-pause", toggle = "yt-toggle", access = "yt-access"
    case back = "yt-back", forward = "yt-forward", next = "yt-next"
    case caption = "yt-caption", fullscreen = "yt-fullscreen"
    case half = "yt-speed:0.5", threeQuarters = "yt-speed:0.75", normal = "yt-speed:1"
    case oneAndHalf = "yt-speed:1.5", double = "yt-speed:2"
    case loopA = "yt-loop-a", loopB = "yt-loop-b", loopOff = "yt-loop-off", cleanup = "yt-cleanup"
    case focusPlayer // internal check only, never accepted by the command dispatcher

    var script: String { #"""
    (() => {
      if (location.origin !== "https://www.youtube.com" && location.origin !== "https://youtube.com") return "null";
      const mode = "\#(rawValue)";
      const slot = Symbol.for("local.macdeck.videoLoop");
      function clearLoop() {
        const old = document[slot];
        if (!old) return;
        old.controller.abort();
        clearTimeout(old.timer);
        delete document[slot];
      }
      if (mode === "yt-cleanup") { clearLoop(); return "null"; }

      // Do not target feed hover previews, off-screen Shorts or advertisements.
      const videos = [...document.querySelectorAll("video")].filter(v =>
        !v.closest("ytd-video-preview, ytd-moving-thumbnail-renderer, #video-preview, ytd-reel-video-renderer:not([is-active])"));
      const playing = v => !v.paused && !v.ended;
      const v = videos.find(playing) ||
        videos.find(item => item.closest("ytd-reel-video-renderer[is-active], #movie_player")) ||
        videos.find(item => item.classList.contains("html5-main-video"));
      const player = v?.closest(".html5-video-player");
      const ad = () => player?.matches(".ad-showing, .ad-interrupting");
      const data = () => player?.getVideoData?.() || {};
      function videoID() {
        const pathID = location.pathname.match(/^\/(shorts|live|embed)\/([a-zA-Z0-9_-]{11})(?:\/|$)/)?.[2];
        const watchID = location.pathname === "/watch" && new URLSearchParams(location.search).get("v");
        return [data().video_id, watchID, pathID].find(x => typeof x === "string" && /^[a-zA-Z0-9_-]{11}$/.test(x));
      }
      const id = v && !ad() && videoID();
      if (!id) { clearLoop(); return "null"; }
      if (document[slot] && (document[slot].video !== v || document[slot].id !== id)) clearLoop();

      // All repeat state lives with the video. Each marker update disposes the
      // previous listeners and one-shot timer. No server polling is needed.
      function markStart() {
        clearLoop();
        const controller = new AbortController();
        const state = { video: v, id, a: v.currentTime, b: null, controller, sync };
        document[slot] = state;
        function detach() { if (document[slot] === state) clearLoop(); }
        function sync() {
          clearTimeout(state.timer);
          if (document[slot] !== state) return;
          if (!v.isConnected || ad() || videoID() !== id) { detach(); return; }
          if (state.b === null || v.seeking || v.paused || v.playbackRate <= 0) return;
          const left = (state.b - v.currentTime) / v.playbackRate;
          if (left <= 0.012) {
            v.currentTime = state.a;
          } else {
            // timeupdate also fires if the background tab's timer is throttled.
            state.timer = setTimeout(sync, Math.max(20, Math.ceil(left * 1000)));
          }
        }
        const options = {signal: controller.signal};
        for (const event of ["timeupdate", "playing", "pause", "seeked", "seeking", "ratechange"])
          v.addEventListener(event, sync, options);
        // The final frame can reach "ended" before a background timer fires.
        v.addEventListener("ended", () => {
          if (state.b === null || !v.ended || videoID() !== id || ad() || !v.isConnected) return;
          v.currentTime = state.a;
          v.play().catch(() => {});
        }, options);
        for (const event of ["emptied", "loadstart"]) v.addEventListener(event, detach, options);
        for (const event of ["pagehide", "popstate", "yt-navigate-start"])
          window.addEventListener(event, detach, { ...options, capture: true });
        document.addEventListener("yt-page-data-updated", sync, options);
      }

      const control = selector => player?.querySelector(selector);
      const usable = button => !!button && !button.disabled && !button.hidden &&
        button.getAttribute("aria-disabled") !== "true" && button.style.display !== "none";
      const captions = () => control(".ytp-subtitles-button");
      function fullscreen() {
        const element = document.fullscreenElement || document.webkitFullscreenElement;
        return !!(v.webkitDisplayingFullscreen || v.webkitPresentationMode === "fullscreen" ||
          (element && (element === v || element.contains(v))));
      }
      const speeds = {"yt-speed:0.5":0.5, "yt-speed:0.75":0.75, "yt-speed:1":1, "yt-speed:1.5":1.5, "yt-speed:2":2};
      if (mode === "yt-pause") videos.filter(playing).forEach(item => item.pause());
      if (mode === "yt-toggle") {
        if (playing(v)) v.pause();
        else {
          try { v.play().catch(() => {}); } catch { return "playBlocked"; }
          if (v.paused) return "playBlocked";
        }
      } else if (mode === "yt-back" || mode === "yt-forward") {
        let start = 0, end = v.duration;
        if (!Number.isFinite(end)) {
          const n = v.seekable.length - 1;
          if (n < 0) return "noSeek";
          start = v.seekable.start(n);
          end = v.seekable.end(n);
        }
        if (!(end > start)) return "noSeek";
        try { v.currentTime = Math.max(start, Math.min(end, v.currentTime + (mode === "yt-back" ? -10 : 10))); }
        catch { return "noSeek"; }
      } else if (mode === "yt-next") {
        const next = control(".ytp-next-button");
        if (!usable(next)) return "noNext";
        clearLoop();
        next.click();
      } else if (mode === "yt-caption") {
        if (!usable(captions())) return "noCaption";
        captions().click();
      } else if (mode === "yt-fullscreen") {
        if (document.hidden || !document.hasFocus()) return "focus";
        const button = control(".ytp-fullscreen-button");
        if (usable(button)) button.click();
        else if (fullscreen()) {
          if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
          else if (v.webkitDisplayingFullscreen) v.webkitExitFullscreen?.();
          else document.webkitExitFullscreen?.();
        } else (player || v).requestFullscreen?.().catch(() => {});
      } else if (mode === "focusPlayer") {
        const active = document.activeElement;
        if (document.hidden || !document.hasFocus() || !player || active?.isContentEditable ||
            active?.closest("input, textarea, select, [contenteditable=true], [role=textbox]") ||
            [...document.querySelectorAll("dialog[open], [aria-modal=true]")].some(d => d.getClientRects().length)) return "focus";
        player.focus({ preventScroll: true });
        if (!document.hasFocus() || document.activeElement !== player || player.isContentEditable) return "focus";
      } else if (speeds[mode]) {
        try { v.playbackRate = speeds[mode]; } catch { return "noSpeed"; }
        if (v.playbackRate !== speeds[mode]) return "noSpeed";
      } else if (mode === "yt-loop-off") {
        clearLoop();
      } else if (mode === "yt-loop-a" || mode === "yt-loop-b") {
        if (!Number.isFinite(v.duration) || v.duration <= 0 || !Number.isFinite(v.currentTime)) return "noLoop";
        if (mode === "yt-loop-a") {
          if (v.duration - v.currentTime < 0.25) return "noLoop";
          markStart();
        } else {
          const state = document[slot];
          if (!state) return "needA";
          if (v.currentTime - state.a < 0.25) return "invalidB";
          state.b = v.currentTime;
          v.currentTime = state.a;
          state.sync();
        }
      }
      const meta = navigator.mediaSession?.metadata;
      const clean = value => String(value || "").trim().slice(0, 300);
      return JSON.stringify({
        id, playing: playing(v), visible: !document.hidden, opened: performance.timeOrigin || 0,
        title: clean(data().title || meta?.title || document.querySelector("ytd-watch-metadata h1")?.textContent ||
                     document.title.replace(/\s*- YouTube$/, "")),
        artist: clean(data().author || meta?.artist || document.querySelector("ytd-watch-metadata #channel-name a")?.textContent),
        position: Number.isFinite(v.currentTime) ? v.currentTime : 0,
        duration: Number.isFinite(v.duration) ? v.duration : 0,
        rate: v.playbackRate || 1, fullscreen: fullscreen(),
        captions: captions()?.getAttribute("aria-pressed") === "true", captionAvailable: usable(captions()),
        loopA: document[slot]?.a ?? null, loopB: document[slot]?.b ?? null
      });
    })()
    """# }
}

private typealias AE = NSAppleEventDescriptor
private func code(_ text: String) -> OSType {
    text.utf8.reduce(0) { ($0 << 8) | OSType($1) }
}

// Safari.sdef defines bTab, pURL and the sfri/dojs event with dcnm target.
// Address an existing PID only. No polling or player action can launch Safari
// or ask for Automation permission.
private struct SafariEvents {
    let pid: pid_t
    let deadline: TimeInterval

    private func spec(_ kind: OSType, key: AE, inside container: AE = .null()) throws -> AE {
        let record = AE.record()
        let form = kind == typeProperty ? formPropertyID : formAbsolutePosition
        record.setDescriptor(AE(typeCode: kind), forKeyword: AEKeyword(keyAEDesiredClass))
        record.setDescriptor(AE(enumCode: OSType(form)), forKeyword: AEKeyword(keyAEKeyForm))
        record.setDescriptor(key, forKeyword: AEKeyword(keyAEKeyData))
        record.setDescriptor(container, forKeyword: AEKeyword(keyAEContainer))
        guard let object = record.coerce(toDescriptorType: typeObjectSpecifier) else { throw YouTubeProblem.busy }
        return object
    }

    private func send(_ object: AE, in tab: AE? = nil, value: AE? = nil) throws -> AE? {
        let event = AE(eventClass: tab == nil ? kAECoreSuite : code("sfri"),
                       eventID: tab == nil ? (value == nil ? kAEGetData : kAESetData) : code("dojs"),
                       targetDescriptor: AE(processIdentifier: pid),
                       returnID: AEReturnID(kAutoGenerateReturnID),
                       transactionID: AETransactionID(kAnyTransactionID))
        event.setParam(object, forKeyword: keyDirectObject)
        if let tab { event.setParam(tab, forKeyword: code("dcnm")) }
        if let value { event.setParam(value, forKeyword: keyAEData) }
        let quiet = AE.SendOptions(rawValue: UInt(kAEDoNotPromptForUserConsent))
        let budget = deadline - ProcessInfo.processInfo.systemUptime
        guard budget > 0.05 else { throw YouTubeProblem.busy }
        do {
            let reply = try event.sendEvent(options: [.waitForReply, .neverInteract, quiet], timeout: min(0.8, budget))
            if let number = reply.paramDescriptor(forKeyword: keyErrorNumber)?.int32Value, number != 0 {
                throw NSError(domain: NSOSStatusErrorDomain, code: Int(number))
            }
            return reply.paramDescriptor(forKeyword: keyDirectObject)
        } catch let error as NSError {
            switch error.code {
            case Int(errAEEventNotPermitted), Int(errAEEventWouldRequireUserConsent):
                // If getting URLs already succeeded, Safari itself may deny dojs.
                throw tab == nil ? YouTubeProblem.automation : YouTubeProblem.javascript
            case Int(errAENoSuchObject): return nil
            case Int(errAETimeout), Int(procNotFound): throw YouTubeProblem.busy
            default: throw tab == nil ? YouTubeProblem.busy : YouTubeProblem.javascript
            }
        }
    }

    func tabs() throws -> [AE] {
        var ordinal = OSType(kAEAll)
        guard let all = AE(descriptorType: typeAbsoluteOrdinal, bytes: &ordinal, length: 4) else { throw YouTubeProblem.busy }
        let windows = try send(spec(code("cwin"), key: all))
        var matches: [AE] = []
        for w in 0..<(windows?.numberOfItems ?? 0) {
            guard let window = windows?.atIndex(w + 1) else { continue }
            let tabs = try spec(code("bTab"), key: all, inside: window)
            // Compare locally, never log, retain or return Safari's URL list.
            let urls = try send(spec(typeProperty, key: AE(typeCode: code("pURL")), inside: tabs))
            for t in 0..<(urls?.numberOfItems ?? 0) {
                guard let raw = urls?.atIndex(t + 1)?.stringValue, isYouTube(raw) else { continue }
                matches.append(try spec(code("bTab"), key: AE(int32: Int32(t + 1)), inside: window))
            }
        }
        return matches
    }

    func video(_ op: VideoOperation, in tab: AE) throws -> Video? {
        guard let response = try send(AE(string: op.script), in: tab) else { return nil }
        guard let text = response.stringValue else { throw YouTubeProblem.javascript }
        if text == "null" { return nil }
        if let problem = YouTubeProblem(rawValue: text) { throw problem }
        guard text.utf8.count < 8192,
              let video = try? JSONDecoder().decode(Video.self, from: Data(text.utf8)) else { throw YouTubeProblem.busy }
        return video
    }

    // Called for full screen only. Select the previously identified tab rather
    // than sending a keyboard shortcut to whichever window happened to be active.
    func select(_ tab: AE) throws {
        guard let window = tab.forKeyword(AEKeyword(keyAEContainer)),
              let app = NSRunningApplication(processIdentifier: pid),
              app.bundleIdentifier == "com.apple.Safari" else { throw YouTubeProblem.focus }
        func property(_ name: String) throws -> AE {
            try spec(typeProperty, key: AE(typeCode: code(name)), inside: window)
        }
        if try send(property("pmnd"))?.booleanValue == true {
            _ = try send(property("pmnd"), value: AE(boolean: false))
        }
        if try send(property("pidx"))?.int32Value != 1 {
            _ = try send(property("pidx"), value: AE(int32: 1))
        }
        let visible = try spec(typeProperty, key: AE(typeCode: code("pvis")), inside: tab)
        if try send(visible)?.booleanValue != true {
            _ = try send(property("cTab"), value: tab)
        }
        if !app.isActive { _ = app.activate(options: [.activateIgnoringOtherApps]) }
    }

    var frontmost: Bool {
        let app = NSWorkspace.shared.frontmostApplication
        return app?.processIdentifier == pid && app?.bundleIdentifier == "com.apple.Safari"
    }

    func checkedVideo(_ op: VideoOperation, tab: AE, original: Video) throws -> Video {
        guard let current = try video(op, in: tab), current.id == original.id,
              current.opened == original.opened else { throw YouTubeProblem.noVideo }
        return current
    }

    func changeFullscreen(_ tab: AE, original: Video) async throws -> Video {
        try select(tab)
        for _ in 0..<8 where !frontmost { try await Task.sleep(nanoseconds: 60_000_000) }
        guard frontmost else { throw YouTubeProblem.focus }
        let selected = try checkedVideo(.read, tab: tab, original: original)
        guard selected.visible else { throw YouTubeProblem.focus }
        if selected.fullscreen != original.fullscreen { return selected }
        let clicked = try checkedVideo(.fullscreen, tab: tab, original: original)
        if clicked.fullscreen != original.fullscreen { return clicked }

        // A click sent through Apple Events may lack transient user activation.
        // Check the DOM after the transition before considering one fixed F key.
        func waitForChange() async throws -> Video? {
            for ms in [80, 140, 200, 300] {
                try await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
                if let current = try? checkedVideo(.read, tab: tab, original: original),
                   current.fullscreen != original.fullscreen { return current }
            }
            return nil
        }
        if let changed = try await waitForChange() { return changed }
        guard CGPreflightPostEventAccess() else { throw YouTubeProblem.keyboard }
        guard frontmost,
              let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_F), keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_F), keyDown: false)
        else { throw YouTubeProblem.focus }
        let focused = try checkedVideo(.focusPlayer, tab: tab, original: original)
        if focused.fullscreen != original.fullscreen { return focused }
        guard focused.visible, frontmost,
              CGEventSource.flagsState(.combinedSessionState)
                .intersection([.maskShift, .maskControl, .maskAlternate, .maskCommand]).isEmpty
        else { throw YouTubeProblem.focus }
        for key in [down, up] {
            key.flags = []
            key.postToPid(pid)
        }
        guard let changed = try await waitForChange() else { throw YouTubeProblem.fullscreen }
        return changed
    }
}

// Serialize Safari work away from the main actor so a slow tab never blocks
// Spotify. Only remember the previous YouTube video ID, not the browsing list.
private actor YouTubePlayer {
    static let shared = YouTubePlayer()
    private var recent: String?

    func run(_ operation: VideoOperation, pid: pid_t) async throws -> (Video?, Bool) {
        let deadline = ProcessInfo.processInfo.systemUptime + (operation == .fullscreen ? 6 : 3)
        let browser = SafariEvents(pid: pid, deadline: deadline)
        let tabs = try browser.tabs()
        let scan: VideoOperation = operation == .pause || operation == .cleanup ? operation : .read
        var best: (AE, Video)?
        var failed = false
        for tab in tabs {
            do {
                guard let video = try browser.video(scan, in: tab) else { continue }
                if let previous = best?.1 {
                    let score = video.score(recent: recent), before = previous.score(recent: recent)
                    if score < before || (score == before && video.opened <= previous.opened) { continue }
                }
                best = (tab, video)
            } catch YouTubeProblem.busy {
                failed = true
            }
        }
        if failed && (scan != .read || best == nil) { throw YouTubeProblem.busy }
        var video = best?.1
        if operation != scan && operation != .access {
            guard let (tab, original) = best else { throw YouTubeProblem.noVideo }
            if operation == .fullscreen {
                video = try await browser.changeFullscreen(tab, original: original)
            } else {
                guard let changed = try browser.video(operation, in: tab) else { throw YouTubeProblem.noVideo }
                video = changed
                if operation == .caption && changed.captions == original.captions {
                    for _ in 0..<4 where video?.captions == original.captions {
                        try await Task.sleep(nanoseconds: 120_000_000)
                        video = try browser.checkedVideo(.read, tab: tab, original: original)
                    }
                    if video?.captions == original.captions { throw YouTubeProblem.noCaption }
                }
            }
        }
        if video == nil { recent = nil }
        if let video, video.playing || operation != scan { recent = video.id }
        return (video, !tabs.isEmpty)
    }
}

@MainActor
func youtubeAction(_ command: String) async -> [String: Any] {
    var result: [String: Any] = [
        "ok": true, "playing": false, "track": NSNull(), "position": 0, "duration": 0, "rate": 1,
        "captions": false, "captionAvailable": false, "fullscreen": false, "loopA": NSNull(), "loopB": NSNull()
    ]
    do {
        guard command.hasPrefix("yt-"), let operation = VideoOperation(rawValue: command) else { throw YouTubeProblem.noVideo }
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Safari")
            .first(where: { !$0.isTerminated && $0.isFinishedLaunching && $0.processIdentifier > 0 }) else {
            if [.read, .pause, .cleanup].contains(operation) { return result }
            throw YouTubeProblem.noSafari
        }
        let pid = app.processIdentifier
        if operation == .access {
            let permission = await Task.detached {
                let target = AE(processIdentifier: pid)
                return AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, true)
            }.value
            guard permission == noErr else { throw YouTubeProblem.automation }
        }
        let (video, hasTab) = try await YouTubePlayer.shared.run(operation, pid: pid)
        if let video {
            result["track"] = video.track
            result["playing"] = video.playing
            result["position"] = video.position
            result["duration"] = video.duration
            result["rate"] = video.rate
            result["captions"] = video.captions
            result["captionAvailable"] = video.captionAvailable
            result["fullscreen"] = video.fullscreen
            if let a = video.loopA { result["loopA"] = a }
            if let b = video.loopB { result["loopB"] = b }
        }
        switch operation {
        case .access:
            result["message"] = hasTab ? "Safari 유튜브 제어가 준비됐어요." : "Safari 제어가 허용됐어요. 유튜브 영상을 열고 다시 확인해 주세요."
        case .next: result["message"] = "다음 영상 재생을 요청했어요."
        case .loopA: result["message"] = "시작점 A를 지정했어요. 끝낼 위치에서 B를 눌러 주세요."
        case .loopB: result["message"] = "A부터 B까지 반복해요."
        case .loopOff: result["message"] = "구간 반복을 해제했어요."
        default: break
        }
    } catch {
        let (code, message) = ((error as? YouTubeProblem) ?? .busy).detail
        result["ok"] = false
        result["code"] = code
        result["message"] = message
    }
    return result
}
