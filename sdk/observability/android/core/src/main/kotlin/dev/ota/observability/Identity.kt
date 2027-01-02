package dev.ota.observability

import org.json.JSONObject
import java.io.File
import java.util.UUID

/** What never changes within one install of one store build. */
data class StaticIdentity(
    val appId: String,
    val platform: String,
    val nativeVersion: String,
    val nativeBuild: String,
)

/** The update the app's JavaScript says it runs (Expo: `expo-updates`). */
data class JsIdentity(
    val updateId: String?,
    val runtimeVersion: String?,
    val channel: String?,
)

/**
 * Which update a report belongs to (spec goal 5). The RN engine's `launch-identity.json` counts only
 * when its pid is this process; otherwise the identity JavaScript set for this pid; otherwise
 * `late` (not known yet). Each launch leaves a record in `obs/launches/<pid>.json`, so an exit found
 * on the next launch gets the identity of the process that died.
 */
class Identity(
    private val obsDir: File,
    private val engineDir: File,
    private val base: StaticIdentity,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val launches = File(obsDir, "launches")
    private val js = HashMap<Int, JsIdentity>()

    private data class Engine(
        val pid: Int,
        val updateId: String?,
        val runtimeVersion: String?,
        val channel: String?,
        val deviceId: String?,
    )

    private fun engine(): Engine? =
        runCatching {
            val o = JSONObject(File(engineDir, "launch-identity.json").readText())

            fun opt(k: String) = if (o.isNull(k)) null else o.optString(k).takeIf { it.isNotEmpty() }
            Engine(o.getInt("pid"), opt("updateId"), opt("runtimeVersion"), opt("channel"), opt("deviceId"))
        }.getOrNull()

    /** The engine's device id when there is one, else this SDK's own id, created once. */
    fun installId(): String {
        engine()?.deviceId?.let { return it }
        val f = File(obsDir, "install-id")
        runCatching { f.readText().trim().takeIf { it.isNotEmpty() } }.getOrNull()?.let { return it }
        val id = UUID.randomUUID().toString()
        runCatching {
            obsDir.mkdirs()
            f.writeText(id)
        }
        return id
    }

    private fun make(
        updateId: String?,
        runtimeVersion: String?,
        channel: String?,
        source: String,
    ) = EventIdentity(
        base.appId,
        base.platform,
        base.nativeVersion,
        base.nativeBuild,
        runtimeVersion,
        updateId,
        channel,
        installId(),
        source,
    )

    @Synchronized
    fun resolve(pid: Int): EventIdentity {
        val e = engine()
        if (e != null && e.pid == pid) return make(e.updateId, e.runtimeVersion, e.channel, "native")
        js[pid]?.let { return make(it.updateId, it.runtimeVersion, it.channel, "js") }
        return make(null, null, null, "late")
    }

    /** JavaScript reported the update it runs; later reports from [pid] use it. */
    @Synchronized
    fun setFromJs(
        pid: Int,
        identity: JsIdentity,
    ) {
        js[pid] = identity
        writeRecord(pid, resolve(pid))
    }

    /**
     * Records this launch and returns an `ota` breadcrumb when the engine's update differs from the
     * previous launch's record (null on the first launch or when it didn't change).
     */
    @Synchronized
    fun startLaunch(pid: Int): Breadcrumb? {
        val previous = newestRecord()
        val current = resolve(pid)
        writeRecord(pid, current)
        if (previous == null || current.identitySource != "native") return null
        val was = previous.optString("updateId", "").ifEmpty { null }
        if (was == current.updateId) return null
        return Breadcrumb(Time.iso(now()), "ota", "launched ${current.updateId ?: "embedded"} (was ${was ?: "embedded"})")
    }

    /**
     * Rewrites [pid]'s launch record once the engine's launch file names it (the engine writes it
     * after crash reporting started). True when the record changed.
     */
    @Synchronized
    fun refresh(pid: Int): Boolean {
        val recorded = runCatching { JSONObject(File(launches, "$pid.json").readText()) }.getOrNull()
        if (recorded?.optString("identitySource") == "native") return false
        val current = resolve(pid)
        if (current.identitySource != "native") return false
        writeRecord(pid, current)
        return true
    }

    /**
     * The identity recorded by process [pid] (an earlier launch). A record from before the engine
     * named the launch falls back to the engine's file when that still names [pid]; else `unknown`.
     */
    @Synchronized
    fun forPid(pid: Int): EventIdentity {
        val o = runCatching { JSONObject(File(launches, "$pid.json").readText()) }.getOrNull()
        if (o == null || o.optString("identitySource") !in setOf("native", "js")) {
            engine()?.takeIf { it.pid == pid }?.let { return make(it.updateId, it.runtimeVersion, it.channel, "native") }
        }
        if (o == null) return make(null, null, null, "unknown")

        fun opt(k: String) = if (o.isNull(k)) null else o.optString(k).takeIf { it.isNotEmpty() }
        return make(opt("updateId"), opt("runtimeVersion"), opt("channel"), o.optString("identitySource", "unknown"))
    }

    private fun newestRecord(): JSONObject? =
        (launches.listFiles() ?: emptyArray())
            .filter { it.name.endsWith(".json") }
            .maxByOrNull { it.lastModified() }
            ?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }

    private fun writeRecord(
        pid: Int,
        id: EventIdentity,
    ) {
        runCatching {
            launches.mkdirs()
            File(launches, "$pid.json").writeText(
                JSONObject()
                    .put("pid", pid)
                    .put("updateId", id.updateId ?: JSONObject.NULL)
                    .put("runtimeVersion", id.runtimeVersion ?: JSONObject.NULL)
                    .put("channel", id.channel ?: JSONObject.NULL)
                    .put("identitySource", id.identitySource)
                    .toString(),
            )
            (launches.listFiles() ?: emptyArray())
                .sortedByDescending { it.lastModified() }
                .drop(5)
                .forEach { it.delete() }
        }
    }
}
