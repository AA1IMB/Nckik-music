package com.nckik.music.storage

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 凭据读写涉及密钥库及文件 I/O，请在后台线程调用。 */
class SecureCredentialStore(context: Context) {
    private val directory = File(context.filesDir, "secure_accounts")

    fun saveCredential(sourceId: String, payloadJson: String): Result<Unit> = synchronized(lock) {
        runCatching<Unit> {
            val target = credentialFile(sourceId)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            // 由密钥库生成随机 IV，保留密钥强制启用的随机化加密约束。
            cipher.init(Cipher.ENCRYPT_MODE, checkNotNull(secretKey(create = true)))
            val iv = cipher.iv
            check(iv.size == IV_BYTES)
            cipher.updateAAD(sourceId.toByteArray(Charsets.UTF_8))
            val encrypted = cipher.doFinal(payloadJson.toByteArray(Charsets.UTF_8))

            if (!directory.isDirectory && !directory.mkdirs()) throw IOException("无法创建凭据目录")
            val pending = File.createTempFile(target.name, ".tmp", directory)
            try {
                pending.outputStream().use { stream ->
                    stream.write(VERSION.toInt())
                    stream.write(iv)
                    stream.write(encrypted)
                    stream.fd.sync()
                }
                Files.move(pending.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } finally {
                pending.delete()
            }
        }
    }

    fun loadCredential(sourceId: String): String? = synchronized(lock) {
        val target = credentialFile(sourceId)
        try {
            if (!target.isFile) return@synchronized null
            val blob = target.readBytes()
            if (blob.size < HEADER_BYTES + TAG_BITS / 8 || blob[0] != VERSION) return@synchronized null
            val key = secretKey(create = false) ?: return@synchronized null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, blob, 1, IV_BYTES))
            cipher.updateAAD(sourceId.toByteArray(Charsets.UTF_8))
            cipher.doFinal(blob, HEADER_BYTES, blob.size - HEADER_BYTES).toString(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun clearCredential(sourceId: String) {
        synchronized(lock) { Files.deleteIfExists(credentialFile(sourceId).toPath()) }
    }

    fun hasCredential(sourceId: String): Boolean = loadCredential(sourceId) != null

    private fun credentialFile(sourceId: String): File {
        require(sourcePattern.matches(sourceId)) { "音源标识无效" }
        return File(directory, "$sourceId.bin")
    }

    private fun secretKey(create: Boolean): SecretKey? {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val existing = store.getKey(ALIAS, null)
        if (existing != null) return existing as SecretKey
        if (!create) return null
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
        }.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "nckik_account_credentials_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val VERSION: Byte = 1
        const val IV_BYTES = 12
        const val HEADER_BYTES = 1 + IV_BYTES
        const val TAG_BITS = 128
        val sourcePattern = Regex("[a-z][a-z0-9_-]{0,39}")
        val lock = Any()
    }
}
