// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "PenelopeDepth",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "PenelopeDepth", targets: ["PenelopeDepth"])],
    dependencies: [.package(path: "../PenelopeCore")],
    targets: [
        .target(name: "PenelopeDepth", dependencies: ["PenelopeCore"]),
        .testTarget(name: "PenelopeDepthTests", dependencies: ["PenelopeDepth", "PenelopeCore"]),
    ]
)
