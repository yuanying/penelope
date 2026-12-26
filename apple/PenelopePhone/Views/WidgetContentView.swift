import A2UICore
import A2UIJSON
import A2UISwiftUI
import BasicCatalog
import BasicCatalogSwiftUI
import ImageIO
import JSONSchema
import OrderedJSON
import PenelopeCore
import SwiftUI

struct WidgetContentView: View {
    // Keep the previous body and its height while a new revision is being prepared.
    @State private var shown: (version: WidgetVersion, actions: WidgetActions, result: Result<MessageProcessor, WidgetRendering.Problem>)?
    // Repeated Image nodes share one decoded first frame for each asset in this body.
    @State private var pictures: [String: CGImage] = [:]
    @State private var decoded: [String: Data] = [:]
    let content: WidgetFrameProps.Content
    let buttonsEnabled: Bool
    let viewportHeight: CGFloat
    let endVisible: AppEvent?
    let send: EventSink

    var body: some View {
        bodyContent.task(id: content.version) {
            guard shown?.version != content.version else { return }
            let actions = WidgetActions(buttons: content.buttons, send: send)
            guard let result = await WidgetRendering.render(content.json, actions: actions), !Task.isCancelled else { return }
            shown = (content.version, actions, result)
        }
        .task(id: content.images) {
            for image in content.images.values {
                if let load = image.media.load { send(load) }
            }
            let bytes = content.images.compactMapValues(\.media.data)
            guard bytes != decoded else { return }
            let prepared = await Self.prepareImages(bytes)
            guard !Task.isCancelled else { return }
            pictures = prepared
            decoded = bytes
        }
    }

    @concurrent private static func prepareImages(_ data: [String: Data]) async -> [String: CGImage] {
        data.compactMapValues { bytes in
            guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                CGImageSourceGetStatus(source) == .statusComplete else { return nil }
            return CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 1200,
                kCGImageSourceShouldCacheImmediately: true,
            ] as CFDictionary)
        }
    }

    private var errorFocus: (id: String, request: Int)? {
        guard let request = content.errorFocusRequest,
            let id = shown?.actions.fieldOrder.first(where: { content.fields[$0]?.error != nil }) else { return nil }
        return (id, request)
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
                    .environment(\.widgetActions, shown?.actions)
                    .environment(\.widgetButtonsEnabled, buttonsEnabled)
                    .environment(\.widgetFields, content.fields)
                    .environment(\.widgetErrorFocus, errorFocus)
                    .environment(\.widgetFieldEvents, send)
                    .environment(\.widgetImageProps, content.images)
                    .environment(\.widgetPictures, pictures)
                    .environment(\.widgetDecodeFailures, Set(decoded.keys).subtracting(pictures.keys))
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                    .backgroundPreferenceValue(MoreRows.self) { more in
                        if !more, shown?.version == content.version, pictures.count == content.images.count,
                            decoded == content.images.compactMapValues(\.media.data), let endVisible {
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

// MessageProcessor holds its handler weakly. Keep it with the revision on screen.
private final class WidgetActions: ActionHandling {
    @MainActor var triggers: [WidgetTrigger: ResolvedAction] = [:]
    @MainActor var fieldOrder: [String] = []
    let buttons: [String: WidgetButtonProps]
    let send: EventSink

    init(buttons: [String: WidgetButtonProps], send: EventSink) {
        self.buttons = buttons
        self.send = send
    }

    func handle(action: ResolvedAction, from surfaceID: String) {
        guard case .event(let name, let context, _) = action.identity,
            let component = action.sourceComponentID, let button = buttons[name] else { return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let event = button.press(component: component, context: try? encoder.encode(context ?? [:]))
        Task { @MainActor in send(event) }
    }

    func handle(error: RendererError, from surfaceID: String) {}
}

private extension EnvironmentValues {
    @Entry var widgetActions: WidgetActions?
    @Entry var widgetButtonsEnabled = false
    @Entry var widgetFields: [String: WidgetFieldProps] = [:]
    @Entry var widgetFieldEvents = EventSink.ignored
    @Entry var widgetImageProps: [String: WidgetImageProps] = [:]
    @Entry var widgetPictures: [String: CGImage] = [:]
    @Entry var widgetDecodeFailures: Set<String> = []
    @Entry var widgetErrorFocus: (id: String, request: Int)?
}

private struct WidgetInput: View {
    let id: String
    @Environment(\.widgetFields) private var fields
    @Environment(\.widgetFieldEvents) private var send
    @Environment(\.widgetErrorFocus) private var focus

    var body: some View {
        if let field = fields[id] {
            WidgetFieldView(props: field, focusRequest: focus?.id == id ? focus?.request : nil, send: send)
                .id(field.appearance)
        }
    }
}

private struct WidgetPicture: View {
    let asset: String
    let alt: String
    @Environment(\.widgetImageProps) private var images
    @Environment(\.widgetPictures) private var pictures
    @Environment(\.widgetDecodeFailures) private var decodeFailures

    var body: some View {
        let image = images[asset]
        let failed = image == nil || image?.media.failure != nil || decodeFailures.contains(asset)
        let shape = RoundedRectangle(cornerRadius: 8)
        ZStack {
            if let image {
                Color.clear.aspectRatio(image.aspectRatio, contentMode: .fit)
            }
            Text(alt).font(.footnote).foregroundStyle(Palette.textSecondary)
                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 4).padding(.horizontal, 8)
                .opacity(pictures[asset] == nil ? 1 : 0)
        }
        .frame(maxWidth: image.map { CGFloat($0.width) })
        .background(pictures[asset] == nil ? Palette.neutral : Color.clear)
        .overlay {
            if let image = pictures[asset] {
                Image(decorative: image, scale: 1).resizable().scaledToFit()
            } else if failed {
                shape.strokeBorder(Palette.textSecondary, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
            }
        }
        .clipShape(shape)
        .accessibilityElement(children: .ignore).accessibilityLabel(alt).accessibilityAddTraits(.isImage)
    }
}

// A2UI compares nodes by value, but their triggers refer weakly to one renderer.
// A reused SwiftUI row must fire the trigger of the body now on screen.
private struct WidgetTrigger: Hashable {
    let id: String
    let path: String

    init(_ node: Node) {
        id = node.id
        path = node.dataContextPath
    }
}

private struct WidgetButton: View {
    let node: Node
    @Environment(\.widgetActions) private var actions
    @Environment(\.widgetButtonsEnabled) private var enabled

    var body: some View {
        let key = WidgetTrigger(node)
        if let actions, let action = actions.triggers[key],
            case .event(let name, _, _) = action.identity, let button = actions.buttons[name],
            let child = node.child(for: "child") {
            let explanation = VStack(alignment: .leading, spacing: 3) {
                if let sends = button.sends { Text(sends).foregroundStyle(Palette.textSecondary) }
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Image(systemName: button.contact ? "lock" : "person.2")
                    Text(button.label).fontWeight(.medium)
                }
            }
            .font(.caption).fixedSize(horizontal: false, vertical: true).accessibilityHidden(true)
            let control = Button { actions.triggers[key]?() } label: {
                ComponentNodeView(node: child)
                    .fontWeight(.semibold).padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: 44)
                    .background(Palette.border.opacity(0.7), in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.border) }
            }
            .buttonStyle(.plain)
            .disabled(!enabled || !node.isValid || node.bool(for: "disabled") == true)
            .a2uiAccessibilityControl(for: node)
            .accessibilityValue([button.sends, button.label].compactMap { $0 }.joined(separator: "、"))
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    explanation.fixedSize()
                    control.fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) { explanation; control }
            }
            .accessibilityElement(children: .contain)
        }
    }
}

@MainActor
private enum WidgetRendering {
    enum Problem: Error { case unsupported, invalid }

    static func render(_ data: Data, actions: WidgetActions) async -> Result<MessageProcessor, Problem>? {
        do {
            let messages = try await prepare(data, catalogID: catalog.id, names: Set(catalog.components.keys),
                buttons: Set(actions.buttons.keys))
            guard !Task.isCancelled else { return nil }
            let processor = MessageProcessor(catalogs: [catalog], actionHandler: actions, validationConfig: .strict)
            try processor.processMessages(messages)
            guard let root = processor.surfaceGroupModel.surfacesMap["widget"]?.rootNode else { throw Problem.invalid }
            try checkTree(root, actions: actions)
            return .success(processor)
        } catch Problem.unsupported { return .failure(.unsupported) }
        catch { return .failure(.invalid) }
    }

    @concurrent
    private static func prepare(_ data: Data, catalogID: String, names: Set<String>, buttons: Set<String>) async throws -> JSONValue {
        let item = try JSONDecoder().decode(JSONValue.self, from: data)
        guard case .array(let components) = item.objectValue?["components"],
            let values = item.objectValue?["data"], case .object = values else { throw Problem.invalid }
        for component in components {
            guard let name = component.objectValue?["component"]?.stringValue else { throw Problem.invalid }
            guard names.contains(name) else { throw Problem.unsupported }
            try Self.checkCalls(component)
            if name == "Button" {
                guard let action = component.objectValue?["action"]?.objectValue, action.count == 1,
                    let event = action["event"]?.objectValue?["name"]?.stringValue else { throw Problem.invalid }
                guard buttons.contains(event) else { throw Problem.unsupported }
            }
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

    private static func checkTree(_ node: Node, actions: WidgetActions) throws {
        guard node.state == .resolved else { throw Problem.invalid }
        if node.type == "Button", let action = node.action(for: "action", userActivation: true) {
            actions.triggers[WidgetTrigger(node)] = action
        }
        if fieldTypes.contains(node.type) { actions.fieldOrder.append(node.id) }
        for child in node.allChildNodes { try checkTree(child, actions: actions) }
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

    private static let fieldTypes = ["TextField", "ChoicePicker", "DateTimeInput", "CheckBox"]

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
            case "Button": return ComponentImplementation(api: component) { WidgetButton(node: $0) }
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
        let picture = ComponentImplementation(name: "Image", schema: try! Schema(instance: """
            {"type":"object","properties":{"asset":{"type":"string"},"alt":{"type":"string"}},
             "required":["asset","alt"],"additionalProperties":false}
            """)) { node in
            WidgetPicture(asset: node.string(for: "asset") ?? "", alt: node.string(for: "alt") ?? "")
        }
        let fields = fieldTypes.map { name in
            ComponentImplementation(name: name, schema: try! Schema(instance: """
                {"type":"object","properties":{"label":{"type":"string"},"required":{"type":"boolean"},
                 "variant":{"type":"string"},"maxLength":{"type":"integer"},"enableDate":{"type":"boolean"},
                 "enableTime":{"type":"boolean"},"options":{"type":"array","items":{"type":"object",
                 "properties":{"label":{"type":"string"},"value":{"type":"string"}}}}},
                 "required":["label"],"additionalProperties":false}
                """)) { node in WidgetInput(id: node.id) }
        }
        let allowed = V10BasicFunctions.allFunctions.filter { functions.contains($0.api.name) && $0.api.name != "formatDate" }
        return Catalog(id: "https://example.com/house/widgets", protocolVersion: "1.0",
            components: basic + [badge, progress, picture] + fields, functions: allowed + [LocalDate()])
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
