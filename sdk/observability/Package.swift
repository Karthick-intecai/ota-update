// swift-tools-version: 6.0
// Hand-written Swift Package Manager manifest for React Native 0.89's SPM mode (CocoaPods uses
// OtaObservability.podspec; ios/Package.swift is only for `swift test` of the core). SPM can't compile
// Swift and Objective-C++ in one target, so the crash core and bridge (Swift) and the TurboModule
// (Objective-C++) are two targets; only the .mm calls into Swift.
//
// React Native references this manifest through build/generated/autolinking/libs/OtaObservability in
// the app, so the React package paths below are relative to that spot and the same for every app.

import PackageDescription

let package = Package(
    name: "OtaObservability",
    platforms: [.iOS("15.1")],
    products: [
        .library(name: "OtaObservability", targets: ["OtaObservability", "OtaObservabilityTurboModule"]),
    ],
    dependencies: [
        .package(name: "ReactNative", path: "../../../../xcframeworks"),
        .package(name: "React-GeneratedCode", path: "../../../ios"),
        .package(url: "https://github.com/kstenerud/KSCrash.git", exact: "2.6.1"),
    ],
    targets: [
        .target(
            name: "OtaObservability",
            dependencies: [.product(name: "Recording", package: "KSCrash")],
            path: "ios",
            sources: ["Core", "RN/ObservabilityBridge.swift"],
            linkerSettings: [.linkedLibrary("z")]
        ),
        .target(
            name: "OtaObservabilityTurboModule",
            dependencies: [
                "OtaObservability",
                .product(name: "ReactHeaders", package: "ReactNative"),
                .product(name: "ReactNativeHeaders", package: "ReactNative"),
                .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
                .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
            ],
            path: ".",
            sources: ["ios/RN/ObservabilityModule.mm"],
            publicHeadersPath: "ios/RN",
            cSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1"), .headerSearchPath("."), .unsafeFlags(["-include", "react-native-spm-prefix.h"])],
            cxxSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1"), .headerSearchPath("."), .unsafeFlags(["-include", "react-native-spm-prefix.h"]), .define("DEBUG", .when(configuration: .debug)), .define("NDEBUG", .when(configuration: .release))],
            linkerSettings: [.linkedFramework("UIKit"), .linkedFramework("Foundation"), .linkedFramework("CoreGraphics")]
        ),
    ],
    swiftLanguageModes: [.v5],
    cxxLanguageStandard: .cxx20
)
