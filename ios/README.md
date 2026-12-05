# Chex Mix Timer — Native iOS App (SwiftUI + AlarmKit)

100% client-side native iOS 26 app for the holiday Chex Mix timer. Uses Apple's **AlarmKit** framework so the *"Stir It Up"* song plays at the end of every 15-minute round — even when the phone is locked, in another app, swiped away, offline, or on Silent / Focus mode — with **no server component**.

## What's Inside

- **`ChexMixTimer`** (iOS 26+ SwiftUI app):
  - **Ugly Sweater knit UI**: diamond-knit cream & pine backgrounds, Fair Isle borders, cranberry red timer dial with golden progress arc, 4 holiday round bells, and the dark pine full-screen **"Stir!"** alarm screen.
  - **AlarmKit scheduling**: schedules each round directly with iOS's system alarm daemon (`stir-it-up.mp3` full song or `stir-it-up-clip.mp3` 29-second loop, selectable in Settings).
  - **Recipe & Settings sheets**: interactive ingredient checklist, numbered recipe steps, 10-second Test Mode, song preview, and 5-second Test Alarm.
- **`ChexMixTimerWidget`** (WidgetKit + ActivityKit Live Activity):
  - Lock Screen & Dynamic Island countdown banner with interactive Pause, Resume, and Stop App Intents.
- **`ChexMixTimerTests`**:
  - Swift Testing suite covering all 4 rounds, pause/resume, Test Mode, deadline recovery, and persistence across app termination.

## Running on Your MacBook (Xcode 26)

1. Install [XcodeGen](https://github.com/yonaskolb/XcodeGen) once (if not installed):
   ```sh
   brew install xcodegen
   ```
2. Generate the `.xcodeproj` and open it:
   ```sh
   cd ios
   xcodegen generate
   open ChexMixTimer.xcodeproj
   ```
3. **In Xcode Simulator:**
   - Select any iPhone running iOS 26+ and press **⌘R**.
   - Open **Settings → Test Mode** to run 10-second rounds and test the full Ugly Sweater flow and in-app song playback immediately.
   - *(Note: Simulator does not play AlarmKit's background lock-screen daemon audio — verify real lock-screen / silent-mode alarms on a physical iPhone running iOS 26+.)*

## Testing on Your Real iPhone & Submitting to the App Store

1. **Enroll in the Apple Developer Program** ($99/yr) at [developer.apple.com/programs](https://developer.apple.com/programs/).
2. **Set your Signing Team in Xcode:**
   - Select the `ChexMixTimer` project → **Signing & Capabilities** for both `ChexMixTimer` and `ChexMixTimerWidget` → choose your Apple Developer Team.
   - If `io.crussell.chexmixtimer` is already taken or you want a different bundle ID, update `bundleIdPrefix` / `PRODUCT_BUNDLE_IDENTIFIER` in `ios/project.yml` and re-run `xcodegen generate`.
3. **Test real AlarmKit behavior on your iPhone (iOS 26+):**
   - Plug in your iPhone, choose it as the run destination, press **⌘R**.
   - Tap **Turn on** on the Alerts pill (grants AlarmKit permission).
   - Flip Silent Mode on, tap **Test alert** (or start Round 1 in Test Mode), lock your phone, and verify the song plays through Silent Mode.
   - If your iOS 26 version truncates the 2:16 full song in AlarmKit, switch **Settings → Alarm Song** to **29s chorus loop** (which AlarmKit loops cleanly until Stop is tapped).
4. **Create the App Store Connect listing:**
   - Go to [appstoreconnect.apple.com](https://appstoreconnect.apple.com) → **My Apps → + New App**.
   - Platform: **iOS**, Name: **Chex Mix Timer**, Bundle ID: `io.crussell.chexmixtimer`.
   - *(Note: "Chex Mix" is a General Mills trademark; if App Review flags Guideline 5.2.1 on the App Store name, you can adjust the public App Store title without changing the codebase.)*
   - In Xcode: **Product → Archive → Distribute App → App Store Connect**.
   - Add screenshots from the iPhone Simulator (Idle, Running, Stir! Alarm, Recipe), set Privacy = "Data Not Collected" (the app is 100% offline/client-side), and submit for review!
