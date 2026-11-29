import PenelopeCore

@MainActor
final class FloorComponent: Component {
    let header = Component(name: "floor.header")
    let rooms = Component(name: "floor.rooms")
    let away = Component(name: "floor.away")
    let dock = Component(name: "floor.dock")

    init() {
        super.init(name: "floor")
        [header, rooms, away, dock].forEach(adopt)
    }
}

@MainActor
final class TalkComponent: Component {
    let header = Component(name: "talk.header")
    let timeline = Component(name: "talk.timeline")
    let footer = Component(name: "talk.footer")
    let composer = Component(name: "talk.composer")
    let roster = Component(name: "talk.roster")
    let recipients = Component(name: "talk.recipients")
    let image = Component(name: "talk.image")

    init() {
        super.init(name: "talk")
        [header, timeline, footer, composer, roster, recipients, image].forEach(adopt)
    }
}

@MainActor
final class LoginComponent: Component {
    let header = Component(name: "login.header")
    let form = Component(name: "login.form")

    init() {
        super.init(name: "login")
        [header, form].forEach(adopt)
    }
}

@MainActor
final class SettingsComponent: Component {
    let navigation = Component(name: "settings.navigation")
    let form = Component(name: "settings.form")

    init() {
        super.init(name: "settings")
        [navigation, form].forEach(adopt)
    }
}
