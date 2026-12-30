package dev.ota.observability

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPOutputStream

/** One POST; tests use a fake. */
interface IngestHttp {
    class Response(
        val code: Int,
        /** Lower-cased header names. */
        val headers: Map<String, String>,
    )

    fun post(
        url: String,
        headers: Map<String, String>,
        body: ByteArray,
    ): Response
}

class UrlConnectionIngestHttp : IngestHttp {
    override fun post(
        url: String,
        headers: Map<String, String>,
        body: ByteArray,
    ): IngestHttp.Response {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 15_000
            c.readTimeout = 30_000
            c.doOutput = true
            headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            c.outputStream.use { it.write(body) }
            val code = c.responseCode
            val h =
                c.headerFields
                    .filterKeys { it != null }
                    .mapKeys { it.key.lowercase() }
                    .mapValues { it.value.firstOrNull() ?: "" }
            runCatching { (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() } }
            return IngestHttp.Response(code, h)
        } finally {
            c.disconnect()
        }
    }
}

/**
 * Sends queued reports as gzip envelopes of up to 100. 200 removes them; 400/413 drops them (they
 * would never be accepted); 401 stops sending until the next launch (a wrong or regenerated key);
 * 429/503 waits `Retry-After`; other failures back off from 30 s, doubling to 1 h.
 */
class Sender(
    private val config: ObsConfig,
    private val queue: DiskQueue,
    private val http: IngestHttp = UrlConnectionIngestHttp(),
    private val now: () -> Long = System::currentTimeMillis,
    private val sdkVersion: String = "0.0.0",
) {
    @Volatile var stopped = false
        private set

    @Volatile var nextAttemptAt = 0L
        private set

    private var backoffMs = 0L

    /** Sends one batch if allowed now. Never throws. Returns true when a batch was accepted. */
    @Synchronized
    fun flush(): Boolean {
        if (stopped || now() < nextAttemptAt) return false
        val batch = queue.batch(100)
        if (batch.isEmpty()) return false
        val events = JSONArray()
        batch.forEach { e -> runCatching { events.put(JSONObject(e.json)) } }
        val envelope =
            JSONObject()
                .put("sdk", JSONObject().put("name", "ota-observability").put("version", sdkVersion))
                .put("sentAt", Time.iso(now()))
                .put("events", events)
        val body =
            ByteArrayOutputStream()
                .also { out ->
                    GZIPOutputStream(out).use { it.write(envelope.toString().toByteArray(Charsets.UTF_8)) }
                }.toByteArray()
        val res =
            try {
                http.post(
                    config.envelopeUrl,
                    mapOf("content-type" to "application/json", "content-encoding" to "gzip", "x-ota-ingest-key" to config.ingestKey),
                    body,
                )
            } catch (t: Throwable) {
                backOff()
                return false
            }
        when (res.code) {
            in 200..299 -> {
                queue.remove(batch)
                backoffMs = 0
                return true
            }
            400, 413 -> queue.remove(batch)
            401 -> stopped = true
            429, 503 -> nextAttemptAt = now() + (res.headers["retry-after"]?.trim()?.toLongOrNull() ?: 60L) * 1000
            else -> backOff()
        }
        return false
    }

    private fun backOff() {
        backoffMs = if (backoffMs == 0L) 30_000 else minOf(backoffMs * 2, 3_600_000)
        nextAttemptAt = now() + backoffMs
    }
}
