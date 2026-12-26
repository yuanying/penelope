import Foundation

struct MediaCache: Equatable, Sendable {
    enum Entry: Equatable, Sendable { case loading(Int), bytes(Data), unavailable }

    var entries: [HouseMedia: Entry] = [:]
}

extension AppReduction {
    mutating func reduceMedia() {
        guard case .connected = state.session else {
            state.media = MediaCache()
            return
        }
        if talkIsRestarting {
            state.media.entries = state.media.entries.filter { key, value in
                if case .sample = key { return false }
                if case .bytes = value { return true }
                return false
            }
        }
        switch event {
        case .mediaNeeded(let media):
            if state.connection != nil, !state.inBackground, state.media.entries[media] == nil {
                state.media.entries[media] = .loading(state.generation)
                request(.media(media))
            }
        case .showImage(let id):
            if let id, state.media.entries[.attachment(id)] == .unavailable { state.media.entries[.attachment(id)] = nil }
        case .requestFinished(state.generation, .media(let media), let result) where !state.inBackground:
            guard state.media.entries[media] == .loading(state.generation) else { break }
            if case .media(let bytes) = result { state.media.entries[media] = .bytes(bytes) }
            else { state.media.entries[media] = .unavailable }
        default: break
        }
        if state.navigation.widgetSheet != previous.navigation.widgetSheet || state.widgets.items != previous.widgets.items {
            let expanded = state.navigation.widgetSheet?.expanded ?? []
            let images = Set(state.widgets.items.filter { expanded.contains($0.id) }.flatMap { $0.images.values.map(\.id) })
            state.media.entries = state.media.entries.filter { key, _ in
                if case .widgetImage(let id) = key { return images.contains(id) }
                return true
            }
        }
        let retained = state.navigation.retained
        if retained != previous.navigation.retained {
            var attachments: Set<String> = []
            for ref in retained.values {
                guard let log = state.talk.logs[ref] else { continue }
                for row in log.rows.values {
                    for image in row.images ?? [] { attachments.insert(image.id) }
                }
            }
            state.media.entries = state.media.entries.filter { key, _ in
                switch key {
                case .avatar, .widgetImage: true
                case .attachment(let id): attachments.contains(id)
                case .sample: false
                }
            }
        }
    }
}
