import Foundation
import HealthKit
import WatchKit

final class WatchWorkoutManager: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  static let shared = WatchWorkoutManager()

  @Published var bpm: Int?
  @Published var status = "Ready"

  private let healthStore = HKHealthStore()
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?

  override init() {
    super.init()
    requestAccess()
  }

  func requestAccess() {
    guard HKHealthStore.isHealthDataAvailable() else {
      status = "Health data unavailable"
      return
    }
    let types: Set<HKSampleType> = [
      HKQuantityType.quantityType(forIdentifier: .heartRate)!,
      HKObjectType.workoutType(),
    ]
    healthStore.requestAuthorization(toShare: [HKObjectType.workoutType()], read: types) { _, _ in }
  }

  func handle(_ configuration: HKWorkoutConfiguration) {
    start(configuration)
  }

  func start(_ configuration: HKWorkoutConfiguration = defaultConfiguration()) {
    guard session == nil else { return }
    do {
      let session = try HKWorkoutSession(healthStore: healthStore, configuration: configuration)
      let builder = session.associatedWorkoutBuilder()
      builder.dataSource = HKLiveWorkoutDataSource(healthStore: healthStore, workoutConfiguration: configuration)
      session.delegate = self
      builder.delegate = self
      self.session = session
      self.builder = builder
      session.startActivity(with: Date())
      builder.beginCollection(withStart: Date()) { _, _ in }
      if #available(watchOS 10.0, *) {
        session.startMirroringToCompanionDevice { _, _ in }
      }
      DispatchQueue.main.async { self.status = "Workout running" }
    } catch {
      DispatchQueue.main.async { self.status = "Could not start workout" }
    }
  }

  func pause() {
    session?.pause()
  }

  func resume() {
    session?.resume()
  }

  func end() {
    session?.end()
  }

  func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didChangeTo toState: HKWorkoutSessionState,
    from fromState: HKWorkoutSessionState,
    date: Date
  ) {
    if toState == .ended {
      builder?.endCollection(withEnd: date) { _, _ in
        self.builder?.finishWorkout { _, _ in }
      }
      DispatchQueue.main.async {
        self.session = nil
        self.builder = nil
        self.status = "Ready"
      }
    }
    send(["state": stateName(toState)])
  }

  func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    DispatchQueue.main.async { self.status = "Workout failed" }
  }

  func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didReceiveDataFromRemoteWorkoutSession data: [Data]
  ) {
    for packet in data {
      guard
        let json = try? JSONSerialization.jsonObject(with: packet) as? [String: Any],
        let command = json["command"] as? String
      else { continue }
      switch command {
      case "pause": pause()
      case "resume": resume()
      case "end": end()
      default: break
      }
    }
  }

  func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

  func workoutBuilder(
    _ workoutBuilder: HKLiveWorkoutBuilder,
    didCollectDataOf collectedTypes: Set<HKSampleType>
  ) {
    guard
      let heartRate = HKQuantityType.quantityType(forIdentifier: .heartRate),
      collectedTypes.contains(heartRate),
      let stats = workoutBuilder.statistics(for: heartRate),
      let quantity = stats.mostRecentQuantity()
    else { return }
    let value = Int(quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute())).rounded())
    DispatchQueue.main.async { self.bpm = value }
    send(["bpm": value])
  }

  private func send(_ payload: [String: Any]) {
    guard let session, let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
    session.sendToRemoteWorkoutSession(data: data) { _, _ in }
  }

  private func stateName(_ state: HKWorkoutSessionState) -> String {
    switch state {
    case .running: return "running"
    case .paused: return "paused"
    case .ended: return "ended"
    default: return "other"
    }
  }

  static func defaultConfiguration() -> HKWorkoutConfiguration {
    let configuration = HKWorkoutConfiguration()
    configuration.activityType = .paddleSports
    configuration.locationType = .indoor
    return configuration
  }
}

final class WatchDelegate: NSObject, WKApplicationDelegate {
  func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
    WatchWorkoutManager.shared.handle(workoutConfiguration)
  }
}
