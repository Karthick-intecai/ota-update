import XCTest
@testable import OtaUpdateEngine

final class ManifestVerifierTests: XCTestCase {
    func testEveryManifestVectorGivesTheExpectedResult() throws {
        let v = try Vectors.json("native-v1.json")
        let key = Vectors.b64(v["publicKeyB64"] as! String)
        for c in v["cases"] as! [[String: Any]] {
            let result: String
            do {
                switch try ManifestVerifier.verify(
                    payload: Vectors.b64(c["payloadB64"] as! String),
                    signature: Vectors.b64(c["signatureB64"] as! String),
                    publicKey: key,
                    platform: c["platform"] as! String,
                    runtimeVersion: c["runtimeVersion"] as! String)
                {
                case .update: result = "release"
                case .rollBackToEmbedded: result = "rollback"
                }
            } catch is VerificationError {
                result = "reject"
            }
            XCTAssertEqual(result, c["expect"] as! String, c["name"] as! String)
        }
    }

    func testValidManifestFieldsAreParsed() throws {
        let v = try Vectors.json("native-v1.json")
        let c = (v["cases"] as! [[String: Any]])[1] // release-ios
        guard case .update(let m) = try ManifestVerifier.verify(
            payload: Vectors.b64(c["payloadB64"] as! String),
            signature: Vectors.b64(c["signatureB64"] as! String),
            publicKey: Vectors.b64(v["publicKeyB64"] as! String),
            platform: "ios", runtimeVersion: "1.0.0")
        else { return XCTFail("expected update") }
        XCTAssertEqual(m.id, "33333333-3333-4333-8333-333333333333")
        XCTAssertEqual(m.launchAsset.path, "main.jsbundle")
        XCTAssertEqual(m.launchAsset.size, 10)
        XCTAssertEqual(m.createdAtMillis, 1_796_256_000_000)
        XCTAssertEqual(m.sequence, 5)
        XCTAssertEqual(m.launchAsset.url, "https://ota.example.com/v1/assets/app_x/" + String(repeating: "ab", count: 32))
    }

    func testRollbackCarriesItsSequence() throws {
        let v = try Vectors.json("native-v1.json")
        let c = (v["cases"] as! [[String: Any]])[2] // rollback (android)
        let r = try ManifestVerifier.verify(
            payload: Vectors.b64(c["payloadB64"] as! String), signature: Vectors.b64(c["signatureB64"] as! String),
            publicKey: Vectors.b64(v["publicKeyB64"] as! String), platform: "android", runtimeVersion: "1.0.0")
        XCTAssertEqual(r, .rollBackToEmbedded(sequence: 6))
    }

    func testRfc8032Vectors() throws {
        for c in try Vectors.json("ed25519-rfc8032.json")["cases"] as! [[String: Any]] {
            let pub = Vectors.hex(c["publicKey"] as! String)
            let msg = Vectors.hex(c["message"] as! String)
            var sig = Vectors.hex(c["signature"] as! String)
            XCTAssertTrue(Ed25519.verify(publicKey: pub, message: msg, signature: sig), c["name"] as! String)
            sig[0] ^= 1
            XCTAssertFalse(Ed25519.verify(publicKey: pub, message: msg, signature: sig))
        }
    }
}
