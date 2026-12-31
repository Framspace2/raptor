// Kotlin è incorporato nel plugin Android, che da solo userebbe la 2.2.10: qui si sceglie la versione.
// Le due versioni e quella di Gradle si alzano insieme, nei limiti di
// https://kotlinlang.org/docs/gradle-configure-project.html
buildscript {
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0")
    }
}

plugins {
    id("com.android.application") version "9.4.1" apply false
}
