import ActivityKit
import AlarmKit
import AppIntents
import SwiftUI
import WidgetKit

/// Lock Screen & Dynamic Island Live Activity for active AlarmKit rounds.
struct ChexMixLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<ChexMixAlarmMetadata>.self) { context in
            lockScreenBanner(context: context)
                .activityBackgroundTint(SweaterPalette.pine)
                .activitySystemActionForegroundColor(SweaterPalette.creamText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image(systemName: "bell.fill")
                            .foregroundStyle(SweaterPalette.gold)
                        Text(roundBadge(context: context))
                            .font(.system(size: 13, weight: .heavy, design: .rounded))
                            .foregroundStyle(SweaterPalette.creamText)
                    }
                    .padding(.leading, 4)
                }

                DynamicIslandExpandedRegion(.trailing) {
                    countdownReadout(mode: context.state.mode)
                        .font(.system(size: 20, weight: .black, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(SweaterPalette.gold)
                        .padding(.trailing, 4)
                }

                DynamicIslandExpandedRegion(.bottom) {
                    HStack(spacing: 12) {
                        Text(expandedSubtitle(context: context))
                            .font(.system(size: 13, weight: .semibold, design: .rounded))
                            .foregroundStyle(SweaterPalette.creamText.opacity(0.85))
                            .lineLimit(1)

                        Spacer()

                        controlButtons(context: context)
                    }
                    .padding(.top, 4)
                }
            } compactLeading: {
                Image(systemName: "bell.fill")
                    .foregroundStyle(SweaterPalette.gold)
            } compactTrailing: {
                compactReadout(mode: context.state.mode)
                    .font(.system(size: 13, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(SweaterPalette.gold)
            } minimal: {
                Image(systemName: "bell.fill")
                    .foregroundStyle(SweaterPalette.gold)
            }
            .keylineTint(SweaterPalette.cranberry)
        }
    }

    // MARK: - Lock Screen Banner

    private func lockScreenBanner(context: ActivityViewContext<AlarmAttributes<ChexMixAlarmMetadata>>) -> some View {
        HStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(SweaterPalette.cranberry)
                    .overlay(
                        Circle()
                            .stroke(SweaterPalette.gold, lineWidth: 2)
                    )
                    .frame(width: 44, height: 44)

                Image(systemName: "bell.fill")
                    .font(.system(size: 20, weight: .bold))
                    .foregroundStyle(SweaterPalette.gold)
            }

            VStack(alignment: .leading, spacing: 3) {
                Text("Chex Mix Timer")
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .foregroundStyle(SweaterPalette.gold)

                Text(expandedSubtitle(context: context))
                    .font(.system(size: 16, weight: .heavy, design: .rounded))
                    .foregroundStyle(SweaterPalette.creamText)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            VStack(alignment: .trailing, spacing: 4) {
                countdownReadout(mode: context.state.mode)
                    .font(.system(size: 24, weight: .black, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(SweaterPalette.creamText)

                controlButtons(context: context)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }

    // MARK: - Helpers

    private func roundBadge(context: ActivityViewContext<AlarmAttributes<ChexMixAlarmMetadata>>) -> String {
        if let meta = context.attributes.metadata {
            return meta.isTestAlert ? "Test" : "Round \(meta.round)/\(meta.totalRounds)"
        }
        return "Chex Mix"
    }

    private func expandedSubtitle(context: ActivityViewContext<AlarmAttributes<ChexMixAlarmMetadata>>) -> String {
        switch context.state.mode {
        case .countdown:
            if let meta = context.attributes.metadata {
                return meta.isTestAlert ? "Test alarm" : "Round \(meta.round) of \(meta.totalRounds)"
            }
            return "Baking..."
        case .paused:
            if let meta = context.attributes.metadata {
                return "Round \(meta.round) paused"
            }
            return "Paused"
        case .alert:
            if let meta = context.attributes.metadata, !meta.isTestAlert {
                return meta.round >= meta.totalRounds ? "All done!" : "Stir! Round \(meta.round) done"
            }
            return "Stir!"
        @unknown default:
            return "Chex Mix Timer"
        }
    }

    @ViewBuilder
    private func countdownReadout(mode: AlarmPresentationState.Mode) -> some View {
        switch mode {
        case .countdown(let countdown):
            Text(timerInterval: Date.now...max(Date.now, countdown.fireDate), countsDown: true)
        case .paused(let paused):
            let remaining = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
            Text(formatRemaining(remaining))
        case .alert:
            Text("0:00")
        @unknown default:
            Text("--:--")
        }
    }

    @ViewBuilder
    private func compactReadout(mode: AlarmPresentationState.Mode) -> some View {
        switch mode {
        case .countdown(let countdown):
            Text(timerInterval: Date.now...max(Date.now, countdown.fireDate), countsDown: true)
                .frame(maxWidth: 48)
        case .paused:
            Text("II")
        case .alert:
            Text("Stir!")
        @unknown default:
            Text("•")
        }
    }

    @ViewBuilder
    private func controlButtons(context: ActivityViewContext<AlarmAttributes<ChexMixAlarmMetadata>>) -> some View {
        let alarmID = context.state.alarmID
        HStack(spacing: 8) {
            switch context.state.mode {
            case .countdown:
                Button(intent: PauseChexMixTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "pause.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(SweaterPalette.ink)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(SweaterPalette.gold))
                }
                .buttonStyle(.plain)

            case .paused:
                Button(intent: ResumeChexMixTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "play.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(SweaterPalette.ink)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(SweaterPalette.gold))
                }
                .buttonStyle(.plain)

            case .alert:
                Button(intent: StopChexMixAlarmIntent(alarmID: alarmID)) {
                    Text("Stop")
                        .font(.system(size: 12, weight: .heavy, design: .rounded))
                        .foregroundStyle(SweaterPalette.creamText)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule().fill(SweaterPalette.cranberry))
                }
                .buttonStyle(.plain)

            @unknown default:
                EmptyView()
            }
        }
    }

    private func formatRemaining(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(ceil(seconds)))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}
