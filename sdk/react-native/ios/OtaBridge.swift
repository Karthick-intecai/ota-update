import Foundation
import OTASDK

/// Objective-C-visible wrapper so the ObjC++ TurboModule can call the Swift engine.
@objc(OtaBridge)
public final class OtaBridge: NSObject {
  @objc public static func markHealthy() { OTAEngine.markHealthy() }

  @objc public static func recordLaunchFailure() -> Bool {
    OTAEngine.recordLaunchFailure()
    return true
  }

  /// nil means the built-in bundle is running.
  @objc public static func currentUpdateId() -> String? { OTAEngine.currentUpdate().id }

  @objc public static func checkForUpdate(_ completion: @escaping (String) -> Void) {
    DispatchQueue.global(qos: .utility).async { completion(OTAEngine.checkNow()) }
  }

  @objc public static func bundleStarted() { OTAEngine.bundleStarted() }

  @objc public static func log(_ message: String) { OTAEngine.logLine(message) }
}
