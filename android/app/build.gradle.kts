plugins {
    id("com.android.application")
}

android {
    namespace = "app.antetegemon.mobile"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.antetegemon.mobile"
        minSdk = 26
        targetSdk = 36
        versionCode = 4
        versionName = "4.0.0"
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
