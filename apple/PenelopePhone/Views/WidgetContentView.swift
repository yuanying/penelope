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
    // SwiftUI retains the processed tree for this (id, rev), even when the house refreshes the list.
    @StateObject private var rendering: WidgetRendering
    let endVisible: AppEvent?
    let send: EventSink

    init(content: WidgetFrameProps.Content, endVisible: AppEvent?, send: EventSink) {
        _rendering = StateObject(wrappedValue: WidgetRendering(content.json))
        self.endVisible = endVisible
        self.send = send
    }

    var body: some View {
        switch rendering.result {
        case .success(let processor):
            if let model = processor.surfaceGroupModel.surfacesMap["widget"] {
                VStack(alignment: .leading, spacing: 0) {
                    Surface(viewModel: model, catalog: WidgetRendering.catalog)
                    if let endVisible {
                        Color.clear.frame(height: 1).accessibilityHidden(true)
                            .onScrollVisibilityChange(threshold: 1) { if $0 { send(endVisible) } }
                    }
                }
            }
        case .failure(.unsupported): Text("この Widget を見るにはアプリの更新が必要です")
        case .failure(.invalid): Text("この置きものを表示できません。")
        }
    }
}

@MainActor
private final class WidgetRendering: ObservableObject {
    enum Problem: Error { case unsupported, invalid }
    let result: Result<MessageProcessor, Problem>

    init(_ data: Data) {
        do {
            let item = try JSONDecoder().decode(JSONValue.self, from: data)
            guard case .array(let components) = item.objectValue?["components"],
                let values = item.objectValue?["data"], case .object = values else { throw Problem.invalid }
            for component in components {
                guard let name = component.objectValue?["component"]?.stringValue else { throw Problem.invalid }
                guard Self.catalog.components[name] != nil else { throw Problem.unsupported }
                try Self.checkCalls(component)
            }
            let processor = MessageProcessor(catalogs: [Self.catalog], validationConfig: .strict)
            let messages: JSONValue = .array([
                .object(["version": .string("1.0"), "createSurface": .object([
                    "surfaceId": .string("widget"), "catalogId": .string(Self.catalog.id)])]),
                .object(["version": .string("1.0"), "updateDataModel": .object([
                    "surfaceId": .string("widget"), "path": .string("/"), "value": values])]),
                .object(["version": .string("1.0"), "updateComponents": .object([
                    "surfaceId": .string("widget"), "components": .array(components)])]),
            ])
            try processor.processMessages(messages)
            guard let root = processor.surfaceGroupModel.surfacesMap["widget"]?.rootNode else { throw Problem.invalid }
            try Self.checkTree(root)
            result = .success(processor)
        } catch Problem.unsupported { result = .failure(.unsupported) }
        catch { result = .failure(.invalid) }
    }

    private static func checkTree(_ node: Node) throws {
        guard node.state == .resolved else { throw Problem.invalid }
        for child in node.allChildNodes { try checkTree(child) }
    }

    private static let functions: Set<String> = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"]

    // Strict validation does not inspect interpolations, and the engine adds @index to its catalog.
    private static func checkCalls(_ value: JSONValue) throws {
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
                        else { A2UIColumn(node: node) }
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
