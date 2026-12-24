package dev.ota.sdk

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

interface HttpFetcher {
    class Response(
        val code: Int,
        val headers: Map<String, String>,
        val body: InputStream,
        private val onClose: () -> Unit,
    ) : Closeable {
        override fun close() {
            runCatching { body.close() }
            onClose()
        }
    }

    /** Throws [IOException] on network failure. Header names in the response are lowercase. */
    fun get(
        url: String,
        headers: Map<String, String> = emptyMap(),
    ): Response
}

class UrlConnectionFetcher(
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 20_000,
) : HttpFetcher {
    override fun get(
        url: String,
        headers: Map<String, String>,
    ): HttpFetcher.Response {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = connectTimeoutMs
        c.readTimeout = readTimeoutMs
        c.instanceFollowRedirects = true
        c.useCaches = false
        headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
        val code = c.responseCode
        val h =
            c.headerFields
                .filterKeys { it != null }
                .mapKeys { it.key.lowercase() }
                .mapValues { it.value.joinToString(",") }
        val body = (if (code >= 400) c.errorStream else c.inputStream) ?: java.io.ByteArrayInputStream(ByteArray(0))
        return HttpFetcher.Response(code, h, body) { c.disconnect() }
    }
}
