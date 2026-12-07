plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.pistudio.remote"
    compileSdk = 34

    defaultConfig {
        applicationId = "dev.pistudio.remote"
        minSdk = 24
        targetSdk = 34
        versionCode = providers.gradleProperty("pi.versionCode").get().toInt()
        versionName = providers.gradleProperty("pi.versionName").get()
    }

    signingConfigs {
        create("pi") {
            storeFile = rootProject.file("keystore/pi-remote.jks")
            storePassword = "pistudio"
            keyAlias = "pi-remote"
            keyPassword = "pistudio"
        }
    }

    buildTypes {
        // debug 也用同一把签名密钥：与线上 App 同签名，adb install -r 不用先卸载
        debug { signingConfig = signingConfigs.getByName("pi") }
        release {
            // R8 + 资源收缩：只用得上的图标与 Compose 类才进包，否则 extended icons 会把包撑大
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.getByName("pi")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions { jvmTarget = "17" }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources.excludes += setOf(
            "META-INF/*.kotlin_module",
            "DebugProbesKt.bin",
            "kotlin/**",
            "**.version"
        )
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.13.1")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt:coil-compose:2.7.0")
    // 二维码解码（纯 Java，无 AndroidX）：配对时从相册识码
    implementation("com.google.zxing:core:3.5.3")
}
