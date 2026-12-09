import SwiftUI

struct TimerView: View {
    let engine: TimerEngine
    let alarmController: AlarmController
    let onStart: () -> Void
    let onPause: () -> Void
    let onResume: () -> Void
    let onReset: () -> Void
    let onRequestAlarms: () -> Void
    let onOpenSettingsApp: () -> Void
    let onTestAlert: () -> Void
    let onSelectRound: (Int) -> Void

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 12)

            dialView

            bellRow
                .padding(.top, 22)

            actionArea
                .padding(.top, 20)
                .padding(.horizontal, 28)

            alertsPill
                .padding(.top, 18)

            if let message = alarmController.statusMessage {
                Text(message)
                    .font(.system(size: 13, weight: .medium, design: .rounded))
                    .foregroundStyle(SweaterPalette.pine)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 28)
                    .padding(.top, 10)
                    .transition(.opacity)
            }

            if engine.testMode {
                Text("Test Mode is on — 10s rounds")
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .foregroundStyle(SweaterPalette.cranberry)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(
                        Capsule()
                            .fill(SweaterPalette.gold.opacity(0.28))
                    )
                    .padding(.top, 10)
            }

            Spacer(minLength: 16)
        }
    }

    // MARK: - Dial

    private var dialView: some View {
        let dialSize: CGFloat = 248
        let ringWidth: CGFloat = 11
        let trackRadius = (dialSize - ringWidth) / 2
        let progress = engine.progress
        let showArc = engine.phase == .running || engine.phase == .paused

        return ZStack {
            // Subtle outer white stitch halo
            Circle()
                .strokeBorder(
                    Color.white.opacity(0.75),
                    style: StrokeStyle(lineWidth: 1.5, dash: [4, 4])
                )
                .frame(width: dialSize + 8, height: dialSize + 8)

            // Tan sweater bezel track
            Circle()
                .stroke(SweaterPalette.dialBezel, lineWidth: ringWidth)
                .frame(width: dialSize - ringWidth, height: dialSize - ringWidth)

            // Golden countdown progress arc
            if showArc && progress > 0.002 {
                Circle()
                    .trim(from: 0, to: CGFloat(progress))
                    .stroke(
                        SweaterPalette.gold,
                        style: StrokeStyle(lineWidth: ringWidth, lineCap: .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .frame(width: dialSize - ringWidth, height: dialSize - ringWidth)
                    .animation(.linear(duration: 0.25), value: progress)

                // White-filled, cranberry-bordered bead at the tip of the arc
                let angle = Angle.degrees(progress * 360 - 90).radians
                let dotX = cos(angle) * trackRadius
                let dotY = sin(angle) * trackRadius

                Circle()
                    .fill(SweaterPalette.creamText)
                    .overlay(
                        Circle()
                            .stroke(SweaterPalette.cranberry, lineWidth: 2.5)
                    )
                    .frame(width: 15, height: 15)
                    .shadow(color: SweaterPalette.ink.opacity(0.22), radius: 2, y: 1)
                    .offset(x: dotX, y: dotY)
                    .animation(.linear(duration: 0.25), value: progress)
            }

            // Cranberry inner dial disc
            Circle()
                .fill(SweaterPalette.cranberry)
                .frame(width: dialSize - ringWidth * 2 - 4, height: dialSize - ringWidth * 2 - 4)
                .overlay(
                    Circle()
                        .strokeBorder(
                            Color.white.opacity(0.28),
                            style: StrokeStyle(lineWidth: 1.2, dash: [4, 4])
                        )
                        .padding(6)
                )
                .shadow(color: SweaterPalette.cranberryDeep.opacity(0.25), radius: 6, y: 3)

            // Center digits + round label
            VStack(spacing: 6) {
                Text(engine.formattedRemaining)
                    .font(.system(size: 56, weight: .black, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(SweaterPalette.creamText)
                    .contentTransition(.numericText(countsDown: true))
                    .minimumScaleFactor(0.75)
                    .lineLimit(1)

                Text(roundSubtitle)
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .tracking(1.6)
                    .foregroundStyle(SweaterPalette.creamText.opacity(0.88))
            }
            .padding(.horizontal, 16)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(engine.formattedRemaining), \(roundSubtitle)")
    }

    private var roundSubtitle: String {
        if engine.phase == .paused {
            return "ROUND \(engine.currentRound) OF \(engine.totalRounds) · PAUSED"
        }
        return "ROUND \(engine.currentRound) OF \(engine.totalRounds)"
    }

    // MARK: - 4 Holiday Bells

    private var bellRow: some View {
        HStack(spacing: 12) {
            ForEach(1...engine.totalRounds, id: \.self) { round in
                let state = bellState(for: round)
                Button {
                    if engine.phase == .idle {
                        onSelectRound(round)
                    }
                } label: {
                    HolidayBellView(state: state, size: 22)
                }
                .buttonStyle(.plain)
                .disabled(engine.phase != .idle)
                .accessibilityLabel("Round \(round)")
                .accessibilityValue(bellAccessibilityValue(state))
            }
        }
    }

    private func bellState(for round: Int) -> HolidayBellView.BellState {
        if round < engine.currentRound {
            return .completed
        }
        if round == engine.currentRound && (engine.phase == .running || engine.phase == .paused) {
            return .active
        }
        return .upcoming
    }

    private func bellAccessibilityValue(_ state: HolidayBellView.BellState) -> String {
        switch state {
        case .completed: "Completed"
        case .active: "In progress"
        case .upcoming: "Upcoming"
        }
    }

    // MARK: - Primary CTA

    @ViewBuilder
    private var actionArea: some View {
        switch engine.phase {
        case .idle:
            Button(action: onStart) {
                Label("Start round \(engine.currentRound)", systemImage: "play")
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(StitchedButtonStyle(variant: .pine))

        case .running:
            Button(action: onPause) {
                Label("Pause", systemImage: "pause")
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(StitchedButtonStyle(variant: .pine))

        case .paused:
            VStack(spacing: 12) {
                Button(action: onResume) {
                    Label("Resume round \(engine.currentRound)", systemImage: "play")
                        .labelStyle(.titleAndIcon)
                }
                .buttonStyle(StitchedButtonStyle(variant: .pine))

                Button("Reset batch", action: onReset)
                    .font(.system(size: 14, weight: .bold, design: .rounded))
                    .foregroundStyle(SweaterPalette.cranberry)
            }

        case .ringing:
            EmptyView()
        }
    }

    // MARK: - Alerts Status Pill

    private var alertsPill: some View {
        HStack(spacing: 8) {
            switch alarmController.authorizationStatus {
            case .authorized:
                Image(systemName: "bell")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(SweaterPalette.cranberry)
                Text("Alerts are on")
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(SweaterPalette.ink)
                Button(action: onTestAlert) {
                    Text("Test alert")
                        .font(.system(size: 14, weight: .bold, design: .rounded))
                        .underline()
                        .foregroundStyle(SweaterPalette.cranberry)
                }

            case .notDetermined:
                Image(systemName: "bell.slash")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(SweaterPalette.cranberry)
                Text("Alerts are off")
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(SweaterPalette.ink)
                Button(action: onRequestAlarms) {
                    Text("Turn on")
                        .font(.system(size: 14, weight: .bold, design: .rounded))
                        .underline()
                        .foregroundStyle(SweaterPalette.cranberry)
                }

            case .denied:
                Image(systemName: "bell.slash")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(SweaterPalette.cranberry)
                Text("Alerts blocked")
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(SweaterPalette.ink)
                Button(action: onOpenSettingsApp) {
                    Text("Open Settings")
                        .font(.system(size: 14, weight: .bold, design: .rounded))
                        .underline()
                        .foregroundStyle(SweaterPalette.cranberry)
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 11)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(SweaterPalette.creamCard)
                .overlay(
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .strokeBorder(
                            SweaterPalette.stitchDark,
                            style: StrokeStyle(lineWidth: 1.2, dash: [4, 3.5])
                        )
                        .padding(3)
                )
                .shadow(color: SweaterPalette.ink.opacity(0.08), radius: 3, y: 2)
        )
    }
}
