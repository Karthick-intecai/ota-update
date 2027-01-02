package dev.ota.observability

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class CaptureTest {
    @get:Rule val tmp = TemporaryFolder()

    private val base = StaticIdentity("app_x", "android", "1.0.0", "3")

    @Test fun crashHandlerCallsPreviousOnceEvenWhenRecordingThrows() {
        var previousCalls = 0
        val previous = Thread.UncaughtExceptionHandler { _, _ -> previousCalls++ }
        val handler = CrashHandler(previous) { _, _ -> error("disk full") }
        handler.uncaughtException(Thread.currentThread(), RuntimeException("boom"))
        assertEquals(1, previousCalls)
    }

    @Test fun crashEventHasJvmMechanismAndTheCrashingThread() {
        val error = IllegalStateException("bad state")
        val thread = Thread.currentThread()
        val identity = Identity(File(tmp.root, "obs"), File(tmp.root, "ota"), base).resolve(1)
        val e = CrashHandler.crashEvent(thread, error, mapOf(thread to error.stackTrace), identity, 0L, emptyList(), null)
        assertEquals("crash", e.type)
        assertEquals("fatal", e.level)
        assertEquals(ExceptionInfo("java.lang.IllegalStateException", "bad state", "jvm", handled = false), e.exception)
        val crashed = e.threads!!.single { it.crashed }
        assertEquals(thread.name, crashed.name)
        assertEquals(error.stackTrace.size, crashed.frames.size)
        assertEquals("dev.ota.observability.CaptureTest.crashEventHasJvmMechanismAndTheCrashingThread", crashed.frames.first().function)
    }

    @Test fun anrParserTakesMainThreadJavaFrames() {
        val text = File(System.getProperty("ota.vectors"), "observability/anr-trace.txt").readText()
        val frames = AnrTraceParser.parse(text)
        assertEquals(
            listOf(
                Frame(function = "java.lang.Thread.sleep", file = null, line = null),
                Frame(function = "java.lang.Thread.sleep", file = "Thread.java", line = 450),
                Frame(
                    function = "dev.ota.observability.reactnative.ObservabilityModule.freezeForTest",
                    file = "ObservabilityModule.kt",
                    line = 88,
                ),
                Frame(function = "com.facebook.react.bridge.JavaMethodWrapper.invoke", file = "JavaMethodWrapper.java", line = 372),
                Frame(function = "android.os.Looper.loop", file = "Looper.java", line = 317),
            ),
            frames,
        )
    }

    @Test fun exitReaderMapsNativeCrashAndAnrWithTheDeadPidsIdentity() {
        val ota = File(tmp.root, "ota").apply { mkdirs() }
        File(
            ota,
            "launch-identity.json",
        ).writeText(
            "{\"v\":1,\"pid\":77,\"updateId\":\"rel-9\",\"runtimeVersion\":\"1.0.0\",\"channel\":\"production\",\"deviceId\":\"d\"}",
        )
        val identity = Identity(File(tmp.root, "obs"), ota, base)
        identity.startLaunch(77)
        val trace = File(System.getProperty("ota.vectors"), "observability/anr-trace.txt").readText()
        val source =
            ExitSource {
                listOf(
                    ExitRecord(
                        pid = 77,
                        reason = ExitRecord.REASON_CRASH_NATIVE,
                        timestamp = 2000,
                        description = "crash",
                        status = 11,
                        trace = null,
                    ),
                    ExitRecord(
                        pid = 77,
                        reason = ExitRecord.REASON_ANR,
                        timestamp = 3000,
                        description = "Input dispatching timed out",
                        status = 0,
                        trace = trace,
                    ),
                    ExitRecord(
                        pid = 77,
                        reason = ExitRecord.REASON_CRASH,
                        timestamp = 4000,
                        description = "java crash",
                        status = 0,
                        trace = null,
                    ),
                    ExitRecord(pid = 76, reason = ExitRecord.REASON_ANR, timestamp = 1000, description = "old", status = 0, trace = null),
                )
            }
        val (events, seen) = ExitInfoReader.read(source, lastSeen = 1000, identity = identity, breadcrumbs = emptyList(), device = null)
        assertEquals(4000, seen)
        assertEquals(listOf("crash", "anr"), events.map { it.type })
        val crash = events[0]
        assertEquals("ndk", crash.exception!!.mechanism)
        assertEquals("rel-9", crash.identity.updateId)
        assertNull(crash.threads)
        assertTrue(crash.exception!!.value.contains("signal 11"))
        val anr = events[1]
        assertEquals("anr", anr.exception!!.mechanism)
        assertEquals(
            5,
            anr.threads!!
                .single()
                .frames.size,
        )
        val (again, _) = ExitInfoReader.read(source, lastSeen = seen, identity = identity, breadcrumbs = emptyList(), device = null)
        assertTrue(again.isEmpty())
    }

    @Test fun watchdogReportsAfterFiveSecondsNotFour() {
        val clock = FakeClock(0)
        val posted = mutableListOf<Runnable>()
        var reports = 0
        val w = AnrWatchdog(post = { posted += it }, now = clock, foreground = { true }, debugger = { false }) { reports++ }
        w.check()
        clock.now = 4_000
        w.check()
        assertEquals(0, reports)
        clock.now = 5_000
        w.check()
        assertEquals(1, reports)
        clock.now = 9_000
        w.check()
        assertEquals(1, reports)
        posted.forEach { it.run() }
        clock.now = 10_000
        w.check()
        clock.now = 11_000
        w.check()
        assertEquals(1, reports)
    }

    @Test fun watchdogSilentInBackgroundOrUnderDebugger() {
        val clock = FakeClock(0)
        var reports = 0
        val bg = AnrWatchdog(post = {}, now = clock, foreground = { false }, debugger = { false }) { reports++ }
        val dbg = AnrWatchdog(post = {}, now = clock, foreground = { true }, debugger = { true }) { reports++ }
        listOf(0L, 6_000L).forEach {
            clock.now = it
            bg.check()
            dbg.check()
        }
        assertEquals(0, reports)
    }
}
