package dev.ota.observability

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// Review finding 1: every report fits the server's per-field limits, so the server never
// refuses it (it drops a report that breaks a limit, or is over 256 KB).
class LimitsTest {
    private fun frames(n: Int) = JSONArray().also { a -> repeat(n) { a.put(JSONObject().put("function", "f$it").put("file", "F.kt")) } }

    private fun thread(
        id: Int,
        crashed: Boolean,
        frames: Int,
    ) = JSONObject().put("id", "$id").put("crashed", crashed).put("frames", frames(frames))

    @Test fun longStringsAreCutToTheServerLimits() {
        val e =
            JSONObject()
                .put("exception", JSONObject().put("type", "T".repeat(900)).put("value", "v".repeat(9000)))
                .put("message", "m".repeat(20_000))
                .put("jsStack", "s".repeat(150_000))
                .put("tags", JSONObject().put("k", "t".repeat(3000)).put("n", 5))
        val f = Limits.fit(e)
        assertEquals(500, f.getJSONObject("exception").getString("type").length)
        assertEquals(5000, f.getJSONObject("exception").getString("value").length)
        assertEquals(10_000, f.getString("message").length)
        assertEquals(100_000, f.getString("jsStack").length)
        assertEquals(1000, f.getJSONObject("tags").getString("k").length)
        assertEquals("5", f.getJSONObject("tags").getString("n"))
    }

    @Test fun theNewest100BreadcrumbsAreKeptAndCut() {
        val crumbs = JSONArray()
        repeat(150) { crumbs.put(JSONObject().put("category", "c").put("message", "crumb $it")) }
        crumbs.put(JSONObject().put("category", "c").put("message", "b".repeat(3000)))
        val kept = Limits.fit(JSONObject().put("breadcrumbs", crumbs)).getJSONArray("breadcrumbs")
        assertEquals(100, kept.length())
        assertEquals("crumb 51", kept.getJSONObject(0).getString("message"))
        assertEquals(2000, kept.getJSONObject(99).getString("message").length)
    }

    @Test fun theCrashingThreadIsKeptWholeAndTheOthersAreCapped() {
        val threads = JSONArray()
        repeat(300) { threads.put(thread(it, crashed = it == 250, frames = 900)) }
        val f = Limits.fit(JSONObject().put("threads", threads))
        val kept = f.getJSONArray("threads")
        assertTrue(kept.length() <= 200)
        val crashed = kept.getJSONObject(0)
        assertEquals("250", crashed.getString("id"))
        assertEquals(500, crashed.getJSONArray("frames").length())
        assertTrue(kept.getJSONObject(1).getJSONArray("frames").length() <= 100)
    }

    @Test fun aHugeReportIsCutUnder256Kb() {
        val threads = JSONArray()
        repeat(200) { threads.put(thread(it, crashed = it == 0, frames = 100)) }
        val images =
            JSONArray().also { a ->
                repeat(2000) { a.put(JSONObject().put("name", "/usr/lib/libx$it.dylib").put("uuid", "u").put("loadAddress", "0x1")) }
            }
        val f = Limits.fit(JSONObject().put("threads", threads).put("images", images).put("jsStack", "s".repeat(90_000)))
        assertTrue(f.toString().toByteArray().size <= 200_000)
        assertEquals("0", f.getJSONArray("threads").getJSONObject(0).getString("id"))
    }
}
