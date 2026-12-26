#if DEBUG
    import Foundation
    import PenelopeCore

    @MainActor
    final class DemoRoomWidgets {
        private let scene: DemoWorld.Scene
        private var ids: [String]
        private var changed: Set<String>
        private var laundryRevision = 1
        private var notes: [[String: String]] = []
        private var appearance = 1
        var openOnLoad: Bool

        init(scene: DemoWorld.Scene) {
            self.scene = scene
            openOnLoad = [.widgetInputs, .widgetInputPeek, .widgetRewrite, .widgetOptions, .widgetImages].contains(scene)
            let count = openOnLoad ? 1 : scene == .widgetEight ? 8 : 3
            ids = scene.rawValue.hasPrefix("widget-") ? (0..<count).map(String.init) : []
            switch scene {
            case .widgetRead: changed = []
            case .widgetOne: changed = ["1"]
            case .widgetEight: changed = ["0", "3", "4"]
            default: changed = ["0", "1"]
            }
        }

        func request(_ operation: HouseRequest) -> HouseRequestResult {
            switch operation {
            case .widgets(let room, _):
                guard room == ([.widgetPeek, .widgetInputPeek].contains(scene) ? "den" : "living") else { return .widgets([]) }
                let items = ids.map { item(Int($0)!) }.joined(separator: ",")
                return operation.decode(status: 200, body: Data("{\"widgets\":[\(items)]}".utf8))
            case .widgetAction(_, _, let press, _):
                if [.widgetInputs, .widgetOptions, .widgetRewrite].contains(scene) {
                    guard let body = operation.json, let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                        let inputs = fields["inputs"] as? [String: Any], let text = inputs["message"] as? String else {
                        return .failed(status: 400, reason: "invalid-widget")
                    }
                    if scene == .widgetRewrite && appearance == 1 {
                        appearance = 2
                        return .failed(status: 409, reason: "widget-changed")
                    }
                    if fields["action"] as? String == "post" { notes.append(["text": "あおい　" + text]) }
                    return .done
                }
                if scene == .widgetFailure { return .failed(status: nil, reason: nil) }
                if press.id == "0" {
                    guard let body = operation.json, let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                        fields["component"] as? String == "help", fields["action"] as? String == "volunteer",
                        fields["context"] as? [String: String] == ["id": "sheets", "time": "7時"] else {
                        return .failed(status: 400, reason: nil)
                    }
                    laundryRevision += 1
                    if scene == .widgetChanged { return .failed(status: 409, reason: "widget-changed") }
                    changed.remove(press.id)
                }
                let rev = press.id == "0" ? laundryRevision : 1
                return operation.decode(status: 200, body: Data("{\"rev\":\(rev)}".utf8))
            case .widgetSeen(_, _, let version, _): changed.remove(version.id)
            case .widgetOrder(_, let order, _): ids = order
            case .removeWidget(_, _, let id): ids.removeAll { $0 == id }
            default: return .failed(status: 404, reason: nil)
            }
            return .done
        }

        private func item(_ i: Int) -> String {
            var titles = [scene == .widgetLong ? "家の写真を整理する" : "明朝の洗濯", "本棚の整理", "今夜のお茶", "週末の買い物", "家の写真を整理する", "鉢植えの記録", "今月の星空", "合鍵の置き場所"]
            if scene == .widgetImages { titles[0] = "散歩の記録" }
            if [.widgetInputs, .widgetOptions, .widgetRewrite, .widgetInputPeek].contains(scene) {
                titles[0] = appearance == 1 ? "伝言板" : "庭の伝言板"
            }
            let authors = [("sora", "そら", "happy"), ("yuki", "ゆき", "sleepy"), ("nagi", "なぎ", "neutral")]
            let (agent, name, face) = authors[i % authors.count]
            let time = Date.now.addingTimeInterval(-Double(600 + i * 1300)).ISO8601Format()
            let update = i == 1 ? #""updated_by":{"id":"sora","name":"そら","kind":"agent"},"# : ""
            let rev = i == 0 ? max(laundryRevision, appearance + notes.count) : 1
            return """
                {"id":"\(i)","name":"item-\(i)","title":"\(titles[i])","author":{"id":"\(agent)","name":"\(name)",
                 "kind":"agent","avatar_url":"https://images.example.com/\(face).png"},"updated_at":"\(time)",\(update)
                 "rev":\(rev),"appearance_rev":\(appearance),"can_remove":\(i != 2),"changed":\(changed.contains(String(i))),\(body(i))}
                """
        }

        private func body(_ i: Int) -> String {
            if scene == .widgetImages {
                return """
                    "components":[{"id":"root","component":"Column","children":["photo","stamp","map","portrait"]},
                     {"id":"photo","component":"Image","asset":"photo","alt":"丘の向こうに広がる空"},
                     {"id":"stamp","component":"Image","asset":"stamp","alt":"記念の切手"},
                     {"id":"map","component":"Image","asset":"map","alt":"帰り道の地図。川沿いを南に進む。"},
                     {"id":"portrait","component":"Image","asset":"portrait","alt":"丘の上の夕日"}],
                    "images":{"photo":{"id":"landscape","width":960,"height":660},
                              "stamp":{"id":"stamp","width":128,"height":88},
                              "portrait":{"id":"portrait","width":330,"height":660},
                              "map":{"id":"missing","width":640,"height":320}},"data":{}
                    """
            }
            if [.widgetInputs, .widgetOptions, .widgetRewrite, .widgetInputPeek].contains(scene) {
                let data = String(decoding: try! JSONEncoder().encode(["notes": notes]), as: UTF8.self)
                let many = scene == .widgetOptions
                return """
                    "components":[{"id":"root","component":"Column","children":["notes","message","reason","day","reply","post","ask"]},
                     {"id":"notes","component":"List","children":{"path":"/notes","componentId":"note"}},
                     {"id":"note","component":"Text","text":{"@path":"text"}},
                     {"id":"message","component":"TextField","label":"伝言","variant":"\(many ? "shortText" : "longText")","required":true},
                     {"id":"reason","component":"ChoicePicker","label":"用件","variant":"\(many ? "multipleSelection" : "mutuallyExclusive")",
                      "options":[{"label":"お願い","value":"request"},{"label":"お知らせ","value":"news"}]},
                     {"id":"day","component":"DateTimeInput","label":"希望日","enableDate":true,"enableTime":false},
                     {"id":"reply","component":"CheckBox","label":"返事がほしい"},
                     {"id":"post","component":"Button","child":"publish","action":{"event":{"name":"post"}}},
                     {"id":"publish","component":"Text","text":"書き込む"},
                     {"id":"ask","component":"Button","child":"private","action":{"event":{"name":"ask"}}},
                     {"id":"private","component":"Text","text":"作者に送る"}],
                    "actions":{"post":{"kind":"patch","inputs":["message"]},
                     "ask":{"kind":"notify","inputs":["message","reason","day","reply"]}},"data":\(data)
                    """
            }
            if scene == .widgetErrors {
                if i == 0 { return #""components":[{"id":"root","component":"Text","text":{"@call":"formatString","args":{"value":"${unknown()}"}}}],"data":{}"# }
                if i == 1 { return #""components":[{"id":"root","component":"Card","child":"missing"}],"data":{}"# }
            }
            if (scene == .widgetLong && i == 0) || i == 4 {
                let rows = (1...32).map { n in
                    #"{"title":"写真 \#(n)","state":"\#(n.isMultiple(of: 4) ? "撮り直し" : "整理済み")","tone":"\#(n.isMultiple(of: 4) ? "warning" : "neutral")"}"#
                }
                return """
                    "components":[{"id":"root","component":"List","children":{"path":"/photos","componentId":"row"}},
                     {"id":"row","component":"Row","justify":"spaceBetween","children":["name","state"]},
                     {"id":"name","component":"Text","text":{"@call":"formatString","args":{"value":"${title}"}}},
                     {"id":"state","component":"Badge","tone":{"@path":"tone"},"text":{"@path":"state"}}],
                    "data":{"photos":[\(rows.joined(separator: ","))]}
                    """
            }
            if [.widgetButtons, .widgetFailure, .widgetChanged, .widgetVerbose, .widgetPeek].contains(scene) {
                if i == 0 {
                    let label = scene == .widgetVerbose ? "明日の朝、洗濯物を干すときにシーツの反対側を持つのを手伝う" : "手伝う"
                    let state = laundryRevision == 1 ? "募集中" : scene == .widgetChanged ? "締め切り" : "手伝いあり"
                    return """
                        "components":[{"id":"root","component":"List","children":{"path":"/loads","componentId":"load"}},
                         {"id":"load","component":"Column","children":["question","footer"]},
                         {"id":"question","component":"Text","text":"朝 7 時にシーツを干します。反対側を持ってくれる人、いる？"},
                         {"id":"footer","component":"Row","justify":"spaceBetween","align":"center","children":["status","help"]},
                         {"id":"status","component":"Badge","text":{"@path":"state"},"tone":"neutral"},
                         {"id":"help","component":"Button","child":"label","action":{"event":{"name":"volunteer","context":{
                          "id":{"@path":"id"},"time":{"@call":"formatString","args":{"value":"${hour}時"}}}}}},
                         {"id":"label","component":"Text","text":"\(label)"}],
                        "data":{"loads":[{"id":"sheets","hour":"7","state":"\(state)"}]},"actions":{"volunteer":{"kind":"patch"}}
                        """
                }
                if i == 1 {
                    return """
                        "components":[{"id":"root","component":"Column","children":["question","ask"]},
                         {"id":"question","component":"Text","text":"残りは窓辺の棚の旅行記です。"},
                         {"id":"ask","component":"Button","child":"label","action":{"event":{"name":"check"}}},
                         {"id":"label","component":"Text","text":"続きを頼む"}],
                        "data":{},"actions":{"check":{"kind":"notify"}}
                        """
                }
            }
            if i == 1 {
                return """
                    "components":[{"id":"root","component":"Column","children":["top","progress","next"]},
                     {"id":"top","component":"Row","justify":"spaceBetween","children":["badge","count"]},
                     {"id":"badge","component":"Badge","text":"分類中","tone":"info"},
                     {"id":"count","component":"Text","text":"24 / 32 冊"},
                     {"id":"progress","component":"Progress","value":{"@path":"/percent"}},
                     {"id":"next","component":"Text","variant":"caption","text":"残りは窓辺の棚の旅行記です。"}],"data":{"percent":75}
                    """
            }
            let notes = ["朝 7 時にシーツを干します。反対側を持ってくれる人、いる？", "", "ほうじ茶を多めにいれたよ。こたつの横の赤いポットに入ってます。",
                "食パン 1 斤、りんご 4 個、シナモン 1 瓶", "", "窓辺のミントに水をやりました。", "夜 9 時に東の窓から見えます。", "青い缶に入れて、靴箱のいちばん上に置きました。"]
            return #""components":[{"id":"root","component":"Text","text":"\#(notes[i])"}],"data":{}"#
        }
    }
#endif
