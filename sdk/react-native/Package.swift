// swift-tools-version: 6.0
// Hand-written Swift Package Manager manifest for React Native 0.89's SPM mode (CocoaPods uses
// OtaReactNative.podspec). SPM can't compile Swift and Objective-C++ in one target, so the bridge and
// engine (Swift) and the TurboModule (Objective-C++) are two targets; only the .mm calls into Swift.
//
// React Native references this manifest through build/generated/autolinking/libs/OtaReactNative in the
// app, so the React package paths below are relative to that spot and the same for every app.

import PackageDescription

let package = Package(
    name: "OtaReactNative",
    platforms: [.iOS("15.1")],
    products: [
        .library(name: "OtaReactNative", targets: ["OtaReactNative", "OtaReactNativeTurboModule"]),
    ],
    dependencies: [
        .package(name: "ReactNative", path: "../../../../xcframeworks"),
        .package(name: "React-GeneratedCode", path: "../../../ios"),
    ],
    targets: [
        .target(
            name: "OtaReactNative",
            path: "ios",
            exclude: ["OtaModule.mm"],
            sources: ["OtaBridge.swift", "Engine"]
        ),
        .target(
            name: "OtaReactNativeTurboModule",
            dependencies: [
                "OtaReactNative",
                .product(name: "ReactHeaders", package: "ReactNative"),
                .product(name: "ReactNativeHeaders", package: "ReactNative"),
                .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
                .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
            ],
            path: ".",
            sources: ["ios/OtaModule.mm"],
            publicHeadersPath: "ios",
            cSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1"), .headerSearchPath("."), .unsafeFlags(["-include", "react-native-spm-prefix.h"])],
            cxxSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1"), .headerSearchPath("."), .unsafeFlags(["-include", "react-native-spm-prefix.h"]), .define("DEBUG", .when(configuration: .debug)), .define("NDEBUG", .when(configuration: .release))],
            linkerSettings: [.linkedFramework("UIKit"), .linkedFramework("Foundation"), .linkedFramework("CoreGraphics")]
        ),
    ],
    swiftLanguageModes: [.v5],
    cxxLanguageStandard: .cxx20
)
