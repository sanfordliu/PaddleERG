import SwiftUI

struct ContentView: View {
  @EnvironmentObject private var workout: WatchWorkoutManager

  var body: some View {
    VStack(spacing: 8) {
      Text("paddleerg")
        .font(.headline)
      Text(workout.bpm.map { "\($0) bpm" } ?? "Waiting for heart rate")
        .font(.title2)
      Text(workout.status)
        .font(.caption)
        .foregroundStyle(.secondary)
    }
    .padding()
  }
}
