import XCTest
@testable import OTAObservabilityCore

final class EventTests: XCTestCase {
    func identity(_ platform: String, _ build: String, _ update: String?, _ source: String) -> EventIdentity {
        EventIdentity(appId: "app_abcdefghijklmnopqrstuvwxyz", platform: platform, nativeVersion: "1.0.0", nativeBuild: build,
                      runtimeVersion: "1.0.0", updateId: update, channel: "production",
                      installId: "c0ffee00-1111-4222-8333-444455556666", identitySource: source)
    }

    func testJsErrorVector() {
        let e = Event(eventId: "4f1c0a3e-2b6d-4c8e-9a1f-0d2e3c4b5a69", type: "error", timestamp: "2026-12-30T10:00:00.000Z", level: "fatal",
                      identity: identity("android", "1", "9b2f6c1e-1d2a-4f3b-8c4d-5e6f7a8b9c0d", "native"),
                      exception: ExceptionInfo(type: "TypeError", value: "undefined is not a function", mechanism: "js", handled: false),
                      jsStack: "TypeError: undefined is not a function\n    at onPress (address at index.android.bundle:1:2345)",
                      bundle: BundleInfo(updateId: "9b2f6c1e-1d2a-4f3b-8c4d-5e6f7a8b9c0d", hash: "a1b2c3"),
                      breadcrumbs: [Breadcrumb(timestamp: "2026-12-30T09:59:58.000Z", category: "app", message: "foreground"),
                                    Breadcrumb(timestamp: "2026-12-30T09:59:59.000Z", category: "console", message: "warn: slow render", data: ["ms": 120])],
                      tags: ["screen": "Home"], device: DeviceInfo(model: "sdk_gphone64_x86_64", osVersion: "17", arch: "x86_64"))
        assertSameJSON(Vectors.firstEvent("js-error.json"), e.toJSON())
    }

    func testNativeCrashVector() {
        let e = Event(eventId: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f70819203", type: "crash", timestamp: "2026-12-30T10:01:00.000Z", level: "fatal",
                      identity: identity("ios", "7", "embedded", "native"),
                      exception: ExceptionInfo(type: "EXC_BAD_ACCESS", value: "SIGSEGV at 0x0", mechanism: "signal", handled: false),
                      threads: [ThreadInfo(id: "0", name: "main", crashed: true, frames: [
                          Frame(function: "-[ObservabilityModule crashForTest]", module: "otaexample", address: "0x0000000102a4c3f0", inApp: true),
                          Frame(module: "UIKitCore", address: "0x00000001a1b2c3d4", inApp: false),
                      ])],
                      images: [ImageInfo(name: "otaexample", uuid: "3F2A1B0C-9D8E-4F7A-8B6C-5D4E3F2A1B0C", loadAddress: "0x0000000102a00000", size: 4194304)],
                      device: DeviceInfo(model: "iPhone17,3", osVersion: "26.4", arch: "x86_64"))
        assertSameJSON(Vectors.firstEvent("native-crash-ios.json"), e.toJSON())
    }

    func testSessionVector() {
        let e = Event(eventId: "2c3d4e5f-6071-4829-9a3b-4c5d6e7f8091", type: "session", timestamp: "2026-12-30T10:19:00.000Z", level: "info",
                      identity: identity("ios", "7", "embedded", "js"),
                      session: SessionInfo(sessionId: "5e6f7081-92a3-4b4c-8d5e-6f708192a3b4", seq: 2, status: "ok",
                                           startedAt: "2026-12-30T10:10:00.000Z", durationMs: 540000, errors: 0))
        assertSameJSON(Vectors.firstEvent("session.json"), e.toJSON())
    }

    func testScrubberMatchesServer() {
        assertSameJSON(Vectors.json("scrub-out.json"), Scrubber.scrub(Vectors.json("scrub-in.json")))
    }

    func testKSCrashFixtureConverts() throws {
        let fallback = identity("ios", "7", nil, "late")
        let e = try XCTUnwrap(KSCrashConverter.convert(Vectors.json("kscrash-report.json"), fallback: fallback))
        XCTAssertEqual(e.type, "crash")
        XCTAssertEqual(e.level, "fatal")
        XCTAssertEqual(e.exception?.mechanism, "signal")
        XCTAssertEqual(e.exception?.type, "SIGSEGV")
        XCTAssertEqual(e.timestamp, "2026-12-30T10:01:00.000Z")
        XCTAssertEqual(e.identity.updateId, "rel-42")
        XCTAssertEqual(e.identity.identitySource, "native")
        let first = try XCTUnwrap(e.threads?.first)
        XCTAssertTrue(first.crashed)
        XCTAssertEqual(first.frames.first?.address, "0x0000000102a0c3f0")
        XCTAssertEqual(first.frames.first?.inApp, true)
        XCTAssertEqual(first.frames.last?.inApp, false)
        XCTAssertEqual(e.images?.first?.uuid, "3F2A1B0C-9D8E-4F7A-8B6C-5D4E3F2A1B0C")
        XCTAssertEqual(e.images?.first?.name, "otaexample")
        XCTAssertEqual(e.images?.first?.loadAddress, "0x0000000102a00000")
        XCTAssertEqual(e.device?.model, "iPhone17,3")
    }

    func testKSCrashWithoutIdentityUsesFallback() throws {
        var r = Vectors.json("kscrash-report.json"); r["user"] = [:]
        let e = try XCTUnwrap(KSCrashConverter.convert(r, fallback: identity("ios", "7", nil, "unknown")))
        XCTAssertNil(e.identity.updateId)
        XCTAssertEqual(e.identity.identitySource, "unknown")
    }

    /// React Native's native copy of a fatal JS error the JS handler already reported.
    private func rctFatal(jsFatal: Bool) -> [String: Any] {
        var r = Vectors.json("kscrash-report.json")
        var crash = r["crash"] as! [String: Any]
        crash["error"] = ["type": "nsexception", "reason": "TypeError: x",
                          "nsexception": ["name": "RCTFatalException: Unhandled JS Exception: TypeError: x"]]
        r["crash"] = crash
        var user = r["user"] as? [String: Any] ?? [:]
        if jsFatal { user["otaJsFatal"] = "1" }
        r["user"] = user
        return r
    }

    func testRCTFatalCopyOfAReportedJsFatalIsDropped() {
        XCTAssertNil(KSCrashConverter.convert(rctFatal(jsFatal: true), fallback: identity("ios", "7", nil, "unknown")))
    }

    /// expo-updates takes over a fatal JS error in release builds and re-raises it natively
    /// (EXUpdates.ErrorRecovery.crash); KSCrash sees a Mach exception (seen live on iOS 26).
    private func expoRecoveryCrash(jsFatal: Bool) -> [String: Any] {
        var r = Vectors.json("kscrash-report.json")
        var crash = r["crash"] as! [String: Any]
        crash["error"] = ["type": "mach", "address": 0,
                          "mach": ["exception_name": "EXC_BAD_ACCESS"], "signal": ["name": "SIGBUS"]]
        let frames: [[String: Any]] = [
            ["symbol_name": "objc_exception_throw", "object_name": "libobjc.A.dylib", "instruction_addr": 1],
            ["symbol_name": "$s9EXUpdates13ErrorRecoveryC5crash33_EDF45DADDB2C0AC2B194FDFF38246182LLyyF",
             "object_name": "otatestexpo", "instruction_addr": 2],
        ]
        crash["threads"] = [["index": 9, "crashed": true, "backtrace": ["contents": frames]]]
        r["crash"] = crash
        var user = r["user"] as? [String: Any] ?? [:]
        if jsFatal { user["otaJsFatal"] = "1" }
        r["user"] = user
        return r
    }

    func testExpoUpdatesCopyOfAReportedJsFatalIsDropped() {
        XCTAssertNil(KSCrashConverter.convert(expoRecoveryCrash(jsFatal: true), fallback: identity("ios", "7", nil, "unknown")))
    }

    /// React Native itself re-throws the fatal from a TurboModule call (seen live on iOS 26, bare
    /// React Native 0.89): again a Mach exception while an Objective-C exception unwinds.
    private func turboModuleRethrow(jsFatal: Bool) -> [String: Any] {
        var r = expoRecoveryCrash(jsFatal: jsFatal)
        var crash = r["crash"] as! [String: Any]
        let frames: [[String: Any]] = [
            ["symbol_name": "__cxa_rethrow", "object_name": "libc++abi.dylib", "instruction_addr": 1],
            ["symbol_name": "objc_exception_rethrow", "object_name": "libobjc.A.dylib", "instruction_addr": 2],
            ["symbol_name": "_ZN8facebook5react15ObjCTurboModule27performVoidMethodInvocationE", "object_name": "React", "instruction_addr": 3],
        ]
        crash["threads"] = [["index": 9, "crashed": true, "backtrace": ["contents": frames]]]
        r["crash"] = crash
        return r
    }

    func testReactNativeRethrowOfAReportedJsFatalIsDropped() {
        XCTAssertNil(KSCrashConverter.convert(turboModuleRethrow(jsFatal: true), fallback: identity("ios", "7", nil, "unknown")))
    }

    func testReactNativeRethrowWithoutAReportedJsFatalIsKept() throws {
        XCTAssertNotNil(KSCrashConverter.convert(turboModuleRethrow(jsFatal: false), fallback: identity("ios", "7", nil, "unknown")))
    }

    /// A native crash that isn't an Objective-C exception is real, even after a JS fatal.
    func testOtherNativeCrashAfterAJsFatalIsKept() throws {
        var r = turboModuleRethrow(jsFatal: true)
        var crash = r["crash"] as! [String: Any]
        crash["threads"] = [["index": 0, "crashed": true, "backtrace": ["contents": [
            ["symbol_name": "memcpy", "object_name": "libsystem_platform.dylib", "instruction_addr": 1]]]]]
        r["crash"] = crash
        XCTAssertNotNil(KSCrashConverter.convert(r, fallback: identity("ios", "7", nil, "unknown")))
    }

    func testExpoUpdatesCrashWithoutAReportedJsFatalIsKept() throws {
        let e = try XCTUnwrap(KSCrashConverter.convert(expoRecoveryCrash(jsFatal: false), fallback: identity("ios", "7", nil, "unknown")))
        XCTAssertEqual(e.exception?.mechanism, "mach")
    }

    func testRCTFatalWithoutAReportedJsFatalIsKept() throws {
        let e = try XCTUnwrap(KSCrashConverter.convert(rctFatal(jsFatal: false), fallback: identity("ios", "7", nil, "unknown")))
        XCTAssertEqual(e.exception?.mechanism, "nsexception")
    }
}

