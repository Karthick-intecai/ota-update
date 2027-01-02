package dev.ota.observability

import org.json.JSONArray
import org.json.JSONObject

/**
 * The same rules as the server (`server/src/ingest/scrub.ts`), applied before a report is stored:
 * secret-looking keys get `[redacted]` and `ip` / `ipAddress` keys are removed, in `tags`,
 * `contexts` and breadcrumb `data`, at any depth.
 */
object Scrubber {
    private val SECRET_PARTS = listOf("password", "passwd", "secret", "token", "authorization", "cookie", "api_key", "apikey", "session")
    private const val REDACTED = "[redacted]"

    private fun isSecret(key: String) = key.lowercase().let { k -> SECRET_PARTS.any { k.contains(it) } }

    private fun isIp(key: String) = key.lowercase().let { it == "ip" || it == "ipaddress" }

    private fun value(v: Any?): Any? =
        when (v) {
            is JSONObject -> obj(v)
            is JSONArray -> JSONArray((0 until v.length()).map { value(v.get(it)) })
            else -> v
        }

    private fun obj(o: JSONObject): JSONObject {
        val out = JSONObject()
        for (k in o.keys()) {
            if (isIp(k)) continue
            out.put(k, if (isSecret(k)) REDACTED else value(o.get(k)))
        }
        return out
    }

    /** A scrubbed copy of an event's JSON. */
    fun scrub(event: JSONObject): JSONObject {
        val out = JSONObject(event.toString())
        out.optJSONObject("tags")?.let { out.put("tags", obj(it)) }
        out.optJSONObject("contexts")?.let { out.put("contexts", obj(it)) }
        out.optJSONArray("breadcrumbs")?.let { list ->
            for (i in 0 until list.length()) {
                val b = list.getJSONObject(i)
                b.optJSONObject("data")?.let { b.put("data", obj(it)) }
            }
        }
        return out
    }
}
