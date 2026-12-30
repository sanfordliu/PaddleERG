import ExpoModulesCore
import HealthKit
import UIKit

public class PaddleergWatchModule: Module {
  private let healthStore = HKHealthStore()
  private var mirroredSession: HKWorkoutSession?

  public func definition() -> ModuleDefinition {
    Name("PaddleergWatch")

    Events("onHeartRate", "onSessionState")

    OnCreate {
      self.installMirroringHandler()
    }

    Function("isLiveHeartRateSupported") { () -> Bool in
      UIDevice.current.userInterfaceIdiom == .phone && HKHealthStore.isHealthDataAvailable()
    }

    AsyncFunction("startWatchApp") { () -> Bool in
      guard UIDevice.current.userInterfaceIdiom == .phone else { return false }
      guard HKHealthStore.isHealthDataAvailable() else { return false }
      let configuration = HKWorkoutConfiguration()
      configuration.activityType = .paddleSports
      configuration.locationType = .indoor
      return try await withCheckedThrowingContinuation { continuation in
        self.healthStore.startWatchApp(with: configuration) { success, error in
          if let error {
            continuation.resume(throwing: error)
          } else {
            continuation.resume(returning: success)
          }
        }
      }
    }

    AsyncFunction("sendCommand") { (command: String) in
      guard let session = self.mirroredSession else { return }
      let payload = try JSONSerialization.data(withJSONObject: ["command": command])
      try await session.sendToRemoteWorkoutSession(data: payload)
    }
  }

  private func installMirroringHandler() {
    guard HKHealthStore.isHealthDataAvailable() else { return }
    guard #available(iOS 17.0, *) else { return }
    healthStore.workoutSessionMirroringStartHandler = { [weak self] session in
      guard let self else { return }
      self.mirroredSession = session
      session.delegate = self
      self.sendEvent("onSessionState", ["state": "running"])
    }
  }
}

extension PaddleergWatchModule: HKWorkoutSessionDelegate {
  public func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didChangeTo toState: HKWorkoutSessionState,
    from fromState: HKWorkoutSessionState,
    date: Date
  ) {
    let state: String
    switch toState {
    case .running: state = "running"
    case .paused: state = "paused"
    case .ended: state = "ended"
    default: state = "other"
    }
    sendEvent("onSessionState", ["state": state])
    if toState == .ended {
      mirroredSession = nil
    }
  }

  public func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    sendEvent("onSessionState", ["state": "failed"])
    mirroredSession = nil
  }

  public func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didReceiveDataFromRemoteWorkoutSession data: [Data]
  ) {
    for packet in data {
      guard
        let json = try? JSONSerialization.jsonObject(with: packet) as? [String: Any]
      else { continue }
      if let bpm = json["bpm"] as? Int, bpm > 0 {
        sendEvent("onHeartRate", ["bpm": bpm])
      } else if let bpm = json["bpm"] as? Double, bpm > 0 {
        sendEvent("onHeartRate", ["bpm": Int(bpm.rounded())])
      }
      if let state = json["state"] as? String {
        sendEvent("onSessionState", ["state": state])
      }
    }
  }
}
