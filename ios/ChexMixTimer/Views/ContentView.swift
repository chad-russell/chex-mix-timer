import Combine
import SwiftUI
import UIKit

struct ContentView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    @State private var engine = TimerEngine()
    @State private var alarmController = AlarmController()
    @State private var audioPlayer = AudioPlayerController()

    @State private var showRecipe = false
    @State private var showSettings = false
    #if DEBUG
    @State private var isScreenshotMode = false
    #endif

    private let ticker = Timer.publish(every: 0.25, on: .main, in: .common).autoconnect()

    var body: some View {
        Group {
            if engine.phase == .ringing {
                AlarmView(
                    engine: engine,
                    isSongPlaying: isAnyAlarmSoundPlaying,
                    onToggleSong: handleToggleSong,
                    onConfirmStir: handleConfirmStir
                )
                .transition(.opacity)
            } else {
                mainTimerScreen
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: engine.phase == .ringing)
        .preferredColorScheme(engine.phase == .ringing ? .dark : .light)
        .sheet(isPresented: $showRecipe) {
            RecipeView()
                .preferredColorScheme(.light)
        }
        .sheet(isPresented: $showSettings) {
            SettingsView(
                engine: engine,
                alarmController: alarmController,
                audioPlayer: audioPlayer,
                onRequestAlarms: handleRequestAlarms,
                onOpenSettingsApp: handleOpenSettingsApp,
                onTestAlert: handleTestAlert,
                onResetBatch: handleResetBatch
            )
            .preferredColorScheme(.light)
        }
        .onAppear {
            #if DEBUG
            if applyScreenshotLaunchArgumentIfNeeded() {
                return
            }
            #endif
            wireExternalAlarmSync()
            alarmController.startObserving()
            alarmController.refreshAuthorizationStatus()
            syncClockAndAudio()
        }
        .onReceive(ticker) { _ in
            #if DEBUG
            if isScreenshotMode { return }
            #endif
            if engine.phase == .running {
                syncClockAndAudio()
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            #if DEBUG
            if isScreenshotMode { return }
            #endif
            if newPhase == .active {
                alarmController.refreshAuthorizationStatus()
                syncClockAndAudio()
            }
        }
    }

    private var mainTimerScreen: some View {
        ZStack {
            KnitPatternBackground(tone: .cream)

            VStack(spacing: 0) {
                headerBar
                FairIsleZigzagBorder()

                TimerView(
                    engine: engine,
                    alarmController: alarmController,
                    onStart: handleStartRound,
                    onPause: handlePauseRound,
                    onResume: handleResumeRound,
                    onReset: handleResetBatch,
                    onRequestAlarms: handleRequestAlarms,
                    onOpenSettingsApp: handleOpenSettingsApp,
                    onSelectRound: handleSelectRound,
                    onAdjustTime: handleAdjustTime
                )

                FairIsleBottomBorder()
            }
        }
    }

    private var headerBar: some View {
        HStack {
            Text("Chex Mix Timer")
                .font(.system(size: 25, weight: .black, design: .rounded))
                .foregroundStyle(SweaterPalette.cranberry)

            Spacer()

            HStack(spacing: 10) {
                StitchedIconButton(systemImage: "book", accessibilityLabel: "Recipe") {
                    showRecipe = true
                }
                StitchedIconButton(systemImage: "gearshape", accessibilityLabel: "Settings") {
                    showSettings = true
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    // MARK: - Actions & Audio Coordination

    private var isAnyAlarmSoundPlaying: Bool {
        alarmController.isSystemAlarmAlerting || audioPlayer.isPlaying
    }

    private func wireExternalAlarmSync() {
        alarmController.onExternalAlarmChange = { isPaused, isAlerting, isDismissed in
            engine.syncExternalAlarmState(
                isPaused: isPaused,
                isAlerting: isAlerting,
                isDismissed: isDismissed
            )
            if isAlerting {
                showRecipe = false
                showSettings = false
                // AlarmKit daemon is playing the system alarm sound; stop in-app player to avoid double audio.
                audioPlayer.stop()
            }
        }
    }

    private func syncClockAndAudio() {
        let justEnteredRinging = engine.reconcileWithClock()
        if justEnteredRinging {
            showRecipe = false
            showSettings = false
            // Play in-app only if AlarmKit is not already sounding (e.g. Simulator or alerts denied).
            if !alarmController.isSystemAlarmAlerting && !engine.alarmSilenced {
                audioPlayer.startPlaying(mode: engine.alarmSoundMode)
            }
        }
    }

    private func handleStartRound() {
        audioPlayer.stop()
        let scheduled = engine.startCurrentRound()
        Task {
            await alarmController.scheduleRoundAlarm(
                id: scheduled.alarmID,
                duration: scheduled.duration,
                round: scheduled.round,
                totalRounds: engine.totalRounds,
                soundMode: engine.alarmSoundMode
            )
        }
    }

    private func handlePauseRound() {
        let alarmID = engine.pause()
        alarmController.pauseRoundAlarm(id: alarmID)
    }

    private func handleResumeRound() {
        audioPlayer.stop()
        guard let resumed = engine.resume() else { return }
        Task {
            await alarmController.resumeRoundAlarm(
                id: resumed.alarmID,
                remaining: resumed.remaining,
                round: resumed.round,
                totalRounds: engine.totalRounds,
                soundMode: engine.alarmSoundMode
            )
        }
    }

    private func handleToggleSong() {
        if isAnyAlarmSoundPlaying {
            alarmController.stopActiveAlarm(id: engine.activeAlarmID)
            audioPlayer.stop()
            engine.silenceAlarm()
        } else {
            audioPlayer.startPlaying(mode: engine.alarmSoundMode)
        }
    }

    private func handleConfirmStir() {
        alarmController.stopActiveAlarm(id: engine.activeAlarmID)
        audioPlayer.stop()
        if let next = engine.confirmStirAndAdvance() {
            Task {
                await alarmController.scheduleRoundAlarm(
                    id: next.alarmID,
                    duration: next.duration,
                    round: next.round,
                    totalRounds: engine.totalRounds,
                    soundMode: engine.alarmSoundMode
                )
            }
        } else {
            alarmController.cancelAllAlarms()
        }
    }

    private func handleResetBatch() {
        audioPlayer.stop()
        alarmController.cancelAllAlarms()
        engine.resetBatch()
    }

    private func handleSelectRound(_ round: Int) {
        while engine.currentRound < round {
            engine.nextRound()
        }
        while engine.currentRound > round {
            engine.previousRound()
        }
    }

    private func handleRequestAlarms() {
        Task {
            _ = await alarmController.requestAuthorization()
        }
    }

    private func handleOpenSettingsApp() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            openURL(url)
        }
    }

    private func handleTestAlert() {
        Task {
            await alarmController.scheduleTestAlert(soundMode: engine.alarmSoundMode)
        }
    }

    private func handleAdjustTime(_ newRemaining: TimeInterval) {
        if let rescheduled = engine.setRemainingSeconds(newRemaining) {
            Task {
                await alarmController.scheduleRoundAlarm(
                    id: rescheduled.alarmID,
                    duration: rescheduled.remaining,
                    round: rescheduled.round,
                    totalRounds: engine.totalRounds,
                    soundMode: engine.alarmSoundMode
                )
            }
        }
    }

    #if DEBUG
    @discardableResult
    private func applyScreenshotLaunchArgumentIfNeeded() -> Bool {
        let prefix = "--screenshot-state="
        guard let arg = ProcessInfo.processInfo.arguments.first(where: { $0.hasPrefix(prefix) }) else {
            return false
        }
        let state = String(arg.dropFirst(prefix.count))
        isScreenshotMode = true
        showRecipe = false
        showSettings = false

        switch state {
        case "idle":
            engine.applyScreenshotPreset("idle")
            alarmController.applyScreenshotOverride(status: .notDetermined)
        case "running":
            engine.applyScreenshotPreset("running")
            alarmController.applyScreenshotOverride(status: .authorized)
        case "alarm":
            engine.applyScreenshotPreset("alarm")
            alarmController.applyScreenshotOverride(status: .authorized, alerting: true)
        case "recipe":
            engine.applyScreenshotPreset("idle")
            alarmController.applyScreenshotOverride(status: .authorized)
            showRecipe = true
        case "settings":
            engine.applyScreenshotPreset("idle")
            alarmController.applyScreenshotOverride(status: .authorized)
            showSettings = true
        default:
            return false
        }
        return true
    }
    #endif
}
