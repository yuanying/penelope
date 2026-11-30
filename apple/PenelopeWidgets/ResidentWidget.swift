import AppIntents
import PenelopePush
import SwiftUI
import UIKit
import WidgetKit

struct ResidentWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: ResidentWidgetKind.name, intent: ChooseResidentIntent.self, provider: ResidentTimeline()) { entry in
            ResidentWidgetView(entry: entry)
        }
        .configurationDisplayName("住人のいる場所を開く")
        .description("住人の顔を押すと、その人のいる部屋か 1 対 1 を開きます。")
        .supportedFamilies([.accessoryCircular])
    }
}

struct ChooseResidentIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "住人を選ぶ"

    @Parameter(title: "住人") var resident: WidgetResident?

    static var parameterSummary: some ParameterSummary {
        Summary("住人: \(\.$resident)")
    }
}

struct WidgetResident: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "住人"
    static let defaultQuery = ResidentQuery()

    let id: String
    let name: String?

    var displayRepresentation: DisplayRepresentation {
        guard let name else { return .init(title: "見つからない住人") }
        return .init(title: "\(name)")
    }
}

struct ResidentQuery: EntityQuery {
    func suggestedEntities() async throws -> [WidgetResident] {
        let names = PushAvatarCache()?.widgetResidentNames() ?? [:]
        return names.keys.sorted { lhs, rhs in
            let order = names[lhs, default: ""].localizedStandardCompare(names[rhs, default: ""])
            return order == .orderedSame ? lhs < rhs : order == .orderedAscending
        }.map { WidgetResident(id: $0, name: names[$0]) }
    }

    func entities(for identifiers: [String]) async throws -> [WidgetResident] {
        let names = PushAvatarCache()?.widgetResidentNames() ?? [:]
        return identifiers.map { WidgetResident(id: $0, name: names[$0]) }
    }
}

private struct ResidentTimeline: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> ResidentEntry { ResidentEntry(date: .now) }

    func snapshot(for configuration: ChooseResidentIntent, in context: Context) async -> ResidentEntry {
        let resident: WidgetResident?
        if configuration.resident == nil && context.isPreview {
            resident = try? await ResidentQuery().suggestedEntities().first
        } else {
            resident = configuration.resident
        }
        return entry(for: resident?.id)
    }

    func timeline(for configuration: ChooseResidentIntent, in context: Context) async -> Timeline<ResidentEntry> {
        Timeline(entries: [entry(for: configuration.resident?.id)], policy: .never)
    }

    private func entry(for id: String?) -> ResidentEntry {
        guard let id else { return ResidentEntry(date: .now) }
        let cached = PushAvatarCache()?.widgetResident(id: id)
        return ResidentEntry(date: .now, id: id, name: cached?.name, face: cached?.face)
    }
}

private struct ResidentEntry: TimelineEntry {
    let date: Date
    var id: String?
    var name: String?
    var face: Data?
}

private struct ResidentWidgetView: View {
    let entry: ResidentEntry

    var body: some View {
        Group {
            if let id = entry.id {
                Button(intent: OpenResidentIntent(residentID: id)) { face }
                    .buttonStyle(.plain)
            } else {
                face
            }
        }
        .containerBackground(for: .widget) { AccessoryWidgetBackground() }
    }

    private var face: some View {
        Group {
            if let bytes = entry.face, let image = UIImage(data: bytes) {
                Image(uiImage: image)
                    .resizable()
                    .widgetAccentedRenderingMode(.fullColor)
                    .scaledToFill()
            } else if let initial = entry.name?.first {
                Text(String(initial)).font(.title.bold())
            } else {
                Image(systemName: "person.crop.circle").font(.title)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipShape(Circle())
        .accessibilityLabel(entry.name.map { Text("\($0) のいる場所を開く") } ?? Text("住人のウィジェット"))
    }
}
