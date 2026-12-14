import Foundation

public struct CameraPreferences: Equatable, Sendable {
    public var depth: Bool
    public var groundShadow: Bool
    public var matchLight: Bool

    public init(depth: Bool = true, groundShadow: Bool = true, matchLight: Bool = true) {
        self.depth = depth
        self.groundShadow = groundShadow
        self.matchLight = matchLight
    }
}

public struct CameraDepthSupport: Equatable, Sendable {
    public let lidar: Bool
    public let live: Bool

    public init(lidar: Bool, live: Bool) {
        self.lidar = lidar
        self.live = live
    }
}

public struct CameraDistance: Equatable, Comparable, Sendable {
    public static let nearest = 0.5
    public static let farthest = 5.0
    public static let standard = 2.0
    public static let occlusionFeather = 0.05

    public let meters: Double

    public init(meters: Double) {
        self.meters = meters.isFinite ? min(Self.farthest, max(Self.nearest, meters)) : Self.standard
    }

    public init(position: Double) {
        let meters = position.isFinite
            ? Self.nearest * pow(Self.farthest / Self.nearest, min(1, max(0, position)))
            : Self.standard
        self.init(meters: meters)
    }

    public var position: Double {
        log(meters / Self.nearest) / log(Self.farthest / Self.nearest)
    }

    public var occluderLimit: Double { meters - max(0.15, 0.1 * meters) }

    public func visibility(at depth: Double) -> Double {
        guard depth.isFinite, depth > 0, depth <= Self.farthest else { return 1 }
        let limit = occluderLimit
        let start = limit - Self.occlusionFeather
        let t = min(1, max(0, (depth - start) / (limit - start)))
        return t * t * (3 - 2 * t)
    }

    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.meters < rhs.meters }
}

public struct CameraPoint: Equatable, Sendable {
    public let x: Double
    public let y: Double

    public init(x: Double, y: Double) {
        self.x = min(1, max(0, x))
        self.y = min(1, max(0, y))
    }
}

public enum CameraDepthReading: Equatable, Sendable {
    case meters(Double)
    case beyond
    case none
}

public struct CameraShadow: Equatable, Sendable {
    public let rect: CameraRect
    public let blur: Double
    public let opacity: Double

    public init(figureRect rect: CameraRect, distance: CameraDistance) {
        let aspect = CameraPlacement.filmAspect
        let eyeHeight = 1.4
        let flattening = 0.6 * eyeHeight / hypot(eyeHeight, distance.meters)
        let width = 0.3 * rect.height / aspect
        let height = width * flattening * aspect
        self.rect = CameraRect(x: rect.x + (rect.width - width) / 2, y: rect.y + rect.height - 0.8 * height,
            width: width, height: height)
        blur = 0.15 * width
        opacity = 0.45
    }
}
