plugins {
    id("com.android.library")
    id("org.jlleitschuh.gradle.ktlint")
}

android {
    namespace = "dev.ota.sdk"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
        buildConfigField("boolean", "OTA_FAULT_INJECTION", project.findProperty("otaFaultInjection")?.toString() ?: "false")
        buildConfigField("boolean", "OTA_NO_BOUNCYCASTLE", project.findProperty("otaNoBouncyCastle")?.toString() ?: "false")
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

tasks.withType<Test>().configureEach {
    systemProperty("ota.vectors", rootDir.resolve("../test-vectors").absolutePath)
}
