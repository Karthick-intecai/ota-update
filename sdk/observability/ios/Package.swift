// swift-tools-version:5.9
import PackageDescription

// RN-free crash reporting core of @ota/observability, for `swift test`. The CocoaPods podspec at the
// package root builds the same Core sources for apps.
let package = Package(
    name: "OTAObservabilityCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "OTAObservabilityCore", targets: ["OTAObservabilityCore"]),
    ],
    dependencies: [
        .package(url: "https://github.com/kstenerud/KSCrash.git", exact: "2.6.1"),
    ],
    targets: [
        .target(
            name: "OTAObservabilityCore",
            dependencies: [.product(name: "Recording", package: "KSCrash")],
            path: "Core"
        ),
        .testTarget(
            name: "OTAObservabilityCoreTests",
            dependencies: ["OTAObservabilityCore"],
            path: "Tests/OTAObservabilityCoreTests"
        ),
    ]
)
