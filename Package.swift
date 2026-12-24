// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "nazarbead",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "Nazarbead", targets: ["Nazarbead"])],
  targets: [
    .target(name: "Nazarbead", path: "swift/Sources/Nazarbead"),
    .testTarget(name: "NazarbeadTests", dependencies: ["Nazarbead"], path: "swift/Tests/NazarbeadTests"),
  ]
)
