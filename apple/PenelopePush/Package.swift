// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "PenelopePush",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "PenelopePush", targets: ["PenelopePush"])],
    dependencies: [.package(path: "../PenelopeCore")],
    targets: [
        .target(name: "PenelopePush", dependencies: ["PenelopeCore"]),
        .testTarget(name: "PenelopePushTests", dependencies: ["PenelopePush"]),
    ]
)
