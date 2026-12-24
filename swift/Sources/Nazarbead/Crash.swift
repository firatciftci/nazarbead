import Foundation
import MetricKit
import os

struct Crash: Sendable {
  struct Frame: Equatable, Sendable {
    var binary: String?
    var uuid: UUID?
    var offset: UInt64?
    var address: UInt64?
  }

  var version: String
  var build: String
  var system: String
  var date: Date
  var exceptionType: Int?
  var signal: Int?
  var terminationReason: String?
  var exceptionName: String?
  var exceptionMessage: String?
  var frames: [Frame]

  func report(app: String, version current: String, bundle: Bundle = .main) -> Report {
    let isCurrent =
      version == bundle.infoDictionary?["CFBundleShortVersionString"] as? String
      && build == bundle.infoDictionary?["CFBundleVersion"] as? String
    let reason = terminationReason.flatMap { $0.contains("SIGNAL") ? nil : $0 }
    let summary = [signal.map(Self.name(ofSignal:)), reason].compactMap(\.self).joined(separator: ", ")
    return Report(
      app: app,
      version: isCurrent ? current : "\(version) (\(build))",
      type: exceptionName ?? exceptionType.map(Self.name(ofException:)) ?? "Crash",
      message: exceptionMessage ?? summary,
      stack: Self.orderFromInnermost(Self.withoutRepeats(frames)).map(\.reported),
      at: date,
      system: system
    )
  }

  /// MetricKit repeats a frame for every function that the compiler inlined there. The server finds those by itself.
  private static func withoutRepeats(_ frames: [Frame]) -> [Frame] {
    var result: [Frame] = []
    for frame in frames where frame != result.last {
      result.append(frame)
    }
    return result
  }

  /// MetricKit does not document the order of a crash's frames. Every thread starts in one of these two libraries.
  private static func orderFromInnermost(_ frames: [Frame]) -> [Frame] {
    func isStart(_ frame: Frame?) -> Bool {
      ["dyld", "libsystem_pthread.dylib"].contains(frame?.binary)
    }
    return isStart(frames.first) && !isStart(frames.last) ? frames.reversed() : frames
  }

  private static func name(ofException type: Int) -> String {
    let names = [
      1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 4: "EXC_EMULATION", 5: "EXC_SOFTWARE",
      6: "EXC_BREAKPOINT", 7: "EXC_SYSCALL", 8: "EXC_MACH_SYSCALL", 9: "EXC_RPC_ALERT", 10: "EXC_CRASH",
      11: "EXC_RESOURCE", 12: "EXC_GUARD", 13: "EXC_CORPSE_NOTIFY",
    ]
    return names[type] ?? "EXC_\(type)"
  }

  private static func name(ofSignal signal: Int) -> String {
    let names = [
      Int(SIGILL): "SIGILL", Int(SIGTRAP): "SIGTRAP", Int(SIGABRT): "SIGABRT", Int(SIGFPE): "SIGFPE",
      Int(SIGKILL): "SIGKILL", Int(SIGBUS): "SIGBUS", Int(SIGSEGV): "SIGSEGV", Int(SIGSYS): "SIGSYS",
      Int(SIGPIPE): "SIGPIPE", Int(SIGTERM): "SIGTERM",
    ]
    return names[signal] ?? "signal \(signal)"
  }
}

extension Crash.Frame {
  private static let pageSize: UInt64 = 0x4000

  fileprivate var reported: Report.Frame {
    let name = binary ?? "unknown"
    guard let uuid, let offset else {
      return Report.Frame(file: name, function: nil, own: Report.Frame.isOwn(name))
    }

    return Report.Frame(binary: name, uuid: uuid, offset: textOffset(offset), own: Report.Frame.isOwn(name))
  }

  /// Some systems give the binary's load address here instead of the offset. Binaries load at whole pages.
  private func textOffset(_ offset: UInt64) -> UInt64 {
    guard let address, address >= offset, offset > 0, offset.isMultiple(of: Self.pageSize),
      !(address - offset).isMultiple(of: Self.pageSize)
    else { return offset }
    return address - offset
  }
}

extension Crash {
  /// Reads the thread that crashed from the JSON of an `MXCallStackTree`. Frames nest hundreds of levels deep,
  /// so they are walked one by one instead of decoded into types, which could run out of stack.
  static func frames(from json: Data) -> [Frame] {
    let tree = try? JSONSerialization.jsonObject(with: json) as? [String: Any]
    let threads = tree?["callStacks"] as? [[String: Any]]
    let thread = threads?.first { $0["threadAttributed"] as? Bool == true } ?? threads?.first
    var frames: [Frame] = []
    var next = (thread?["callStackRootFrames"] as? [[String: Any]])?.first
    while let frame = next {
      frames.append(
        Frame(
          binary: frame["binaryName"] as? String,
          uuid: (frame["binaryUUID"] as? String).flatMap(UUID.init(uuidString:)),
          offset: (frame["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value,
          address: (frame["address"] as? NSNumber)?.uint64Value
        ))
      next = (frame["subFrames"] as? [[String: Any]])?.first
    }
    return frames
  }
}

extension Crash {
  init(_ diagnostic: MXCrashDiagnostic, at date: Date) {
    let metadata = diagnostic.metaData
    self.init(
      version: diagnostic.applicationVersion,
      build: metadata.applicationBuildVersion,
      system: Self.describe(system: metadata.osVersion, model: metadata.deviceType),
      date: date,
      exceptionType: diagnostic.exceptionType?.intValue,
      signal: diagnostic.signal?.intValue,
      terminationReason: diagnostic.terminationReason,
      exceptionName: diagnostic.exceptionReason?.exceptionName,
      exceptionMessage: diagnostic.exceptionReason?.composedMessage,
      frames: Self.frames(from: diagnostic.callStackTree.jsonRepresentation())
    )
  }

  /// Turns "iPhone OS 26.1 (23B85)" into "iOS 26.1, iPhone18,1".
  static func describe(system: String, model: String) -> String {
    let version = system.split(separator: " ").first { $0.first?.isNumber == true } ?? "unknown"
    return "iOS \(version), \(model)"
  }
}

private final class CrashSubscriber: NSObject, MXMetricManagerSubscriber, Sendable {
  static let current = OSAllocatedUnfairLock<CrashSubscriber?>(initialState: nil)

  let receive: @Sendable (Crash) -> Void

  init(receive: @escaping @Sendable (Crash) -> Void) {
    self.receive = receive
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for payload in payloads {
      for diagnostic in payload.crashDiagnostics ?? [] {
        receive(Crash(diagnostic, at: payload.timeStampEnd))
      }
    }
  }
}

func receiveCrashes(_ receive: @escaping @Sendable (Crash) -> Void) {
  #if compiler(>=6.4)
    if #available(iOS 27, macOS 27, *) {
      Task.detached(priority: .utility) {
        let manager = MetricManager()
        for await report in manager.diagnosticReports {
          if case .crash(let diagnostic) = report.result {
            receive(Crash(diagnostic, in: report))
          }
        }
        withExtendedLifetime(manager) {}
      }
      return
    }
  #endif
  let subscriber = CrashSubscriber(receive: receive)
  CrashSubscriber.current.withLock { $0 = subscriber }
  MXMetricManager.shared.add(subscriber)
}

#if compiler(>=6.4)
  @available(iOS 27, macOS 27, *)
  extension Crash {
    init(_ diagnostic: CrashDiagnostic, in report: DiagnosticReport) {
      let tree = diagnostic.callStackTree
      let thread = tree.callStackThreads.first { $0.threadAttributed == true } ?? tree.callStackThreads.first
      var frames: [Frame] = []
      var next = thread?.rootFrames.first
      while let frame = next {
        frames.append(
          Frame(
            binary: frame.binaryName(from: tree), uuid: frame.binaryUUID, offset: frame.offsetIntoBinaryTextSegment,
            address: frame.address))
        next = frame.subFrames.first
      }

      let environment = report.environment
      self.init(
        version: environment.applicationVersion,
        build: environment.applicationBuildVersion,
        system: Self.describe(system: environment.osVersion.number, model: environment.deviceType),
        date: report.timeRange.end,
        exceptionType: diagnostic.exceptionType,
        signal: diagnostic.signal,
        terminationReason: diagnostic.terminationReason?.rawValue,
        exceptionName: diagnostic.exceptionReason?.exceptionName,
        exceptionMessage: diagnostic.exceptionReason?.composedMessage,
        frames: frames
      )
    }
  }
#endif
