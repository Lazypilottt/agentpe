import SwiftUI

/// The colours of the web dashboard. Sand marks a simulator, so nobody mistakes this for a real app.
extension Color {
  static let sand = Color(light: 0xF0DFB4, dark: 0x4A3D1C)
  static let page = Color(light: 0xF4F5F6, dark: 0x121314)
  static let accentInk = Color(light: 0x1B64BE, dark: 0x6AABF1)
  /// Behind white words, so it stays dark in both modes.
  static let accentFill = Color(light: 0x1B64BE, dark: 0x1B64BE)
  static let meter = Color(light: 0x257DE0, dark: 0x338CED)
  static let good = Color(light: 0x0AAC23, dark: 0x0AAC23)
  static let waiting = Color(light: 0xFBB315, dark: 0xFBB315)
  static let returned = Color(light: 0xF18A59, dark: 0xF18A59)
  static let bad = Color(light: 0xDC3C3D, dark: 0xDC3C3D)
  static let badInk = Color(light: 0xB3261E, dark: 0xFF9A93)

  private init(light: Int, dark: Int) {
    self.init(
      uiColor: UIColor { traits in
        let rgb = traits.userInterfaceStyle == .dark ? dark : light
        return UIColor(
          red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255,
          blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
      })
  }
}
