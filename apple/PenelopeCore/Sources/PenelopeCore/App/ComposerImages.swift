import Foundation

public enum ComposerImageSize: String, CaseIterable, Sendable {
    case small, standard, large, original

    var longEdge: Int? {
        switch self {
        case .small: 1024
        case .standard: 1600
        case .large: 2560
        case .original: nil
        }
    }

    var label: String {
        switch self {
        case .small: "小"
        case .standard: "標準"
        case .large: "大"
        case .original: "原寸"
        }
    }

    func encoding(_ original: HouseImageUpload, format: ComposerImageImport.Format, longEdge: Int) -> ComposerImageEncoding {
        let edge = min(self.longEdge ?? longEdge, longEdge)
        if format == .gif || (format != .heic && edge == longEdge) { return .original(original) }
        return .render(original, as: format == .png ? .png : .jpeg, longEdge: edge)
    }
}

public enum ComposerImageEncoding: Equatable, Sendable {
    public enum Format: Sendable { case png, jpeg }

    case original(HouseImageUpload)
    case render(HouseImageUpload, as: Format, longEdge: Int)
}

public enum ComposerImageImport: Equatable, Sendable {
    public static let maximumCount = ContractLimits.replyImagesMax
    public static let maximumBytes = ContractLimits.replyImageMaxBytes

    case image(name: String, data: Data, preview: Data, longEdge: Int)
    case heic(name: String, data: Data, preview: Data, longEdge: Int)
    case rejected(Problem)

    public enum Problem: Error, Equatable, Sendable {
        case tooLarge, unsupportedFormat, invalidName, unreadable
    }

    public enum Format: String, Sendable {
        case png, jpeg, gif, webp, heic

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
        case .image(let name, let data, let preview, let longEdge):
            return Self.attachment(id, name, data, preview, longEdge, format: Format(data: data))
        case .heic(let name, let data, let preview, let longEdge):
            return Self.attachment(id, name, data, preview, longEdge, format: .heic)
        }
    }

    private static func attachment(_ id: String, _ name: String, _ data: Data, _ preview: Data, _ longEdge: Int,
        format: Format?) -> Result<DraftImage, Problem> {
        guard data.count <= maximumBytes else { return .failure(.tooLarge) }
        guard let format else { return .failure(.unsupportedFormat) }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, name.utf16.count <= 255,
            name != ".", name != "..", !name.unicodeScalars.contains(where: {
                $0 == "/" || $0 == "\\" || $0.value <= 0x1f || $0.value == 0x7f
            }) else { return .failure(.invalidName) }
        return .success(DraftImage(id: id, original: HouseImageUpload(name: name, data: data), preview: preview,
            format: format, longEdge: longEdge))
    }
}

struct DraftImage: Equatable, Sendable {
    let id: String
    let original: HouseImageUpload
    let preview: Data
    let format: ComposerImageImport.Format
    let longEdge: Int
}
