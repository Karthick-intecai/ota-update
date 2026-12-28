package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class LaunchDeciderTest {
    @get:Rule val tmp = TemporaryFolder()

    private val bin = "1|1.0"
    private val updatesDir get() = File(tmp.root, "updates")
    private val manifests = mutableMapOf<String, Manifest>()

    private fun install(
        id: String,
        size: Long = 5,
        writeBytes: Int = 5,
    ) {
        val dir = File(updatesDir, id).apply { mkdirs() }
        File(dir, "index.android.bundle").writeBytes(ByteArray(writeBytes))
        manifests[id] =
            Manifest(
                id,
                0L,
                "poc-2",
                "android",
                1L,
                ManifestFile("index.android.bundle", "00", size, "http://unused.invalid/00"),
                emptyList(),
            )
    }

    private fun decide(
        state: EngineState,
        previousExitBenign: Boolean = false,
        pid: Int? = null,
    ) = LaunchDecider.decide(state, bin, updatesDir, previousExitBenign, pid) { manifests[it] }

    private fun state(
        current: String? = null,
        lastGood: String? = null,
        pending: PendingLaunch? = null,
        bad: Set<String> = emptySet(),
    ) = EngineState(current, lastGood, pending, bad, null, bin)

    @Test fun freshInstallLaunchesBuiltIn() {
        val d = decide(EngineState.EMPTY)
        assertNull(d.bundlePath)
        assertNull(d.updateId)
        assertEquals(bin, d.newState.binaryId)
    }

    @Test fun provenCurrentLaunchesItsBundle() {
        install("u1")
        val d = decide(state(current = "u1", lastGood = "u1"))
        assertEquals(File(updatesDir, "u1/index.android.bundle").absolutePath, d.bundlePath)
        assertNull(d.newState.pending)
    }

    @Test fun firstLaunchOfNewUpdateSetsPendingToOne() {
        install("u2")
        val d = decide(state(current = "u2"))
        assertEquals("u2", d.updateId)
        assertEquals(PendingLaunch("u2", 1, false), d.newState.pending)
    }

    @Test fun secondStartSetsPendingToTwo() {
        install("u2")
        val d = decide(state(current = "u2", pending = PendingLaunch("u2", 1, false)))
        assertEquals("u2", d.updateId)
        assertEquals(2, d.newState.pending!!.startedUnhealthy)
    }

    @Test fun thirdStartRollsBackToLastGoodAndMarksBad() {
        install("u1")
        install("u2")
        val d = decide(state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 2, false)))
        assertEquals("u1", d.updateId)
        assertEquals("u1", d.newState.current)
        assertTrue("u2" in d.newState.badIds)
        assertNull(d.newState.pending)
    }

    @Test fun handlerFailedRollsBackOnNextLaunch() {
        install("u1")
        install("u2")
        val d = decide(state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 1, true)))
        assertEquals("u1", d.updateId)
        assertTrue("u2" in d.newState.badIds)
    }

    @Test fun rollbackWithNoLastGoodLaunchesBuiltIn() {
        install("u2")
        val d = decide(state(current = "u2", pending = PendingLaunch("u2", 1, true)))
        assertNull(d.bundlePath)
        assertNull(d.newState.current)
        assertTrue("u2" in d.newState.badIds)
    }

    @Test fun missingBundleFallsBackToLastGood() {
        install("u1")
        manifests["u2"] = manifests["u1"]!!.copy(id = "u2")
        val d = decide(state(current = "u2", lastGood = "u1"))
        assertEquals("u1", d.updateId)
        assertEquals("u1", d.newState.current)
    }

    @Test fun sizeMismatchLaunchesBuiltInWhenNoLastGood() {
        install("u2", size = 5, writeBytes = 3)
        val d = decide(state(current = "u2"))
        assertNull(d.bundlePath)
        assertNull(d.newState.current)
    }

    @Test fun missingManifestLaunchesBuiltIn() {
        val dir = File(updatesDir, "u2").apply { mkdirs() }
        File(dir, "index.android.bundle").writeBytes(ByteArray(5))
        assertNull(decide(state(current = "u2")).bundlePath)
    }

    @Test fun binaryChangeResetsStateAndAsksForWipe() {
        install("u1")
        val d = LaunchDecider.decide(state(current = "u1", lastGood = "u1"), "2|1.1", updatesDir) { manifests[it] }
        assertNull(d.bundlePath)
        assertTrue(d.wipeUpdates)
        assertEquals(EngineState.EMPTY.copy(binaryId = "2|1.1"), d.newState)
    }

    @Test fun binaryChangeKeepsTheDeviceId() {
        // spec §6.2: deviceId survives updates, not reinstalls, so the rollout bucket stays the same.
        val d = LaunchDecider.decide(state(current = "u1").copy(deviceId = "dev-1"), "2|1.1", updatesDir) { manifests[it] }
        assertTrue(d.wipeUpdates)
        assertEquals("dev-1", d.newState.deviceId)
    }

    @Test fun binaryChangeKeepsTheHighestKeySerial() {
        // A store update must not undo a recovery rotation: the retired key stays refused.
        val st = state(current = "u1").copy(keySerial = 2, keySerialAppId = "app_test")
        val d = LaunchDecider.decide(st, "2|1.1", updatesDir) { manifests[it] }
        assertTrue(d.wipeUpdates)
        assertEquals(2L, d.newState.keySerial)
        assertEquals("app_test", d.newState.keySerialAppId)
    }

    @Test fun badIdIsNeverLaunched() {
        install("u2")
        val d = decide(state(current = "u2", bad = setOf("u2")))
        assertNull(d.bundlePath)
    }

    @Test fun pendingAttemptWhosePidExitedBenignlyIsNotCountedUnhealthy() {
        install("u1")
        install("u2")
        val d =
            decide(
                state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 1, false, 111)),
                previousExitBenign = true,
                pid = 222,
            )
        assertEquals(PendingLaunch("u2", 1, false, 222), d.newState.pending)
        val d2 =
            decide(
                state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 2, false, 111)),
                previousExitBenign = true,
                pid = 222,
            )
        assertEquals("u2", d2.updateId)
        assertEquals(PendingLaunch("u2", 2, false, 222), d2.newState.pending)
    }

    @Test fun crashNativeCrashAnrOrNoRecordIsCountedAsBefore() {
        install("u1")
        install("u2")
        val d =
            decide(
                state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 1, false, 111)),
                previousExitBenign = false,
                pid = 222,
            )
        assertEquals(PendingLaunch("u2", 2, false, 222), d.newState.pending)
        val d2 =
            decide(
                state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 2, false, 111)),
                previousExitBenign = false,
                pid = 222,
            )
        assertEquals("u1", d2.updateId)
        assertTrue("u2" in d2.newState.badIds)
    }

    @Test fun aCrashHandlerFailureRollsBackEvenWhenTheExitLooksBenign() {
        install("u1")
        install("u2")
        val d =
            decide(
                state(current = "u2", lastGood = "u1", pending = PendingLaunch("u2", 1, true, 111)),
                previousExitBenign = true,
                pid = 222,
            )
        assertEquals("u1", d.updateId)
    }
}
