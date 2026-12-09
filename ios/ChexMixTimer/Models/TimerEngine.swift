import Foundation
import Observation

enum TimerPhase: String, Codable, Equatable {
    case idle
    case running
    case paused
    case ringing
}

enum AlarmSoundMode: String, Codable, CaseIterable, Identifiable {
    case fullSong
    case shortLoop

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .fullSong: "Full song (2:16)"
        case .shortLoop: "29s chorus loop"
        }
    }

    var subtitle: String {
        switch self {
        case .fullSong: "Plays the full Stir It Up track on loop."
        case .shortLoop: "Compact 29-second clip tuned for iOS alarm limits."
        }
    }

    var bundleFilename: String {
        switch self {
        case .fullSong: "stir-it-up.mp3"
        case .shortLoop: "stir-it-up-clip.mp3"
        }
    }

    var resourceName: String {
        switch self {
        case .fullSong: "stir-it-up"
        case .shortLoop: "stir-it-up-clip"
        }
    }
}

/// Pure, deterministic state machine for the 4-round Chex Mix timer.
/// Persists timestamps to UserDefaults so sleeping, backgrounding, or relaunching never drifts.
@Observable
@MainActor
final class TimerEngine {
    static let defaultTotalRounds = 4
    static let standardRoundSeconds: TimeInterval = 15 * 60
    static let testModeRoundSeconds: TimeInterval = 10

    private enum Keys {
        static let phase = "chexmix.phase"
        static let currentRound = "chexmix.currentRound"
        static let endDate = "chexmix.endDate"
        static let pausedRemaining = "chexmix.pausedRemaining"
        static let idleCustomRemaining = "chexmix.idleCustomRemaining"
        static let roundDuration = "chexmix.roundDuration"
        static let testMode = "chexmix.testMode"
        static let alarmSoundMode = "chexmix.alarmSoundMode"
        static let activeAlarmID = "chexmix.activeAlarmID"
        static let alarmSilenced = "chexmix.alarmSilenced"
    }

    let totalRounds: Int
    private let defaults: UserDefaults
    private let nowProvider: () -> Date

    private(set) var phase: TimerPhase = .idle
    private(set) var currentRound: Int = 1
    private(set) var endDate: Date?
    private(set) var pausedRemaining: TimeInterval?
    private(set) var idleCustomRemaining: TimeInterval?
    private(set) var activeRoundDuration: TimeInterval = TimerEngine.standardRoundSeconds
    private(set) var activeAlarmID: UUID?
    private(set) var alarmSilenced: Bool = false

    var testMode: Bool {
        didSet {
            defaults.set(testMode, forKey: Keys.testMode)
            if phase == .idle {
                idleCustomRemaining = nil
                activeRoundDuration = configuredRoundDuration
                persist()
            }
        }
    }

    var alarmSoundMode: AlarmSoundMode {
        didSet {
            defaults.set(alarmSoundMode.rawValue, forKey: Keys.alarmSoundMode)
        }
    }

    /// Reference timestamp bumped by the UI tick timer or lifecycle foreground sync.
    var now: Date

    init(
        totalRounds: Int = TimerEngine.defaultTotalRounds,
        defaults: UserDefaults = .standard,
        nowProvider: @escaping () -> Date = Date.init
    ) {
        self.totalRounds = totalRounds
        self.defaults = defaults
        self.nowProvider = nowProvider
        self.now = nowProvider()

        self.testMode = defaults.bool(forKey: Keys.testMode)
        if let rawSound = defaults.string(forKey: Keys.alarmSoundMode),
           let parsedSound = AlarmSoundMode(rawValue: rawSound)
        {
            self.alarmSoundMode = parsedSound
        } else {
            self.alarmSoundMode = .fullSong
        }

        restore()
        reconcileWithClock()
    }

    var configuredRoundDuration: TimeInterval {
        testMode ? Self.testModeRoundSeconds : Self.standardRoundSeconds
    }

    var dialTotalDuration: TimeInterval {
        phase == .idle ? configuredRoundDuration : max(1, activeRoundDuration)
    }

    var dialSnapStep: TimeInterval {
        dialTotalDuration <= 30 ? 1 : 15
    }

    var remainingSeconds: TimeInterval {
        switch phase {
        case .idle:
            return idleCustomRemaining ?? configuredRoundDuration
        case .running:
            guard let endDate else { return activeRoundDuration }
            return max(0, endDate.timeIntervalSince(now))
        case .paused:
            return max(0, pausedRemaining ?? activeRoundDuration)
        case .ringing:
            return 0
        }
    }

    /// Elapsed fraction in 0...1 for the golden countdown arc around the dial.
    var progress: Double {
        switch phase {
        case .idle, .running, .paused:
            let total = max(1, dialTotalDuration)
            let elapsed = total - remainingSeconds
            return min(1, max(0, elapsed / total))
        case .ringing:
            return 1
        }
    }

    var isFinalRound: Bool {
        currentRound >= totalRounds
    }

    var formattedRemaining: String {
        Self.format(seconds: remainingSeconds)
    }

    static func format(seconds: TimeInterval) -> String {
        let total = max(0, Int(ceil(seconds)))
        let minutes = total / 60
        let secs = total % 60
        return String(format: "%d:%02d", minutes, secs)
    }

    /// Snaps and clamps a user-dragged remaining time cleanly within `[step, total]`.
    func snapAndClampRemaining(_ rawSeconds: TimeInterval) -> TimeInterval {
        let total = dialTotalDuration
        let step = dialSnapStep
        let snapped = (rawSeconds / step).rounded() * step
        return min(total, max(step, snapped))
    }

    // MARK: - Transitions

    @discardableResult
    func startCurrentRound() -> (alarmID: UUID, duration: TimeInterval, round: Int) {
        let current = nowProvider()
        now = current
        let fullDuration = configuredRoundDuration
        let remaining = idleCustomRemaining ?? fullDuration
        let alarmID = UUID()

        phase = .running
        activeRoundDuration = fullDuration
        endDate = current.addingTimeInterval(remaining)
        pausedRemaining = nil
        idleCustomRemaining = nil
        activeAlarmID = alarmID
        alarmSilenced = false
        persist()
        return (alarmID, remaining, currentRound)
    }

    func pause() -> UUID? {
        guard phase == .running else { return nil }
        let current = nowProvider()
        now = current
        let left = max(0, (endDate ?? current).timeIntervalSince(current))
        if left <= 0 {
            enterRinging()
            return nil
        }

        phase = .paused
        pausedRemaining = left
        endDate = nil
        persist()
        return activeAlarmID
    }

    @discardableResult
    func resume() -> (alarmID: UUID, remaining: TimeInterval, round: Int)? {
        guard phase == .paused else { return nil }
        let current = nowProvider()
        now = current
        let left = max(1, pausedRemaining ?? activeRoundDuration)
        let alarmID = activeAlarmID ?? UUID()

        phase = .running
        endDate = current.addingTimeInterval(left)
        pausedRemaining = nil
        activeAlarmID = alarmID
        alarmSilenced = false
        persist()
        return (alarmID, left, currentRound)
    }

    /// Manually sets the remaining time (e.g., dragging the dot around the timer ring).
    /// Returns alarm reschedule details if the timer is currently running.
    @discardableResult
    func setRemainingSeconds(_ rawRemaining: TimeInterval) -> (alarmID: UUID, remaining: TimeInterval, round: Int)? {
        let current = nowProvider()
        now = current
        let clamped = snapAndClampRemaining(rawRemaining)

        switch phase {
        case .idle:
            idleCustomRemaining = clamped >= configuredRoundDuration ? nil : clamped
            persist()
            return nil

        case .running:
            let alarmID = activeAlarmID ?? UUID()
            activeAlarmID = alarmID
            endDate = current.addingTimeInterval(clamped)
            persist()
            return (alarmID, clamped, currentRound)

        case .paused:
            pausedRemaining = clamped
            persist()
            return nil

        case .ringing:
            return nil
        }
    }

    /// Advances after stirring: rounds 1..3 immediately start the next round; round 4 finishes the batch.
    @discardableResult
    func confirmStirAndAdvance() -> (alarmID: UUID, duration: TimeInterval, round: Int)? {
        let current = nowProvider()
        now = current
        alarmSilenced = false
        idleCustomRemaining = nil

        if currentRound < totalRounds {
            currentRound += 1
            return startCurrentRound()
        } else {
            resetBatch()
            return nil
        }
    }

    func silenceAlarm() {
        alarmSilenced = true
        persist()
    }

    func previousRound() {
        guard phase == .idle || phase == .paused else { return }
        currentRound = max(1, currentRound - 1)
        phase = .idle
        endDate = nil
        pausedRemaining = nil
        idleCustomRemaining = nil
        activeAlarmID = nil
        alarmSilenced = false
        activeRoundDuration = configuredRoundDuration
        persist()
    }

    func nextRound() {
        guard phase == .idle || phase == .paused else { return }
        currentRound = min(totalRounds, currentRound + 1)
        phase = .idle
        endDate = nil
        pausedRemaining = nil
        idleCustomRemaining = nil
        activeAlarmID = nil
        alarmSilenced = false
        activeRoundDuration = configuredRoundDuration
        persist()
    }

    func resetBatch() {
        now = nowProvider()
        phase = .idle
        currentRound = 1
        endDate = nil
        pausedRemaining = nil
        idleCustomRemaining = nil
        activeAlarmID = nil
        alarmSilenced = false
        activeRoundDuration = configuredRoundDuration
        persist()
    }

    /// Re-reads the wall clock and transitions `.running` → `.ringing` if the deadline passed.
    /// Returns `true` if this call just transitioned into `.ringing`.
    @discardableResult
    func reconcileWithClock() -> Bool {
        let current = nowProvider()
        now = current
        guard phase == .running, let endDate else { return false }
        if current >= endDate {
            enterRinging()
            return true
        }
        return false
    }

    /// Syncs state when the user paused, resumed, or stopped the timer from the Lock Screen Live Activity.
    func syncExternalAlarmState(isPaused: Bool, isAlerting: Bool, isDismissed: Bool) {
        now = nowProvider()
        if isAlerting, phase != .ringing {
            enterRinging()
        } else if isPaused, phase == .running {
            _ = pause()
        } else if !isPaused, !isAlerting, !isDismissed, phase == .paused {
            _ = resume()
        } else if isDismissed, phase == .ringing {
            alarmSilenced = true
            persist()
        }
    }

    private func enterRinging() {
        phase = .ringing
        endDate = nil
        pausedRemaining = nil
        idleCustomRemaining = nil
        alarmSilenced = false
        persist()
    }

    #if DEBUG
    /// Configures deterministic visual states for CI Simulator screenshots.
    func applyScreenshotPreset(_ preset: String) {
        let current = nowProvider()
        now = current
        testMode = false
        activeRoundDuration = Self.standardRoundSeconds
        activeAlarmID = nil
        alarmSilenced = false
        idleCustomRemaining = nil

        switch preset {
        case "running":
            currentRound = 2
            phase = .running
            // 9:41 remaining (matches the Ugly Sweater design & classic Apple screenshot time)
            endDate = current.addingTimeInterval(9 * 60 + 41)
            pausedRemaining = nil
        case "alarm":
            currentRound = 2
            phase = .ringing
            endDate = nil
            pausedRemaining = nil
        default:
            currentRound = 1
            phase = .idle
            endDate = nil
            pausedRemaining = nil
        }
    }
    #endif

    // MARK: - Persistence

    private func persist() {
        defaults.set(phase.rawValue, forKey: Keys.phase)
        defaults.set(currentRound, forKey: Keys.currentRound)
        defaults.set(endDate?.timeIntervalSince1970, forKey: Keys.endDate)
        defaults.set(pausedRemaining, forKey: Keys.pausedRemaining)
        defaults.set(idleCustomRemaining, forKey: Keys.idleCustomRemaining)
        defaults.set(activeRoundDuration, forKey: Keys.roundDuration)
        defaults.set(activeAlarmID?.uuidString, forKey: Keys.activeAlarmID)
        defaults.set(alarmSilenced, forKey: Keys.alarmSilenced)
    }

    private func restore() {
        if let rawPhase = defaults.string(forKey: Keys.phase),
           let parsedPhase = TimerPhase(rawValue: rawPhase)
        {
            phase = parsedPhase
        }

        let savedRound = defaults.integer(forKey: Keys.currentRound)
        if savedRound >= 1 && savedRound <= totalRounds {
            currentRound = savedRound
        }

        if let endTimestamp = defaults.object(forKey: Keys.endDate) as? Double {
            endDate = Date(timeIntervalSince1970: endTimestamp)
        }

        if let paused = defaults.object(forKey: Keys.pausedRemaining) as? Double {
            pausedRemaining = paused
        }

        if let customIdle = defaults.object(forKey: Keys.idleCustomRemaining) as? Double {
            idleCustomRemaining = customIdle
        }

        let savedDuration = defaults.double(forKey: Keys.roundDuration)
        activeRoundDuration = savedDuration > 0 ? savedDuration : configuredRoundDuration

        if let idString = defaults.string(forKey: Keys.activeAlarmID) {
            activeAlarmID = UUID(uuidString: idString)
        }

        alarmSilenced = defaults.bool(forKey: Keys.alarmSilenced)
    }
}
