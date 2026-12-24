import PenelopeCore
import SwiftUI

struct ScreenView: View {
    let model: ScreenModel

    var body: some View {
        let props = model.props
        let sinks = model.sinks

        GeometryReader { screen in
            // A hardware keyboard can leave a shortcut row above the home indicator.
            let softwareKeyboard = screen.safeAreaInsets.bottom > 100
            VStack(spacing: 0) {
                ZStack {
                    navigation(props, sinks)
                        .disabled(props.approvals != nil)
                        .allowsHitTesting(props.approvals == nil)
                        .accessibilityHidden(props.approvals != nil)
                    if let desk = props.approvals {
                        ApprovalView(props: desk, header: sinks.approvalHeader, list: sinks.approvalList, detail: sinks.approvalDetail)
                    }
                }
                if let account = props.account, !props.showingSettings, !softwareKeyboard {
                    AccountBarView(props: account, send: sinks.account)
                        .transition(.move(edge: .bottom))
                }
            }
        }
        .tint(Palette.text)
        .residentProfileSheet(props.talk?.roster == nil ? props.profile : nil,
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

    private func navigation(_ props: RootProps, _ sinks: ScreenSinks) -> some View {
        NavigationStack {
            mainScreen(props, sinks)
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(
                    isPresented: Binding(
                        get: { model.props.talk != nil || model.props.dmList != nil },
                        set: { if !$0 { sinks.talkHeader(.conversationClosed) } })
                ) {
                    VStack(spacing: 0) {
                        approvalNotice(model.props, sinks)
                        if let list = model.props.dmList {
                            DMListView(props: list, header: sinks.dmListHeader, rows: sinks.dmListRows)
                        } else if let talk = model.props.talk {
                            TalkView(props: talk, header: sinks.talkHeader, residence: sinks.residence,
                                companion: sinks.talkCompanion, timeline: sinks.talkTimeline,
                                footer: sinks.talkFooter, composer: sinks.talkComposer, composerInput: sinks.talkComposerInput,
                                roster: sinks.talkRoster, image: sinks.talkImage, reactions: sinks.talkReactions,
                                profile: model.props.profile, profileEvents: sinks.profile, profileStatusEvents: sinks.profileStatus,
                                profileOwnerEvents: sinks.profileOwner, profileCamera: camera(inProfile: true))
                                .id(talk.id)
                        }
                    }
                }
                .navigationDestination(
                    isPresented: Binding(
                        get: { props.showingSettings },
                        set: { if !$0 { sinks.settingsNavigation(.settingsClosed) } })
                ) {
                    SettingsView(props: props.settings, send: sinks.settingsForm)
                        .navigationTitle("設定")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar(.visible, for: .navigationBar)
                }
        }
    }

    @ViewBuilder
    private func approvalNotice(_ props: RootProps, _ sinks: ScreenSinks) -> some View {
        if let banner = props.approvalBanner {
            ApprovalBannerView(props: banner, send: sinks.approvalBanner)
        } else if let retry = props.approvalRetry {
            TalkButton(action: retry, send: sinks.approvalBanner)
        }
    }

    private func camera(inProfile: Bool) -> CameraPresentation {
        let props = model.props.camera.flatMap { $0.inProfile == inProfile ? $0 : nil }
        return CameraPresentation(props: props, session: model.cameraSession, viewfinder: model.cameraViewfinder,
            controls: model.sinks.cameraControls, film: model.sinks.cameraFilm, poses: model.sinks.cameraPoses)
    }

    @ViewBuilder
    private func mainScreen(_ props: RootProps, _ sinks: ScreenSinks) -> some View {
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
            VStack(spacing: 0) {
                approvalNotice(props, sinks)
                FloorView(props: floor, header: sinks.floorHeader, rooms: sinks.floorRooms, away: sinks.floorAway, dock: sinks.floorDock)
            }
            .navigationTitle("間取り")
        }
    }
}
