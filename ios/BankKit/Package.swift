// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "BankKit",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "BankKit", targets: ["BankKit"])],
  targets: [
    .target(name: "BankKit"),
    .testTarget(name: "BankKitTests", dependencies: ["BankKit"]),
  ]
)

// Apple's platforms come with CryptoKit. This is the same library for running the tests on Linux.
#if os(Linux)
  package.dependencies.append(
    .package(url: "https://github.com/apple/swift-crypto.git", from: "4.0.0"))
  package.targets[0].dependencies.append(.product(name: "Crypto", package: "swift-crypto"))
#endif
