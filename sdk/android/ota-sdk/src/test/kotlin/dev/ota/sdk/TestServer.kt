package dev.ota.sdk

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

/** Test-only signer using the shared vectors' public test seed. */
object TestSigner {
    private val PKCS8_PREFIX = Vectors.hex("302e020100300506032b657004220420")
    private val key =
        java.security.KeyFactory
            .getInstance("Ed25519")
            .generatePrivate(java.security.spec.PKCS8EncodedKeySpec(PKCS8_PREFIX + ByteArray(32) { 0xa1.toByte() }))
    val publicKey: ByteArray = Vectors.b64(Vectors.json("native-v1.json").getString("publicKeyB64"))

    fun sign(bytes: ByteArray): ByteArray =
        java.security.Signature.getInstance("Ed25519").run {
            initSign(key)
            update(bytes)
            sign()
        }

    fun sha256(b: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

    fun manifestJson(
        id: String,
        createdAt: String,
        files: Map<String, ByteArray>,
        platform: String = "android",
        runtime: String = "1.0.0",
        sequence: Long = 5,
        urlFor: (String) -> String = { "http://unused.invalid/$it" },
    ): ByteArray {
        fun f(p: String): JSONObject {
            val sha = sha256(files.getValue(p))
            return JSONObject()
                .put("path", p)
                .put("sha256", sha)
                .put("size", files.getValue(p).size)
                .put("url", urlFor(sha))
        }
        val launch = files.keys.first()
        return JSONObject()
            .put("id", id)
            .put("createdAt", createdAt)
            .put("runtimeVersion", runtime)
            .put("platform", platform)
            .put("sequence", sequence)
            .put("launchAsset", f(launch))
            .put("assets", JSONArray(files.keys.drop(1).map { f(it) }))
            .toString()
            .toByteArray()
    }

    fun rollbackJson(
        sequence: Long = 6,
        platform: String = "android",
        runtime: String = "1.0.0",
    ): ByteArray =
        JSONObject()
            .put("type", "rollBackToEmbedded")
            .put("id", "33333333-3333-4333-8333-333333333333")
            .put("sequence", sequence)
            .put("commitTime", "2026-12-09T00:00:00.000Z")
            .put("runtimeVersion", runtime)
            .put("platform", platform)
            .toString()
            .toByteArray()

    fun envelope(
        kind: String,
        payload: ByteArray,
        signature: ByteArray = sign(payload),
        keyCertificate: Pair<ByteArray, ByteArray>? = null,
    ): MockResponse {
        val b64 = Base64.getEncoder()
        val body =
            JSONObject()
                .put("kind", kind)
                .put("payload", b64.encodeToString(payload))
                .put("signature", b64.encodeToString(signature))
                .put("keyId", "main")
        if (keyCertificate != null) {
            body.put(
                "keyCertificate",
                JSONObject()
                    .put("payload", b64.encodeToString(keyCertificate.first))
                    .put("signature", b64.encodeToString(keyCertificate.second)),
            )
        }
        return MockResponse().setBody(body.toString())
    }
}

fun bytesResponse(
    b: ByteArray,
    code: Int = 200,
): MockResponse = MockResponse().setResponseCode(code).setBody(Buffer().write(b))

fun MockWebServer.base(): String = url("/").toString().trimEnd('/')
