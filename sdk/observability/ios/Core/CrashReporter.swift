import Foundation
#if canImport(KSCrashRecording)
import KSCrashRecording // Swift Package Manager
#else
import KSCrash // CocoaPods
#endif
#if canImport(UIKit)
import UIKit
#endif

/// Starts crash reporting: KSCrash (Mach, signal, NSException, C++) records the crash; the identity
/// of this process is kept in KSCrash user info, so a report found on the next launch carries the
/// identity of the process that crashed. Everything else runs on one background queue.
public enum CrashReporter {
    static let queue = DispatchQueue(label: "dev.ota.observability")
    private static var started = false
    private static var timers: [DispatchSourceTimer] = []

    /// Does nothing (and sends nothing) without OTAIngestKey. Never traps.
    public static func start(bundle: Bundle = .main) {
        let t0 = DispatchTime.now().uptimeNanoseconds
        defer {
            let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
            NSLog("OTA_OBS_START mainMs=%.2f", ms)
        }
        guard !started, let config = ObsConfig.fromInfoPlist(bundle) else { return }
        started = true
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let obsDir = support.appendingPathComponent("ota-observability")
        let base = StaticIdentity(appId: config.appId, platform: "ios",
                                  nativeVersion: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                                  nativeBuild: bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "")
        let identity = Identity(obsDir: obsDir, engineDir: support.appendingPathComponent("ota"), base: base)
        let queueStore = DiskQueue(dir: obsDir.appendingPathComponent("queue"))
        let pid = ProcessInfo.processInfo.processIdentifier
        let sessions = Sessions(dir: obsDir) { s in
            Obs.capture(Event(type: "session", timestamp: Time.iso(Time.nowMs()), level: "info", identity: identity.resolve(pid: pid), session: s))
        }
        let core = ObsCore(config: config, queue: queueStore, breadcrumbs: Breadcrumbs(), identity: identity,
                           sender: Sender(config: config, queue: queueStore), device: deviceInfo(), sessions: sessions)
        Obs.install(core)

        let ks = KSCrashConfiguration()
        ks.installPath = obsDir.appendingPathComponent("kscrash").path
        ks.monitors = [.machException, .signal, .nsException, .cppException, .system, .applicationState, .userInfo]
        do { try KSCrash.shared.install(with: ks) } catch { NSLog("OTA crash reporting did not start: %@", "\(error)") }

        #if canImport(UIKit)
        let nc = NotificationCenter.default
        var active = false
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in
            active = true
            Obs.breadcrumb(Breadcrumb(timestamp: Time.iso(Time.nowMs()), category: "app", message: "foreground"))
            queue.async { sessions.onActive() }
        }
        nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in
            active = false
            Obs.breadcrumb(Breadcrumb(timestamp: Time.iso(Time.nowMs()), category: "app", message: "background"))
            queue.async { sessions.onBackground(); core.sender.flush() }
            queue.asyncAfter(deadline: .now() + 31) { sessions.checkEnd() }
        }
        let foreground: () -> Bool = { active }
        #else
        let foreground: () -> Bool = { true }
        #endif

        queue.async {
            if let b = identity.startLaunch(pid: pid) { core.breadcrumbs.add(b) }
            updateUserInfo(identity.resolve(pid: pid))
            sessions.recoverPrevious(crashed: (KSCrash.shared.reportStore?.reportCount ?? 0) > 0)
            sendPendingReports(fallback: identity.forPid(-1))
            core.sender.flush()
        }
        timers.append(repeating(every: 30) { core.sender.flush() })
        let watchdog = HangWatchdog(post: { DispatchQueue.main.async(execute: $0) }, now: { Int64(DispatchTime.now().uptimeNanoseconds / 1_000_000) },
                                    foreground: foreground) {
            Obs.capture(Event(type: "hang", timestamp: Time.iso(Time.nowMs()), level: "error", identity: identity.resolve(pid: pid),
                              exception: ExceptionInfo(type: "Hang", value: "Main thread blocked for 2 s", mechanism: "hang", handled: false),
                              breadcrumbs: core.breadcrumbs.snapshot(), device: core.device))
        }
        timers.append(repeating(every: 0.5) { watchdog.check() })
    }

    /// Keeps the identity in KSCrash user info, so a crash report carries it.
    public static func updateUserInfo(_ id: EventIdentity) {
        guard let data = try? JSONEncoder().encode(id), let s = String(data: data, encoding: .utf8) else { return }
        KSCrash.shared.setUserInfo(s, forKey: "otaIdentity")
    }

    /// Crash reports KSCrash saved from earlier processes → our queue, then deleted.
    static func sendPendingReports(fallback: EventIdentity) {
        guard let store = KSCrash.shared.reportStore else { return }
        for id in store.reportIDs {
            let rid = id.int64Value
            if let report = store.report(for: rid), let event = KSCrashConverter.convert(report.value, fallback: fallback) {
                Obs.capture(event)
            }
            store.deleteReport(with: rid)
        }
    }

    private static func repeating(every seconds: Double, _ work: @escaping () -> Void) -> DispatchSourceTimer {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + seconds, repeating: seconds)
        t.setEventHandler(handler: work)
        t.resume()
        return t
    }

    static func deviceInfo() -> DeviceInfo {
        var sys = utsname(); uname(&sys)
        let machine = withUnsafeBytes(of: &sys.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine
        let os = ProcessInfo.processInfo.operatingSystemVersion
        #if arch(arm64)
        let arch = "arm64"
        #else
        let arch = "x86_64"
        #endif
        return DeviceInfo(model: model, osVersion: "\(os.majorVersion).\(os.minorVersion)", arch: arch)
    }
}
