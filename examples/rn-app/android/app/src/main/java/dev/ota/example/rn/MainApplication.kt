package dev.ota.example.rn

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import dev.ota.sdk.OtaEngine

class MainApplication : Application(), ReactApplication {

  // POC 2: release builds launch the bundle the OTA engine chooses (null = the built-in bundle).
  // Debug builds keep loading from Metro.
  private val otaBundlePath: String? by lazy {
    if (BuildConfig.DEBUG) null else OtaEngine.launchBundlePath(this)
  }

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList = PackageList(this).packages,
      jsBundleFilePath = otaBundlePath,
    )
  }

  override fun onCreate() {
    super.onCreate()
    if (!BuildConfig.DEBUG) {
      otaBundlePath
      OtaEngine.start(this)
    }
    loadReactNative(this)
    // POC 3 measurement builds only (-PotaBench=true): time signature verification, log OTA_BENCH lines.
    if (BuildConfig.OTA_BENCH) {
      Thread { dev.ota.sdk.SigningBench.run().lines().forEach { dev.ota.sdk.OtaEngine.log(it) } }.start()
    }
  }
}
