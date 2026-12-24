## iOS

Add the package `https://github.com/firatciftci/nazarbead` in Xcode, or in `Package.swift`:

```swift
.package(url: "https://github.com/firatciftci/nazarbead", from: "0.4.0")
```

Start it as early as possible:

```swift
import Nazarbead

@main
struct ShopApp: App {
  init() {
    Nazarbead.start(
      app: "shop-ios",
      version: "3.2 (41)",
      endpoint: URL(string: "https://shop.example/__errors")!
    )
  }
}
```

Report an error that your app handled:

```swift
do {
  try cart.save()
} catch {
  Nazarbead.capture(error)
}
```

It needs iOS 17 or later. Crashes come from Apple’s MetricKit, so nothing runs while the app is crashing. The system hands a crash over at a later launch, and never in the iOS Simulator. Reports are sent with the cookies of `URLSession.shared`, so your server’s `getUser` sees who is signed in.

In your app’s privacy manifest and in App Store Connect, declare crash data. It is linked to the user if you pass `getUser`.

## Android

```kotlin
dependencies {
    implementation("io.github.firatciftci:nazarbead:0.4.0")
}
```

Start it in your `Application`:

```kotlin
import io.github.firatciftci.nazarbead.Nazarbead

class ShopApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        Nazarbead.start(
            context = this,
            app = "shop-android",
            version = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
            endpoint = "https://shop.example/__errors",
        )
    }
}
```

`Nazarbead.capture(error)` reports an error that your app handled. To tell your server who is signed in, end the call with `{ url -> … }` and return the `Cookie` header for that URL. It runs in the background.

It needs Android 8 or later. A crash is saved before the app closes and sent at the next launch. The handler that was there before still runs. From Android 11, freezes (ANRs) and crashes in native code are reported too. In Google Play’s data safety form, declare crash logs.

## iOS and Android on the server

Add the apps’ names to `acceptedApps`:

```ts
createTracker({ app: "shop", acceptedApps: ["shop-ios", "shop-android"], … });
```

Both libraries keep at most 20 reports on the device until the server has them, and take at most 20 handled errors per launch.

### Turn addresses into function names and lines

A release build contains addresses or shortened names instead of your code. Save the file that translates them with every release:

```sh
export DATABASE_URL=postgres://…
pnpm exec nazarbead symbols --app shop-ios --version "3.2 (41)" build/Shop.xcarchive/dSYMs/Shop.app.dSYM
pnpm exec nazarbead symbols --app shop-android --version "3.2 (41)" app/build/outputs/mapping/release/mapping.txt
pnpm exec nazarbead symbols --app shop-app-ios --version "3.2 (41)" main.jsbundle.map
```

| File | From |
| --- | --- |
| `.dSYM` | Xcode. The command needs a Mac with Xcode. |
| `mapping.txt` | R8, for Android apps with `isMinifyEnabled = true` |
| `.map` | React Native’s bundler, with or without Hermes |

- Deploy the server with this version of nazarbead, and run `storage.migrate()`, before you save the first file.
- The version must be exactly the one the app reports.
- Run the command from your project’s folder, so that file names are stored relative to it.
- The command needs the `pg` package.
- Errors that arrived before their file are not translated later, so save it before people get the update.
- A React Native app needs a different `app` name on each platform, because each has its own source map.

Only function names, file names, and line numbers are stored, never your source code. nazarbead keeps the files of the latest 10 versions of each app.

A crash whose file is missing is still saved and counted. It is grouped by its error and the libraries it passed through, so different bugs can share an issue.
