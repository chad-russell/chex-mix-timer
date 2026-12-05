import SwiftUI

/// Full-screen dark pine green "Stir!" alarm screen matching the Ugly Sweater redesign.
struct AlarmView: View {
    let engine: TimerEngine
    let isSongPlaying: Bool
    let onToggleSong: () -> Void
    let onConfirmStir: () -> Void

    @State private var jingle = false

    var body: some View {
        ZStack {
            KnitPatternBackground(tone: .pine)

            VStack(spacing: 0) {
                FairIsleZigzagBorder(showTopRule: false, showBottomRule: true)

                Spacer()

                // 4 golden bells
                HStack(spacing: 8) {
                    ForEach(0..<engine.totalRounds, id: \.self) { index in
                        HolidayBellView(state: .completed, size: 22, onDarkBackground: true)
                            .rotationEffect(.degrees(jingle ? (index.isMultiple(of: 2) ? 8 : -8) : (index.isMultiple(of: 2) ? -8 : 8)))
                    }
                }
                .animation(
                    isSongPlaying
                        ? .easeInOut(duration: 0.45).repeatForever(autoreverses: true)
                        : .default,
                    value: jingle
                )
                .padding(.bottom, 12)

                // Retro holiday display title with offset cranberry shadow
                ZStack {
                    Text(engine.isFinalRound ? "Done!" : "Stir!")
                        .font(.system(size: 76, weight: .black, design: .rounded))
                        .foregroundStyle(SweaterPalette.cranberry)
                        .offset(x: 4, y: 5)
                        .accessibilityHidden(true)

                    Text(engine.isFinalRound ? "Done!" : "Stir!")
                        .font(.system(size: 76, weight: .black, design: .rounded))
                        .foregroundStyle(SweaterPalette.creamText)
                }

                // Round summary message
                VStack(spacing: 4) {
                    let roundPrefix = Text("Round \(engine.currentRound) of \(engine.totalRounds)")
                        .foregroundStyle(SweaterPalette.gold)
                        .fontWeight(.heavy)
                    let roundSuffix = Text(engine.isFinalRound ? " is done!" : " is done.")
                        .foregroundStyle(SweaterPalette.creamText)
                        .fontWeight(.semibold)

                    Text("\(roundPrefix)\(roundSuffix)")
                        .font(.system(size: 18, design: .rounded))

                    Text(
                        engine.isFinalRound
                            ? "Spread on paper towels to cool and enjoy!"
                            : "Mix it up and put it back in the oven."
                    )
                    .font(.system(size: 17, weight: .medium, design: .rounded))
                    .foregroundStyle(SweaterPalette.creamText.opacity(0.92))
                    .multilineTextAlignment(.center)
                }
                .padding(.horizontal, 28)
                .padding(.top, 8)

                // Song status pill ("Song playing  Stop" / "Song stopped  Play")
                Button(action: onToggleSong) {
                    HStack(spacing: 10) {
                        Image(systemName: isSongPlaying ? "music.note" : "speaker.slash.fill")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(SweaterPalette.creamText)

                        Text(isSongPlaying ? "Song playing" : "Song stopped")
                            .font(.system(size: 14, weight: .semibold, design: .rounded))
                            .foregroundStyle(SweaterPalette.creamText)

                        Text(isSongPlaying ? "Stop" : "Play")
                            .font(.system(size: 14, weight: .heavy, design: .rounded))
                            .foregroundStyle(SweaterPalette.gold)
                    }
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(
                        Capsule()
                            .fill(SweaterPalette.pinePill)
                    )
                }
                .buttonStyle(.plain)
                .padding(.top, 28)

                // Primary golden stitched CTA button
                Button(action: onConfirmStir) {
                    Text(primaryButtonTitle)
                }
                .buttonStyle(StitchedButtonStyle(variant: .gold))
                .padding(.horizontal, 28)
                .padding(.top, 22)

                Spacer()

                FairIsleBottomBorder()
            }
        }
        .onAppear {
            if isSongPlaying {
                jingle = true
            }
        }
        .onChange(of: isSongPlaying) { _, playing in
            jingle = playing
        }
    }

    private var primaryButtonTitle: String {
        if engine.isFinalRound {
            return "All done — start new batch"
        }
        return "Stirred, start round \(engine.currentRound + 1)"
    }
}
