package dev.ota.observability

import org.json.JSONObject
import java.io.File

object Vectors {
    private val dir = File(System.getProperty("ota.vectors") ?: "../../../test-vectors", "observability")

    fun json(name: String): JSONObject = JSONObject(File(dir, name).readText())

    fun firstEvent(name: String): JSONObject = json(name).getJSONArray("events").getJSONObject(0)
}

class FakeClock(
    var now: Long = 1_800_000_000_000L,
) : () -> Long {
    override fun invoke() = now
}

/** A JSON value as plain Kotlin (maps, lists, numbers as Double), for order-free comparison. */
fun plain(v: Any?): Any? =
    when (v) {
        is JSONObject -> v.keys().asSequence().associateWith { plain(v.get(it)) }
        is org.json.JSONArray -> (0 until v.length()).map { plain(v.get(it)) }
        is Number -> v.toDouble()
        JSONObject.NULL -> null
        else -> v
    }
