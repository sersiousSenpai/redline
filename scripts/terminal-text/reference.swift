// The macOS side of the terminal text comparison: the fixture's plain lines
// drawn through CoreText the way a native terminal draws them — one glyph per
// cell, each cell on a whole pixel — into a PNG.
//
//   reference <lines.txt> <out.png> <font file | -> <PostScript name | system> <size> <scale> <cell px> <row px> <fg> <bg> <smooth 0|1>
//
// `smooth` is CoreGraphics' font smoothing. Since macOS 10.14 it no longer
// means coloured subpixels: it thickens the stems, and AppKit text has it on.
import AppKit
import CoreText

let a = CommandLine.arguments
guard a.count == 12 else { fputs("usage: see the header\n", stderr); exit(64) }
let lines = try! String(contentsOfFile: a[1], encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
if a[3] != "-" { CTFontManagerRegisterFontsForURL(URL(fileURLWithPath: a[3]) as CFURL, .process, nil) }
let size = CGFloat(Double(a[5])!), scale = CGFloat(Double(a[6])!)
let cell = Int(a[7])!, row = Int(a[8])!
func color(_ hex: String) -> CGColor {
  let n = Int(hex.replacingOccurrences(of: "#", with: ""), radix: 16)!
  return CGColor(srgbRed: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
}
let font: CTFont = a[4] == "system"
  ? NSFont.monospacedSystemFont(ofSize: size * scale, weight: .regular) as CTFont
  : CTFontCreateWithName(a[4] as CFString, size * scale, nil)
if a[4] != "system", (CTFontCopyPostScriptName(font) as String) != a[4] { fputs("font \(a[4]) did not resolve\n", stderr); exit(1) }

let columns = lines.map(\.count).max() ?? 1
let width = columns * cell, height = lines.count * row
let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
ctx.setFillColor(color(a[10]))
ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
ctx.setFillColor(color(a[9]))
ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)
ctx.setAllowsFontSmoothing(true)
ctx.setShouldSmoothFonts(a[11] == "1")
ctx.setAllowsFontSubpixelPositioning(true)
ctx.setShouldSubpixelPositionFonts(false)
let descent = CTFontGetDescent(font), ascent = CTFontGetAscent(font)
for (y, line) in lines.enumerated() {
  // The glyph box centred in the row, its baseline on a whole pixel.
  let base = CGFloat(height - (y + 1) * row) + ((CGFloat(row) - (ascent + descent)) / 2 + descent).rounded()
  for (x, ch) in line.utf16.enumerated() {
    var unit = ch, glyph: CGGlyph = 0
    guard CTFontGetGlyphsForCharacters(font, &unit, &glyph, 1), glyph != 0 else { continue }
    var at = CGPoint(x: CGFloat(x * cell), y: base)
    CTFontDrawGlyphs(font, &glyph, &at, 1, ctx)
  }
}
try! NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
