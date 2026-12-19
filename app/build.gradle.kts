plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "app.silike.android"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "app.silike.android"
        // silike for Android targets Android 10 (API 29) and later on 64-bit devices.
        minSdk = 29
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation(libs.webkit)
    testImplementation(libs.junit)
}

// Runs the same local host server the app uses on the desktop JVM, so the bundled shell can be
// exercised end to end in a desktop browser: ./gradlew :app:desktopHost -Pport=38219
tasks.register<JavaExec>("desktopHost") {
    group = "verification"
    description = "Serve the silike shell on http://127.0.0.1:<port> from the JVM (desktop debugging)."
    val unitTest = tasks.named<Test>("testDebugUnitTest")
    dependsOn(unitTest)
    classpath = files({ unitTest.get().classpath })
    mainClass.set("app.silike.android.host.DesktopHost")
    args(
        (project.findProperty("port") as String?) ?: "38219",
        layout.projectDirectory.dir("src/main/assets/silike").asFile.absolutePath,
        (project.findProperty("cache") as String?) ?: layout.buildDirectory.dir("desktop-host-cache").get().asFile.absolutePath,
        // Offline (bundled assets only), like the app. Pass -Pupstream=https://run.silike.app/ to proxy.
        (project.findProperty("upstream") as String?) ?: "",
    )
}