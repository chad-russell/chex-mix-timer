import AlarmKit
import AppIntents
import Foundation

/// Stops an alerting Chex Mix alarm directly from the Lock Screen or banner.
public struct StopChexMixAlarmIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource { "Stop Stir Alarm" }
    public static var description: IntentDescription {
        IntentDescription("Stops the currently ringing Chex Mix alarm.")
    }

    @Parameter(title: "Alarm ID")
    public var alarmID: String

    public init() {
        self.alarmID = ""
    }

    public init(alarmID: UUID) {
        self.alarmID = alarmID.uuidString
    }

    public func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try? AlarmManager.shared.stop(id: uuid)
        }
        return .result()
    }
}

/// Stops the ringing alarm and opens the app straight to the "Stir!" screen.
public struct OpenChexMixStirIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource { "Open Chex Mix Timer" }
    public static var description: IntentDescription {
        IntentDescription("Opens Chex Mix Timer so you can start the next round.")
    }
    public static var openAppWhenRun: Bool { true }

    @Parameter(title: "Alarm ID")
    public var alarmID: String

    public init() {
        self.alarmID = ""
    }

    public init(alarmID: UUID) {
        self.alarmID = alarmID.uuidString
    }

    public func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try? AlarmManager.shared.stop(id: uuid)
        }
        return .result()
    }
}

/// Pauses an active countdown directly from the Lock Screen / Dynamic Island.
public struct PauseChexMixTimerIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource { "Pause Round Timer" }
    public static var description: IntentDescription {
        IntentDescription("Pauses the active Chex Mix round countdown.")
    }

    @Parameter(title: "Alarm ID")
    public var alarmID: String

    public init() {
        self.alarmID = ""
    }

    public init(alarmID: UUID) {
        self.alarmID = alarmID.uuidString
    }

    public func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try? AlarmManager.shared.pause(id: uuid)
        }
        return .result()
    }
}

/// Resumes a paused countdown directly from the Lock Screen / Dynamic Island.
public struct ResumeChexMixTimerIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource { "Resume Round Timer" }
    public static var description: IntentDescription {
        IntentDescription("Resumes the paused Chex Mix round countdown.")
    }

    @Parameter(title: "Alarm ID")
    public var alarmID: String

    public init() {
        self.alarmID = ""
    }

    public init(alarmID: UUID) {
        self.alarmID = alarmID.uuidString
    }

    public func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try? AlarmManager.shared.resume(id: uuid)
        }
        return .result()
    }
}
