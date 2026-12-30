import Foundation
import os

/// The engine's entry points for the host app and the React Native bridge.
public enum OTAEngine {
    public static let healthyAfter: TimeInterval = 10
    static let log = Logger(subsystem: "dev.ota.sdk", category: "engine")

    private static let lock = NSLock()
    private static let queue = DispatchQueue(label: "dev.ota.engine", qos: .utility)
    private static var launchedId: String?
    private static let health = HealthMonitor(
        schedule: { delay, task in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task) },
        markHealthy: { OTAEngine.markHealthy() },
        after: healthyAfter)
    private static var store: StateStore?

    static var otaDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("ota", isDirectory: true)
    }

    private static let once = LaunchOnce { decideLaunch() }

    /// The bundle to launch, or nil for the built-in bundle. Never throws: any error means built-in.
    /// Runs the decision once per process, when the React host asks for its bundle URL; later calls
    /// return the first answer, so one process is one launch attempt (spec §6.6 answer 7).
    public static func launchBundleURL() -> URL? { once.get() }

    private static func decideLaunch() -> URL? {
        do {
            var dir = otaDir
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? dir.setResourceValues(rv)
            FaultPoints.otaDir = dir
            let s = StateStore(otaDir: dir)
            store = s
            lock.lock(); defer { lock.unlock() }
            let d = LaunchDecider.decide(state: s.read(), binaryId: binaryId(),
                                         updatesDir: dir.appendingPathComponent("updates")) { readManifest(dir, $0) }
            FaultPoints.hit(FaultPoints.duringLaunchDecision)
            if d.wipeUpdates {
                try? FileManager.default.removeItem(at: dir.appendingPathComponent("updates"))
                try? FileManager.default.removeItem(at: dir.appendingPathComponent("downloads"))
            }
            var newState = d.newState
            // The crash SDK tags reports with this device id too: create it here if the first
            // update check hasn't yet.
            if newState.deviceId == nil { newState.deviceId = UUID().uuidString }
            try s.write(newState)
            launchedId = d.updateId
            writeLaunchIdentity(dir: dir, updateId: d.updateId, deviceId: newState.deviceId)
            log.info("OTA_LAUNCH id=\(d.updateId ?? "embedded", privacy: .public) pending=\(String(describing: d.newState.pending), privacy: .public)")
            return d.bundleURL
        } catch {
            log.error("launch decision failed; using built-in bundle: \(String(describing: error), privacy: .public)")
            launchedId = nil
            writeLaunchIdentity(dir: otaDir, updateId: nil, deviceId: store?.read().deviceId)
            return nil
        }
    }

    /// Records what this process launched, for `@ota/observability`. Never throws.
    private static func writeLaunchIdentity(dir: URL, updateId: String?, deviceId: String?) {
        let config = OTAConfig.fromBundle()
        let id = LaunchIdentity(pid: ProcessInfo.processInfo.processIdentifier, updateId: updateId,
                                runtimeVersion: config?.runtimeVersion, channel: config?.channel, deviceId: deviceId)
        if !LaunchIdentity.write(dir: dir, id) { log.error("could not write launch identity") }
    }

    /// The JS bundle has started running: starts the 10 s health clock. Called by the React Native bridge.
    public static func bundleStarted() { health.bundleStarted() }

    /// Starts the background update check and the native crash handler. Call once, after launchBundleURL().
    /// It makes the launch decision if it hasn't run, which counts a launch attempt of a pending update:
    /// call it only where React Native starts (from `bundleURL()`), not from a background launch.
    public static func start() {
        // The check reports which update is running: make sure the (once-only) decision has happened.
        _ = launchBundleURL()
        installCrashHandler()
        queue.async {
            let result = runCheck(armFault: true)
            log.info("OTA_CHECK result=\(String(describing: result), privacy: .public)")
        }
    }

    /// Runs an update check now, on the caller's thread, and returns the result's name (e.g. "NoUpdate").
    public static func checkNow() -> String {
        switch runCheck(armFault: false) {
        case .noUpdate: return "NoUpdate"
        case .installed: return "Installed"
        case .rolledBack: return "RolledBack"
        case .rejected: return "Rejected"
        case .failed: return "Failed"
        }
    }

    private static func runCheck(armFault: Bool) -> CheckResult {
        guard let config = OTAConfig.fromBundle() else { return .failed("OTA config missing from Info.plist") }
        let fetcher = URLSessionFetcher()
        if armFault, FaultPoints.isCompiledIn,
           let r = try? fetcher.get(config.serverURL.appendingPathComponent("api/poc/fault"), headers: [:]),
           let o = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any] {
            FaultPoints.arm(o["point"] as? String)
        }
        let s = store ?? StateStore(otaDir: otaDir)
        let checker = UpdateChecker(config: config, store: s, downloader: UpdateDownloader(fetcher: fetcher, otaDir: otaDir),
                                    fetcher: fetcher, lock: lock)
        return checker.checkAndInstall(runningId: launchedId)
    }

    private static var crashHandlerInstalled = false
    private static var previousExceptionHandler: (@convention(c) (NSException) -> Void)?

    /// Records a launch failure on an uncaught Objective-C exception (React Native's fatal-error path),
    /// then hands it to the previous handler.
    private static func installCrashHandler() {
        guard !crashHandlerInstalled else { return }
        crashHandlerInstalled = true
        previousExceptionHandler = NSGetUncaughtExceptionHandler()
        NSSetUncaughtExceptionHandler { exception in
            OTAEngine.recordLaunchFailure()
            OTAEngine.previousExceptionHandler?(exception)
        }
    }

    /// The running update reached a healthy state: it becomes last-known-good.
    public static func markHealthy() {
        guard let id = launchedId else { return }
        FaultPoints.hit(FaultPoints.beforeHealthy)
        lock.lock(); defer { lock.unlock() }
        guard let s = store else { return }
        guard let state = HealthTransition.healthy(s.read(), id: id) else { return }
        do {
            try s.write(state)
            log.info("OTA_HEALTHY id=\(id, privacy: .public)")
        } catch { log.error("markHealthy failed: \(String(describing: error), privacy: .public)") }
    }

    /// Called synchronously from crash handlers before the process dies.
    public static func recordLaunchFailure() {
        health.failureRecorded()
        guard let id = launchedId else { return }
        lock.lock(); defer { lock.unlock() }
        guard let s = store else { return }
        var state = s.read()
        guard var p = state.pending, p.id == id, !p.handlerFailed else { return }
        p.handlerFailed = true
        state.pending = p
        try? s.write(state)
        log.warning("OTA_LAUNCH_FAILED id=\(id, privacy: .public)")
    }

    /// The update this process launched (nil = built-in).
    public static func currentUpdate() -> (id: String?, isEmbedded: Bool) { (launchedId, launchedId == nil) }

    /// Writes a line the POC harness reads (unified log, subsystem dev.ota.sdk).
    public static func logLine(_ message: String) { log.info("\(message, privacy: .public)") }

    private static func readManifest(_ dir: URL, _ id: String) -> Manifest? {
        guard let d = try? Data(contentsOf: dir.appendingPathComponent("updates/\(id)/manifest.json")) else { return nil }
        return try? Manifest.parse(d)
    }

    private static func binaryId() -> String {
        let i = Bundle.main.infoDictionary ?? [:]
        return "\(i["CFBundleVersion"] as? String ?? "?")|\(i["CFBundleShortVersionString"] as? String ?? "?")"
    }
}
