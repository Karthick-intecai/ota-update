package dev.ota.sdk

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class LaunchIdentityTest {
    @get:Rule val tmp = TemporaryFolder()

    private val sample =
        LaunchIdentity(pid = 4242, updateId = "rel-1", runtimeVersion = "1.0.0", channel = "production", deviceId = "dev-1")

    @Test fun writeThenReadBack() {
        assertEquals(true, LaunchIdentity.write(tmp.root, sample))
        val o = JSONObject(File(tmp.root, "launch-identity.json").readText())
        assertEquals(1, o.getInt("v"))
        assertEquals(4242, o.getInt("pid"))
        assertEquals("rel-1", o.getString("updateId"))
        assertEquals("1.0.0", o.getString("runtimeVersion"))
        assertEquals("production", o.getString("channel"))
        assertEquals("dev-1", o.getString("deviceId"))
        assertEquals(sample, LaunchIdentity.read(tmp.root))
    }

    @Test fun builtInIsEmbedded() {
        LaunchIdentity.write(tmp.root, sample.copy(updateId = null))
        assertEquals("embedded", JSONObject(File(tmp.root, "launch-identity.json").readText()).getString("updateId"))
        assertEquals(null, LaunchIdentity.read(tmp.root)?.updateId)
    }

    @Test fun overwriteReplaces() {
        LaunchIdentity.write(tmp.root, sample)
        LaunchIdentity.write(tmp.root, sample.copy(pid = 7, updateId = "rel-2"))
        assertEquals(sample.copy(pid = 7, updateId = "rel-2"), LaunchIdentity.read(tmp.root))
        assertFalse(File(tmp.root, "launch-identity.json.tmp").exists())
    }

    @Test fun failureDoesNotThrow() {
        val notADir = tmp.newFile("plain-file")
        assertEquals(false, LaunchIdentity.write(notADir, sample))
    }

    @Test fun missingOrBrokenReadsNull() {
        assertEquals(null, LaunchIdentity.read(tmp.root))
        File(tmp.root, "launch-identity.json").writeText("{not json")
        assertEquals(null, LaunchIdentity.read(tmp.root))
    }
}
