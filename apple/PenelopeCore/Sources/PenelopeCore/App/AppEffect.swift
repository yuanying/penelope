import Foundation

public enum AppEffect: Equatable, Sendable {
    /// Returns houseLoaded.
    case loadHouse
    case saveHouse(URL?)
    /// Returns houseChecked.
    case checkHouse(URL)
    /// Returns signInFinished.
    case signIn(URL)
    /// Returns houseFetched, then streamMessage events and connectionEnded.
    case connect(URL, generation: Int, after: Int)
    case closeConnection
    /// Returns requestFinished with the same generation and request.
    case houseRequest(URL, generation: Int, HouseRequest)
    /// Returns viewTick unless a subsequent view update cancels it.
    case refreshView(generation: Int)
    case openWebLink(URL)
    /// Returns houseForgotten.
    case forgetHouse(URL)
}
