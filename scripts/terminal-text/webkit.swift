// The page in the engine the app really uses: a WKWebView whose window sits
// under the wallpaper of a screen with the scale asked for, so nothing shows
// and nothing takes focus. Runs a script in the page, then writes what the
// window server composited, not only what the page believes it drew.
//
//   webkit <url> <scale 1|2> <width> <height> <script.js> <out.json> <out.png> [<scale to move to> <script2.js> <out2.json> <out2.png>]
//
// The second group moves the live window to a screen of another scale and
// repeats: the MacBook-to-monitor move, on real screens. Exit 4 = no screen of
// that scale is attached.
import AppKit
import WebKit

let a = CommandLine.arguments
guard a.count == 8 || a.count == 12 else { fputs("usage: see the header\n", stderr); exit(64) }
struct Step { let scale: CGFloat; let script: String; let json: String; let png: String }
func step(_ scale: String, _ script: String, _ json: String, _ png: String) -> Step {
  Step(scale: CGFloat(Double(scale)!), script: try! String(contentsOfFile: script, encoding: .utf8), json: json, png: png)
}
let steps = [step(a[2], a[5], a[6], a[7])] + (a.count == 12 ? [step(a[8], a[9], a[10], a[11])] : [])
let size = NSSize(width: Double(a[3])!, height: Double(a[4])!)

func origin(_ scale: CGFloat) -> NSPoint {
  guard let screen = NSScreen.screens.first(where: { $0.backingScaleFactor == scale }) else { fputs("no \(scale)x screen\n", stderr); exit(4) }
  return NSPoint(x: screen.frame.minX + 40, y: screen.frame.minY + 40)
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let win = NSWindow(contentRect: NSRect(origin: origin(steps[0].scale), size: size), styleMask: .borderless, backing: .buffered, defer: false)
win.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) - 1)
win.ignoresMouseEvents = true
let config = WKWebViewConfiguration()
// A clean profile every run, and nothing left in ~/Library after it.
config.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: config)
// Under the wallpaper it counts as covered; without this WebKit stops drawing.
view.setValue(false, forKey: "windowOcclusionDetectionEnabled")
win.contentView = view

/** This process's own window as composited (no recording permission needed). */
func capture(_ path: String) {
  typealias Capture = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
  guard let symbol = dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage"),
        let image = unsafeBitCast(symbol, to: Capture.self)(.null, 1 << 3, UInt32(win.windowNumber), (1 << 0) | (1 << 3))?.takeRetainedValue() else { fputs("no window image\n", stderr); exit(3) }
  // Back from the screen's own profile, so a value reads as the page wrote it.
  let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
  ctx.interpolationQuality = .none
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
  try! NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

func run(_ i: Int) {
  view.callAsyncJavaScript(steps[i].script, arguments: [:], in: nil, in: .page) { result in
    guard case .success(let value) = result else { if case .failure(let e) = result { fputs("script: \((e as NSError).userInfo)\n", stderr) }; exit(1) }
    try! ((value as? String) ?? "null").write(toFile: steps[i].json, atomically: true, encoding: .utf8)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
      capture(steps[i].png)
      guard i + 1 < steps.count else { exit(0) }
      win.setFrameOrigin(origin(steps[i + 1].scale))
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { run(i + 1) }
    }
  }
}
class Loaded: NSObject, WKNavigationDelegate {
  func webView(_ v: WKWebView, didFinish n: WKNavigation!) { run(0) }
  func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { fputs("load: \(e)\n", stderr); exit(1) }
}
let loaded = Loaded()
view.navigationDelegate = loaded
win.orderBack(nil)
view.load(URLRequest(url: URL(string: a[1])!))
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { fputs("timeout\n", stderr); exit(2) }
app.run()
