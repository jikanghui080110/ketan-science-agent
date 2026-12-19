import Foundation
import Vision
import AppKit

// Usage: ocr <image-path> [lang ...]
let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("usage: ocr <image-path> [languages...]\n", stderr)
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
guard let image = NSImage(contentsOf: url),
      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("failed to load image\n", stderr)
    exit(1)
}
let languages = args.count > 2 ? Array(args.dropFirst(2)) : ["zh-Hans", "en-US"]
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = languages
request.automaticallyDetectsLanguage = true
let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
    let observations = (request.results ?? []).compactMap { obs -> [String: Any]? in
        guard let candidate = obs.topCandidates(1).first else { return nil }
        let box = obs.boundingBox
        return [
            "text": candidate.string,
            "confidence": candidate.confidence,
            "x": box.origin.x,
            "y": box.origin.y,
            "w": box.size.width,
            "h": box.size.height
        ]
    }
    let data = try JSONSerialization.data(withJSONObject: observations, options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
} catch {
    fputs("OCR error: \(error)\n", stderr)
    exit(1)
}
