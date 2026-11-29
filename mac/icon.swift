// 앱 아이콘(1024px PNG)을 그린다. 사용: swift icon.swift out.png
import AppKit

let S: CGFloat = 1024
let img = NSImage(size: NSSize(width: S, height: S))
img.lockFocus()

// macOS 아이콘 규격: 1024 안에 824 크기 둥근 사각형, 아래로 살짝 그림자
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let shadow = NSShadow()
shadow.shadowColor = NSColor.black.withAlphaComponent(0.25)
shadow.shadowOffset = NSSize(width: 0, height: -12)
shadow.shadowBlurRadius = 28
NSGraphicsContext.current?.saveGraphicsState()
shadow.set()
let squircle = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
NSGradient(starting: NSColor(red: 0.89, green: 0.50, blue: 0.34, alpha: 1),
           ending: NSColor(red: 0.69, green: 0.30, blue: 0.17, alpha: 1))!
    .draw(in: squircle, angle: -90)
NSGraphicsContext.current?.restoreGraphicsState()

// 말풍선
let bubble = NSBezierPath(roundedRect: NSRect(x: 230, y: 330, width: 564, height: 400), xRadius: 90, yRadius: 90)
bubble.move(to: NSPoint(x: 330, y: 350))
bubble.line(to: NSPoint(x: 290, y: 240))
bubble.line(to: NSPoint(x: 430, y: 340))
bubble.close()
NSColor(white: 1, alpha: 0.96).setFill()
bubble.fill()

// 말풍선 안의 터미널 표시 >_
let ink = NSColor(red: 0.69, green: 0.30, blue: 0.17, alpha: 1)
let chevron = NSBezierPath()
chevron.lineWidth = 46
chevron.lineCapStyle = .round
chevron.lineJoinStyle = .round
chevron.move(to: NSPoint(x: 360, y: 615))
chevron.line(to: NSPoint(x: 460, y: 530))
chevron.line(to: NSPoint(x: 360, y: 445))
ink.setStroke()
chevron.stroke()
let under = NSBezierPath()
under.lineWidth = 46
under.lineCapStyle = .round
under.move(to: NSPoint(x: 530, y: 445))
under.line(to: NSPoint(x: 660, y: 445))
under.stroke()

img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
