package dev.ota.sdk

import org.json.JSONObject
import java.io.File
import java.util.Base64

object Vectors {
    private val dir = File(System.getProperty("ota.vectors") ?: "../../test-vectors")

    fun json(name: String): JSONObject = JSONObject(File(dir, name).readText())

    fun b64(s: String): ByteArray = Base64.getDecoder().decode(s)

    fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}
