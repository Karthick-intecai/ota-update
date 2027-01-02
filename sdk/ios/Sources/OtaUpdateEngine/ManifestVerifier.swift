import CryptoKit
import Foundation

public enum Verified: Equatable {
    case update(Manifest)
    case rollBackToEmbedded(sequence: Int64)
}

public struct VerificationError: Error, CustomStringConvertible {
    public let description: String
}

enum Ed25519 {
    /// Ed25519 verification over a raw 32-byte public key (CryptoKit). Never throws.
    static func verify(publicKey: Data, message: Data, signature: Data) -> Bool {
        guard publicKey.count == 32, signature.count == 64,
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey) else { return false }
        return key.isValidSignature(signature, for: message)
    }
}

public enum ManifestVerifier {
    /// Verifies the signature over the exact payload bytes, then parses and checks the payload for this app.
    public static func verify(payload: Data, signature: Data, publicKey: Data,
                              platform: String, runtimeVersion: String) throws -> Verified {
        guard Ed25519.verify(publicKey: publicKey, message: payload, signature: signature) else {
            throw VerificationError(description: "bad signature")
        }
        guard let obj = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else {
            throw VerificationError(description: "payload is not JSON")
        }
        if let type = obj["type"] {
            guard type as? String == "rollBackToEmbedded" else { throw VerificationError(description: "unknown directive") }
            guard let n = obj["sequence"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  let p = obj["platform"] as? String, let rv = obj["runtimeVersion"] as? String else {
                throw VerificationError(description: "bad rollback")
            }
            guard p == platform else { throw VerificationError(description: "rollback is for \(p)") }
            guard rv == runtimeVersion else { throw VerificationError(description: "rollback is for runtime \(rv)") }
            return .rollBackToEmbedded(sequence: n.int64Value)
        }
        let m: Manifest
        do { m = try Manifest.parse(payload) } catch { throw VerificationError(description: "bad manifest: \(error)") }
        guard m.platform == platform else { throw VerificationError(description: "manifest is for \(m.platform)") }
        guard m.runtimeVersion == runtimeVersion else {
            throw VerificationError(description: "manifest is for runtime \(m.runtimeVersion)")
        }
        return .update(m)
    }
}
