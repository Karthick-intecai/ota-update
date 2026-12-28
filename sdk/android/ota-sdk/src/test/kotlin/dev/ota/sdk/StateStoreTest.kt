package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class StateStoreTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun store() = StateStore(tmp.root)

    private val stateFile get() = File(tmp.root, "state.json")

    @Test fun missingFileIsEmpty() = assertEquals(EngineState.EMPTY, store().read())

    @Test fun zeroLengthIsEmpty() {
        stateFile.writeBytes(ByteArray(0))
        assertEquals(EngineState.EMPTY, store().read())
    }

    @Test fun truncatedJsonIsEmpty() {
        stateFile.writeText("{\"current\":\"abc")
        assertEquals(EngineState.EMPTY, store().read())
    }

    @Test fun garbageBytesAreEmpty() {
        stateFile.writeBytes(byteArrayOf(0, -1, 7, 42, -128))
        assertEquals(EngineState.EMPTY, store().read())
    }

    @Test fun roundTrip() {
        val s =
            EngineState(
                current = "u2",
                lastGood = "u1",
                pending = PendingLaunch("u2", 1, true),
                badIds = setOf("u0"),
                rolledBackSequence = 123L,
                deviceId = "d-1",
                highestSequence = 7L,
                sequenceScope = "app_test\n1.0.0",
                binaryId = "1|1.0",
                keySerial = 3L,
                keySerialAppId = "app_test",
            )
        store().write(s)
        assertEquals(s, store().read())
    }

    @Test fun writeLeavesNoTempFile() {
        store().write(EngineState.EMPTY.copy(current = "u1"))
        assertEquals(listOf("state.json"), tmp.root.list()!!.toList())
    }

    @Test fun writeIntoReadOnlyDirThrowsAndKeepsOldFile() {
        store().write(EngineState.EMPTY.copy(current = "old"))
        assertTrue(tmp.root.setWritable(false))
        try {
            store().write(EngineState.EMPTY.copy(current = "new"))
            fail("expected IOException")
        } catch (e: IOException) {
            // expected
        } finally {
            tmp.root.setWritable(true)
        }
        assertEquals("old", store().read().current)
    }

    @Test fun stateWithoutVersion2IsDiscarded() {
        java.io.File(tmp.root, "state.json").writeText(
            """{"current":"u1","lastGood":"u1","pending":null,"badIds":[],"rolledBackAt":5,"binaryId":"b"}""",
        )
        assertEquals(EngineState.EMPTY, store().read())
    }

    @Test fun writtenStateCarriesVersion2() {
        store().write(EngineState.EMPTY.copy(current = "u1"))
        assertEquals(2, org.json.JSONObject(java.io.File(tmp.root, "state.json").readText()).getInt("version"))
    }

    @Test fun stateWrittenBeforeKeySerialsReadsSerialZero() {
        java.io.File(tmp.root, "state.json").writeText(
            """{"current":"u1","lastGood":"u1","pending":null,"badIds":[],"rolledBackSequence":null,""" +
                """"binaryId":"b","deviceId":"d","highestSequence":4,"sequenceScope":"s","version":2}""",
        )
        val s = store().read()
        assertEquals("u1", s.current)
        assertEquals(0L, s.keySerial)
        assertEquals(null, s.keySerialAppId)
    }
}
