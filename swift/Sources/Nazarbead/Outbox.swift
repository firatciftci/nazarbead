import Foundation

/// Keeps reports on disk until the server has them.
actor Outbox {
  typealias Post = @Sendable (URLRequest) async throws -> Int

  private static let maxSaved = 20

  private let folder: URL
  private let endpoint: URL
  private let post: Post
  private var isSending = false
  private var hasMore = false

  init(
    folder: URL, endpoint: URL,
    post: @escaping Post = { request in
      let (_, response) = try await URLSession.shared.data(for: request)
      return (response as? HTTPURLResponse)?.statusCode ?? 500
    }
  ) {
    self.folder = folder
    self.endpoint = endpoint
    self.post = post
  }

  nonisolated func save(_ report: Report) {
    guard let data = try? JSONEncoder().encode(report) else { return }

    let time = String(Int(Date.now.timeIntervalSince1970 * 1000))
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? data.write(to: folder.appending(path: "\(time)-\(UUID().uuidString).json"), options: .atomic)
    for file in files().dropLast(Self.maxSaved) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  func send() async {
    hasMore = true
    guard !isSending else { return }

    isSending = true
    defer { isSending = false }
    while hasMore {
      hasMore = false
      for file in files() {
        guard let body = try? Data(contentsOf: file) else { continue }

        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = body
        guard let status = try? await post(request), status < 500, status != 429 else { return }
        try? FileManager.default.removeItem(at: file)
      }
    }
  }

  private nonisolated func files() -> [URL] {
    let found = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    return (found ?? []).filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
  }
}
