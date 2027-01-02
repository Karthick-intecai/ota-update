// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "OtaUpdateEngine",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "OtaUpdateEngine", targets: ["OtaUpdateEngine"]),
    ],
    targets: [
        .target(name: "OtaUpdateEngine"),
        .testTarget(name: "OtaUpdateEngineTests", dependencies: ["OtaUpdateEngine"]),
    ]
)
