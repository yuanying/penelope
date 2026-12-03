import Foundation
import Testing

@testable import PenelopeCore

struct ComposerImagesTests {
    private let jpeg = HouseImageUpload(name: "photo.jpg", data: Data([0xff, 0xd8, 0xff]))

    @Test func standardDownsizesOnlyPhotosAboveItsLimit() {
        #expect(ComposerImageSize.standard.encoding(jpeg, format: .jpeg, longEdge: 1601)
            == .render(jpeg, as: .jpeg, longEdge: 1600))
        #expect(ComposerImageSize.standard.encoding(jpeg, format: .jpeg, longEdge: 1600) == .original(jpeg))
        #expect(ComposerImageSize.standard.encoding(jpeg, format: .jpeg, longEdge: 800) == .original(jpeg))
    }

    @Test func largeGIFsKeepTheirOriginalAnimationBytes() {
        let gif = HouseImageUpload(name: "animation.gif", data: Data("GIF89a".utf8))
        #expect(ComposerImageSize.small.encoding(gif, format: .gif, longEdge: 2000) == .original(gif))
    }

    @Test func originalSizeKeepsNativeImageBytes() {
        #expect(ComposerImageSize.original.encoding(jpeg, format: .jpeg, longEdge: 4096) == .original(jpeg))
    }

    @Test func originalSizeStillConvertsHEICForUploadWithoutShrinking() {
        let heic = HouseImageUpload(name: "photo.heic", data: Data("ftypheic".utf8))
        #expect(ComposerImageSize.original.encoding(heic, format: .heic, longEdge: 6000)
            == .render(heic, as: .jpeg, longEdge: 6000))
    }
}
