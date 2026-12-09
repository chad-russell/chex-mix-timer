import SwiftUI

/// Ugly Sweater themed settings sheet: System Alarms status, Alarm Song, Reset, and a collapsed Testing section.
struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss

    @Bindable var engine: TimerEngine
    let alarmController: AlarmController
    let audioPlayer: AudioPlayerController
    let onRequestAlarms: () -> Void
    let onOpenSettingsApp: () -> Void
    let onTestAlert: () -> Void
    let onResetBatch: () -> Void

    @State private var showTestingTools = false

    var body: some View {
        ZStack {
            KnitPatternBackground(tone: .cream)

            VStack(spacing: 0) {
                header
                FairIsleZigzagBorder()

                ScrollView {
                    VStack(spacing: 16) {
                        alarmStatusCard
                        soundCard
                        resetCard
                        testingCard
                        footerInfo
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 20)
                }

                FairIsleBottomBorder()
            }
        }
        .onDisappear {
            if engine.phase != .ringing {
                audioPlayer.stop()
            }
        }
    }

    private var header: some View {
        HStack {
            Text("Settings")
                .font(.system(size: 24, weight: .black, design: .rounded))
                .foregroundStyle(SweaterPalette.cranberry)
            Spacer()
            StitchedIconButton(systemImage: "xmark", accessibilityLabel: "Close Settings") {
                dismiss()
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    private var alarmStatusCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("System Alarms", systemImage: "alarm.fill")
                    .font(.system(size: 16, weight: .heavy, design: .rounded))
                    .foregroundStyle(SweaterPalette.pine)
                Spacer()
                Text(statusBadgeText)
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .foregroundStyle(SweaterPalette.creamText)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(statusBadgeColor))
            }

            Text("Scheduled with iOS Alarms so the stir song plays even when your phone is locked, in another app, or on Silent.")
                .font(.system(size: 13, weight: .medium, design: .rounded))
                .foregroundStyle(SweaterPalette.inkMuted)

            switch alarmController.authorizationStatus {
            case .authorized:
                EmptyView()

            case .notDetermined:
                Button(action: onRequestAlarms) {
                    Label("Allow Alarms", systemImage: "bell.fill")
                }
                .buttonStyle(StitchedButtonStyle(variant: .pine))

            case .denied:
                Button(action: onOpenSettingsApp) {
                    Label("Enable in iOS Settings", systemImage: "gear")
                }
                .buttonStyle(StitchedButtonStyle(variant: .cranberry))
            }
        }
        .padding(18)
        .background(stitchedCardBackground)
    }

    private var soundCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Alarm Song", systemImage: "music.note")
                .font(.system(size: 16, weight: .heavy, design: .rounded))
                .foregroundStyle(SweaterPalette.pine)

            Picker("Alarm Sound", selection: $engine.alarmSoundMode) {
                ForEach(AlarmSoundMode.allCases) { mode in
                    Text(mode.displayName).tag(mode)
                }
            }
            .pickerStyle(.segmented)

            Text(engine.alarmSoundMode.subtitle)
                .font(.system(size: 13, weight: .medium, design: .rounded))
                .foregroundStyle(SweaterPalette.inkMuted)

            Button {
                if audioPlayer.isPlaying {
                    audioPlayer.stop()
                } else {
                    audioPlayer.startPlaying(mode: engine.alarmSoundMode)
                }
            } label: {
                Label(
                    audioPlayer.isPlaying ? "Stop preview" : "Preview song",
                    systemImage: audioPlayer.isPlaying ? "stop.fill" : "play.fill"
                )
                .font(.system(size: 14, weight: .bold, design: .rounded))
                .foregroundStyle(SweaterPalette.cranberry)
            }
        }
        .padding(18)
        .background(stitchedCardBackground)
    }

    private var resetCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Batch Controls")
                .font(.system(size: 16, weight: .heavy, design: .rounded))
                .foregroundStyle(SweaterPalette.pine)

            Button {
                onResetBatch()
                dismiss()
            } label: {
                Label("Reset to Round 1", systemImage: "arrow.counterclockwise")
            }
            .buttonStyle(StitchedButtonStyle(variant: .cranberry))
        }
        .padding(18)
        .background(stitchedCardBackground)
    }

    /// Quiet, collapsed-by-default testing tools tucked away at the bottom of Settings.
    private var testingCard: some View {
        DisclosureGroup(isExpanded: $showTestingTools) {
            VStack(alignment: .leading, spacing: 14) {
                Toggle(isOn: $engine.testMode) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("10-second rounds")
                            .font(.system(size: 15, weight: .bold, design: .rounded))
                            .foregroundStyle(SweaterPalette.ink)
                        Text("Shortens each round to 10 seconds instead of 15 minutes.")
                            .font(.system(size: 12, weight: .medium, design: .rounded))
                            .foregroundStyle(SweaterPalette.inkMuted)
                    }
                }
                .tint(SweaterPalette.pine)

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    Button(action: onTestAlert) {
                        Label("Send 5-second test alarm", systemImage: "bell.badge.fill")
                            .font(.system(size: 15, weight: .bold, design: .rounded))
                    }
                    .buttonStyle(StitchedButtonStyle(variant: .pine))

                    if let message = alarmController.statusMessage {
                        Text(message)
                            .font(.system(size: 12, weight: .semibold, design: .rounded))
                            .foregroundStyle(SweaterPalette.cranberry)
                    }
                }
            }
            .padding(.top, 12)
        } label: {
            Label("Testing", systemImage: "wrench.and.screwdriver")
                .font(.system(size: 15, weight: .bold, design: .rounded))
                .foregroundStyle(SweaterPalette.inkMuted)
        }
        .tint(SweaterPalette.inkMuted)
        .padding(16)
        .background(stitchedCardBackground)
    }

    private var footerInfo: some View {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
        return Text("Chex Mix Timer v\(version)")
            .font(.system(size: 12, weight: .semibold, design: .rounded))
            .foregroundStyle(SweaterPalette.inkMuted)
            .padding(.top, 4)
    }

    private var statusBadgeText: String {
        switch alarmController.authorizationStatus {
        case .authorized: "On"
        case .notDetermined: "Off"
        case .denied: "Blocked"
        }
    }

    private var statusBadgeColor: Color {
        switch alarmController.authorizationStatus {
        case .authorized: SweaterPalette.pine
        case .notDetermined: SweaterPalette.goldDeep
        case .denied: SweaterPalette.cranberry
        }
    }

    private var stitchedCardBackground: some View {
        RoundedRectangle(cornerRadius: 18, style: .continuous)
            .fill(SweaterPalette.creamCard)
            .overlay(
                RoundedRectangle(cornerRadius: 15, style: .continuous)
                    .strokeBorder(
                        SweaterPalette.stitchDark,
                        style: StrokeStyle(lineWidth: 1.2, dash: [4, 3.5])
                    )
                    .padding(3.5)
            )
            .shadow(color: SweaterPalette.ink.opacity(0.07), radius: 4, y: 2)
    }
}
