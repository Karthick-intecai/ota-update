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
  @objc public static func flush(_ completion: @escaping () -> Void) {
    queue.async {
      Obs.core?.sender.flush()
      completion()
    }
  }
}
