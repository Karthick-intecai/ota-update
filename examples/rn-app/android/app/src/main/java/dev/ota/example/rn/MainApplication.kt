package dev.ota.example.rn

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import dev.ota.sdk.OtaEngine

class MainApplication : Application(), ReactApplication {

  // Release builds launch the bundle the OTA engine chooses (null = the built-in bundle); debug builds
  // keep loading from Metro. The choice is made here, when React Native starts, not in onCreate: a
  // process started for a push or a background job never runs JS, so it must not count as a launch.
  override val reactHost: ReactHost by lazy {
    val otaBundlePath = if (BuildConfig.DEBUG) null else OtaEngine.launchBundlePath(this)
    if (!BuildConfig.DEBUG) OtaEngine.start(this)
    getDefaultReactHost(
      context = applicationContext,
      packageList = PackageList(this).packages,
      jsBundleFilePath = otaBundlePath,
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    // POC 3 measurement builds only (-PotaBench=true): time signature verification, log OTA_BENCH lines.
    if (BuildConfig.OTA_BENCH) {
      Thread { dev.ota.sdk.SigningBench.run().lines().forEach { dev.ota.sdk.OtaEngine.log(it) } }.start()
    }
  }
}
