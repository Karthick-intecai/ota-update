plugins {
    id("com.android.library")
    id("org.jlleitschuh.gradle.ktlint")
}

// RN-free crash reporting core of @ota/observability. Nothing here may point outside this package.
android {
    namespace = "dev.ota.observability"
    compileSdk = 36
    defaultConfig { minSdk = 24 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
