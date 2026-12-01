import CoreLocation
import MapKit
import PenelopeCore
import UIKit

@MainActor
final class PhoneLocation: NSObject, @preconcurrency CLLocationManagerDelegate {
    private let monitor = CLLocationManager()
    private let oneShot = CLLocationManager()
    private var sink: EventSink?
    private var monitoring = false
    private var request: MKReverseGeocodingRequest?

    override init() {
        super.init()
        oneShot.desiredAccuracy = kCLLocationAccuracyHundredMeters
        monitor.delegate = self
        oneShot.delegate = self
    }

    func observe(_ sink: EventSink) {
        self.sink = sink
        reportAuthorization()
    }

    func authorize() {
        guard monitor.authorizationStatus == .notDetermined else {
            reportAuthorization()
            return
        }
        monitor.requestAlwaysAuthorization()
    }

    func setMonitoring(_ enabled: Bool) {
        guard monitoring != enabled else { return }
        monitoring = enabled
        if enabled {
            monitor.startMonitoringSignificantLocationChanges()
            monitor.startMonitoringVisits()
        } else {
            monitor.stopMonitoringSignificantLocationChanges()
            monitor.stopMonitoringVisits()
            oneShot.stopUpdatingLocation()
        }
    }

    func measure() {
        guard monitoring else { return }
        oneShot.requestLocation()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager === monitor { reportAuthorization() }
    }

    private func reportAuthorization() {
        let authorization: LocationAuthorization = switch monitor.authorizationStatus {
        case .authorizedAlways: .always
        case .authorizedWhenInUse: .whenInUse
        case .notDetermined: .notDetermined
        default: .denied
        }
        sink?(.locationAuthorization(authorization))
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        let minimum = Date.now.addingTimeInterval(manager === oneShot ? -30 : -24 * 60 * 60)
        if location.timestamp >= minimum {
            measured(location.coordinate, accuracy: location.horizontalAccuracy, at: location.timestamp)
        }
    }

    func locationManager(_ manager: CLLocationManager, didVisit visit: CLVisit) {
        guard visit.departureDate == .distantFuture, visit.arrivalDate >= Date.now.addingTimeInterval(-24 * 60 * 60) else { return }
        measured(visit.coordinate, accuracy: visit.horizontalAccuracy, at: visit.arrivalDate)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {}

    private func measured(_ coordinate: CLLocationCoordinate2D, accuracy: Double, at date: Date) {
        guard monitoring, CLLocationCoordinate2DIsValid(coordinate), accuracy.isFinite, accuracy >= 0,
            date <= Date.now.addingTimeInterval(5 * 60) else { return }
        sink?(.locationMeasured(.init(latitude: coordinate.latitude, longitude: coordinate.longitude,
            accuracyM: accuracy, measuredAt: date)))
    }

    func place(for fix: LocationFix) async -> String? {
        guard !Task.isCancelled,
            let lookup = MKReverseGeocodingRequest(location: CLLocation(latitude: fix.latitude, longitude: fix.longitude))
        else { return nil }
        request = lookup
        defer { if request === lookup { request = nil } }
        lookup.preferredLocale = .current
        guard let item = try? await lookup.mapItems.first, !Task.isCancelled else { return nil }
        let city = item.addressRepresentations?.cityName
        // MapKit's formatted addresses can contain a street number; only the structured district is suitable here.
        let district = fix.accuracyM < 1_000 ? item.placemark.subLocality : nil
        let parts = [city, district == city ? nil : district].compactMap { $0 }.filter { !$0.isEmpty }
        let separator = Locale.current.language.languageCode?.identifier == "ja" ? "" : ", "
        let place = parts.joined(separator: separator).trimmingCharacters(in: .whitespaces)
        guard !place.isEmpty, place.utf16.count <= 128, !place.unicodeScalars.contains(where: {
            switch $0.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: true
            default: false
            }
        }) else { return nil }
        return place
    }

    func cancelResolution() {
        request?.cancel()
        request = nil
    }
}
