import Foundation

/// Objective-C-visible wrapper so the ObjC++ TurboModule can reach the Swift core.
@objc(ObservabilityBridge)
public final class ObservabilityBridge: NSObject {
  private static let queue = DispatchQueue(label: "dev.ota.observability.bridge")

  /// Called from +load: starts crash reporting before the app's own code runs.
  @objc public static func start() { CrashReporter.start() }

  @objc public static func captureEvent(_ json: String) { queue.async { Obs.captureJS(json, fatal: false) } }
  @objc public static func setIdentity(_ json: String) { Obs.setJSIdentity(json) }
  @objc public static func addBreadcrumb(_ json: String) { Obs.addJSBreadcrumb(json) }
  @objc public static func writeFatalSync(_ json: String) -> Bool { Obs.captureJS(json, fatal: true) }
  // The example apps' crash-test hooks: only with OTAObsTestHooks = true in Info.plist.
  private static var testHooks: Bool { (Bundle.main.object(forInfoDictionaryKey: "OTAObsTestHooks") as? String) == "true" }
  private static var actionTaken = false

  /// `-otaAction <id>` from the launch arguments (xcrun simctl launch … -otaAction crash-js), once.
  @objc public static func testAction() -> String? {
    guard testHooks, !actionTaken else { return nil }
    actionTaken = true
    let args = ProcessInfo.processInfo.arguments
    guard let i = args.firstIndex(of: "-otaAction"), i + 1 < args.count else { return nil }
    return args[i + 1]
  }

  @objc public static func crashForTest() {
    guard testHooks else { return }
    DispatchQueue.main.async { kill(getpid(), SIGSEGV) }
  }

  @objc public static func freezeForTest(_ ms: Double) {
    guard testHooks else { return }
    DispatchQueue.main.async { Thread.sleep(forTimeInterval: ms / 1000) }
  }

  @objc public static func flush(_ completion: @escaping () -> Void) {
    queue.async {
      Obs.core?.sender.flush()
      completion()
    }
  }
}
