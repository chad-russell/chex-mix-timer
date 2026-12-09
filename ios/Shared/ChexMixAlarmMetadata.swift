import AlarmKit
import Foundation

public nonisolated struct ChexMixAlarmMetadata: AlarmMetadata, Hashable, Codable, Sendable {
    public let round: Int
    public let totalRounds: Int
    public let isTestAlert: Bool

    public init(round: Int, totalRounds: Int = 4, isTestAlert: Bool = false) {
        self.round = round
        self.totalRounds = totalRounds
        self.isTestAlert = isTestAlert
    }

    public var roundLabel: String {
        isTestAlert ? "Test Alert" : "Round \(round) of \(totalRounds)"
    }
}
