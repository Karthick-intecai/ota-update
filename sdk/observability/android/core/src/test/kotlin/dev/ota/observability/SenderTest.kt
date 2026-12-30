package dev.ota.observability

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.util.zip.GZIPInputStream

class SenderTest {
    @get:Rule val tmp = TemporaryFolder()

    private val config = ObsConfig(ingestKey = "oik_k", appId = "app_x", serverUrl = "https://api.example")

    private class FakeHttp(
        var answer: () -> IngestHttp.Response,
    ) : IngestHttp {
        val bodies = mutableListOf<JSONObject>()
        val headers = mutableListOf<Map<String, String>>()

        override fun post(
            url: String,
            headers: Map<String, String>,
            body: ByteArray,
        ): IngestHttp.Response {
            this.headers += headers
            bodies += JSONObject(GZIPInputStream(body.inputStream()).readBytes().toString(Charsets.UTF_8))
            return answer()
        }
    }

    private fun setup(answer: () -> IngestHttp.Response): Triple<Sender, DiskQueue, FakeHttp> {
        val clock = FakeClock()
        val q = DiskQueue(tmp.root, now = clock)
        q.add("{\"eventId\":\"a\"}")
        val http = FakeHttp(answer)
        return Triple(Sender(config, q, http, clock), q, http)
    }

    @Test fun okEmptiesTheBatch() {
        val (s, q, http) = setup { IngestHttp.Response(200, emptyMap()) }
        s.flush()
        assertEquals(0, q.batch().size)
        assertEquals("oik_k", http.headers[0]["x-ota-ingest-key"])
        assertEquals("gzip", http.headers[0]["content-encoding"])
        assertEquals(
            "a",
            http.bodies[0]
                .getJSONArray("events")
                .getJSONObject(0)
                .getString("eventId"),
        )
        assertEquals("ota-observability", http.bodies[0].getJSONObject("sdk").getString("name"))
    }

    @Test fun retryAfterIsRespected() {
        val (s, q, http) = setup { IngestHttp.Response(429, mapOf("retry-after" to "120")) }
        s.flush()
        assertTrue(s.nextAttemptAt >= 1_800_000_000_000L + 120_000)
        s.flush()
        assertEquals(1, http.bodies.size)
        assertEquals(1, q.batch().size)
    }

    @Test fun unauthorizedStopsForThisLaunch() {
        val (s, q, http) = setup { IngestHttp.Response(401, emptyMap()) }
        s.flush()
        s.flush()
        assertEquals(1, http.bodies.size)
        assertTrue(s.stopped)
        assertEquals(1, q.batch().size)
    }

    @Test fun badRequestDropsTheBatch() {
        val (s, q, _) = setup { IngestHttp.Response(400, emptyMap()) }
        s.flush()
        assertEquals(0, q.batch().size)
    }

    @Test fun networkErrorBacksOffAndDoubles() {
        val (s, _, _) = setup { throw IOException("offline") }
        s.flush()
        assertEquals(1_800_000_000_000L + 30_000, s.nextAttemptAt)
    }
}
