import Foundation
import os

/// Reports an app's crashes and handled errors to your own server.
public enum Nazarbead {
  private static let tracker = OSAllocatedUnfairLock<Tracker?>(initialState: nil)

  /// Starts receiving crashes, and sends the reports that earlier launches could not.
  ///
  /// - Parameters:
  ///   - app: The app's name, which the server must accept.
  ///   - version: The version and build, such as `3.2 (41)`.
  ///   - endpoint: The address that receives reports, such as `https://shop.example/__errors`.
  public static func start(app: String, version: String, endpoint: URL) {
    let folder = URL.applicationSupportDirectory.appending(path: "nazarbead", directoryHint: .isDirectory)
    let started = Tracker(app: app, version: version, outbox: Outbox(folder: folder, endpoint: endpoint))
    let isFirst = tracker.withLock { current in
      guard current == nil else { return false }
      current = started
      return true
    }
    if isFirst {
      started.start()
    }
  }

  /// Reports an error that the app handled. Does nothing before `start`, and stops after 20 errors per launch.
  @inline(never)
  public static func capture(_ error: any Error) {
    guard let tracker = tracker.withLock({ $0 }) else { return }
    tracker.capture(error, addresses: Thread.callStackReturnAddresses.dropFirst().map(\.uintValue))
  }
}

final class Tracker: Sendable {
  private static let maxCaptured = 20

  private let app: String
  private let version: String
  private let outbox: Outbox
  private let captured = OSAllocatedUnfairLock(initialState: 0)

  init(app: String, version: String, outbox: Outbox) {
    self.app = app
    self.version = version
    self.outbox = outbox
  }

  func start() {
    receiveCrashes { [self] crash in
      outbox.save(crash.report(app: app, version: version))
      Task.detached(priority: .utility) { [outbox] in await outbox.send() }
    }
    Task.detached(priority: .utility) { [outbox] in await outbox.send() }
  }

  func capture(_ error: any Error, addresses: [UInt]) {
    if error is CancellationError || (error as? URLError)?.code == .cancelled {
      return
    }

    let isAllowed = captured.withLock { count in
      count += 1
      return count <= Self.maxCaptured
    }
    guard isAllowed else { return }

    let described = Report.Cause.chain(of: error)
    let date = Date.now
    Task.detached(priority: .utility) { [self] in
      outbox.save(
        Report(
          app: app,
          version: version,
          type: described[0].type,
          message: described[0].message,
          stack: Report.Frame.stack(at: addresses),
          at: date,
          causes: Array(described.dropFirst()),
          system: Device.system
        )
      )
      await outbox.send()
    }
  }
}
