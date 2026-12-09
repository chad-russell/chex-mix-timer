import SwiftUI

/// Visual tokens and knit craft primitives matching the Ugly Sweater redesign.
public enum SweaterPalette {
    // Cream knit (idle & running screens)
    public static let creamBase = Color(hex: 0xF4EAD2)
    public static let creamDiamond = Color(hex: 0xE7D6B0)
    public static let creamCard = Color(hex: 0xFBF6E8)

    // Cranberry red (dial, title, Fair Isle accents)
    public static let cranberry = Color(hex: 0xB5232E)
    public static let cranberryDeep = Color(hex: 0x8C1922)
    public static let dialBezel = Color(hex: 0xD2BC99)

    // Pine green (primary button & full-screen alarm background)
    public static let pine = Color(hex: 0x1E5B3E)
    public static let pineDiamond = Color(hex: 0x184B32)
    public static let pineDeep = Color(hex: 0x133E2A)
    public static let pinePill = Color(hex: 0x143D29)

    // Holiday gold (progress arc, active bells, alarm CTA)
    public static let gold = Color(hex: 0xF2B84B)
    public static let goldBright = Color(hex: 0xF8CC6B)
    public static let goldDeep = Color(hex: 0xB9821F)

    // Neutral inks & muted bells
    public static let ink = Color(hex: 0x2B1F19)
    public static let inkMuted = Color(hex: 0x6C5849)
    public static let bellMuted = Color(hex: 0xD7C19E)
    public static let bellStroke = Color(hex: 0x4A3728)
    public static let stitchLight = Color(hex: 0xFFFDF7).opacity(0.65)
    public static let stitchDark = Color(hex: 0x6C5849).opacity(0.35)
    public static let creamText = Color(hex: 0xFFFDF7)
}

public extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: opacity)
    }
}

/// Subtle knit diamond sweater background drawn smoothly via Canvas.
public struct KnitPatternBackground: View {
    public enum Tone {
        case cream
        case pine
    }

    public let tone: Tone

    public init(tone: Tone) {
        self.tone = tone
    }

    private var baseColor: Color {
        tone == .cream ? SweaterPalette.creamBase : SweaterPalette.pine
    }

    private var stitchColor: Color {
        tone == .cream ? SweaterPalette.creamDiamond : SweaterPalette.pineDiamond
    }

    public var body: some View {
        ZStack {
            baseColor
            Canvas { context, size in
                let step: CGFloat = 14
                var path = Path()
                var x: CGFloat = -size.height
                while x < size.width + size.height {
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x + size.height, y: size.height))
                    path.move(to: CGPoint(x: x + size.height, y: 0))
                    path.addLine(to: CGPoint(x: x, y: size.height))
                    x += step
                }
                context.stroke(
                    path,
                    with: .color(stitchColor.opacity(tone == .cream ? 0.65 : 0.7)),
                    lineWidth: 1.5
                )
            }
        }
        .ignoresSafeArea()
    }
}

/// Compact Fair Isle zigzag stripe used under the header and along the top of the alarm screen.
public struct FairIsleZigzagBorder: View {
    public var showTopRule: Bool = true
    public var showBottomRule: Bool = true

    public init(showTopRule: Bool = true, showBottomRule: Bool = true) {
        self.showTopRule = showTopRule
        self.showBottomRule = showBottomRule
    }

    public var body: some View {
        VStack(spacing: 0) {
            if showTopRule {
                SweaterPalette.pine.frame(height: 2)
            }
            Canvas { context, size in
                context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(SweaterPalette.creamCard))

                let toothWidth: CGFloat = 18
                let count = Int(ceil(size.width / toothWidth)) + 2
                var zig = Path()
                for i in 0..<count {
                    let x0 = CGFloat(i) * toothWidth - toothWidth / 2
                    let mid = x0 + toothWidth / 2
                    let x1 = x0 + toothWidth
                    if i == 0 {
                        zig.move(to: CGPoint(x: x0, y: size.height - 2.5))
                    }
                    zig.addLine(to: CGPoint(x: mid, y: 2.5))
                    zig.addLine(to: CGPoint(x: x1, y: size.height - 2.5))
                }
                context.stroke(
                    zig,
                    with: .color(SweaterPalette.cranberry),
                    style: StrokeStyle(lineWidth: 3.2, lineCap: .square, lineJoin: .miter)
                )
            }
            .frame(height: 12)
            if showBottomRule {
                SweaterPalette.pine.frame(height: 2)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Rich Fair Isle bottom trim featuring pine/gold diamonds, red dots, and crimson zigzag.
public struct FairIsleBottomBorder: View {
    public init() {}

    public var body: some View {
        VStack(spacing: 0) {
            SweaterPalette.pine.frame(height: 2)
            Canvas { context, size in
                context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(SweaterPalette.creamCard))

                // Diamond & dot row
                let cellWidth: CGFloat = 38
                let centerY: CGFloat = 14
                let count = Int(ceil(size.width / cellWidth)) + 1

                for i in 0..<count {
                    let cx = CGFloat(i) * cellWidth + cellWidth / 2

                    // Outer pine diamond
                    var outer = Path()
                    outer.move(to: CGPoint(x: cx, y: centerY - 9))
                    outer.addLine(to: CGPoint(x: cx + 10, y: centerY))
                    outer.addLine(to: CGPoint(x: cx, y: centerY + 9))
                    outer.addLine(to: CGPoint(x: cx - 10, y: centerY))
                    outer.closeSubpath()
                    context.fill(outer, with: .color(SweaterPalette.pine))

                    // Inner gold diamond
                    var inner = Path()
                    inner.move(to: CGPoint(x: cx, y: centerY - 4.2))
                    inner.addLine(to: CGPoint(x: cx + 4.8, y: centerY))
                    inner.addLine(to: CGPoint(x: cx, y: centerY + 4.2))
                    inner.addLine(to: CGPoint(x: cx - 4.8, y: centerY))
                    inner.closeSubpath()
                    context.fill(inner, with: .color(SweaterPalette.gold))

                    // Cranberry dot between diamonds
                    let dotX = cx + cellWidth / 2
                    let dotRect = CGRect(x: dotX - 2.3, y: centerY - 2.3, width: 4.6, height: 4.6)
                    context.fill(Path(ellipseIn: dotRect), with: .color(SweaterPalette.cranberry))
                }

                // Bottom cranberry zigzag
                let zigTop: CGFloat = 27
                let zigBottom: CGFloat = size.height - 2
                let toothWidth: CGFloat = 20
                let zigCount = Int(ceil(size.width / toothWidth)) + 2
                var zig = Path()
                for i in 0..<zigCount {
                    let x0 = CGFloat(i) * toothWidth - toothWidth / 2
                    let mid = x0 + toothWidth / 2
                    let x1 = x0 + toothWidth
                    if i == 0 {
                        zig.move(to: CGPoint(x: x0, y: zigBottom))
                    }
                    zig.addLine(to: CGPoint(x: mid, y: zigTop))
                    zig.addLine(to: CGPoint(x: x1, y: zigBottom))
                }
                context.stroke(
                    zig,
                    with: .color(SweaterPalette.cranberry),
                    style: StrokeStyle(lineWidth: 3.5, lineCap: .square, lineJoin: .miter)
                )
            }
            .frame(height: 40)
        }
        .accessibilityHidden(true)
    }
}

/// Chunky stitched pill button (pine green on idle/running, holiday gold on alarm).
public struct StitchedButtonStyle: ButtonStyle {
    public enum Variant {
        case pine
        case gold
        case cranberry
    }

    public let variant: Variant

    public init(variant: Variant) {
        self.variant = variant
    }

    private var fill: Color {
        switch variant {
        case .pine: SweaterPalette.pine
        case .gold: SweaterPalette.gold
        case .cranberry: SweaterPalette.cranberry
        }
    }

    private var shadowColor: Color {
        switch variant {
        case .pine: SweaterPalette.pineDeep
        case .gold: SweaterPalette.goldDeep
        case .cranberry: SweaterPalette.cranberryDeep
        }
    }

    private var foreground: Color {
        switch variant {
        case .pine, .cranberry: SweaterPalette.creamText
        case .gold: SweaterPalette.ink
        }
    }

    private var stitchColor: Color {
        switch variant {
        case .pine, .cranberry: Color.white.opacity(0.45)
        case .gold: SweaterPalette.ink.opacity(0.35)
        }
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 19, weight: .heavy, design: .rounded))
            .foregroundStyle(foreground)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .padding(.horizontal, 20)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(shadowColor)
                        .offset(y: configuration.isPressed ? 1 : 4)

                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(fill)
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(
                                    stitchColor,
                                    style: StrokeStyle(lineWidth: 1.4, dash: [5, 4])
                                )
                                .padding(4.5)
                        )
                        .offset(y: configuration.isPressed ? 2.5 : 0)
                }
            )
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

/// Circular stitched icon button in the header (Recipe book & Settings gear).
public struct StitchedIconButton: View {
    public let systemImage: String
    public let accessibilityLabel: String
    public let action: () -> Void

    public init(systemImage: String, accessibilityLabel: String, action: @escaping () -> Void) {
        self.systemImage = systemImage
        self.accessibilityLabel = accessibilityLabel
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(SweaterPalette.pine)
                .frame(width: 38, height: 38)
                .background(
                    Circle()
                        .fill(SweaterPalette.creamCard)
                        .overlay(
                            Circle()
                                .strokeBorder(
                                    SweaterPalette.pine.opacity(0.45),
                                    style: StrokeStyle(lineWidth: 1.3, dash: [3.5, 3])
                                )
                                .padding(2.5)
                        )
                        .shadow(color: SweaterPalette.ink.opacity(0.08), radius: 2, y: 1)
                )
        }
        .accessibilityLabel(accessibilityLabel)
    }
}

/// Holiday bell indicator used in the 4-round tracker row and alarm header.
public struct HolidayBellView: View {
    public enum BellState {
        case upcoming
        case active
        case completed
    }

    public let state: BellState
    public var size: CGFloat = 24
    public var onDarkBackground: Bool = false

    public init(state: BellState, size: CGFloat = 24, onDarkBackground: Bool = false) {
        self.state = state
        self.size = size
        self.onDarkBackground = onDarkBackground
    }

    private var fillColor: Color {
        switch state {
        case .upcoming: SweaterPalette.bellMuted
        case .active: SweaterPalette.creamCard
        case .completed: SweaterPalette.goldBright
        }
    }

    private var outlineColor: Color {
        onDarkBackground ? SweaterPalette.pineDeep : SweaterPalette.bellStroke
    }

    public var body: some View {
        ZStack {
            if state == .active {
                Circle()
                    .fill(SweaterPalette.creamCard.opacity(0.95))
                    .overlay(
                        Circle()
                            .stroke(SweaterPalette.gold, lineWidth: 2.2)
                    )
                    .frame(width: size + 14, height: size + 14)
            }

            ZStack {
                Image(systemName: "bell.fill")
                    .font(.system(size: size, weight: .regular))
                    .foregroundStyle(fillColor)
                Image(systemName: "bell")
                    .font(.system(size: size, weight: .bold))
                    .foregroundStyle(outlineColor)
            }
            .shadow(
                color: state == .completed ? SweaterPalette.goldDeep.opacity(0.35) : .clear,
                radius: 2,
                y: 1
            )
        }
        .frame(width: size + 16, height: size + 16)
    }
}
