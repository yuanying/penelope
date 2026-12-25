import A2UICore
import A2UIJSON
import A2UISwiftUI
import BasicCatalog
import BasicCatalogSwiftUI
import JSONSchema
import OrderedJSON
import PenelopeCore
import SwiftUI

struct WidgetContentView: View {
    // Keep the previous body and its height while a new revision is being prepared.
    @State private var shown: (version: WidgetVersion, result: Result<MessageProcessor, WidgetRendering.Problem>)?
    let content: WidgetFrameProps.Content
    let viewportHeight: CGFloat
    let endVisible: AppEvent?
    let send: EventSink

    var body: some View {
        bodyContent.task(id: content.version) {
            guard shown?.version != content.version,
                let result = await WidgetRendering.render(content.json), !Task.isCancelled else { return }
            shown = (content.version, result)
        }
    }

    @ViewBuilder private var bodyContent: some View {
        switch shown?.result {
        case nil:
            // Don't expose the end of a later widget while this one's height is unknown.
            ProgressView()
                .frame(height: viewportHeight, alignment: .top)
        case .success(let processor):
            if let model = processor.surfaceGroupModel.surfacesMap["widget"] {
                Surface(viewModel: model, catalog: WidgetRendering.catalog)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                    .backgroundPreferenceValue(MoreRows.self) { more in
                        if !more, shown?.version == content.version, let endVisible {
                            Color.clear.frame(height: 1).accessibilityHidden(true)
                                .onScrollVisibilityChange(threshold: 1) { if $0 { send(endVisible) } }
                                .id(content.version)
                                .frame(maxHeight: .infinity, alignment: .bottom)
                        }
                    }
            }
        case .failure(.unsupported): Text("この Widget を見るにはアプリの更新が必要です")
        case .failure(.invalid): Text("この置きものを表示できません。")
        }
    }
}

@MainActor
private enum WidgetRendering {
    enum Problem: Error { case unsupported, invalid }

    static func render(_ data: Data) async -> Result<MessageProcessor, Problem>? {
        do {
            let messages = try await prepare(data, catalogID: catalog.id, names: Set(catalog.components.keys))
            guard !Task.isCancelled else { return nil }
            let processor = MessageProcessor(catalogs: [catalog], validationConfig: .strict)
            try processor.processMessages(messages)
            guard let root = processor.surfaceGroupModel.surfacesMap["widget"]?.rootNode else { throw Problem.invalid }
            try checkTree(root)
            return .success(processor)
        } catch Problem.unsupported { return .failure(.unsupported) }
        catch { return .failure(.invalid) }
    }

    @concurrent
    private static func prepare(_ data: Data, catalogID: String, names: Set<String>) async throws -> JSONValue {
        let item = try JSONDecoder().decode(JSONValue.self, from: data)
        guard case .array(let components) = item.objectValue?["components"],
            let values = item.objectValue?["data"], case .object = values else { throw Problem.invalid }
        for component in components {
            guard let name = component.objectValue?["component"]?.stringValue else { throw Problem.invalid }
            guard names.contains(name) else { throw Problem.unsupported }
            try Self.checkCalls(component)
        }
        return .array([
            .object(["version": .string("1.0"), "createSurface": .object([
                "surfaceId": .string("widget"), "catalogId": .string(catalogID)])]),
            .object(["version": .string("1.0"), "updateDataModel": .object([
                "surfaceId": .string("widget"), "path": .string("/"), "value": values])]),
            .object(["version": .string("1.0"), "updateComponents": .object([
                "surfaceId": .string("widget"), "components": .array(components)])]),
        ])
    }

    private static func checkTree(_ node: Node) throws {
        guard node.state == .resolved else { throw Problem.invalid }
        for child in node.allChildNodes { try checkTree(child) }
    }

    nonisolated private static let functions: Set<String> = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"]

    // Strict validation does not inspect interpolations, and the engine adds @index to its catalog.
    nonisolated private static func checkCalls(_ value: JSONValue) throws {
        switch value {
        case .array(let array):
            for child in array { try checkCalls(child) }
        case .object(let fields):
            for key in ["@call", "call"] {
                guard let name = fields[key]?.stringValue else { continue }
                guard functions.contains(name) else { throw Problem.unsupported }
                if name == "formatString" {
                    guard let template = fields["args"]?.objectValue?["value"]?.stringValue else { throw Problem.invalid }
                    for part in try ExpressionParser().parse(template) { try checkCalls(part) }
                }
            }
            for child in fields.values { try checkCalls(child) }
        default: break
        }
    }

    static let catalog: Catalog<ComponentImplementation> = {
        let basic = BasicCatalogImplementation.v10Components.compactMap { component -> ComponentImplementation? in
            switch component.name {
            case "Text":
                return ComponentImplementation(api: component) { node in
                    Text(verbatim: node.string(for: "text") ?? "")
                        .font(node.string(for: "variant") == "caption" ? .caption : .body)
                        .foregroundStyle(node.string(for: "variant") == "caption" ? Palette.textSecondary : Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case "List":
                // Let the sheet scroll the entire body. A nested viewport would hide the true end.
                return ComponentImplementation(api: component) { node in
                    Group {
                        if node.string(for: "direction") == "horizontal" { A2UIRow(node: node) }
                        else { WidgetList(node: node) }
                    }
                }
            case "Row", "Column", "Card", "Divider": return component
            default: return nil
            }
        }
        let string = A2UICommonSchema.v10URI(for: "DynamicString")
        let number = A2UICommonSchema.v10URI(for: "DynamicNumber")
        let badge = ComponentImplementation(name: "Badge", schema: try! Schema(instance: """
            {"type":"object","properties":{"text":{"$ref":"\(string)"},
             "tone":{"$ref":"\(string)"}},"required":["text","tone"],"additionalProperties":false}
            """, remoteSchemas: A2UICommonSchema.allSchemas)) { node in
            let color: Color = switch node.string(for: "tone") {
            case "info": Palette.info
            case "success": .green
            case "warning": Palette.onWarningMuted
            case "danger": Palette.danger
            default: Palette.textSecondary
            }
            return Text(verbatim: node.string(for: "text") ?? "")
                .font(.caption.weight(.medium)).foregroundStyle(color)
                .padding(.horizontal, 8).padding(.vertical, 3).background(color.opacity(0.13), in: Capsule())
        }
        let progress = ComponentImplementation(name: "Progress", schema: try! Schema(instance: """
            {"type":"object","properties":{"value":{"$ref":"\(number)"}},
             "required":["value"],"additionalProperties":false}
            """, remoteSchemas: A2UICommonSchema.allSchemas)) { node in
            ProgressView(value: min(100, max(0, node.double(for: "value") ?? 0)), total: 100)
                .progressViewStyle(.linear).tint(Palette.textSecondary)
        }
        let allowed = V10BasicFunctions.allFunctions.filter { functions.contains($0.api.name) && $0.api.name != "formatDate" }
        return Catalog(id: "https://example.com/house/widgets", protocolVersion: "1.0",
            components: basic + [badge, progress], functions: allowed + [LocalDate()])
    }()
}

private struct MoreRows: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

private struct WidgetList: View {
    let node: Node
    // A sheet List measures even offscreen children of a LazyVStack. Lay out roughly
    // one screen of text at a time and keep the end marker off unfinished bodies.
    private static let pageSize = 24
    @State private var limit = pageSize

    var body: some View {
        let children = node.children(for: "children")
        let align = node.string(for: "align") ?? "stretch"
        let horizontal: HorizontalAlignment = align == "center" ? .center : align == "end" ? .trailing : .leading
        VStack(alignment: horizontal, spacing: 8) {
            ForEach(children.prefix(limit)) { child in
                ComponentNodeView(node: child)
                    .frame(maxWidth: align == "stretch" ? .infinity : nil, alignment: .leading)
            }
            if children.count > limit {
                ProgressView()
                    .preference(key: MoreRows.self, value: true)
                    .onScrollVisibilityChange { if $0 { limit += Self.pageSize } }
                    .id(limit)
            }
        }
        .a2uiAccessibilityElement(for: node, children: .contain)
    }
}

private struct LocalDate: FunctionImplementation {
    let original = FormatDateFunction()
    var api: FunctionAPI { original.api }

    @MainActor
    func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
        guard arguments["format"]?.stringValue != "ISO", let value = arguments["value"]?.stringValue,
            value.range(of: #"(Z|[+-][0-9]{2}:[0-9]{2})$"#, options: [.regularExpression, .caseInsensitive]) != nil else {
            return try original.evaluate(arguments: arguments, context: context)
        }
        // A2UI normalizes optional seconds and fractions to a UTC timestamp with milliseconds.
        let iso = try original.evaluate(arguments: ["value": .string(value), "format": .string("ISO")], context: context)
        guard let text = iso.stringValue, let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text)
            else { return .string("") }
        var args = arguments
        args["value"] = .string(date.ISO8601Format(.init(includingFractionalSeconds: true, timeZone: .current)))
        return try original.evaluate(arguments: args, context: context)
    }
}
