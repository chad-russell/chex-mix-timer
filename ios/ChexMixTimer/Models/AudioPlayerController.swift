import AVFoundation
import Foundation
import Observation

/// Plays the bundled Stir It Up song directly inside the app while the alarm screen is visible
/// (or in Simulator, where AlarmKit does not play custom daemon audio).
@Observable
@MainActor
final class AudioPlayerController {
    private var player: AVAudioPlayer?
    private(set) var isPlaying: Bool = false

    func startPlaying(mode: AlarmSoundMode) {
        if isPlaying { return }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            // Continue attempting playback even if audio session activation fails in Simulator.
        }

        guard let url = audioURL(for: mode) else {
            return
        }

        do {
            let audioPlayer = try AVAudioPlayer(contentsOf: url)
            audioPlayer.numberOfLoops = -1
            audioPlayer.volume = 1.0
            audioPlayer.prepareToPlay()
            if audioPlayer.play() {
                player = audioPlayer
                isPlaying = true
            }
        } catch {
            isPlaying = false
        }
    }

    func stop() {
        player?.stop()
        player = nil
        isPlaying = false
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    private func audioURL(for mode: AlarmSoundMode) -> URL? {
        if let primary = Bundle.main.url(forResource: mode.resourceName, withExtension: "mp3") {
            return primary
        }
        return Bundle.main.url(forResource: AlarmSoundMode.fullSong.resourceName, withExtension: "mp3")
    }
}
