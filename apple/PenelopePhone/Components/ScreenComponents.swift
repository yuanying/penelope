import PenelopeCore

@MainActor
final class FloorComponent: Component {
    let header = Component(name: "floor.header")

    init() {
        super.init(name: "floor")
        adopt(header)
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
