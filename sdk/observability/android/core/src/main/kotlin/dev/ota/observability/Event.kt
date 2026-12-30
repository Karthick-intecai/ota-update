package dev.ota.observability

import org.json.JSONArray
import org.json.JSONObject

/** The build, update and install a report came from (wire format: sdk/test-vectors/observability). */
data class EventIdentity(
    val appId: String,
    val platform: String,
    val nativeVersion: String,
    val nativeBuild: String,
    val runtimeVersion: String?,
    val updateId: String?,
    val channel: String?,
    val installId: String,
    /** `native` (engine file), `js` (set from JavaScript), `late`, or `unknown`. */
    val identitySource: String,
) {
    fun toJson(): JSONObject =
        JSONObject()
            .put("appId", appId)
            .put("platform", platform)
            .put("nativeVersion", nativeVersion)
            .put("nativeBuild", nativeBuild)
            .put("runtimeVersion", runtimeVersion ?: JSONObject.NULL)
            .put("updateId", updateId ?: JSONObject.NULL)
            .put("channel", channel ?: JSONObject.NULL)
            .put("installId", installId)
            .put("identitySource", identitySource)
}

data class ExceptionInfo(
    val type: String,
    val value: String,
    val mechanism: String,
    val handled: Boolean,
)

data class Frame(
    val function: String? = null,
    val module: String? = null,
    val file: String? = null,
    val line: Int? = null,
    val column: Int? = null,
    val address: String? = null,
    val inApp: Boolean? = null,
) {
    fun toJson(): JSONObject =
        JSONObject().apply {
            function?.let { put("function", it) }
            module?.let { put("module", it) }
            file?.let { put("file", it) }
            line?.let { put("line", it) }
            column?.let { put("column", it) }
            address?.let { put("address", it) }
            inApp?.let { put("inApp", it) }
        }
}

data class ThreadInfo(
    val id: String,
    val name: String?,
    val crashed: Boolean,
    val frames: List<Frame>,
)

data class ImageInfo(
    val name: String,
    val uuid: String,
    val loadAddress: String,
    val size: Long?,
)

data class Breadcrumb(
    val timestamp: String,
    val category: String,
    val message: String,
    val data: JSONObject? = null,
) {
    fun toJson(): JSONObject =
        JSONObject()
            .put("timestamp", timestamp)
            .put("category", category)
            .put("message", message)
            .apply { data?.let { put("data", it) } }
}

data class BundleInfo(
    val updateId: String?,
    val hash: String?,
)

data class DeviceInfo(
    val model: String,
    val osVersion: String,
    val arch: String,
)

data class SessionInfo(
    val sessionId: String,
    val seq: Int,
    /** `ok`, `errored`, `crashed` or `abnormal`. */
    val status: String,
    val startedAt: String,
    val durationMs: Long,
    val errors: Int,
)

/** One report. [type]: crash, error, anr, hang, message or session. */
data class Event(
    val eventId: String,
    val type: String,
    val timestamp: String,
    val level: String,
    val identity: EventIdentity,
    val exception: ExceptionInfo? = null,
    val threads: List<ThreadInfo>? = null,
    val images: List<ImageInfo>? = null,
    val jsStack: String? = null,
    val bundle: BundleInfo? = null,
    val message: String? = null,
    val breadcrumbs: List<Breadcrumb>? = null,
    val tags: Map<String, String>? = null,
    val contexts: JSONObject? = null,
    val device: DeviceInfo? = null,
    val session: SessionInfo? = null,
) {
    fun toJson(): JSONObject {
        val o =
            JSONObject()
                .put("eventId", eventId)
                .put("type", type)
                .put("timestamp", timestamp)
                .put("level", level)
                .put("identity", identity.toJson())
        exception?.let {
            o.put(
                "exception",
                JSONObject()
                    .put("type", it.type)
                    .put("value", it.value)
                    .put("mechanism", it.mechanism)
                    .put("handled", it.handled),
            )
        }
        threads?.let { list ->
            o.put(
                "threads",
                JSONArray(
                    list.map { t ->
                        JSONObject()
                            .put("id", t.id)
                            .apply { t.name?.let { put("name", it) } }
                            .put("crashed", t.crashed)
                            .put("frames", JSONArray(t.frames.map { it.toJson() }))
                    },
                ),
            )
        }
        images?.let { list ->
            o.put(
                "images",
                JSONArray(
                    list.map { i ->
                        JSONObject()
                            .put("name", i.name)
                            .put("uuid", i.uuid)
                            .put("loadAddress", i.loadAddress)
                            .apply { i.size?.let { put("size", it) } }
                    },
                ),
            )
        }
        jsStack?.let { o.put("jsStack", it) }
        bundle?.let { b ->
            o.put("bundle", JSONObject().put("updateId", b.updateId ?: JSONObject.NULL).apply { b.hash?.let { put("hash", it) } })
        }
        message?.let { o.put("message", it) }
        breadcrumbs?.let { o.put("breadcrumbs", JSONArray(it.map { b -> b.toJson() })) }
        tags?.let { o.put("tags", JSONObject(it)) }
        contexts?.let { o.put("contexts", it) }
        device?.let { o.put("device", JSONObject().put("model", it.model).put("osVersion", it.osVersion).put("arch", it.arch)) }
        session?.let {
            o.put(
                "session",
                JSONObject()
                    .put("sessionId", it.sessionId)
                    .put("seq", it.seq)
                    .put("status", it.status)
                    .put("startedAt", it.startedAt)
                    .put("durationMs", it.durationMs)
                    .put("errors", it.errors),
            )
        }
        return o
    }
}
