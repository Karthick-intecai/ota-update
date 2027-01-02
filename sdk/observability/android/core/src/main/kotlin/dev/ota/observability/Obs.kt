package dev.ota.observability

import android.os.Process
import org.json.JSONArray
import org.json.JSONObject

/** The running reporter: everything a capture needs. */
class ObsCore(
    val config: ObsConfig,
    val queue: DiskQueue,
    val breadcrumbs: Breadcrumbs,
    val identity: Identity,
    val sender: Sender,
    val device: DeviceInfo? = null,
    val sessions: Sessions? = null,
)

/**
 * The entry point crash handlers and the React Native bridge use. Not started (no ingest key):
 * every call does nothing.
 */
object Obs {
    @Volatile var core: ObsCore? = null
        private set

    /**
     * Builds the reporter when it isn't built yet (ObsInitProvider builds it after the first screen);
     * the JavaScript entry points call it, so errors and the Expo identity from before then are kept.
     */
    @Volatile var ensureCore: (() -> Unit)? = null

    private fun coreOrBuild(): ObsCore? =
        core ?: run {
            runCatching { ensureCore?.invoke() }
            core
        }

    fun install(core: ObsCore) {
        this.core = core
    }

    /** Scrubs and stores [event] synchronously (crash handlers call this). Never throws. */
    fun capture(event: Event): Boolean =
        runCatching {
            val c = core ?: return false
            c.queue.add(Limits.fit(Scrubber.scrub(event.toJson())).toString())
            true
        }.getOrDefault(false)

    fun breadcrumb(b: Breadcrumb) {
        core?.breadcrumbs?.add(b)
    }

    /** Test-only: back to "not started". */
    internal fun uninstallForTests() {
        lastJsFatalAt = 0L
        ensureCore = null
        core = null
    }

    /** This process's id (Process.myPid, or 0 in JVM unit tests where android.os is a stub). */
    private fun pid(): Int = runCatching { Process.myPid() }.getOrDefault(0)

    /** When the last fatal JavaScript error was captured (ms), for [isJsFatalDuplicate]. */
    @Volatile private var lastJsFatalAt = 0L

    /**
     * In release builds React Native rethrows a fatal JavaScript error as a native
     * `JavascriptException`, which reaches the crash handler right after the JS handler reported it.
     * That copy is a duplicate for 10 s after a captured JS fatal.
     */
    fun isJsFatalDuplicate(
        error: Throwable,
        now: Long = System.currentTimeMillis(),
    ): Boolean = error.javaClass.simpleName == "JavascriptException" && lastJsFatalAt > 0 && now - lastJsFatalAt in 0..10_000

    /**
     * A JavaScript error or message from the React Native bridge: the JS side builds the event
     * without identity, device or breadcrumbs; they're added here, then it's scrubbed and stored
     * synchronously. A fatal one also ends the session as crashed. Bad JSON is ignored. Never throws.
     */
    fun captureJs(
        json: String,
        fatal: Boolean,
        now: Long = System.currentTimeMillis(),
    ): Boolean =
        runCatching {
            val c = coreOrBuild() ?: return false
            if (fatal) lastJsFatalAt = now
            val event = JSONObject(json)
            event.put("identity", c.identity.resolve(pid()).toJson())
            c.device?.let { event.put("device", JSONObject().put("model", it.model).put("osVersion", it.osVersion).put("arch", it.arch)) }
            event.put("breadcrumbs", JSONArray(c.breadcrumbs.snapshot().map { it.toJson() }))
            c.queue.add(Limits.fit(Scrubber.scrub(event)).toString())
            if (fatal) c.sessions?.crashed() else c.sessions?.errored()
            true
        }.getOrDefault(false)

    /** `{ timestamp, category, message, data? }` from JavaScript. Bad JSON is ignored. */
    fun addJsBreadcrumb(json: String) {
        runCatching {
            val o = JSONObject(json)
            breadcrumb(Breadcrumb(o.getString("timestamp"), o.getString("category"), o.getString("message"), o.optJSONObject("data")))
        }
    }

    /** `{ updateId, runtimeVersion, channel }` from JavaScript (Expo: expo-updates). */
    fun setJsIdentity(json: String) {
        runCatching {
            val c = coreOrBuild() ?: return
            val o = JSONObject(json)

            fun opt(k: String) = if (o.isNull(k)) null else o.optString(k).takeIf { it.isNotEmpty() }
            c.identity.setFromJs(pid(), JsIdentity(opt("updateId"), opt("runtimeVersion"), opt("channel")))
        }
    }
}
