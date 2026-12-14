import AppKit
import ScreenCaptureKit
import CoreMedia
import CoreImage

func die(_ line: String) -> Never {
    FileHandle.standardError.write(Data((line+"\n").utf8)); exit(2)
}
func log(_ line:String){print(line);fflush(stdout)}

final class Writer: NSObject, SCStreamOutput, SCStreamDelegate {
    let dest:URL
    let still:Bool
    let pid:pid_t
    let context = CIContext(options:[.cacheIntermediates:false])
    var id:CGWindowID=0; var rect=CGRect.zero;var count=0
    var start=0.0
    var last = -1.0
    init(dest:URL, still:Bool,pid:pid_t){self.dest=dest;self.still=still;self.pid=pid}
    func stream(_ stream: SCStream, didStopWithError error: any Error) {die(error.localizedDescription)}
    func stream(_ stream:SCStream,didOutputSampleBuffer sample:CMSampleBuffer,of type:SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments=CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let code=attachments.first?[.status] as? Int, code == SCFrameStatus.complete.rawValue,
              let frame=sample.imageBuffer else { return }
        let ts=sample.presentationTimeStamp.seconds
        if start==0 {start=ts}
        if ts-last < 0.025 {return}
        last=ts
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {die("Demo lost focus")}
        let elapsed=Int(((ts-start)*1000).rounded())
        guard let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow,.excludeDesktopElements],id) as? [[String:Any]] else { die("No window list") }
        for obj in above {
            guard let frame = obj[kCGWindowBounds as String] as? [String:Double],let x=frame["X"],let y=frame["Y"],let w=frame["Width"],let h=frame["Height"] else {continue}
            if (obj[kCGWindowLayer as String] as? Int) == 20, let owner=obj[kCGWindowOwnerPID as String] as? pid_t, NSRunningApplication(processIdentifier:owner)?.bundleIdentifier == "com.apple.dock", h==1080 && w==1920 {continue}
            if let owner=obj[kCGWindowOwnerPID as String] as? pid_t, NSRunningApplication(processIdentifier:owner)?.bundleIdentifier == "com.apple.notificationcenterui" {continue}
            if CGRect(x:x,y:y,width:w,height:h).intersects(rect), (obj[kCGWindowAlpha as String] as? Double ?? 1) > 0, (obj[kCGWindowLayer as String] as? Int ?? 0) < 1000 {log("above \(obj[kCGWindowOwnerName as String] ?? "?") layer \(obj[kCGWindowLayer as String] ?? "?")");die("Occluded by another window, abort: \(w),\(h)")}
        }
        let path=still ? dest:dest.appendingPathComponent(String(format:"%05d.png",elapsed))
        do {
            try context.writePNGRepresentation(of:CIImage(cvImageBuffer:frame), to:path,format:.RGBA8,colorSpace:CGColorSpace(name: CGColorSpace.sRGB)!)
        } catch {die(error.localizedDescription)}
        if count==0 {log("READY")}
        count+=1
        if still {exit(0)}
        if elapsed>13000 {die("Recording exceeded limit")}
    }
}
@main struct Capture {
    static func main() async throws {
        let args=CommandLine.arguments
        guard args.count==6,let pid=Int32(args[1]), let width=Int(args[2]),let height=Int(args[3]) else {die("pid width height dest still|motion")}
        guard CGPreflightScreenCaptureAccess() else {die("macOS screen capture permission missing")}
        let share=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        let ours=share.windows.filter{$0.owningApplication?.processID==pid && $0.windowLayer==0 && $0.isOnScreen}
        guard let main=ours.first(where:{Int($0.frame.width)==width && Int($0.frame.height)==height}),
              let back=ours.first(where:{$0.frame.width==CGFloat(width+56) && $0.frame.height==CGFloat(height+56) && $0.frame.contains(main.frame)}),
              let display=share.displays.first(where:{$0.frame.contains(back.frame)})
        else {die("No exact demo pair. Candidate frames: \(ours.map{$0.frame})")}

        guard let order = CGWindowListCopyWindowInfo([.optionOnScreenBelowWindow,.excludeDesktopElements], main.windowID) as? [[String:Any]],
              order.first(where: { ($0[kCGWindowLayer as String] as? Int) == 0 })?[kCGWindowNumber as String] as? CGWindowID == back.windowID
              else {die("Need isolated stage beneath window")}
        let omit=share.applications.filter{$0.bundleIdentifier=="com.apple.notificationcenterui"}
        let filter=SCContentFilter(display:display,excludingApplications:omit,exceptingWindows:[])
        filter.includeMenuBar=false
        let config=SCStreamConfiguration()
        config.showsCursor=false
        config.width=width;config.height=height
        config.colorSpaceName=CGColorSpace.sRGB
        config.pixelFormat=kCVPixelFormatType_32BGRA
        config.sourceRect=main.frame.offsetBy(dx:-display.frame.minX,dy:-display.frame.minY)
        config.minimumFrameInterval=CMTime(value:1,timescale:60)
        config.capturesAudio=false
        config.queueDepth=6
        let queue=DispatchQueue(label:"muster.preview.capture",qos:.userInitiated)
        let output=Writer(dest:URL(fileURLWithPath:args[4]),still:args[5]=="still",pid:pid)
        output.id=main.windowID;output.rect=main.frame;let stream=SCStream(filter:filter,configuration:config,delegate:output)
        try stream.addStreamOutput(output,type:.screen,sampleHandlerQueue:queue)
        try await stream.startCapture()
        try await Task.sleep(nanoseconds: output.still ? 4_000_000_000:UInt64(Int(args[5])!)*1_000_000)
        try await stream.stopCapture()
        queue.sync {log("DONE \(output.count)");if output.count==0 {die("No complete frames")}}
    }
}
