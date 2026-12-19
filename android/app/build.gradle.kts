import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("keystore.properties")
if (keystorePropertiesFile.isFile) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

fun signingValue(environmentVariable: String, property: String): String? =
    providers.environmentVariable(environmentVariable).orNull?.takeIf(String::isNotBlank)
        ?: keystoreProperties.getProperty(property)?.takeIf(String::isNotBlank)

val releaseStoreFile = signingValue("NCKIK_KEYSTORE_PATH", "storeFile")?.let { rootProject.file(it) }
val releaseStorePassword = signingValue("NCKIK_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("NCKIK_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("NCKIK_KEY_PASSWORD", "keyPassword")

android {
    namespace = "com.nckik.music"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    defaultConfig {
        applicationId = "com.nckik.music"
        minSdk = 26
        targetSdk = 35
        versionCode = 19008
        versionName = "1.9.0-beta.9"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    val universalRelease = providers.gradleProperty("universalRelease").orNull?.toBoolean() == true
    val isReleaseBuild = !universalRelease &&
        gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }

    splits {
        abi {
            isEnable = isReleaseBuild
            reset()
            include("arm64-v8a")
            isUniversalApk = false
        }
    }

    val releaseSigning = if (releaseStoreFile?.isFile == true && releaseStorePassword != null &&
        releaseKeyAlias != null && releaseKeyPassword != null
    ) {
        signingConfigs.create("release") {
            storeFile = releaseStoreFile
            storePassword = releaseStorePassword
            keyAlias = releaseKeyAlias
            keyPassword = releaseKeyPassword
        }
    } else {
        null
    }

    buildTypes {
        release {
            if (releaseSigning != null) signingConfig = releaseSigning
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    packaging {
        resources {
            excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "META-INF/*.kotlin_module", "META-INF/versions/**")
        }
    }
}

dependencies {
    implementation(project(":core-algo"))

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)

    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)

    implementation(libs.androidx.media3.exoplayer)
    implementation(libs.androidx.media3.session)
    implementation(libs.androidx.media3.common)
    implementation(libs.zxing.core)

    testImplementation(libs.junit)
}
