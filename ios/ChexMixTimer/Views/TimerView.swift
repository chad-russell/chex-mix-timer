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
    let onSelectRound: (Int) -> Void
    let onAdjustTime: (TimeInterval) -> Void

    @State private var isDraggingRing = false
    @State private var dragRemaining: TimeInterval?
    @State private var lastDragFraction: Double?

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

    // MARK: - Interactive Draggable Dial

    private var displayedRemaining: TimeInterval {
        dragRemaining ?? engine.remainingSeconds
    }

    private var displayedProgress: Double {
        let total = max(1, engine.dialTotalDuration)
        let elapsed = total - displayedRemaining
        return min(1, max(0, elapsed / total))
    }

    private var dialView: some View {
        let dialSize: CGFloat = 248
        let hitSize: CGFloat = 280
        let ringWidth: CGFloat = 11
        let trackRadius = (dialSize - ringWidth) / 2
        let progress = displayedProgress
        let angle = Angle.degrees(progress * 360 - 90).radians
        let dotX = cos(angle) * trackRadius
        let dotY = sin(angle) * trackRadius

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
            if progress > 0.002 {
                Circle()
                    .trim(from: 0, to: CGFloat(progress))
                    .stroke(
                        SweaterPalette.gold,
                        style: StrokeStyle(lineWidth: ringWidth, lineCap: .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .frame(width: dialSize - ringWidth, height: dialSize - ringWidth)
                    .animation(isDraggingRing ? nil : .linear(duration: 0.25), value: progress)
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
                Text(TimerEngine.format(seconds: displayedRemaining))
                    .font(.system(size: 56, weight: .black, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(SweaterPalette.creamText)
                    .contentTransition(isDraggingRing ? .identity : .numericText(countsDown: true))
                    .minimumScaleFactor(0.75)
                    .lineLimit(1)

                Text(roundSubtitle)
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .tracking(1.6)
                    .foregroundStyle(SweaterPalette.creamText.opacity(0.88))
            }
            .padding(.horizontal, 16)

            // Draggable handle bead on the ring (always available in idle, running, and paused)
            Circle()
                .fill(SweaterPalette.creamText)
                .overlay(
                    Circle()
                        .stroke(SweaterPalette.cranberry, lineWidth: isDraggingRing ? 3 : 2.5)
                )
                .frame(width: 18, height: 18)
                .scaleEffect(isDraggingRing ? 1.28 : 1.0)
                .shadow(
                    color: SweaterPalette.ink.opacity(isDraggingRing ? 0.34 : 0.22),
                    radius: isDraggingRing ? 4 : 2,
                    y: 1
                )
                .offset(x: dotX, y: dotY)
                .animation(isDraggingRing ? .easeOut(duration: 0.1) : .linear(duration: 0.25), value: progress)
                .animation(.spring(response: 0.2, dampingFraction: 0.7), value: isDraggingRing)
        }
        .frame(width: hitSize, height: hitSize)
        .contentShape(Circle())
        .gesture(
            DragGesture(minimumDistance: 2)
                .onChanged { value in
                    let center = CGPoint(x: hitSize / 2, y: hitSize / 2)
                    let dx = value.location.x - center.x
                    let dy = value.location.y - center.y
                    let distance = hypot(dx, dy)

                    // Only engage ring drag when touching near the ring bezel (not accidental taps on center text)
                    if !isDraggingRing {
                        guard distance >= dialSize * 0.28 else { return }
                        isDraggingRing = true
                        lastDragFraction = displayedProgress
                    }

                    // Clockwise fraction from 12 o'clock in [0, 1)
                    var fraction = (atan2(dy, dx) + .pi / 2) / (2 * .pi)
                    if fraction < 0 { fraction += 1 }

                    // Prevent wrap-around jump across 12 o'clock
                    if let prev = lastDragFraction {
                        if prev < 0.2 && fraction > 0.8 {
                            fraction = 0
                        } else if prev > 0.8 && fraction < 0.2 {
                            fraction = 1
                        }
                    }
                    lastDragFraction = fraction

                    let total = engine.dialTotalDuration
                    let rawRemaining = total * (1.0 - fraction)
                    dragRemaining = engine.snapAndClampRemaining(rawRemaining)
                }
                .onEnded { _ in
                    guard isDraggingRing else { return }
                    let finalRemaining = dragRemaining
                    isDraggingRing = false
                    dragRemaining = nil
                    lastDragFraction = nil
                    if let finalRemaining {
                        onAdjustTime(finalRemaining)
                    }
                }
        )
        .sensoryFeedback(.selection, trigger: dragRemaining)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(TimerEngine.format(seconds: displayedRemaining)), \(roundSubtitle)")
        .accessibilityHint("Drag the handle around the ring to adjust remaining time.")
    }

    private var roundSubtitle: String {
        if isDraggingRing {
            return "SET TIME · ROUND \(engine.currentRound) OF \(engine.totalRounds)"
        }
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
                Image(systemName: "bell.fill")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(SweaterPalette.pine)
                Text("Alerts are on")
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(SweaterPalette.ink)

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
