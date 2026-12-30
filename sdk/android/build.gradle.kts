plugins {
    id("com.android.library") version "9.5.3" apply false
    id("org.jlleitschuh.gradle.ktlint") version "15.0.1" apply false
}

// The shared wire-format vectors (sdk/test-vectors), for every module's JVM tests.
subprojects {
    tasks.withType<Test>().configureEach {
        systemProperty("ota.vectors", rootDir.resolve("../test-vectors").absolutePath)
    }
}
