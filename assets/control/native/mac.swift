import Cocoa
import ApplicationServices

enum ControlError: Error { case failure(String) }
func fail(_ message: String) -> ControlError { .failure(message) }

func perform(_ input: String) throws -> [String:Any] {
    guard let args = try? JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String:Any], let action = args["action"] as? String else { throw fail("Invalid action") }
    if action == "status" { return ["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess(), "pid": Int(getpid()), "executablePath": Bundle.main.executablePath ?? "", "bundlePath": Bundle.main.bundlePath, "bundleId": Bundle.main.bundleIdentifier ?? ""] }
let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated }
if action == "apps" { return ["apps": apps.map { ["pid": Int($0.processIdentifier), "name": $0.localizedName ?? "App", "bundleId": $0.bundleIdentifier ?? ""] as [String:Any] }] }
guard AXIsProcessTrusted() else { throw fail("Accessibility permission required. Enable C0dex in System Settings > Privacy & Security > Accessibility.") }
guard let pid = args["pid"] as? Int, let target = apps.first(where: { Int($0.processIdentifier) == pid }) else { throw fail("Application is no longer running") }
if action == "inspect" {
    let root = AXUIElementCreateApplication(pid_t(pid)); AXUIElementSetMessagingTimeout(root, 0.15); let deadline = Date().addingTimeInterval(2); var rows: [[String:Any]] = []; var count = 0
    func attr(_ item: AXUIElement, _ key: String) -> CFTypeRef? { var value: CFTypeRef?; _ = AXUIElementCopyAttributeValue(item, key as CFString, &value); return value }
    func visit(_ item: AXUIElement, _ depth: Int) {
        if Date() > deadline || depth > 8 || count >= 400 { return }; count += 1
        var row: [String:Any] = ["depth": depth]
        for key in [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] {
            if let value = attr(item, key), let text = value as? String { row[key] = String(text.prefix(500)) }
        }
        rows.append(row)
        if let children = attr(item, kAXChildrenAttribute) as? [AXUIElement] { for child in children { visit(child, depth+1) } }
    }
    visit(root, 0); return ["name": target.localizedName ?? "App", "elements": rows]
}
target.activate(options: []); Thread.sleep(forTimeInterval: 0.15)
guard NSWorkspace.shared.frontmostApplication?.processIdentifier == target.processIdentifier else { throw fail("Target app could not become foreground") }
let source = CGEventSource(stateID: .hidSystemState)
func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
    for down in [true,false] { let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down); event?.flags = flags; event?.post(tap: .cghidEventTap) }
}
switch action {
case "activate": break
case "click":
    guard let x = args["x"] as? Double, let y = args["y"] as? Double else { throw fail("Coordinates required") }
    let p = CGPoint(x:x,y:y)
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
    guard let top = windows.first(where: { entry in
        guard (entry[kCGWindowLayer as String] as? Int) == 0, let bounds = entry[kCGWindowBounds as String] as? [String:Any], let rect = CGRect(dictionaryRepresentation:bounds as CFDictionary) else { return false }
        return rect.contains(p)
    }), (top[kCGWindowOwnerPID as String] as? Int) == pid else { throw fail("Click is outside the approved application's visible window") }
    for kind in [CGEventType.leftMouseDown, .leftMouseUp] { CGEvent(mouseEventSource: source, mouseType: kind, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap) }
case "type":
    guard let text = args["text"] as? String else { throw fail("Text required") }
    let chars = Array(text.utf16)
    for start in stride(from:0,to:chars.count,by:20) {
        let chunk = Array(chars[start..<min(start+20,chars.count)])
        for down in [true,false] { let event = CGEvent(keyboardEventSource:source,virtualKey:0,keyDown:down); chunk.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength:chunk.count,unicodeString:$0.baseAddress!) }; event?.post(tap:.cghidEventTap) }
    }
case "key":
    let keys: [String:CGKeyCode] = ["Enter":36,"Tab":48,"Escape":53,"Backspace":51,"ArrowDown":125,"ArrowUp":126,"ArrowLeft":123,"ArrowRight":124,"Copy":8,"Paste":9,"SelectAll":0]
    guard let name = args["key"] as? String, let code = keys[name] else { throw fail("Unsupported key") }
    key(code, ["Copy","Paste","SelectAll"].contains(name) ? .maskCommand : [])
case "scroll":
    guard let delta = args["deltaY"] as? Int else { throw fail("Scroll amount required") }
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
    guard let window = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? Int) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }), let bounds = window[kCGWindowBounds as String] as? [String:Any], let rect = CGRect(dictionaryRepresentation:bounds as CFDictionary) else { throw fail("No visible application window") }
    CGEvent(mouseEventSource:source,mouseType:.mouseMoved,mouseCursorPosition:CGPoint(x:rect.midX,y:rect.midY),mouseButton:.left)?.post(tap:.cghidEventTap)
    CGEvent(scrollWheelEvent2Source:source,units:.pixel,wheelCount:1,wheel1:Int32(-delta),wheel2:0,wheel3:0)?.post(tap:.cghidEventTap)
default: throw fail("Unsupported action")
}
return ["completed":true]

}

@_cdecl("c0dex_control")
public func c0dexControl(_ input: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    return autoreleasepool {
        let result: [String:Any]
        do { result = try perform(String(cString: input)) }
        catch ControlError.failure(let message) { result = ["error": message] }
        catch { result = ["error": error.localizedDescription] }
        guard let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), let json = String(data:data,encoding:.utf8) else { return strdup("{\"error\":\"Invalid result\"}") }
        return strdup(json)
    }
}
