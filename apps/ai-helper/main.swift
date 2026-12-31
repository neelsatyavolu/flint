// FlintIntelligence: answers Penfold's AI requests with the model built into macOS (Apple Intelligence), so no mail leaves
// the Mac. Penfold starts it when an answer is needed and stops it when idle; the model itself belongs to the system.
//
// One JSON object per line. In:  {"id","op":"status"} | {"id","op":"generate","system","prompt","schema"?} | {"id","op":"cancel"}
// Out: {"id","delta"} while it writes, then {"id","done":true,...} or {"id","error":code,"message"}.
// Error codes: unavailable, too_long, refused, busy, language, cancelled, failed.

import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

struct Request: Decodable {
    var id: String
    var op: String
    var system: String?
    var prompt: String?
    var schema: Shape?
}

/// The shape of a structured answer. Properties are a list because their order guides the model.
final class Shape: Decodable {
    struct Property: Decodable { var name: String; var shape: Shape; var optional: Bool? }
    var type: String
    var oneOf: [String]?
    var items: Shape?
    var min: Int?
    var max: Int?
    var properties: [Property]?
}

final class Output: @unchecked Sendable {
    private let lock = NSLock()
    func send(_ fields: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(data + Data([0x0A]))
    }
}

struct Failure: Error { var code: String; var message: String }

let output = Output()

#if canImport(FoundationModels)
@available(macOS 26.0, *)
enum Model {
    /// Mail can be about anything, and these tasks only restate it.
    static let model = SystemLanguageModel(guardrails: .permissiveContentTransformations)

    static func status() async -> [String: Any] {
        switch model.availability {
        case .available:
            var tokens = 4096
            if #available(macOS 26.4, *) { tokens = model.contextSize }
            return ["state": "ready", "contextTokens": tokens]
        case .unavailable(.appleIntelligenceNotEnabled): return ["state": "off"]
        case .unavailable(.modelNotReady): return ["state": "downloading"]
        case .unavailable: return ["state": "unsupported"]
        }
    }

    static func dynamic(_ shape: Shape, _ name: String) -> DynamicGenerationSchema {
        switch shape.type {
        case "integer": return DynamicGenerationSchema(type: Int.self)
        case "array":
            return DynamicGenerationSchema(arrayOf: shape.items.map { dynamic($0, name + "Item") } ?? DynamicGenerationSchema(type: String.self), minimumElements: shape.min, maximumElements: shape.max)
        case "object":
            return DynamicGenerationSchema(name: name, properties: (shape.properties ?? []).map {
                .init(name: $0.name, schema: dynamic($0.shape, name + $0.name.capitalized), isOptional: $0.optional ?? false)
            })
        default:
            if let choices = shape.oneOf { return DynamicGenerationSchema(name: name, anyOf: choices) }
            return DynamicGenerationSchema(type: String.self)
        }
    }

    static func generate(_ request: Request) async throws {
        guard case .available = model.availability else { throw Failure(code: "unavailable", message: "Apple Intelligence is not available.") }
        let session = LanguageModelSession(model: model, instructions: request.system ?? "")
        let options = GenerationOptions(temperature: 0.2)
        let prompt = request.prompt ?? ""
        if let shape = request.schema {
            let schema = try GenerationSchema(root: dynamic(shape, "Answer"), dependencies: [])
            let answer = try await session.respond(to: prompt, schema: schema, options: options)
            output.send(["id": request.id, "done": true, "text": answer.content.jsonString])
            return
        }
        var sent = ""
        for try await part in session.streamResponse(to: prompt, options: options) {
            let text = part.content
            // Snapshots only ever grow; anything else waits for the final text.
            if text.count > sent.count, text.hasPrefix(sent) {
                output.send(["id": request.id, "delta": String(text.dropFirst(sent.count))])
                sent = text
            }
        }
        output.send(["id": request.id, "done": true, "text": sent])
    }

    static func failure(_ error: Error) -> Failure {
        if let own = error as? Failure { return own }
        if error is CancellationError { return Failure(code: "cancelled", message: "Cancelled.") }
        #if compiler(>=6.4)
        if #available(macOS 27.0, *), let newer = error as? LanguageModelError {
            switch newer {
            case .contextSizeExceeded: return Failure(code: "too_long", message: "The mail is too long for the model.")
            case .guardrailViolation, .refusal: return Failure(code: "refused", message: "The model declined.")
            case .rateLimited, .timeout: return Failure(code: "busy", message: "The model is busy.")
            case .unsupportedLanguageOrLocale: return Failure(code: "language", message: "The model does not know this language.")
            default: break
            }
        }
        #endif
        guard let known = error as? LanguageModelSession.GenerationError else { return Failure(code: "failed", message: String(describing: error).prefix(300).description) }
        switch known {
        case .exceededContextWindowSize: return Failure(code: "too_long", message: "The mail is too long for the model.")
        case .guardrailViolation, .refusal: return Failure(code: "refused", message: "The model declined.")
        case .rateLimited, .concurrentRequests: return Failure(code: "busy", message: "The model is busy.")
        case .unsupportedLanguageOrLocale: return Failure(code: "language", message: "The model does not know this language.")
        case .assetsUnavailable: return Failure(code: "unavailable", message: "The model is not ready.")
        default: return Failure(code: "failed", message: String(describing: known).prefix(300).description)
        }
    }
}
#endif

actor Jobs {
    private var tasks: [String: Task<Void, Never>] = [:]
    func start(_ request: Request) {
        tasks[request.id] = Task {
            await run(request)
            tasks[request.id] = nil
        }
    }
    func cancel(_ id: String) { tasks[id]?.cancel() }

    private nonisolated func run(_ request: Request) async {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, *) {
            if request.op == "status" { return output.send(await Model.status().merging(["id": request.id, "done": true]) { a, _ in a }) }
            do { try await Model.generate(request) } catch {
                let failure = Task.isCancelled ? Failure(code: "cancelled", message: "Cancelled.") : Model.failure(error)
                output.send(["id": request.id, "error": failure.code, "message": failure.message])
            }
            return
        }
        #endif
        if request.op == "status" { output.send(["id": request.id, "done": true, "state": "unsupported"]) }
        else { output.send(["id": request.id, "error": "unavailable", "message": "This needs macOS 26 or later."]) }
    }
}

let jobs = Jobs()
if CommandLine.arguments.contains("--self-test") { print("ok"); exit(0) }
// Penfold closing its end, or quitting, ends this process.
Task.detached {
    do {
        for try await line in FileHandle.standardInput.bytes.lines {
            guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else { continue }
            if request.op == "cancel" { await jobs.cancel(request.id) } else { await jobs.start(request) }
        }
    } catch {}
    exit(0)
}
dispatchMain()
