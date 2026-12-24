plugins {
    id("com.android.library") version "9.5.3"
    `maven-publish`
}

group = "io.github.firatciftci"
version =
    providers
        .fileContents(layout.projectDirectory.file("../package.json"))
        .asText
        .map { Regex("\"version\": \"([^\"]+)\"").find(it)!!.groupValues[1] }
        .get()

android {
    namespace = "io.github.firatciftci.nazarbead"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    publishing {
        singleVariant("release") {
            withSourcesJar()
        }
    }
}

kotlin {
    explicitApi()
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}

publishing {
    publications {
        register<MavenPublication>("release") {
            afterEvaluate { from(components["release"]) }
        }
    }
}
