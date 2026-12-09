import ActivityKit
import AlarmKit
import Foundation
import Observation
import SwiftUI

enum AlarmAuthorizationStatus: Equatable {
    case notDetermined
    case authorized
    case denied
}

/// Bridges Chex Mix Timer's round lifecycle to iOS 26's native AlarmKit daemon.
/// All alarms are scheduled 100% locally on the device — no server, no push keys, works offline
/// and overrides Silent Mode & Focus.
@Observable
@MainActor
final class AlarmController {
    private(set) var authorizationStatus: AlarmAuthorizationStatus = .notDetermined
    private(set) var isSystemAlarmAlerting: Bool = false
    private(set) var statusMessage: String?

    private var observationTask: Task<Void, Never>?
    private var activeRoundAlarmID: UUID?
    private var activeTestAlarmID: UUID?
    #if DEBUG
    private var isScreenshotOverride = false
    #endif

    var onExternalAlarmChange: ((_ isPaused: Bool, _ isAlerting: Bool, _ isDismissed: Bool) -> Void)?

    init() {
        refreshAuthorizationStatus()
    }

    #if DEBUG
    func applyScreenshotOverride(status: AlarmAuthorizationStatus, alerting: Bool = false) {
        isScreenshotOverride = true
        authorizationStatus = status
        isSystemAlarmAlerting = alerting
        statusMessage = nil
    }
    #endif

    func startObserving() {
        guard observationTask == nil else { return }
        observationTask = Task { [weak self] in
            for await alarms in AlarmManager.shared.alarmUpdates {
                self?.handleAlarmUpdates(alarms)
            }
        }
    }

    func refreshAuthorizationStatus() {
        #if DEBUG
        if isScreenshotOverride { return }
        #endif
        switch AlarmManager.shared.authorizationState {
        case .notDetermined:
            authorizationStatus = .notDetermined
        case .authorized:
            authorizationStatus = .authorized
        case .denied:
            authorizationStatus = .denied
        @unknown default:
            authorizationStatus = .notDetermined
        }
    }

    @discardableResult
    func requestAuthorization() async -> Bool {
        do {
            let state = try await AlarmManager.shared.requestAuthorization()
            switch state {
            case .authorized:
                authorizationStatus = .authorized
                statusMessage = nil
                return true
            case .denied:
                authorizationStatus = .denied
                statusMessage = "Alarms are turned off in Settings."
                return false
            case .notDetermined:
                authorizationStatus = .notDetermined
                return false
            @unknown default:
                refreshAuthorizationStatus()
                return false
            }
        } catch {
            refreshAuthorizationStatus()
            statusMessage = "Could not request alarm permission."
            return false
        }
    }

    func scheduleRoundAlarm(
        id: UUID,
        duration: TimeInterval,
        round: Int,
        totalRounds: Int,
        soundMode: AlarmSoundMode
    ) async {
        if authorizationStatus == .notDetermined {
            _ = await requestAuthorization()
        }
        guard authorizationStatus == .authorized else { return }

        if let previous = activeRoundAlarmID, previous != id {
            try? AlarmManager.shared.cancel(id: previous)
        }
        activeRoundAlarmID = id

        let isFinal = round >= totalRounds
        let alertTitle: LocalizedStringResource = isFinal
            ? "Chex Mix is done!"
            : "Stir! Round \(round) of \(totalRounds)"
        let nextButtonTitle: LocalizedStringResource = isFinal ? "All Done" : "Stir & Next"

        let alertPresentation = AlarmPresentation.Alert(
            title: alertTitle,
            stopButton: AlarmButton(
                text: "Stop",
                textColor: SweaterPalette.creamText,
                systemImageName: "stop.fill"
            ),
            secondaryButton: AlarmButton(
                text: nextButtonTitle,
                textColor: SweaterPalette.ink,
                systemImageName: "flame.fill"
            ),
            secondaryButtonBehavior: .custom
        )

        let countdownPresentation = AlarmPresentation.Countdown(
            title: "Round \(round) of \(totalRounds)",
            pauseButton: AlarmButton(
                text: "Pause",
                textColor: SweaterPalette.creamText,
                systemImageName: "pause.fill"
            )
        )

        let pausedPresentation = AlarmPresentation.Paused(
            title: "Round \(round) paused",
            resumeButton: AlarmButton(
                text: "Resume",
                textColor: SweaterPalette.creamText,
                systemImageName: "play.fill"
            )
        )

        let presentation = AlarmPresentation(
            alert: alertPresentation,
            countdown: countdownPresentation,
            paused: pausedPresentation
        )

        let attributes = AlarmAttributes(
            presentation: presentation,
            metadata: ChexMixAlarmMetadata(round: round, totalRounds: totalRounds, isTestAlert: false),
            tintColor: SweaterPalette.cranberry
        )

        let configuration = AlarmManager.AlarmConfiguration.timer(
            duration: max(1, duration),
            attributes: attributes,
            stopIntent: StopChexMixAlarmIntent(alarmID: id),
            secondaryIntent: OpenChexMixStirIntent(alarmID: id),
            sound: .named(soundMode.bundleFilename)
        )

        do {
            _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
            statusMessage = nil
        } catch {
            statusMessage = "Couldn't schedule system alarm: \(error.localizedDescription)"
        }
    }

    func pauseRoundAlarm(id: UUID?) {
        guard let id = id ?? activeRoundAlarmID else { return }
        try? AlarmManager.shared.pause(id: id)
    }

    func resumeRoundAlarm(
        id: UUID,
        remaining: TimeInterval,
        round: Int,
        totalRounds: Int,
        soundMode: AlarmSoundMode
    ) async {
        do {
            try AlarmManager.shared.resume(id: id)
        } catch {
            // If the paused system alarm was cleared, reschedule a fresh timer for the remaining seconds.
            await scheduleRoundAlarm(
                id: id,
                duration: remaining,
                round: round,
                totalRounds: totalRounds,
                soundMode: soundMode
            )
        }
    }

    func stopActiveAlarm(id: UUID?) {
        if let id {
            try? AlarmManager.shared.stop(id: id)
            try? AlarmManager.shared.cancel(id: id)
        }
        if let roundID = activeRoundAlarmID {
            try? AlarmManager.shared.stop(id: roundID)
            try? AlarmManager.shared.cancel(id: roundID)
            activeRoundAlarmID = nil
        }
        isSystemAlarmAlerting = false
    }

    func cancelAllAlarms() {
        if let roundID = activeRoundAlarmID {
            try? AlarmManager.shared.cancel(id: roundID)
            activeRoundAlarmID = nil
        }
        if let testID = activeTestAlarmID {
            try? AlarmManager.shared.cancel(id: testID)
            activeTestAlarmID = nil
        }
        if let existing = try? AlarmManager.shared.alarms {
            for alarm in existing {
                try? AlarmManager.shared.cancel(id: alarm.id)
            }
        }
        isSystemAlarmAlerting = false
    }

    /// Fires a real 5-second AlarmKit countdown so the user can lock their phone and verify the song plays.
    func scheduleTestAlert(soundMode: AlarmSoundMode) async {
        if authorizationStatus == .notDetermined {
            _ = await requestAuthorization()
        }
        guard authorizationStatus == .authorized else {
            statusMessage = "Turn on Alarms first to test."
            return
        }

        if let prevTest = activeTestAlarmID {
            try? AlarmManager.shared.cancel(id: prevTest)
        }

        let testID = UUID()
        activeTestAlarmID = testID

        let alert = AlarmPresentation.Alert(
            title: "Test Alert — Stir It Up!",
            stopButton: AlarmButton(
                text: "Stop",
                textColor: SweaterPalette.creamText,
                systemImageName: "stop.fill"
            )
        )

        let countdown = AlarmPresentation.Countdown(
            title: "Test Alert"
        )

        let attributes = AlarmAttributes(
            presentation: AlarmPresentation(alert: alert, countdown: countdown),
            metadata: ChexMixAlarmMetadata(round: 0, totalRounds: 4, isTestAlert: true),
            tintColor: SweaterPalette.gold
        )

        let configuration = AlarmManager.AlarmConfiguration.timer(
            duration: 5,
            attributes: attributes,
            stopIntent: StopChexMixAlarmIntent(alarmID: testID),
            secondaryIntent: nil,
            sound: .named(soundMode.bundleFilename)
        )

        do {
            _ = try await AlarmManager.shared.schedule(id: testID, configuration: configuration)
            statusMessage = "Test alarm set for 5 seconds — lock your phone to hear it!"
        } catch {
            statusMessage = "Test alarm failed: \(error.localizedDescription)"
        }
    }

    private func handleAlarmUpdates(_ alarms: [Alarm]) {
        refreshAuthorizationStatus()

        if let roundID = activeRoundAlarmID {
            if let match = alarms.first(where: { $0.id == roundID }) {
                switch match.state {
                case .alerting:
                    isSystemAlarmAlerting = true
                    onExternalAlarmChange?(false, true, false)
                case .paused:
                    isSystemAlarmAlerting = false
                    onExternalAlarmChange?(true, false, false)
                case .countdown, .scheduled:
                    isSystemAlarmAlerting = false
                    onExternalAlarmChange?(false, false, false)
                @unknown default:
                    break
                }
            } else {
                isSystemAlarmAlerting = false
                onExternalAlarmChange?(false, false, true)
            }
        } else {
            isSystemAlarmAlerting = alarms.contains { $0.state == .alerting }
        }
    }
}
