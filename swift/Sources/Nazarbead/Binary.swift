import Foundation
import MachO

enum Device {
  static let system = describe(system: ProcessInfo.processInfo.operatingSystemVersion, model: model)

  static func describe(system: OperatingSystemVersion, model: String) -> String {
    let patch = system.patchVersion == 0 ? "" : ".\(system.patchVersion)"
    return "iOS \(system.majorVersion).\(system.minorVersion)\(patch), \(model)"
  }

  private static var model: String {
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
      return simulated
    }

    var size = 0
    sysctlbyname("hw.machine", nil, &size, nil, 0)
    guard size > 1 else { return "unknown" }
    var name = [UInt8](repeating: 0, count: size)
    sysctlbyname("hw.machine", &name, &size, nil, 0)
    return String(decoding: name.prefix { $0 != 0 }, as: UTF8.self)
  }
}

extension Report.Frame {
  /// Xcode puts the code of debug builds in a library beside the executable.
  static func isOwn(_ binary: String, executable: String? = Bundle.main.executableURL?.lastPathComponent) -> Bool {
    guard let executable else { return false }
    return binary == executable || binary == "\(executable).debug.dylib"
  }

  init(binary: String, uuid: UUID, offset: UInt64, own: Bool) {
    self.init(file: binary, function: "\(uuid.uuidString)+\(offset)", own: own)
  }

  /// Finds the binary and offset of each return address. The first one is moved back into its call,
  /// because the first frame of every report is an exact place.
  static func stack(at addresses: [UInt]) -> [Self] {
    addresses.prefix(Report.maxFrames).enumerated().compactMap { index, address in
      var info = Dl_info()
      guard let pointer = UnsafeRawPointer(bitPattern: address), dladdr(pointer, &info) != 0,
        let base = info.dli_fbase, let path = info.dli_fname
      else { return nil }

      let name = URL(filePath: String(cString: path)).lastPathComponent
      let offset = UInt64(address - UInt(bitPattern: base)) - (index == 0 ? 1 : 0)
      guard let uuid = readUUID(of: base) else {
        return Self(file: name, function: nil, own: isOwn(name))
      }

      return Self(binary: name, uuid: uuid, offset: offset, own: isOwn(name))
    }
  }

  private static func readUUID(of base: UnsafeRawPointer) -> UUID? {
    let header = base.load(as: mach_header_64.self)
    guard header.magic == MH_MAGIC_64 else { return nil }

    var command = base + MemoryLayout<mach_header_64>.size
    for _ in 0..<header.ncmds {
      let current = command.load(as: load_command.self)
      if current.cmd == LC_UUID {
        return UUID(uuid: command.load(as: uuid_command.self).uuid)
      }
      command += Int(current.cmdsize)
    }
    return nil
  }
}
