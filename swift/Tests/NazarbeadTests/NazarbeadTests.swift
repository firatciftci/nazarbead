import Foundation
import Testing

@testable import Nazarbead

private enum CartError: Error {
  case empty(count: Int)
}

private struct Request: Sendable {
  var url: URL?
  var body: Data?
}

private actor Server {
  private(set) var requests: [Request] = []
  var status = 204

  func receive(_ request: URLRequest) -> Int {
    requests.append(Request(url: request.url, body: request.httpBody))
    return status
  }

  func set(status: Int) {
    self.status = status
  }
}

private let endpoint = URL(string: "https://shop.example/__errors")!
private let date = Date(timeIntervalSince1970: 1_796_119_200)

private func makeFolder() -> URL {
  URL.temporaryDirectory.appending(path: "nazarbead-\(UUID().uuidString)", directoryHint: .isDirectory)
}

private func saved(in folder: URL) -> [Report] {
  let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
  return files.sorted { $0.lastPathComponent < $1.lastPathComponent }
    .compactMap { try? JSONDecoder().decode(Report.self, from: Data(contentsOf: $0)) }
}

private func report(_ message: String) -> Report {
  Report(app: "shop", version: "1", type: "Error", message: message, stack: [], at: date, system: "iOS 27.3")
}

private func callStack(_ frames: [(name: String, uuid: String, offset: UInt64, address: UInt64)]) throws -> Data {
  var tree: [[String: Any]] = []
  for frame in frames.reversed() {
    var current: [String: Any] = [
      "binaryName": frame.name, "binaryUUID": frame.uuid, "offsetIntoBinaryTextSegment": frame.offset,
      "address": frame.address, "sampleCount": 1,
    ]
    if !tree.isEmpty {
      current["subFrames"] = tree
    }
    tree = [current]
  }

  return try JSONSerialization.data(withJSONObject: [
    "callStackPerThread": true,
    "callStacks": [
      ["threadAttributed": false, "callStackRootFrames": []],
      ["threadAttributed": true, "callStackRootFrames": tree],
    ],
  ])
}

private func crash(_ tree: Data) -> Crash {
  Crash(
    version: "3.2", build: "41", system: Crash.describe(system: "iPhone OS 27.3 (25D125)", model: "iPhone18,1"),
    date: date, exceptionType: 6, signal: 5, terminationReason: "Namespace SIGNAL, Code 5 Trace/BPT trap: 5",
    frames: Crash.frames(from: tree))
}

private let app = "4C4C44BE-5555-3144-A1B1-9D0C5B7A2C11"
private let library = "0A1B2C3D-5555-3144-A1B1-9D0C5B7A2C11"

@Test func aCrashBecomesTheSharedSample() throws {
  let tree = try callStack([
    ("Shop", app, 4_295_012_345, 0x1_0400_0000 + 4_295_012_345),
    ("libswiftCore.dylib", library, 88120, 0x1_9000_0000 + 88120),
  ])
  var result = crash(tree).report(app: "shop-ios", version: "3.2 (41)")
  result.stack[0].own = Report.Frame.isOwn("Shop", executable: "Shop")
  let sample = URL(filePath: #filePath).appending(path: "../../../../samples/ios.json").standardized
  let expected = try JSONSerialization.jsonObject(with: Data(contentsOf: sample)) as? NSDictionary
  let actual = try JSONSerialization.jsonObject(with: JSONEncoder().encode(result)) as? NSDictionary
  #expect(actual == expected)
}

@Test func aLoadAddressInsteadOfAnOffsetIsCorrected() throws {
  let tree = try callStack([("Shop", app, 0x1_0400_0000, 0x1_0400_0804)])
  #expect(crash(tree).report(app: "shop", version: "1").stack[0].function == "\(app)+2052")
}

@Test func aStackThatStartsAtItsThreadIsTurnedAround() throws {
  let tree = try callStack([("dyld", library, 1, 0x4001), ("Shop", app, 2, 0x4002)])
  #expect(crash(tree).report(app: "shop", version: "1").stack.map(\.file) == ["Shop", "dyld"])
}

@Test func aFrameRepeatedForInlinedFunctionsIsReportedOnce() throws {
  let tree = try callStack([("Shop", app, 1, 0x4001), ("Shop", app, 1, 0x4001), ("Shop", app, 2, 0x4002)])
  #expect(crash(tree).report(app: "shop", version: "1").stack.map(\.function) == ["\(app)+1", "\(app)+2"])
}

@Test func aDeepStackIsReadOnASmallThread() async throws {
  let frames = (0..<250).map { (name: "Shop", uuid: app, offset: UInt64($0), address: UInt64($0)) }
  let tree = try callStack(frames)
  let count = await withCheckedContinuation { continuation in
    let thread = Thread { continuation.resume(returning: Crash.frames(from: tree).count) }
    thread.stackSize = 512 * 1024
    thread.start()
  }
  #expect(count == 250)
  #expect(Crash.frames(from: Data("{".utf8)).isEmpty)
}

@Test func onlyTheAppItselfIsOwn() {
  #expect(Report.Frame.isOwn("Shop", executable: "Shop"))
  #expect(Report.Frame.isOwn("Shop.debug.dylib", executable: "Shop"))
  #expect(!Report.Frame.isOwn("ShopKit", executable: "Shop"))
}

@Test func anErrorIsDescribedWithItsCauses() {
  let cause = NSError(domain: "Disk", code: 28, userInfo: [NSLocalizedDescriptionKey: "Full"])
  let chain = Report.Cause.chain(of: NSError(domain: "Save", code: 1, userInfo: [NSUnderlyingErrorKey: cause]))
  #expect(chain.map(\.type) == ["Save", "Disk"])
  #expect(chain[1].message == "Disk 28: Full")
  let swift = Report.Cause.chain(of: CartError.empty(count: 2))[0]
  #expect(swift.type.contains("CartError"))
  #expect(swift.message == "empty(count: 2)")
}

@Test func aCapturedErrorStartsInTheFunctionThatCapturedIt() async throws {
  let folder = makeFolder()
  let server = Server()
  let outbox = Outbox(folder: folder, endpoint: endpoint) { await server.receive($0) }
  let tracker = Tracker(app: "shop", version: "1", outbox: outbox)
  tracker.capture(CartError.empty(count: 1), addresses: Thread.callStackReturnAddresses.map(\.uintValue))
  tracker.capture(CancellationError(), addresses: [])
  while await server.requests.isEmpty {
    try await Task.sleep(for: .milliseconds(10))
  }

  let request = try #require(await server.requests.first)
  let sent = try JSONDecoder().decode(Report.self, from: #require(request.body))
  #expect(request.url == endpoint)
  #expect(sent.stack.count > 3)
  #expect(sent.stack[0].file.lowercased().contains("nazarbead"))
  #expect(sent.stack[0].function?.wholeMatch(of: /[0-9A-F-]{36}\+[0-9]+/) != nil)
  #expect(sent.system.wholeMatch(of: /iOS \d+\.\d+(\.\d+)?, .+/) != nil)
}

@Test func reportsWaitOnDiskUntilTheServerHasThem() async {
  let folder = makeFolder()
  let server = Server()
  await server.set(status: 503)
  let outbox = Outbox(folder: folder, endpoint: endpoint) { await server.receive($0) }
  for index in 1...25 {
    outbox.save(report("\(index)"))
    usleep(1500)
  }
  #expect(saved(in: folder).map(\.message) == (6...25).map(String.init))
  await outbox.send()
  #expect(saved(in: folder).count == 20)
  #expect(await server.requests.count == 1)

  await server.set(status: 204)
  await outbox.send()
  #expect(saved(in: folder).isEmpty)
  #expect(await server.requests.count == 21)
}

@Test func anUnreachableServerLosesNothing() async {
  let folder = makeFolder()
  let outbox = Outbox(folder: folder, endpoint: endpoint) { _ in throw URLError(.notConnectedToInternet) }
  outbox.save(report("kept"))
  await outbox.send()
  #expect(saved(in: folder).map(\.message) == ["kept"])
}
