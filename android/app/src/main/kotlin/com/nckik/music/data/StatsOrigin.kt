package com.nckik.music.data

import android.content.Context
import java.util.UUID

// 本机筛选只认当前安装生成的随机标记。旧记录仍可按系统平台查看。
@Synchronized
internal fun localStatsPrefix(context: Context): String {
    val preferences = context.getSharedPreferences("stats_origin", Context.MODE_PRIVATE)
    val id = preferences.getString("id", null) ?: UUID.randomUUID().toString().replace("-", "").take(16).also {
        preferences.edit().putString("id", it).apply()
    }
    return "and_${id}_"
}
