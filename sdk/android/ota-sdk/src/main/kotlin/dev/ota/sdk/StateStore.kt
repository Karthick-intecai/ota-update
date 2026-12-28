package dev.ota.sdk

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** Reads and atomically writes `<otaDir>/state.json`. */
class StateStore(
    val otaDir: File,
) {
    private val file = File(otaDir, "state.json")

    private companion object {
        const val VERSION = 2
    }

    /** Never throws: a missing, empty, corrupt or unreadable file reads as [EngineState.EMPTY]. */
    fun read(): EngineState =
        try {
            if (!file.exists()) EngineState.EMPTY else decode(JSONObject(file.readText()))
        } catch (t: Throwable) {
            EngineState.EMPTY
        }

    /** Writes a temp file, fsyncs it, then renames it over state.json. Throws [IOException] on failure. */
    fun write(state: EngineState) {
        otaDir.mkdirs()
        val tmp = File(otaDir, "state.json.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(encode(state).toString().toByteArray(Charsets.UTF_8))
                out.fd.sync()
            }
            if (!tmp.renameTo(file)) throw IOException("rename failed")
        } catch (e: IOException) {
            tmp.delete()
            throw e
        }
    }

    private fun encode(s: EngineState): JSONObject =
        JSONObject().apply {
            put("current", s.current ?: JSONObject.NULL)
            put("lastGood", s.lastGood ?: JSONObject.NULL)
            put(
                "pending",
                s.pending?.let {
                    JSONObject()
                        .put("id", it.id)
                        .put("startedUnhealthy", it.startedUnhealthy)
                        .put("handlerFailed", it.handlerFailed)
                        .put("pid", it.pid ?: JSONObject.NULL)
                } ?: JSONObject.NULL,
            )
            put("badIds", JSONArray(s.badIds.sorted()))
            put("rolledBackSequence", s.rolledBackSequence ?: JSONObject.NULL)
            put("binaryId", s.binaryId ?: JSONObject.NULL)
            put("deviceId", s.deviceId ?: JSONObject.NULL)
            put("highestSequence", s.highestSequence)
            put("sequenceScope", s.sequenceScope ?: JSONObject.NULL)
            put("keySerial", s.keySerial)
            put("keySerialAppId", s.keySerialAppId ?: JSONObject.NULL)
            put("version", VERSION)
        }

    private fun decode(o: JSONObject): EngineState {
        // POC 2 state (no version) is discarded: no real installs exist yet (spec §6.6 answer 6).
        if (o.optInt("version", 0) != VERSION) return EngineState.EMPTY

        fun str(k: String) = if (o.isNull(k)) null else o.getString(k)
        val p = if (o.isNull("pending")) null else o.getJSONObject("pending")
        val bad = o.getJSONArray("badIds")
        return EngineState(
            current = str("current"),
            lastGood = str("lastGood"),
            pending =
                p?.let {
                    PendingLaunch(
                        it.getString("id"),
                        it.getInt("startedUnhealthy"),
                        it.getBoolean("handlerFailed"),
                        if (it.isNull("pid")) null else it.optInt("pid"),
                    )
                },
            badIds = (0 until bad.length()).map { bad.getString(it) }.toSet(),
            rolledBackSequence = if (o.isNull("rolledBackSequence")) null else o.getLong("rolledBackSequence"),
            binaryId = str("binaryId"),
            deviceId = if (o.has("deviceId")) str("deviceId") else null,
            highestSequence = o.optLong("highestSequence", 0),
            sequenceScope = if (o.has("sequenceScope")) str("sequenceScope") else null,
            keySerial = o.optLong("keySerial", 0),
            keySerialAppId = if (o.has("keySerialAppId")) str("keySerialAppId") else null,
        )
    }
}
