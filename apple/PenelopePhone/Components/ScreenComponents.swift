import PenelopeCore

@MainActor
final class ApprovalComponent: Component {
    let banner = Component(name: "approvals.banner")
    let header = Component(name: "approvals.header")
    let list = Component(name: "approvals.list")
    let detail = Component(name: "approvals.detail")

    init() {
        super.init(name: "approvals")
        [banner, header, list, detail].forEach(adopt)
    }
}

@MainActor
final class ProfileComponent: Component {
    let status = Component(name: "profile.status")
    let owner = Component(name: "profile.owner")

    init() {
        super.init(name: "profile")
        adopt(status)
        adopt(owner)
    }
}

@MainActor
final class CameraComponent: Component {
    let controls = Component(name: "camera.controls")
    let film = Component(name: "camera.film")
    let poses = Component(name: "camera.poses")

    init() {
        super.init(name: "camera")
        [controls, film, poses].forEach(adopt)
    }
}

@MainActor
final class DMListComponent: Component {
    let rows = Component(name: "dmList.rows")

    init() {
        super.init(name: "dmList")
        adopt(rows)
    }
}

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
    let residence = Component(name: "talk.residence")
    let companion = Component(name: "talk.companion")
    let timeline = Component(name: "talk.timeline")
    let footer = Component(name: "talk.footer")
    let composer = Component(name: "talk.composer")
    let roster = Component(name: "talk.roster")
    let image = Component(name: "talk.image")
    let reactions = Component(name: "talk.reactions")
    let widgets = Component(name: "talk.widgets")
    let frames = Component(name: "talk.widgets.frames")

    init() {
        super.init(name: "talk")
        [header, residence, companion, timeline, footer, composer, roster, image, reactions, widgets].forEach(adopt)
        widgets.adopt(frames)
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
