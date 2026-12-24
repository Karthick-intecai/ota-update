package dev.ota.sdk

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import dev.ota.reactnative.NativeOtaSpec
import java.util.concurrent.Executors

class OtaModule(
    private val context: ReactApplicationContext,
) : NativeOtaSpec(context) {
    private val executor = Executors.newSingleThreadExecutor()

    override fun getName() = NAME

    override fun markHealthy() = OtaEngine.markHealthy()

    override fun recordLaunchFailure(): Boolean {
        OtaEngine.recordLaunchFailure()
        return true
    }

    override fun getCurrentUpdate(): WritableMap {
        val id = OtaEngine.currentUpdate().first
        return Arguments.createMap().apply {
            if (id == null) putNull("id") else putString("id", id)
            putBoolean("isEmbedded", id == null)
        }
    }

    override fun checkForUpdate(promise: Promise) {
        executor.execute {
            try {
                promise.resolve(OtaEngine.checkNow(context.applicationContext))
            } catch (e: Exception) {
                promise.reject("OTA_CHECK_FAILED", e)
            }
        }
    }

    override fun log(message: String) {
        OtaEngine.log(message)
    }

    override fun bundleStarted() = OtaEngine.bundleStarted()

    companion object {
        const val NAME = "OtaModule"
    }
}
