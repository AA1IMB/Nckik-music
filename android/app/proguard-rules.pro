# 保留项目中生成的序列化器及其类名。
-keep,allowoptimization class com.nckik.music.**$$serializer { *; }

# 保留 Media3 的媒体服务与会话入口。
-keep,allowoptimization class androidx.media3.session.MediaSessionService { *; }
-keep,allowoptimization class androidx.media3.session.MediaSession { *; }
-keep,allowoptimization class androidx.media3.session.MediaLibraryService { *; }
-keep,allowoptimization class androidx.media3.session.MediaLibraryService$MediaLibrarySession { *; }

# 发行版去除调试和详细日志调用。
-assumenosideeffects class android.util.Log {
    public static int d(...);
    public static int v(...);
}
