package dev.ota.observability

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

    fun install(core: ObsCore) {
        this.core = core
    }

    /** Scrubs and stores [event] synchronously (crash handlers call this). Never throws. */
    fun capture(event: Event): Boolean =
        runCatching {
            val c = core ?: return false
            c.queue.add(Scrubber.scrub(event.toJson()).toString())
            true
        }.getOrDefault(false)

    fun breadcrumb(b: Breadcrumb) {
        core?.breadcrumbs?.add(b)
    }
}
