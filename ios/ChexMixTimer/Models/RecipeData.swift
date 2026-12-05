import Foundation

struct RecipeIngredient: Identifiable, Hashable {
    let id: Int
    let text: String
}

struct RecipeStep: Identifiable, Hashable {
    let id: Int
    let text: String
}

enum RecipeData {
    static let title = "Traditional Chex Party Mix"
    static let servingSummary = "Makes about 12 servings."
    static let roundsSummary = "4 rounds × 15 minutes (1 hour total at 250°F)."

    static let ingredients: [RecipeIngredient] = [
        RecipeIngredient(id: 1, text: "1/2 cup margarine"),
        RecipeIngredient(id: 2, text: "1 1/4 teaspoons seasoned salt"),
        RecipeIngredient(id: 3, text: "4 1/2 teaspoons Worcestershire sauce"),
        RecipeIngredient(id: 4, text: "8 cups Chex cereal (Corn, Wheat, Rice)"),
        RecipeIngredient(id: 5, text: "1 cup pretzels"),
        RecipeIngredient(id: 6, text: "1 cup salted peanuts"),
    ]

    static let directions: [RecipeStep] = [
        RecipeStep(id: 1, text: "Preheat oven to 250°F. Melt margarine in a shallow roasting pan."),
        RecipeStep(id: 2, text: "Stir in seasoned salt and Worcestershire sauce."),
        RecipeStep(id: 3, text: "Add Chex, pretzels, and peanuts; mix until all pieces are coated."),
        RecipeStep(id: 4, text: "Heat in oven 1 hour, stirring every 15 minutes."),
        RecipeStep(id: 5, text: "Spread on paper towels to cool. Store in freezer."),
    ]
}
