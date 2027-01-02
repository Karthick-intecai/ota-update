import Foundation

/// A signing key vouched for by one of the organization's recovery keys.
public struct KeyCertificate: Equatable {
    public let keyId: String
    public let serial: Int64
    public let publicKey: Data
}

public enum KeyCertificates {
    /// Checks a key certificate: signed by one of `recoveryKeys` over the exact `payload` bytes, type
    /// `otaKeyCertificate`, for `appId`, with a serial of at least `minSerial` (and at least 1).
    public static func verify(payload: Data, signature: Data, recoveryKeys: [Data], appId: String,
                              minSerial: Int64) throws -> KeyCertificate {
        guard recoveryKeys.contains(where: { Ed25519.verify(publicKey: $0, message: payload, signature: signature) }) else {
            throw VerificationError(description: "key certificate is not signed by a recovery key")
        }
        guard let o = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else {
            throw VerificationError(description: "key certificate is not JSON")
        }
        guard o["type"] as? String == "otaKeyCertificate" else { throw VerificationError(description: "not a key certificate") }
        guard o["appId"] as? String == appId else { throw VerificationError(description: "key certificate is for another app") }
        guard let keyId = o["keyId"] as? String,
              let n = o["serial"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              let k = o["publicKey"] as? String, let key = Data(base64Encoded: k) else {
            throw VerificationError(description: "bad key certificate")
        }
        guard key.count == 32 else { throw VerificationError(description: "key certificate key is not 32 bytes") }
        let serial = n.int64Value
        guard serial >= 1 else { throw VerificationError(description: "key certificate serial \(serial) is below 1") }
        guard serial >= minSerial else { throw VerificationError(description: "key certificate serial \(serial) < \(minSerial)") }
        return KeyCertificate(keyId: keyId, serial: serial, publicKey: key)
    }
}
