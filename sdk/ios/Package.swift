// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "OTASDK",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "OTASDK", targets: ["OTASDK"]),
    ],
    targets: [
        .target(name: "OTASDK"),
        .testTarget(name: "OTASDKTests", dependencies: ["OTASDK"]),
    ]
)
