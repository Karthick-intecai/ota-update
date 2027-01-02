package dev.ota.observability

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class JsBridgeTest {
    @get:Rule val tmp = TemporaryFolder()

    private val config = ObsConfig("oik_k", "app_x", "https://api.example")

    private fun start(): Pair<ObsCore, MutableList<SessionInfo>> {
        val clock = FakeClock()
        val queue = DiskQueue(File(tmp.root, "q"), now = clock)
        val identity = Identity(File(tmp.root, "obs"), File(tmp.root, "ota"), StaticIdentity("app_x", "android", "1.0.0", "3"), clock)
        val emitted = mutableListOf<SessionInfo>()
        val sessions = Sessions(File(tmp.root, "obs"), clock) { emitted.add(it) }
        sessions.onResumed()
        val core =
            ObsCore(
                config,
                queue,
                Breadcrumbs(),
                identity,
                Sender(config, queue, now = clock),
                DeviceInfo("Pixel", "15", "x86_64"),
                sessions,
            )
        Obs.install(core)
        return core to emitted
    }

    @After fun stop() = Obs.uninstallForTests()

    private val jsError =
        """{"eventId":"e1","type":"error","timestamp":"2026-12-30T10:00:00.000Z","level":"fatal",
           "exception":{"type":"TypeError","value":"x","mechanism":"js","handled":false},
           "jsStack":"TypeError: x","bundle":{"updateId":"r1"},"tags":{"token":"abc","screen":"Home"}}"""

    @Test fun jsEventGetsIdentityDeviceBreadcrumbsAndIsScrubbed() {
        val (core, emitted) = start()
        Obs.setJsIdentity("""{"updateId":"r1","runtimeVersion":"1.0.0","channel":"production"}""")
        Obs.addJsBreadcrumb("""{"timestamp":"2026-12-30T09:59:59.000Z","category":"console","message":"warn: x"}""")
        assertTrue(Obs.captureJs(jsError, fatal = true))
        val stored =
            JSONObject(
                core.queue
                    .batch()
                    .single()
                    .json,
            )
        val crumbs = stored.getJSONArray("breadcrumbs")
        assertEquals("r1", stored.getJSONObject("identity").getString("updateId"))
        assertEquals("js", stored.getJSONObject("identity").getString("identitySource"))
        assertEquals("Pixel", stored.getJSONObject("device").getString("model"))
        assertEquals("warn: x", crumbs.getJSONObject(0).getString("message"))
        assertEquals("[redacted]", stored.getJSONObject("tags").getString("token"))
        assertEquals("crashed", emitted.last().status)
    }

    @Test fun nonFatalMarksSessionErrored() {
        val (_, emitted) = start()
        Obs.captureJs(jsError.replace("\"fatal\"", "\"error\""), fatal = false)
        assertEquals("errored", emitted.last().status)
    }

    @Test fun badJsonOrNotStartedIsIgnored() {
        assertFalse(Obs.captureJs(jsError, fatal = false))
        start()
        assertFalse(Obs.captureJs("{not json", fatal = false))
        Obs.addJsBreadcrumb("nope")
        Obs.setJsIdentity("nope")
    }

    /** React Native's own native-crash copy of a fatal JS error (release builds). */
    private class JavascriptException(
        message: String,
    ) : RuntimeException(message)

    @Test fun nativeCopyOfAJsFatalIsADuplicateForTenSeconds() {
        start()
        val copy = JavascriptException("TypeError: x")
        assertFalse(Obs.isJsFatalDuplicate(copy, now = 1_000L))
        Obs.captureJs(jsError, fatal = true, now = 1_000L)
        assertTrue(Obs.isJsFatalDuplicate(copy, now = 5_000L))
        assertFalse(Obs.isJsFatalDuplicate(RuntimeException("other"), now = 5_000L))
        assertFalse(Obs.isJsFatalDuplicate(copy, now = 12_000L))
    }

    /** A JS error before the reporter is built (it's built after the first screen) builds it. */
    @Test fun captureJsBuildsTheReporterOnDemand() {
        var core: ObsCore? = null
        Obs.ensureCore = { core = start().first }
        assertTrue(Obs.captureJs(jsError, fatal = false))
        assertEquals(1, core!!.queue.batch().size)
    }

    @Test fun setJsIdentityBuildsTheReporterOnDemand() {
        Obs.ensureCore = { start() }
        Obs.setJsIdentity("""{"updateId":"expo-1","runtimeVersion":"1.0.0","channel":"main"}""")
        assertEquals(
            "expo-1",
            Obs.core!!
                .identity
                .resolve(0)
                .updateId,
        )
    }
}
