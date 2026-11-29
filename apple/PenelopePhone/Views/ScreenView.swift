import PenelopeCore
import SwiftUI

struct ScreenView: View {
    let model: ScreenModel

    var body: some View {
        let props = model.props
        let sinks = model.sinks

        NavigationStack {
            mainScreen(props, sinks)
                .toolbar(.hidden, for: .navigationBar)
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
        .tint(Palette.text)
        .alert(
            props.alert?.title ?? "", isPresented: .constant(props.alert != nil), presenting: props.alert
        ) { alert in
            if let confirm = alert.confirm {
                Button(confirm.label, role: .destructive) { sinks.alert(confirm.event) }
            }
            Button(alert.dismiss.label, role: .cancel) { sinks.alert(alert.dismiss.event) }
        } message: { alert in
            Text(alert.message)
        }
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
            FloorView(props: floor, send: sinks.floorHeader)
        }
    }
}
