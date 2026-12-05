import SwiftUI

/// Holiday knit-themed recipe sheet with tap-to-check ingredients and numbered steps.
struct RecipeView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var checkedIngredients: Set<Int> = []

    var body: some View {
        ZStack {
            KnitPatternBackground(tone: .cream)

            VStack(spacing: 0) {
                header
                FairIsleZigzagBorder()

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        titleCard
                        ingredientsCard
                        directionsCard
                        summaryRow
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 20)
                }

                FairIsleBottomBorder()
            }
        }
    }

    private var header: some View {
        HStack {
            Text("Recipe")
                .font(.system(size: 24, weight: .black, design: .rounded))
                .foregroundStyle(SweaterPalette.cranberry)
            Spacer()
            StitchedIconButton(systemImage: "xmark", accessibilityLabel: "Close Recipe") {
                dismiss()
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    private var titleCard: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(RecipeData.title)
                .font(.system(size: 22, weight: .black, design: .rounded))
                .foregroundStyle(SweaterPalette.pine)
            Text("Tap ingredients as you measure them into the pan.")
                .font(.system(size: 13, weight: .medium, design: .rounded))
                .foregroundStyle(SweaterPalette.inkMuted)
        }
    }

    private var ingredientsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionBadge(title: "Ingredients", systemImage: "checklist", color: SweaterPalette.cranberry)

            VStack(alignment: .leading, spacing: 10) {
                ForEach(RecipeData.ingredients) { item in
                    let checked = checkedIngredients.contains(item.id)
                    Button {
                        if checked {
                            checkedIngredients.remove(item.id)
                        } else {
                            checkedIngredients.insert(item.id)
                        }
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 20, weight: .semibold))
                                .foregroundStyle(checked ? SweaterPalette.pine : SweaterPalette.cranberry)

                            Text(item.text)
                                .font(.system(size: 16, weight: .medium, design: .rounded))
                                .strikethrough(checked)
                                .foregroundStyle(checked ? SweaterPalette.inkMuted : SweaterPalette.ink)
                                .multilineTextAlignment(.leading)

                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(18)
        .background(stitchedCardBackground)
    }

    private var directionsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionBadge(title: "Directions", systemImage: "flame.fill", color: SweaterPalette.pine)

            VStack(alignment: .leading, spacing: 14) {
                ForEach(RecipeData.directions) { step in
                    HStack(alignment: .top, spacing: 12) {
                        Text("\(step.id)")
                            .font(.system(size: 13, weight: .black, design: .rounded))
                            .foregroundStyle(SweaterPalette.creamText)
                            .frame(width: 26, height: 26)
                            .background(Circle().fill(SweaterPalette.pine))

                        Text(step.text)
                            .font(.system(size: 16, weight: .medium, design: .rounded))
                            .foregroundStyle(SweaterPalette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(18)
        .background(stitchedCardBackground)
    }

    private var summaryRow: some View {
        HStack(spacing: 12) {
            summaryTile(title: "Serving", icon: "fork.knife", detail: RecipeData.servingSummary)
            summaryTile(title: "Rounds", icon: "timer", detail: RecipeData.roundsSummary)
        }
    }

    private func summaryTile(title: String, icon: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: icon)
                .font(.system(size: 14, weight: .heavy, design: .rounded))
                .foregroundStyle(SweaterPalette.cranberry)
            Text(detail)
                .font(.system(size: 13, weight: .medium, design: .rounded))
                .foregroundStyle(SweaterPalette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(stitchedCardBackground)
    }

    private func sectionBadge(title: String, systemImage: String, color: Color) -> some View {
        Label(title, systemImage: systemImage)
            .font(.system(size: 14, weight: .heavy, design: .rounded))
            .foregroundStyle(SweaterPalette.creamText)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Capsule().fill(color))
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
