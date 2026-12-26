package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class ManifestParseTest {
    private val vectors = Vectors.json("unsafe-manifests-native-v1.json")

    @Test
    fun acceptsTheValidCases() {
        val cases = vectors.getJSONArray("accept")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val m = Manifest.parse(c.getJSONObject("manifest").toString())
            assertEquals(c.getString("name"), c.getJSONObject("manifest").getString("id"), m.id)
        }
    }

    @Test
    fun rejectsUnsafeIdsAndPaths() {
        val cases = vectors.getJSONArray("reject")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            try {
                Manifest.parse(c.getJSONObject("manifest").toString())
                fail("accepted: ${c.getString("name")}")
            } catch (e: IllegalArgumentException) {
                // expected
            } catch (e: org.json.JSONException) {
                // expected
            }
        }
    }
}
