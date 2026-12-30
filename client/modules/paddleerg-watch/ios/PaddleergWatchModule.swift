import ExpoModulesCore
import HealthKit
import UIKit

public class PaddleergWatchModule: Module {
  private let healthStore = HKHealthStore()
  /// `HKWorkoutSession` is iOS 17+. Stored as `NSObject` so this module can compile for iOS 16.4.
  private var mirroredSessionBridge: NSObject?

  public func definition() -> ModuleDefinition {
    Name("PaddleergWatch")

    Events("onHeartRate", "onSessionState")

    OnCreate {
      self.installMirroringHandler()
    }

    Function("isLiveHeartRateSupported") { () -> Bool in
      self.liveWatchSessionSupported()
    }

    AsyncFunction("startWatchApp") { () -> Bool in
      try await self.startWatchAppIfSupported()
    }

    AsyncFunction("sendCommand") { (command: String) in
      try await self.sendMirroredCommand(command)
    }
  }

  /// Live Watch mirroring (`HKWorkoutSession` on iPhone) requires iOS 17.
  private func liveWatchSessionSupported() -> Bool {
    guard #available(iOS 17.0, *) else { return false }
    return UIDevice.current.userInterfaceIdiom == .phone && HKHealthStore.isHealthDataAvailable()
  }

  private func startWatchAppIfSupported() async throws -> Bool {
    guard #available(iOS 17.0, *) else {
      throw WatchLiveHeartRateUnavailableException()
    }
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

  private func sendMirroredCommand(_ command: String) async throws {
    guard #available(iOS 17.0, *) else {
      throw WatchLiveHeartRateUnavailableException()
    }
    guard let bridge = mirroredSessionBridge as? MirroredWatchSessionBridge else { return }
    try await bridge.send(command: command)
  }

  private func installMirroringHandler() {
    guard liveWatchSessionSupported() else { return }
    guard #available(iOS 17.0, *) else { return }
    healthStore.workoutSessionMirroringStartHandler = { [weak self] session in
      guard let self else { return }
      self.attachMirroredSession(session)
    }
  }

  @available(iOS 17.0, *)
  private func attachMirroredSession(_ session: HKWorkoutSession) {
    let bridge = MirroredWatchSessionBridge(
      emit: { [weak self] event, payload in
        self?.sendEvent(event, payload)
      },
      onFinished: { [weak self] in
        self?.mirroredSessionBridge = nil
      }
    )
    bridge.attach(session)
    mirroredSessionBridge = bridge
    sendEvent("onSessionState", ["state": "running"])
  }
}

/// Thrown when a Watch session is requested on iOS older than 17.
private final class WatchLiveHeartRateUnavailableException: Exception {
  override var reason: String {
    "Live Watch heart rate requires iOS 17 or later"
  }
}

/// HealthKit requires `HKWorkoutSessionDelegate` to inherit `NSObject`.
/// Expo `Module` / `BaseModule` is not an `NSObject`, so the module cannot conform directly.
@available(iOS 17.0, *)
private final class MirroredWatchSessionBridge: NSObject, HKWorkoutSessionDelegate {
  private let emit: (String, [String: Any]) -> Void
  private let onFinished: () -> Void
  private var session: HKWorkoutSession?

  init(
    emit: @escaping (String, [String: Any]) -> Void,
    onFinished: @escaping () -> Void
  ) {
    self.emit = emit
    self.onFinished = onFinished
    super.init()
  }

  func attach(_ session: HKWorkoutSession) {
    self.session?.delegate = nil
    self.session = session
    session.delegate = self
  }

  func send(command: String) async throws {
    guard let session else { return }
    let payload = try JSONSerialization.data(withJSONObject: ["command": command])
    try await session.sendToRemoteWorkoutSession(data: payload)
  }

  func workoutSession(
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
    emit("onSessionState", ["state": state])
    if toState == .ended {
      session = nil
      onFinished()
    }
  }

  func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    emit("onSessionState", ["state": "failed"])
    session = nil
    onFinished()
  }

  func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didReceiveDataFromRemoteWorkoutSession data: [Data]
  ) {
    for packet in data {
      guard
        let json = try? JSONSerialization.jsonObject(with: packet) as? [String: Any]
      else { continue }
      if let bpm = json["bpm"] as? Int, bpm > 0 {
        emit("onHeartRate", ["bpm": bpm])
      } else if let bpm = json["bpm"] as? Double, bpm > 0 {
        emit("onHeartRate", ["bpm": Int(bpm.rounded())])
      }
      if let state = json["state"] as? String {
        emit("onSessionState", ["state": state])
      }
    }
  }
}
