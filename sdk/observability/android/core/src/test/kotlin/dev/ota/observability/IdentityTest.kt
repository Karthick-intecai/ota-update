package dev.ota.observability

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class IdentityTest {
    @get:Rule val tmp = TemporaryFolder()

    private val base = StaticIdentity("app_x", "android", "1.0.0", "3")

    private fun engineFile(
        pid: Int,
        updateId: String,
    ) {
        val dir = File(tmp.root, "ota").apply { mkdirs() }
        File(dir, "launch-identity.json").writeText(
            JSONObject()
                .put("v", 1)
                .put("pid", pid)
                .put("updateId", updateId)
                .put("runtimeVersion", "1.0.0")
                .put("channel", "production")
                .put("deviceId", "dev-1")
                .toString(),
        )
    }

    private fun identity() = Identity(File(tmp.root, "obs"), File(tmp.root, "ota"), base, FakeClock())

    @Test fun engineFileOnlyWhenPidMatches() {
        engineFile(100, "rel-1")
        val id = identity()
        val mine = id.resolve(100)
        assertEquals("rel-1", mine.updateId)
        assertEquals("native", mine.identitySource)
        assertEquals("dev-1", mine.installId)
        val other = id.resolve(200)
        assertNull(other.updateId)
        assertEquals("late", other.identitySource)
    }

    @Test fun jsIdentityWhenNoEngineFile() {
        val id = identity()
        id.setFromJs(200, JsIdentity(updateId = "expo-upd", runtimeVersion = "1.0.0", channel = "main"))
        val r = id.resolve(200)
        assertEquals("expo-upd", r.updateId)
        assertEquals("js", r.identitySource)
        assertEquals("main", r.channel)
    }

    @Test fun lateWhenNeither() {
        val r = identity().resolve(300)
        assertNull(r.updateId)
        assertEquals("late", r.identitySource)
    }

    @Test fun forPidReadsAnEarlierProcessRecord() {
        engineFile(100, "rel-1")
        identity().startLaunch(100)
        val next = identity()
        val earlier = next.forPid(100)
        assertEquals("rel-1", earlier.updateId)
        assertEquals("native", earlier.identitySource)
        assertEquals("unknown", next.forPid(999).identitySource)
    }

    @Test fun changedUpdateGivesOneOtaBreadcrumb() {
        engineFile(100, "rel-1")
        assertNull(identity().startLaunch(100))
        engineFile(101, "rel-2")
        val crumb = identity().startLaunch(101)
        assertEquals("ota", crumb?.category)
        assertEquals("launched rel-2 (was rel-1)", crumb?.message)
        engineFile(102, "rel-2")
        assertNull(identity().startLaunch(102))
    }

    @Test fun keepsNewestFiveLaunchRecords() {
        repeat(8) {
            engineFile(100 + it, "rel")
            identity().startLaunch(100 + it)
            Thread.sleep(5)
        }
        assertEquals(5, File(tmp.root, "obs/launches").listFiles()!!.size)
    }

    @Test fun installIdWithoutEngineIsStable() {
        val a = identity().resolve(1).installId
        val b = identity().resolve(2).installId
        assertEquals(a, b)
    }

    /** The engine writes its launch file after crash reporting started (it chooses the bundle later). */
    @Test fun launchRecordIsRefreshedWhenTheEngineWritesLater() {
        val id = identity()
        id.startLaunch(7)
        assertEquals(false, id.refresh(7))
        engineFile(7, "rel-1")
        assertEquals(true, id.refresh(7))
        val later = identity().forPid(7)
        assertEquals("rel-1", later.updateId)
        assertEquals("native", later.identitySource)
        assertEquals(false, id.refresh(7))
    }

    /** A process that died before its record was refreshed: the engine file still names it. */
    @Test fun forPidFallsBackToTheEngineFileOfThatPid() {
        identity().startLaunch(7)
        engineFile(7, "rel-1")
        val dead = identity().forPid(7)
        assertEquals("rel-1", dead.updateId)
        assertEquals("native", dead.identitySource)
        engineFile(8, "rel-2")
        assertNull(identity().forPid(7).updateId)
    }
}
