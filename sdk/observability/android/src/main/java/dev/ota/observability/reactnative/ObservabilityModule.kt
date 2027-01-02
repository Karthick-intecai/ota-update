package dev.ota.observability.reactnative

import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import dev.ota.observability.Obs
import java.util.concurrent.Executors

/** The JS side of @ota/observability. Every call is a no-op when crash reporting didn't start. */
class ObservabilityModule(
    private val context: ReactApplicationContext,
) : NativeObservabilitySpec(context) {
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    /** The example apps' crash-test hooks: only with `<meta-data android:name="dev.ota.obsTestHooks" android:value="true"/>`. */
    private val testHooks: Boolean by lazy {
        runCatching {
            context.packageManager
                .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
                .metaData
                ?.get("dev.ota.obsTestHooks")
                ?.toString() == "true"
        }.getOrDefault(false)
    }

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

    override fun testAction(): String? {
        if (!testHooks) return null
        val intent = context.currentActivity?.intent ?: return null
        return intent.getStringExtra("otaAction")?.also { intent.removeExtra("otaAction") }
    }

    override fun crashForTest() {
        if (testHooks) main.post { throw RuntimeException("OTA crash test (native)") }
    }

    override fun freezeForTest(ms: Double) {
        if (testHooks) main.post { Thread.sleep(ms.toLong()) }
    }

    companion object {
        const val NAME = "OtaObservability"
    }
}
