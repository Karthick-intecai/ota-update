package dev.ota.observability.reactnative

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import dev.ota.observability.Obs
import java.util.concurrent.Executors

/** The JS side of @ota/observability. Every call is a no-op when crash reporting didn't start. */
class ObservabilityModule(
    context: ReactApplicationContext,
) : NativeObservabilitySpec(context) {
    private val executor = Executors.newSingleThreadExecutor()

    override fun getName() = NAME

    override fun captureEvent(json: String) {
        executor.execute { Obs.captureJs(json, fatal = false) }
    }

    override fun setIdentity(json: String) = Obs.setJsIdentity(json)

    override fun addBreadcrumb(json: String) = Obs.addJsBreadcrumb(json)

    override fun writeFatalSync(json: String): Boolean = Obs.captureJs(json, fatal = true)

    override fun flush(promise: Promise) {
        executor.execute {
            runCatching { Obs.core?.sender?.flush() }
            promise.resolve(null)
        }
    }

    companion object {
        const val NAME = "OtaObservability"
    }
}
