import SwiftUI
import WatchKit

@main
struct PaddleERGWatchApp: App {
  @WKApplicationDelegateAdaptor(WatchDelegate.self) private var delegate
  @StateObject private var workout = WatchWorkoutManager.shared

  var body: some Scene {
    WindowGroup {
      ContentView()
        .environmentObject(workout)
    }
  }
}
