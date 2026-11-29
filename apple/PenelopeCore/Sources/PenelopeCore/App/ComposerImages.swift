import Foundation

public enum ComposerImageImport: Equatable, Sendable {
    public static let maximumCount = 4
    public static let maximumBytes = 10 * 1024 * 1024

    case image(name: String, data: Data, preview: Data)
    case rejected(Problem)

    public enum Problem: Error, Equatable, Sendable {
        case tooLarge, unsupportedFormat, invalidName, unreadable
    }

    public enum Format: String, Sendable {
        case png, jpeg, gif, webp

        public init?(data: Data) {
            let header = data.prefix(12)
            if header.starts(with: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) { self = .png }
            else if header.starts(with: [0xff, 0xd8, 0xff]) { self = .jpeg }
            else if header.starts(with: "GIF87a".utf8) || header.starts(with: "GIF89a".utf8) { self = .gif }
            else if header.starts(with: "RIFF".utf8), header.dropFirst(8).elementsEqual("WEBP".utf8) { self = .webp }
            else { return nil }
        }
    }

    func attachment(id: String) -> Result<DraftImage, Problem> {
        switch self {
        case .rejected(let problem): return .failure(problem)
        case .image(let name, let data, let preview):
            guard data.count <= Self.maximumBytes else { return .failure(.tooLarge) }
            guard Format(data: data) != nil else { return .failure(.unsupportedFormat) }
            guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, name.utf16.count <= 255,
                name != ".", name != "..", !name.unicodeScalars.contains(where: {
                    $0 == "/" || $0 == "\\" || $0.value <= 0x1f || $0.value == 0x7f
                }) else { return .failure(.invalidName) }
            return .success(DraftImage(id: id, upload: HouseImageUpload(name: name, data: data), preview: preview))
        }
    }
}

struct DraftImage: Equatable, Sendable {
    let id: String
    let upload: HouseImageUpload
    let preview: Data
}
