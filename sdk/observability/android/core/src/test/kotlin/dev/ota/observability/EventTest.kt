package dev.ota.observability

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class EventTest {
    private fun identity(
        platform: String,
        build: String,
        updateId: String?,
        source: String,
    ) = EventIdentity(
        appId = "app_abcdefghijklmnopqrstuvwxyz",
        platform = platform,
        nativeVersion = "1.0.0",
        nativeBuild = build,
        runtimeVersion = "1.0.0",
        updateId = updateId,
        channel = "production",
        installId = "c0ffee00-1111-4222-8333-444455556666",
        identitySource = source,
    )

    private fun assertSameJson(
        expected: JSONObject,
        actual: JSONObject,
    ) = assertEquals(plain(expected), plain(actual))

    @Test fun jsErrorVector() {
        val e =
            Event(
                eventId = "4f1c0a3e-2b6d-4c8e-9a1f-0d2e3c4b5a69",
                type = "error",
                timestamp = "2026-12-30T10:00:00.000Z",
                level = "fatal",
                identity = identity("android", "1", "9b2f6c1e-1d2a-4f3b-8c4d-5e6f7a8b9c0d", "native"),
                exception = ExceptionInfo("TypeError", "undefined is not a function", "js", handled = false),
                jsStack = "TypeError: undefined is not a function\n    at onPress (address at index.android.bundle:1:2345)",
                bundle = BundleInfo("9b2f6c1e-1d2a-4f3b-8c4d-5e6f7a8b9c0d", "a1b2c3"),
                breadcrumbs =
                    listOf(
                        Breadcrumb("2026-12-30T09:59:58.000Z", "app", "foreground"),
                        Breadcrumb("2026-12-30T09:59:59.000Z", "console", "warn: slow render", JSONObject().put("ms", 120)),
                    ),
                tags = mapOf("screen" to "Home"),
                device = DeviceInfo("sdk_gphone64_x86_64", "17", "x86_64"),
            )
        assertSameJson(Vectors.firstEvent("js-error.json"), e.toJson())
    }

    @Test fun anrVector() {
        val e =
            Event(
                eventId = "1b2c3d4e-5f60-4718-892a-3b4c5d6e7f80",
                type = "anr",
                timestamp = "2026-12-30T10:08:00.000Z",
                level = "error",
                identity = identity("android", "1", null, "unknown"),
                exception = ExceptionInfo("ANR", "Input dispatching timed out", "anr", handled = false),
                threads =
                    listOf(
                        ThreadInfo(
                            id = "1",
                            name = "main",
                            crashed = true,
                            frames =
                                listOf(
                                    Frame(function = "java.lang.Thread.sleep", file = "Thread.java", line = 450),
                                    Frame(
                                        function = "dev.ota.observability.reactnative.ObservabilityModule.freezeForTest",
                                        file = "ObservabilityModule.kt",
                                        line = 88,
                                        inApp = true,
                                    ),
                                ),
                        ),
                    ),
            )
        assertSameJson(Vectors.firstEvent("anr-android.json"), e.toJson())
    }

    @Test fun nativeCrashVector() {
        val e =
            Event(
                eventId = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f70819203",
                type = "crash",
                timestamp = "2026-12-30T10:01:00.000Z",
                level = "fatal",
                identity = identity("ios", "7", "embedded", "native"),
                exception = ExceptionInfo("EXC_BAD_ACCESS", "SIGSEGV at 0x0", "signal", handled = false),
                threads =
                    listOf(
                        ThreadInfo(
                            "0",
                            "main",
                            true,
                            listOf(
                                Frame(
                                    function = "-[ObservabilityModule crashForTest]",
                                    module = "otaexample",
                                    address = "0x0000000102a4c3f0",
                                    inApp = true,
                                ),
                                Frame(module = "UIKitCore", address = "0x00000001a1b2c3d4", inApp = false),
                            ),
                        ),
                    ),
                images = listOf(ImageInfo("otaexample", "3F2A1B0C-9D8E-4F7A-8B6C-5D4E3F2A1B0C", "0x0000000102a00000", 4194304)),
                device = DeviceInfo("iPhone17,3", "26.4", "x86_64"),
            )
        assertSameJson(Vectors.firstEvent("native-crash-ios.json"), e.toJson())
    }

    @Test fun sessionVector() {
        val e =
            Event(
                eventId = "2c3d4e5f-6071-4829-9a3b-4c5d6e7f8091",
                type = "session",
                timestamp = "2026-12-30T10:19:00.000Z",
                level = "info",
                identity = identity("ios", "7", "embedded", "js"),
                session = SessionInfo("5e6f7081-92a3-4b4c-8d5e-6f708192a3b4", 2, "ok", "2026-12-30T10:10:00.000Z", 540000, 0),
            )
        assertSameJson(Vectors.firstEvent("session.json"), e.toJson())
    }

    @Test fun scrubberMatchesServer() {
        assertSameJson(Vectors.json("scrub-out.json"), Scrubber.scrub(Vectors.json("scrub-in.json")))
    }
}
