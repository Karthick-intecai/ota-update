pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "ota-sdk-android"
include(":ota-sdk")
include(":ota-observability-core")
project(":ota-observability-core").projectDir = file("../observability/android/core")
