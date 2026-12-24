import Foundation

struct Report: Codable, Equatable, Sendable {
  struct Frame: Codable, Equatable, Sendable {
    var file: String
    var function: String?
    var own: Bool
  }

  struct Cause: Codable, Equatable, Sendable {
    var type: String
    var message: String
    var stack: [Frame] = []
  }

  static let maxFrames = 50
  private static let maxCauses = 4

  var format = 1
  var app: String
  var platform = "ios"
  var version: String
  var type: String
  var message: String
  var stack: [Frame]
  var at: String
  var count = 1
  var causes: [Cause]?
  var system: String

  init(
    app: String, version: String, type: String, message: String, stack: [Frame], at date: Date, causes: [Cause] = [],
    system: String
  ) {
    self.app = app
    self.version = version
    self.type = String(type.prefix(128))
    self.message = String(message.prefix(1000))
    self.stack = Array(stack.prefix(Self.maxFrames))
    at = date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    self.causes = causes.isEmpty ? nil : Array(causes.prefix(Self.maxCauses))
    self.system = system
  }
}

extension Report.Cause {
  /// Describes an error and the errors that led to it, starting with the error itself.
  static func chain(of error: any Error) -> [Self] {
    var chain: [Self] = []
    var current: (any Error)? = error
    while let error = current, chain.count < 5 {
      chain.append(Self(describing: error))
      current = (error as NSError).userInfo[NSUnderlyingErrorKey] as? any Error
    }
    return chain
  }

  private init(describing error: any Error) {
    let bridged = error as NSError
    let isBridged = Swift.type(of: error) is NSError.Type
    let message =
      if isBridged || (error is any CustomNSError && !(error is any LocalizedError)) {
        "\(bridged.domain) \(bridged.code): \(bridged.localizedDescription)"
      } else {
        (error as? any LocalizedError)?.errorDescription ?? String(describing: error)
      }
    self.init(
      type: isBridged ? bridged.domain : String(reflecting: Swift.type(of: error)),
      message: String(message.prefix(1000))
    )
  }
}
