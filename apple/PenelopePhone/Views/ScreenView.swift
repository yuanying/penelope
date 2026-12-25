import PenelopeCore
import SwiftUI

struct ScreenView: View {
    let model: ScreenModel
    @Environment(\.displayScale) private var displayScale
    @Environment(\.colorScheme) private var colorScheme

    private struct FaceKey: Equatable {
        let data: Data?
        let initial: String
        let scheme: ColorScheme
        let scale: CGFloat
    }

    // Avoid decoding and rasterizing the tab icon on each keystroke.
    @State private var tabFace = Image(systemName: "person.crop.circle")

    var body: some View {
        let props = model.props
        let sinks = model.sinks
        GeometryReader { screen in
            // A hardware keyboard can leave a shortcut row above the home indicator.
            let softwareKeyboard = screen.safeAreaInsets.bottom > 100
            if case .floor(let floor) = props.screen, let tabs = props.tabs {
                house(floor, tabs: tabs, bar: softwareKeyboard || props.showingSettings ? .hidden : .visible)
            } else {
                settingsStack {
                    switch props.screen {
                    case .loading:
                        ZStack {
                            Palette.background.ignoresSafeArea()
                            ProgressView()
                        }
                    case .setup:
                        SettingsView(props: props.settings, send: sinks.settingsForm)
                    case .login(let login):
                        LoginView(props: login, header: sinks.loginHeader, send: sinks.loginForm)
                    case .floor(let floor):
                        floorView(floor)
                    }
                }
            }
        }
        .tint(Palette.text)
        .residentProfileSheet(props.talk?.roster == nil ? props.profileSheet : nil,
            send: sinks.profile, statusEvents: sinks.profileStatus, ownerEvents: sinks.profileOwner,
            camera: camera(inProfile: true))
        .houseCamera(camera(inProfile: false))
        .alert(
            props.alert?.title ?? "", isPresented: .constant(props.alert != nil), presenting: props.alert
        ) { alert in
            if let confirm = alert.confirm {
                Button(confirm.label, role: alert.destructive ? .destructive : nil) { sinks.alert(confirm.event) }
            }
            Button(alert.dismiss.label, role: .cancel) { sinks.alert(alert.dismiss.event) }
        } message: { alert in
            Text(alert.message)
        }
    }

    private func house(_ floor: FloorProps, tabs: TabBarProps, bar: Visibility) -> some View {
        let props = model.props
        let sinks = model.sinks
        return TabView(selection: Binding(get: { tabs.selected }, set: { sinks.tabs(.tabSelected($0)) })) {
            Tab("家", systemImage: "house", value: AppTab.home) {
                settingsStack(.home) {
                    floorView(floor)
                        .navigationTitle("間取り")
                        .navigationDestination(isPresented: presentingTalk(.home)) { conversation(.home) }
                }
                .toolbar(bar, for: .tabBar)
            }
            .badge(tabs.homeUnread.map { Text($0) })
            if let entry = tabs.approvals {
                Tab("承認", systemImage: entry.urgent ? "clock.badge.checkmark" : "checkmark.seal", value: AppTab.approvals) {
                    if let desk = props.approvals {
                        ApprovalView(props: desk, header: sinks.approvalHeader, list: sinks.approvalList, detail: sinks.approvalDetail)
                            .toolbar(bar, for: .tabBar)
                    }
                }
                .badge(entry.count.map { Text($0) })
            }
            if let list = props.dmList {
                Tab("DM", systemImage: "lock", value: AppTab.dm) {
                    NavigationStack {
                        VStack(spacing: 0) {
                            approvalNotice
                            DMListView(props: list, rows: sinks.dmListRows)
                        }
                        .navigationTitle("DM")
                        .navigationDestination(isPresented: presentingTalk(.dm)) { conversation(.dm) }
                    }
                    .toolbar(bar, for: .tabBar)
                }
                .badge(tabs.dmUnread.map { Text($0) })
            }
            Tab(value: AppTab.me) {
                settingsStack(.me) {
                    VStack(spacing: 0) {
                        approvalNotice
                        ResidentProfileView(props: tabs.me, send: sinks.profile, statusEvents: sinks.profileStatus,
                            ownerEvents: sinks.profileOwner)
                    }
                    .navigationTitle("自分")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button { sinks.profile(floor.settings.event) } label: {
                                Label(floor.settings.label, systemImage: "gearshape")
                            }
                        }
                    }
                }
                .toolbar(bar, for: .tabBar)
            } label: {
                Label { Text("自分") } icon: { tabFace }
            }
        }
        .task(id: tabs.me.avatar?.load) { if let event = tabs.me.avatar?.load { sinks.tabs(event) } }
        .onChange(of: FaceKey(data: tabs.me.avatar?.data, initial: tabs.me.initial, scheme: colorScheme, scale: displayScale),
            initial: true) { _, key in
            let face = AvatarView(initial: key.initial, media: tabs.me.avatar, size: 26, send: .ignored)
                .clipShape(Circle())
                .foregroundStyle(Palette.text)
                .environment(\.colorScheme, key.scheme)
            let renderer = ImageRenderer(content: face)
            renderer.scale = key.scale
            tabFace = renderer.uiImage.map { Image(uiImage: $0.withRenderingMode(.alwaysOriginal)) }
                ?? Image(systemName: "person.crop.circle")
        }
    }

    private func floorView(_ floor: FloorProps) -> some View {
        let sinks = model.sinks
        return VStack(spacing: 0) {
            approvalNotice
            FloorView(props: floor, header: sinks.floorHeader, rooms: sinks.floorRooms, away: sinks.floorAway, dock: sinks.floorDock)
        }
    }

    private func settingsStack(_ tab: AppTab? = nil, @ViewBuilder content: () -> some View) -> some View {
        NavigationStack {
            content()
                .toolbar(tab == .me ? .visible : .hidden, for: .navigationBar)
                .navigationDestination(isPresented: Binding(
                    get: { model.props.showingSettings && model.props.tabs?.selected == tab },
                    set: { if !$0 { model.sinks.settingsNavigation(.settingsClosed) } })
                ) {
                    SettingsView(props: model.props.settings, send: model.sinks.settingsForm)
                        .navigationTitle("設定")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar(.visible, for: .navigationBar)
                }
        }
    }

    private func presentingTalk(_ tab: AppTab) -> Binding<Bool> {
        let back = model.props.talks[tab]?.back
        return Binding(get: { model.props.talks[tab] != nil }, set: { shown in
            if !shown, let back { model.sinks.talkHeader(back) }
        })
    }

    @ViewBuilder
    private func conversation(_ tab: AppTab) -> some View {
        let sinks = model.sinks
        if let talk = model.props.talks[tab] {
            VStack(spacing: 0) {
                approvalNotice
                TalkView(props: talk, header: sinks.talkHeader, residence: sinks.residence,
                    companion: sinks.talkCompanion, timeline: sinks.talkTimeline,
                    footer: sinks.talkFooter, composer: sinks.talkComposer, composerInput: sinks.talkComposerInput,
                    roster: sinks.talkRoster, image: sinks.talkImage, reactions: sinks.talkReactions,
                    widgets: sinks.talkWidgets, widgetFrames: sinks.widgetFrames,
                    profile: model.props.profileSheet, profileEvents: sinks.profile, profileStatusEvents: sinks.profileStatus,
                    profileOwnerEvents: sinks.profileOwner, profileCamera: camera(inProfile: true))
                    .id(talk.id)
            }
        }
    }

    @ViewBuilder private var approvalNotice: some View {
        if let banner = model.props.approvalBanner {
            ApprovalBannerView(props: banner, send: model.sinks.approvalBanner)
        } else if let retry = model.props.approvalRetry {
            TalkButton(action: retry, send: model.sinks.approvalBanner)
        }
    }

    private func camera(inProfile: Bool) -> CameraPresentation {
        let props = model.props.camera.flatMap { $0.inProfile == inProfile ? $0 : nil }
        return CameraPresentation(props: props, session: model.cameraSession, viewfinder: model.cameraViewfinder,
            controls: model.sinks.cameraControls, film: model.sinks.cameraFilm, poses: model.sinks.cameraPoses)
    }
}
