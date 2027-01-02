import CryptoKit
import XCTest
@testable import OtaUpdateEngine

/// An Ed25519 key pair for tests.
struct TestKey {
    let key = Curve25519.Signing.PrivateKey()
    var raw: Data { key.publicKey.rawRepresentation }
    func sign(_ d: Data) -> Data { try! key.signature(for: d) }
}

/// A key certificate in the CLI's format, signed by `by`.
func keyCertificate(by: TestKey, key: Data, serial: Int64, appId: String = "app_test",
                    keyId: String = "managed", type: String = "otaKeyCertificate") -> (payload: Data, signature: Data) {
    let o: [String: Any] = ["type": type, "appId": appId, "keyId": keyId, "serial": serial,
                            "publicKey": key.base64EncodedString()]
    let payload = try! JSONSerialization.data(withJSONObject: o)
    return (payload, by.sign(payload))
}

final class KeyCertificateTests: XCTestCase {
    let holder1 = TestKey(), holder2 = TestKey(), signing = TestKey()
    var recovery: [Data] { [holder1.raw, holder2.raw] }

    func verify(_ c: (payload: Data, signature: Data), minSerial: Int64 = 0, keys: [Data]? = nil) throws -> KeyCertificate {
        try KeyCertificates.verify(payload: c.payload, signature: c.signature, recoveryKeys: keys ?? recovery,
                                   appId: "app_test", minSerial: minSerial)
    }

    func testACertificateByEitherRecoveryKeyIsAccepted() throws {
        for h in [holder1, holder2] {
            let c = try verify(keyCertificate(by: h, key: signing.raw, serial: 2))
            XCTAssertEqual(c.keyId, "managed")
            XCTAssertEqual(c.serial, 2)
            XCTAssertEqual(c.publicKey, signing.raw)
        }
    }

    func testTheCertifiedKeyVerifiesTheManifest() throws {
        let c = try verify(keyCertificate(by: holder1, key: signing.raw, serial: 1))
        let p = TestSigner.manifestJson(id: "u2", createdAt: "2026-12-02T00:00:00.000Z", files: [("main.jsbundle", Data("x".utf8))])
        let v = try ManifestVerifier.verify(payload: p, signature: signing.sign(p), publicKey: c.publicKey,
                                            platform: "ios", runtimeVersion: "1.0.0")
        if case .update = v {} else { XCTFail("expected an update") }
    }

    func testAnUnknownSignerIsRejected() {
        XCTAssertThrowsError(try verify(keyCertificate(by: TestKey(), key: signing.raw, serial: 2)))
    }

    func testAnotherAppsCertificateIsRejected() {
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 2, appId: "app_other")))
    }

    func testASerialBelowTheStoredOneIsRejectedAndEqualIsAccepted() throws {
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 2), minSerial: 3))
        XCTAssertEqual(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 3), minSerial: 3).serial, 3)
    }

    func testAWrongTypeOrABadKeyIsRejected() {
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 2, type: "other")))
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: Data(count: 31), serial: 2)))
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 0)))
        let p = keyCertificate(by: holder1, key: signing.raw, serial: 2).payload
        XCTAssertThrowsError(try verify((p, holder1.sign(Data("{".utf8)))))
    }

    func testNoRecoveryKeysRejectsEveryCertificate() {
        XCTAssertThrowsError(try verify(keyCertificate(by: holder1, key: signing.raw, serial: 2), keys: []))
    }
}

final class OTAConfigParseTests: XCTestCase {
    let k1 = TestKey().raw, k2 = TestKey().raw

    func parse(_ extra: [String: String]) -> OTAConfig? {
        let base = ["OTAServerURL": "https://ota.example/", "OTAAppId": "app_test", "OTARuntimeVersion": "1.0.0"]
        let m = base.merging(extra) { $1 }
        return OTAConfig.fromValues { m[$0] }
    }

    func testOneOrTwoRecoveryKeysAreRead() throws {
        XCTAssertEqual(parse(["OTARecoveryKeys": k1.base64EncodedString()])?.recoveryKeys.count, 1)
        let two = try XCTUnwrap(parse(["OTARecoveryKeys": "\(k1.base64EncodedString()), \(k2.base64EncodedString())"]))
        XCTAssertEqual(two.recoveryKeys, [k1, k2])
        XCTAssertNil(two.publicKey)
        XCTAssertEqual(two.serverURL.absoluteString, "https://ota.example")
    }

    func testABuildTrustingTheOldAndNewSetsReadsFourKeys() throws {
        let four = (0..<4).map { _ in TestKey().raw }
        let c = try XCTUnwrap(parse(["OTARecoveryKeys": four.map { $0.base64EncodedString() }.joined(separator: ",")]))
        XCTAssertEqual(c.recoveryKeys, four)
    }

    func testThePublicKeyIsOptionalOnlyWithRecoveryKeys() {
        XCTAssertNil(parse([:]))
        let c = parse(["OTAPublicKey": k1.base64EncodedString()])
        XCTAssertEqual(c?.publicKey, k1)
        XCTAssertEqual(c?.recoveryKeys, [])
    }

    func testBadKeysAreRefused() {
        XCTAssertNil(parse(["OTARecoveryKeys": Data(count: 31).base64EncodedString()]))
        let five = (0..<5).map { _ in TestKey().raw.base64EncodedString() }.joined(separator: ",")
        XCTAssertNil(parse(["OTARecoveryKeys": five]))
        XCTAssertNil(parse(["OTAPublicKey": Data(count: 5).base64EncodedString()]))
    }
}
