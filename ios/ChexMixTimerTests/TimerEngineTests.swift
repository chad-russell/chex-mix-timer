import Foundation
import Testing
@testable import ChexMixTimer

@Suite("TimerEngine")
@MainActor
struct TimerEngineTests {
    private func makeDefaults() -> UserDefaults {
        let suiteName = "io.crussell.chexmixtimer.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        return defaults
    }

    @Test("Starts idle on round 1 with 15:00 remaining")
    func initialState() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { now })

        #expect(engine.phase == .idle)
        #expect(engine.currentRound == 1)
        #expect(engine.totalRounds == 4)
        #expect(engine.formattedRemaining == "15:00")
        #expect(engine.progress == 0)
    }

    @Test("Test mode switches round duration to 10 seconds")
    func testModeDuration() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { now })

        engine.testMode = true
        #expect(engine.configuredRoundDuration == 10)
        #expect(engine.formattedRemaining == "0:10")
    }

    @Test("Running countdown tracks elapsed progress and enters ringing at deadline")
    func runningAndDeadline() {
        var clock = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { clock })

        let scheduled = engine.startCurrentRound()
        #expect(scheduled.round == 1)
        #expect(scheduled.duration == 900)
        #expect(engine.phase == .running)

        // 5 minutes elapsed -> 10:00 left, 1/3 progress
        clock = clock.addingTimeInterval(300)
        let enteredMidway = engine.reconcileWithClock()
        #expect(!enteredMidway)
        #expect(engine.phase == .running)
        #expect(engine.formattedRemaining == "10:00")
        #expect(abs(engine.progress - (1.0 / 3.0)) < 0.001)

        // Past the 15-minute deadline -> rings
        clock = clock.addingTimeInterval(605)
        let enteredEnd = engine.reconcileWithClock()
        #expect(enteredEnd)
        #expect(engine.phase == .ringing)
        #expect(engine.formattedRemaining == "0:00")
        #expect(engine.progress == 1.0)
    }

    @Test("Pause and resume preserve exact remaining seconds")
    func pauseAndResume() {
        var clock = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { clock })

        let started = engine.startCurrentRound()
        clock = clock.addingTimeInterval(319) // 9:41 remaining
        let pausedID = engine.pause()

        #expect(pausedID == started.alarmID)
        #expect(engine.phase == .paused)
        #expect(engine.formattedRemaining == "9:41")

        // Wall clock advances while paused; remaining stays frozen at 9:41
        clock = clock.addingTimeInterval(120)
        engine.reconcileWithClock()
        #expect(engine.phase == .paused)
        #expect(engine.formattedRemaining == "9:41")

        let resumed = engine.resume()
        #expect(resumed != nil)
        #expect(engine.phase == .running)
        #expect(abs((resumed?.remaining ?? 0) - 581) < 0.01)
    }

    @Test("Confirming stir advances rounds 1 -> 2 -> 3 -> 4 and resets after round 4")
    func fullFourRoundBatch() {
        var clock = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { clock })
        engine.testMode = true

        _ = engine.startCurrentRound()

        for expectedRound in 1...3 {
            #expect(engine.currentRound == expectedRound)
            clock = clock.addingTimeInterval(11)
            #expect(engine.reconcileWithClock())
            #expect(engine.phase == .ringing)

            let next = engine.confirmStirAndAdvance()
            #expect(next?.round == expectedRound + 1)
            #expect(engine.phase == .running)
            #expect(engine.currentRound == expectedRound + 1)
        }

        // Round 4 finishes -> confirmStirAndAdvance resets batch to idle Round 1
        clock = clock.addingTimeInterval(11)
        #expect(engine.reconcileWithClock())
        #expect(engine.isFinalRound)

        let afterFinal = engine.confirmStirAndAdvance()
        #expect(afterFinal == nil)
        #expect(engine.phase == .idle)
        #expect(engine.currentRound == 1)
    }

    @Test("Persisted running timer recovers into ringing if deadline passed while app was closed")
    func persistenceAcrossRelaunch() {
        let defaults = makeDefaults()
        var clock = Date(timeIntervalSince1970: 1_700_000_000)

        let firstLaunch = TimerEngine(defaults: defaults, nowProvider: { clock })
        _ = firstLaunch.startCurrentRound()

        // Simulate app terminated and reopened 20 minutes later
        clock = clock.addingTimeInterval(1200)
        let relaunched = TimerEngine(defaults: defaults, nowProvider: { clock })

        #expect(relaunched.phase == .ringing)
        #expect(relaunched.currentRound == 1)
        #expect(!relaunched.alarmSilenced)
    }

    @Test("Dragging ring while idle sets custom start time and schedules that duration")
    func manualAdjustWhileIdle() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { now })

        // Drag to 11:02 -> snaps to 11:00 (15s increments)
        let result = engine.setRemainingSeconds(11 * 60 + 2)
        #expect(result == nil)
        #expect(engine.phase == .idle)
        #expect(engine.formattedRemaining == "11:00")
        #expect(abs(engine.progress - (4.0 / 15.0)) < 0.001)

        // Starting the round schedules the adjusted 11:00 duration, not 15:00
        let started = engine.startCurrentRound()
        #expect(started.duration == 660)
        #expect(engine.phase == .running)
        #expect(engine.formattedRemaining == "11:00")
    }

    @Test("Dragging ring while running reschedules alarm and clamps bounds")
    func manualAdjustWhileRunningAndPaused() {
        var clock = Date(timeIntervalSince1970: 1_700_000_000)
        let engine = TimerEngine(defaults: makeDefaults(), nowProvider: { clock })

        _ = engine.startCurrentRound()

        // Drag down to 5:00 while running -> returns reschedule payload
        let rescheduled = engine.setRemainingSeconds(300)
        #expect(rescheduled != nil)
        #expect(rescheduled?.remaining == 300)
        #expect(engine.formattedRemaining == "5:00")

        // Clamps below minimum to 0:15 (never accidentally triggers 0:00)
        let minRescheduled = engine.setRemainingSeconds(0)
        #expect(minRescheduled?.remaining == 15)
        #expect(engine.formattedRemaining == "0:15")

        // Clamps above maximum to 15:00
        let maxRescheduled = engine.setRemainingSeconds(1200)
        #expect(maxRescheduled?.remaining == 900)
        #expect(engine.formattedRemaining == "15:00")

        // Adjust while paused updates pausedRemaining cleanly
        _ = engine.pause()
        let pausedAdjust = engine.setRemainingSeconds(420)
        #expect(pausedAdjust == nil)
        #expect(engine.formattedRemaining == "7:00")

        clock = clock.addingTimeInterval(30)
        let resumed = engine.resume()
        #expect(resumed?.remaining == 420)
    }
}
